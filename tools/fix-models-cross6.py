#!/usr/bin/env python3
"""删 CROSS_VARIANT_DID_MISMATCH 的 6 条错误副本（lid 错，同变体已有正确副本）。

背景
----
门禁 CROSS_VARIANT 层判据：431 该变体无此 chain 时，取**同模块跨变体唯一**
DID 作期望值，我方 lid 不符即判红。实测 6 条全在 9X6/9x6_Kombi：

  431 9X6/9x6_Kombi 共 15 变体：
    含 0x70000005 的 9 个（9x6_kombi_03* 系列 + 9x6_kombi_05_GT3），
      记录统一 [[0,0,'1a000095000000']] → rs=0x1a DID=0x95 bb=b0.0
    不含 0x70000005 的 6 个（含 9x6_Kombi_02 / 9x6_kombi_01）

  我方 9x6_Kombi_02 / 9x6_kombi_01 下各 2 条：
    一条 lid=0x95（正确 DID）  ← 保留
    一条 lid=0x94（错误 DID）  ← 本脚本删除

两条 chain / byte.bit / name 完全相同，仅 lid 不同 —— 同一数据项的错误副本。
src/app.js:2511 按 rowIdx 渲染、2548 按索引取值，items 不按 id 去重，
保留错误副本会让 UI 出现两行且一行读错 DID，故删除。

注意：本脚本只删「同变体下已有 lid 正确的同 chain 同 bb 条目」的错误副本，
不处理「431 该变体整体无此 chain」的归属问题 —— 后者属阶段 2（需模块归属
权威源，212,993 条查不到真值的条目中阶段 0 判定真·模块级错挂 128,191，
不能一律删除）。

安全设计（与 fix-models-did208-del.py 同构）
-------------------------------------------
不重序列化。raw_decode 逐个定位 items 元素区间，合并相邻索引为连续区间
后倒序删除，四条强不变量：元素数==items 数、JSON 可解析且 items 数正确、
保留条目逐字段一致、待删 id 不残留。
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

    # 同模块跨变体唯一 DID：key=(plat,mod,chain,rs) → {did: 变体数}
    by_mod: Dict[Tuple[str, str, str, int], Counter] = {}
    for (plat, mod, var, chain), recs in index.items():
        for r in recs:
            pre = r[2]
            rs = pre[0]
            by_mod.setdefault((plat, mod, chain, rs), Counter())[
                did_from_prefix(pre, rs)] += 1

    dels: Dict[Path, List[int]] = {}
    stat: Counter = Counter()
    samples = []
    for fp in sorted(MODELS.glob('*/*.json')):
        obj = json.loads(fp.read_text(encoding='utf-8'))
        items = obj.get('items', [])
        groups: Dict[Tuple[str, str, str, int, int, int], List[int]] = {}
        for i, it in enumerate(items):
            gk = (it['platform'], it['module'], it['variant'], it['chain'],
                  it['byte'], it['bit'])
            groups.setdefault(gk, []).append(i)
        for (plat, mod, var, chain, b, bit), idxs in groups.items():
            if len(idxs) < 2:
                continue
            # 431 该变体无此 chain 才走跨变体判据
            if (plat, mod, var, chain) in index:
                continue
            if len({items[i]['readSid'] for i in idxs}) != 1:
                continue
            rs = items[idxs[0]]['readSid']
            cnt = by_mod.get((plat, mod, chain, rs))
            if not cnt or len(cnt) != 1:
                continue
            did = next(iter(cnt))
            good = [i for i in idxs if items[i]['lid'] == did]
            bad = [i for i in idxs if items[i]['lid'] != did]
            if not good or not bad:
                continue
            for i in bad:
                dels.setdefault(fp, []).append(i)
                stat[f'删除:{plat}'] += 1
                stat[f'{mod}'] += 1
                if len(samples) < 8:
                    g = items[good[0]]
                    samples.append((fp.name, var, chain,
                                    f"删 b{b}.{bit} lid=0x{items[i]['lid']:x} "
                                    f"name={items[i].get('name')}",
                                    f"留 b{g['byte']}.{g['bit']} lid=0x{g['lid']:x} "
                                    f"name={g.get('name')}"))

    total = sum(len(v) for v in dels.values())
    print(f'\n待删文件 {len(dels)} · 待删条目 {total}')
    for k in sorted(stat):
        print(f'  {k}: {stat[k]}')
    print('\n样例:')
    for s in samples:
        print(f'    {s[0]} | {s[1]} | {s[2]}')
        print(f'       {s[3]}')
        print(f'       {s[4]}')
    if args.dry_run:
        print('\nFIX_MODELS_CROSS6_OK DRY_RUN')
        return 0
    if not dels:
        print('无需删除')
        print('FIX_MODELS_CROSS6_OK')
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

        groups2: List[List[int]] = []
        for i in sorted(delset):
            if groups2 and i == groups2[-1][-1] + 1:
                groups2[-1].append(i)
            else:
                groups2.append([i])
        cuts: List[Tuple[int, int]] = []
        for g in groups2:
            first, last = g[0], g[-1]
            if last < n_items - 1:
                cuts.append((spans[first][0], spans[last + 1][0]))
            elif first > 0:
                cuts.append((spans[first - 1][1], spans[last][1]))
            else:
                cuts.append((spans[first][0], spans[last][1]))
        text = original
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
    print('FIX_MODELS_CROSS6_OK')
    return 0


if __name__ == '__main__':
    sys.exit(main())
