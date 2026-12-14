#!/usr/bin/env python3
"""生成 tools/coding-did-truth-extra.json —— 431 ALLDATA 里存在、但
tools/coding-did-truth.json（CODING-MAP-ALL 源）缺失的同 key 第二条 DID。

背景
----
431 对同一 (module, variant, chain, byte, bit) **可以有多条记录**，各带不同 DID。
例：BV_EnginContrModul1UDS / BV_EnginContrModul1UDS_BaseSys / 0xF000006A$0xF0010824 / b0.0
    22 2e 00 27 09 00 00 → DID 2343
    22 2e 00 b9 02 00 00 → DID  697
我方 data/models 对应有两条 item（id 带 #1 后缀），两条都对。
但 coding-did-truth.json 每 key 只收了 1 条，门禁 verify-coding-did-integrity
的单值/单集合真值因此必然把另一条误判成 DID_HIGHBYTE。

本脚本只产出**差集**，体积 KB 级，避免门禁再加载 58MB 的 allmodel-full-truth.json。

用法:
    python3 tools/build-coding-did-truth-extra.py \
        tools/coding-did-truth.json tools/allmodel-full-truth.json \
        tools/coding-did-truth-extra.json
"""
import json
import sys
import collections

SEP = '\u0000'


def main() -> int:
    base_path, full_path, out_path = sys.argv[1:4]

    rows = json.load(open(base_path))
    base = collections.defaultdict(set)
    for r in rows:
        if r.get('readSid') != 0x22:
            continue
        pre = bytes(int(x, 16) for x in str(r['prefix']).split())
        if len(pre) < 7:
            continue
        did = int.from_bytes(pre[3:7], 'little') & 0xffff
        base[(r['module'], r['variant'], r['chain'], r['byte'], r['bit'])].add(did)

    full = json.load(open(full_path))
    extra = collections.defaultdict(set)
    for _plat, mods in full.items():
        for m, vars_ in mods.items():
            for v, chains in vars_.items():
                for ch, ents in chains.items():
                    for e in ents:
                        # e = [byte, bit, prefixHex, readSid, writeSid, lid]
                        if e[3] != 0x22:
                            continue
                        k = (m, v, ch, e[0], e[1])
                        if k in base and e[5] not in base[k]:
                            extra[k].add(e[5])

    out = {SEP.join(str(x) for x in k): sorted(v) for k, v in sorted(extra.items())}
    json.dump(out, open(out_path, 'w'), ensure_ascii=False, separators=(',', ':'))
    print(f'base 键 {len(base):,}  补充键 {len(out):,}  补充 DID {sum(len(v) for v in out.values()):,}')
    print(f'→ {out_path}')
    return 0


if __name__ == '__main__':
    sys.exit(main())
