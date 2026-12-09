#!/usr/bin/env python3
"""删 208 条 DID_MISMATCH 中的「有同 name 正确条目」类（实测 162 条）。

背景
----
门禁 DID_MISMATCH=208 条是 bb 未命中 431 真值**且** lid != 431 DID 的条目。
按同 (plat,mod,var,chain,readSid) 下是否已有 bb 正确且 DID 对的条目分两类：

  本脚本：已有**同 name** 的正确条目 → 同一数据项的错误副本，删除。
  另一类： 无正确条目 → 唯一条目，需改 DID+bb（由 fix-models-did208-fix.py 处理）。

典型样例（9X6 ABS）：
    chain=0x70000001  我方 b0.2 lid=0x92（错）   431 DID=0x91 bb=[(0,0)]
    chain=0x70000001  我方 b0.0 lid=0x91（对）   ← 同 name 正确副本已在

src/app.js:2511 直接 items.map((p,rowIdx) 按索引渲染、2548 按索引取值，
items 不按 id 去重 —— 保留错误副本会让 UI 出现两行且其中一行读错位置，
故正确处置是删除。

安全设计（与 fix-models-bytebit-dup.py 同构）
--------------------------------------------
不重序列化。用 json.JSONDecoder.raw_decode 逐个定位 items 元素区间，
合并相邻索引为连续区间后倒序删除，强制四条强不变量：
  1. 逐个解析出的元素数 == items 条数
  2. 删除后 JSON 可解析且 items 数 == 原数 - 删除数
  3. 保留条目逐字段与原条目完全一致（按顺序对应）
  4. 待删 id 不残留
"""
import argparse
import json
import re
import sys
from collections import Counter
from pathlib import Path
from typing import Dict, List, Tuple

ROOT = Path(__file__).resolve().parent.parent
MODELS = ROOT / 'data' / 'models'
TRUTH = ROOT / 'tools' / 'allmodel-did-truth.json'

KWP_SIDS = {0x21, 0x1A}
ITEMS_RE = re.compile(r'"items"\s*:\s*\[')


def did_from_prefix(pre: bytes, read_sid: int) -> int:
    if read_sid not in KWP_SIDS and len(pre) >= 7:
        return (pre[4] << 8) | pre[3]
    return pre[3] if len(pre) > 3 else 0


def load_truth() -> Dict[Tuple[str, str, str, str], list]:
    raw = json.loads(TRUTH.read_text(encoding='utf-8'))
    index: Dict[Tuple[str, str, str, str], list] = {}
    for plat, mods in raw.items():
        for mod, variants in mods.items():
            for var, chains in variants.items():
                for chain, recs in chains.items():
                    index[(plat, mod, var, chain)] = [
                        (r[0], r[1], bytes.fromhex(r[2])) for r in recs
                    ]
    return index


def item_spans(text: str) -> List[Tuple[int, int]]:
    m = ITEMS_RE.search(text)
    if not m:
        raise SystemExit('FATAL: 找不到 "items": [')
    dec = json.JSONDecoder()
    i = m.end()
    n = len(text)
    spans: List[Tuple[int, int]] = []
    while True:
        while i < n and text[i] in ' \t\r\n,':
            i += 1
        if i >= n or text[i] == ']':
            break
        _, end = dec.raw_decode(text, i)
        spans.append((i, end))
        i = end
    return spans


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('--dry-run', action='store_true', help='只统计并校验，不写盘')
    args = ap.parse_args()

    if not TRUTH.is_file():
        raise SystemExit(f'FATAL: 真值表不存在: {TRUTH}')
    index = load_truth()
    print(f'TRUTH chain键={len(index)}  DRY_RUN={args.dry_run}')

    mine: Dict[Tuple[str, str, str, str, int], list] = {}
    for fp in sorted(MODELS.glob('*/*.json')):
        obj = json.loads(fp.read_text(encoding='utf-8'))
        for i, it in enumerate(obj.get('items', [])):
            key = (it['platform'], it['module'], it['variant'], it['chain'], it['readSid'])
            mine.setdefault(key, []).append((fp, i, it))

    dels: Dict[Path, List[int]] = {}
    stat: Counter = Counter()
    samples = []
    for key, lst in mine.items():
        plat, mod, var, chain, rs = key
        recs = index.get((plat, mod, var, chain))
        if recs is None:
            continue
        ents = [e for e in recs if e[2][0] == rs]
        if not ents:
            continue
        bbset = {(e[0], e[1]) for e in ents}
        dids = {did_from_prefix(e[2], rs) for e in ents}
        if len(dids) != 1:
            continue
        did = dids.pop()
        # 门禁 DID_MISMATCH：bb 未命中 且 lid != did
        bad = [x for x in lst if (x[2]['byte'], x[2]['bit']) not in bbset and x[2]['lid'] != did]
        if not bad:
            continue
        good = [x for x in lst if (x[2]['byte'], x[2]['bit']) in bbset and x[2]['lid'] == did]
        if not good:
            stat['跳过:无正确条目(交 fix 脚本)'] += len(bad)
            continue
        for fp, i, it in bad:
            twin = [g for g in good
                    if g[2].get('name') == it.get('name') and g[2]['lid'] == did]
            if not twin:
                stat['跳过:正确条目不同name(需裁决)'] += 1
                continue
            dels.setdefault(fp, []).append(i)
            stat[f'删除:{plat}'] += 1
            stat[f'rs:0x{rs:02x}'] += 1
            if len(samples) < 8:
                samples.append((fp.name, var, chain,
                                f"我方b{it['byte']}.{it['bit']} lid=0x{it['lid']:x}",
                                f"正确副本b{twin[0][2]['byte']}.{twin[0][2]['bit']} lid=0x{did:x}",
                                str(it.get('name', ''))[:16]))

    total = sum(len(v) for v in dels.values())
    print(f'\n待删文件 {len(dels)} · 待删条目 {total}')
    for k in sorted(stat):
        print(f'  {k}: {stat[k]}')
    print('\n样例:')
    for s in samples:
        print('   ', s)
    if args.dry_run:
        print('\nFIX_MODELS_DID208_DEL_OK DRY_RUN')
        return 0
    if not dels:
        print('无需删除')
        print('FIX_MODELS_DID208_DEL_OK')
        return 0

    changed_files = changed_total = 0
    for fp, idxs in dels.items():
        original = fp.read_text(encoding='utf-8')
        obj = json.loads(original)
        n_items = len(obj.get('items', []))
        spans = item_spans(original)
        if len(spans) != n_items:
            raise SystemExit(f'FATAL {fp.name}: 解析出 {len(spans)} 个元素 != items {n_items}')
        delset = set(idxs)
        for i in delset:
            if not (0 <= i < n_items):
                raise SystemExit(f'FATAL {fp.name}: 删除索引越界 {i}')
        keep_idx = [i for i in range(n_items) if i not in delset]

        text = original
        groups: List[List[int]] = []
        for i in sorted(delset):
            if groups and i == groups[-1][-1] + 1:
                groups[-1].append(i)
            else:
                groups.append([i])
        cuts: List[Tuple[int, int]] = []
        for g in groups:
            first, last = g[0], g[-1]
            if last < n_items - 1:
                cuts.append((spans[first][0], spans[last + 1][0]))
            elif first > 0:
                cuts.append((spans[first - 1][1], spans[last][1]))
            else:
                cuts.append((spans[first][0], spans[last][1]))
        for a, b in sorted(cuts, reverse=True):
            text = text[:a] + text[b:]

        after = json.loads(text)
        if len(after.get('items', [])) != n_items - len(delset):
            raise SystemExit(f'FATAL {fp.name}: items 数 {len(after.get("items", []))}'
                             f' != 期望 {n_items - len(delset)}')
        for j, i in enumerate(keep_idx):
            if after['items'][j] != obj['items'][i]:
                raise SystemExit(f'FATAL {fp.name}: 保留条目第 {j} 位（原 {i}）字段不一致')
        del_ids = {obj['items'][i]['id'] for i in delset}
        after_ids = {it['id'] for it in after['items']}
        if del_ids & after_ids:
            raise SystemExit(f'FATAL {fp.name}: 待删 id 仍残留 {sorted(del_ids & after_ids)[:3]}')
        fp.write_text(text, encoding='utf-8')
        changed_files += 1
        changed_total += len(delset)

    print(f'\n已写盘 {changed_files} 个文件 · 删除 {changed_total} 条')
    print('FIX_MODELS_DID208_DEL_OK')
    return 0


if __name__ == '__main__':
    sys.exit(main())
