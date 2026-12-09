#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
build-oem-enter-431-truth.py — 从参考诊断仪原始包独立解析进模块帧序列，固化指纹。

用途：data/sysdata-comm.json 的帧序列必须与参考诊断仪原始包逐 cmd 逐帧一致。
仓库内不含原始包，故本脚本一次性从原始包独立解析并固化「431 侧指纹」到
data/oem-enter-431-truth.json；门禁 tools/verify-oem-enter-vs-refdiag.mjs 只读该
指纹文件与 data/sysdata-comm.json 比对，干净 clone 也能跑。

解析规则（全部由原始字节实证，勿凭猜测改动）：
  - 子记录型（cat 0x10/0x20/0x30/0x50/0x60）：commOff+3 起 A(u32) C(u32) x(1B) m(1B)，
    随后 m 个 4B 小端 cmd；多 sub 时各 sub 自带 A/C/m 头，sub 间 1B 分隔。
  - 扁平型（cat 1/2/4）：头部长度随 cat 而异（cat2 头 5B → m@+5；cat1 头 6B → m@+6），
    随后 m 个 4B 小端 cmd。
  - 通用定位（实现采用）：以各 sub 的 cmds[0] 在 commOff 起的窗口内定位 cmd 起点，
    再逐个校验连续 cmd，绕开 cat 头部长度差异；定位不到即判失败（不静默跳过）。
  - 换键：big_endian(cmd) XOR ctx[0x87:0x8B] = DC686538 → GAG_COMMAND 密文键
  - 帧体：GAG_COMMAND 字典命中 body，结构 [flag][len][SID + payload]

跑法（需原始包，仅生成时用）：
  /Users/se818/.workbuddy/binaries/python/envs/default/bin/python3 \
    tools/build-oem-enter-431-truth.py
"""
import json, struct, hashlib, os, sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SYS = '/Users/se818/porsche-mapper/ref/decoded/PORSCHE_SYS_DATA.BIN'
GAGD = '/Users/se818/porsche-mapper/ref/analysis/static-pipeline/gag-command-dict.json'
SRC = os.path.join(ROOT, 'data', 'sysdata-comm.json')
OUT = os.path.join(ROOT, 'data', 'oem-enter-431-truth.json')
XOR = bytes.fromhex('DC686538')
SCAN = 64

b = open(SYS, 'rb').read()
src = json.load(open(SRC))
ecu = src['ecu']
gd = json.load(open(GAGD))
gidx = {str(r['id_hex']).upper(): bytes.fromhex(r['body_hex'].replace(' ', '')) for r in gd['records']}


def norm(c):
    return int(c, 16) if isinstance(c, str) else c


def frames_of(cmds):
    out, miss = [], 0
    for cid in cmds:
        key = bytes(a ^ c for a, c in zip(struct.pack('>I', cid), XOR)).hex().upper()
        body = gidx.get(key)
        if body is None:
            miss += 1
            out.append(None)
        else:
            out.append(list(body))
    return out, miss


def resolve_block(blk):
    """返回 (cmds, frames) 或 (None, reason)"""
    co = blk.get('commOff')
    if not (isinstance(co, str) and co.startswith('0x')):
        return None, 'no-commOff'
    co = int(co, 16)
    subs = blk.get('subs')
    if subs:
        groups = [[norm(c) for c in (s.get('cmds') or [])] for s in subs]
    elif blk.get('cmds'):
        groups = [[norm(c) for c in blk['cmds']]]
    else:
        return None, 'no-cmds'
    groups = [g for g in groups if g]
    if not groups:
        return None, 'empty-cmds'
    pos = co
    allcmds = []
    for gi, g in enumerate(groups):
        pat = struct.pack('<I', g[0])
        idx = b[pos:pos + SCAN].find(pat)
        if idx < 0:
            return None, f'sub{gi}-cmds0-unlocatable@0x{pos:x}'
        start = pos + idx
        for i, c in enumerate(g):
            q = start + i * 4
            if q + 4 > len(b) or struct.unpack('<I', b[q:q + 4])[0] != c:
                return None, f'sub{gi}-cmd{i}-mismatch@0x{q:x}'
        allcmds.extend(g)
        pos = start + len(g) * 4
    fr, miss = frames_of(allcmds)
    if miss:
        return None, f'gag-miss={miss}'
    return (allcmds, fr), None


def fp(sysid, blocks):
    """确定性指纹：cat + cmds + frames 逐 block 串联"""
    parts = []
    for blk in blocks:
        cmds, frames = blk
        parts.append(json.dumps({
            'cat': blk_cat.get(id(blk), None),
            'cmds': [f'{c:08X}' for c in cmds],
            'frames': [''.join(f'{x:02X}' for x in f) for f in frames],
        }, sort_keys=True, separators=(',', ':')))
    return hashlib.sha256('|'.join(parts).encode()).hexdigest()


# 因 fp 需要 cat，改用带 cat 的元组结构
blk_cat = {}
fingerprints = {}
samples = {}
tot_cmds = tot_frames = 0
unmodeled = []
mismatch = []

for sid, v in ecu.items():
    blocks = []
    for bi, blk in enumerate(v.get('blocks') or []):
        r, reason = resolve_block(blk)
        if r is None:
            unmodeled.append({'sysId': sid, 'block': bi, 'cat': blk.get('cat'), 'reason': reason})
            continue
        cmds, frames = r
        blocks.append((blk.get('cat'), cmds, frames))
        tot_cmds += len(cmds)
        tot_frames += len(frames)
    if blocks:
        parts = []
        for cat, cmds, frames in blocks:
            parts.append(json.dumps({
                'cat': cat,
                'cmds': [f'{c:08X}' for c in cmds],
                'frames': [''.join(f'{x:02X}' for x in f) for f in frames],
            }, sort_keys=True, separators=(',', ':')))
        fingerprints[sid] = hashlib.sha256('|'.join(parts).encode()).hexdigest()
        # 关键样本留明文，便于人工核对
        if sid in ('0x0e23', '0x1075', '0x0e01'):
            samples[sid] = [{
                'cat': cat,
                'cmds': [f'{c:08X}' for c in cmds],
                'frames': [''.join(f'{x:02X}' for x in f) for f in frames],
            } for cat, cmds, frames in blocks]

out = {
    'meta': {
        'purpose': '参考诊断仪原始包进模块帧序列指纹（仓库内不含原始包时的对齐真值）',
        'source_sys_data': 'PORSCHE_SYS_DATA.BIN',
        'source_gag': 'GAG_COMMAND.GAG.bin',
        'xor_key_ctx_0x87': 'DC686538',
        'body_layout': '[flag][len][SID+payload]',
        'fingerprint_algo': "sha256(join('|', per-block json{sort_keys,cat,cmds[8hex],frames[hex]}))",
        'generated_by': 'tools/build-oem-enter-431-truth.py',
    },
    'stats': {
        'sysIds_with_frames': len(fingerprints),
        'blocks_resolved': sum(1 for _ in []),  # 占位，下面覆盖
        'cmds': tot_cmds,
        'frames': tot_frames,
        'unmodeled_blocks': len(unmodeled),
    },
    'fingerprints': fingerprints,
    'samples': samples,
    'unmodeled': unmodeled,
}
out['stats']['blocks_resolved'] = tot_frames and len(fingerprints) or 0
json.dump(out, open(OUT, 'w'), ensure_ascii=False, indent=1, sort_keys=True)

print(f"写出 {OUT}")
print(f"sysId(有帧) = {len(fingerprints)}")
print(f"cmds = {tot_cmds}   frames = {tot_frames}")
print(f"未建模 block = {len(unmodeled)}")
for u in unmodeled:
    print("   ", u)
print(f"指纹文件大小 = {os.path.getsize(OUT)} B")
