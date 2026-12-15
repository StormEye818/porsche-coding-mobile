#!/usr/bin/env python3
"""431 ALLDATA.BIN 写服务真值提取器。

记录布局（14 平台统一，已机器码级验证）：
    [u16 nameLen][name $ 串接的 0xXXXXXXXX 链][NUL][变长数据][7B 尾部][u16 下一条 nameLen]
    7B 尾部 = [readSid][writeSid][00][didLo][didHi][00][00]

readSid/writeSid 有两种编码：
  * u8 布局：尾部 byte[0]=readSid、byte[1]=writeSid（13 个平台，9X7 部分记录）
  * u32 布局：u32@off-5=readSid、u32@off-1=writeSid，取 u32 最高有效非零字节（9X7 主体）
判别式：尾部 byte[0] 是真 readSid(0x1a/0x21/0x22) 即取 u8，否则取 u32。
lid 恒为 u32 LE @off+3。

实测：884,627 条记录，解析失败 45 条 (0.005%)；与 data/models 交叉核对
三元组 (readSid,writeSid,lid) 全匹配 98.937%。
"""
import re, struct, os, sys, json, collections

import reference_paths

NAME = re.compile(rb'(0x[0-9A-Fa-f]{8})(\$0x[0-9A-Fa-f]{8})*')
REAL_R = {0x1a, 0x21, 0x22}
VALID_R = {0x00, 0x1a, 0x21, 0x22}
VALID_W = {0x00, 0x2e, 0x3b}


def topnz(v):
    for sh in (24, 16, 8, 0):
        x = (v >> sh) & 0xff
        if x:
            return x
    return 0


def scan(path):
    """正向扫描，返回 [(tailOff, name, readSid, writeSid, lid, layout)]。"""
    b = open(path, 'rb').read()
    n = len(b)
    out = []
    i = 0
    while i < n - 14:
        if b[i + 5] == 0 and b[i + 6] == 0 and b[i] in VALID_R:
            nl = struct.unpack_from('<H', b, i + 7)[0]
            ns = i + 9
            if 11 <= nl <= 90 and ns + nl <= n and b[ns + nl - 1] == 0:
                nm = b[ns:ns + nl - 1]
                if NAME.fullmatch(nm):
                    if b[i] in REAL_R:
                        R = b[i]
                        # ★ 2026-12-14：写服务有**两个**存放位，互补出现 ——
                        #   b[1] ∈ {00,2E,3B} 时 b[2] 恒为 00（884,587 条）；
                        #   b[1] ∉ 该集合（0x10/0x04/0x07）时 b[2] 恒为 2E/3B（2,458 条）。
                        #   全平台实测 7 种组合无一例外，故 writeSid = b[2] 非零取 b[2]，否则 b[1]。
                        #   旧版只认 b[1] 且要求 b[1] ∈ VALID_W，把 2,458 条整条漏掉。
                        W = b[i + 2] if b[i + 2] != 0 else b[i + 1]
                        tag = 'u8'
                    else:
                        R = topnz(struct.unpack_from('<I', b, i - 5)[0])
                        W = topnz(struct.unpack_from('<I', b, i - 1)[0])
                        tag = 'u32'
                    L = struct.unpack_from('<I', b, i + 3)[0]
                    out.append((i, nm.decode(), R, W, L, tag))
                    i = ns + nl
                    continue
        i += 1
    return out


def main():
    if len(sys.argv) > 1:
        src = sys.argv[1]
    else:
        src = str(reference_paths.resolve_reference_root(required=True) / 'decoded')
    dst = sys.argv[2] if len(sys.argv) > 2 else 'data/alldata-write-truth.json'
    truth, stats = {}, {}
    for fn in sorted(os.listdir(src)):
        if not fn.endswith('_ALLDATA.BIN'):
            continue
        p = fn[:-len('_ALLDATA.BIN')]
        recs = scan(os.path.join(src, fn))
        d = {}
        bad = 0
        for _, nm, R, W, L, tag in recs:
            if R not in VALID_R or W not in VALID_W:
                bad += 1
            d.setdefault(nm, []).append([R, W, L, tag])
        truth[p] = d
        stats[p] = (len(recs), bad)
        print(f'{p:<7} {len(recs):>9,} 条  非法 {bad:>4,}', file=sys.stderr)
    tot = sum(v[0] for v in stats.values())
    tb = sum(v[1] for v in stats.values())
    print(f'合计 {tot:,} 条  非法 {tb:,} ({100*tb/max(tot,1):.4f}%)', file=sys.stderr)
    json.dump(truth, open(dst, 'w'), separators=(',', ':'))
    print(f'→ {dst}', file=sys.stderr)


if __name__ == '__main__':
    main()
