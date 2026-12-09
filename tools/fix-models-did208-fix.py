#!/usr/bin/env python3
"""改 208 条 DID_MISMATCH 中的「无正确条目」类（实测 46 条）的 DID + byte.bit。

背景
----
门禁 DID_MISMATCH 的 208 条中，162 条已有同 name 正确副本（由
fix-models-did208-del.py 删除）。剩余 46 条是该 (plat,mod,var,chain,readSid)
下**唯一**条目：431 该 chain 该 readSid 的 DID 与 byte.bit 都是唯一的，
我方两项都错，需同时修正。

典型样例（9X6 kombi）：
    chain=0x70000007  我方 b0.5 lid=0x86   431 DID=0x9a bb=[(0,0)]
    chain=0x7000002A  我方 b0.1 lid=0x86   431 DID=0x9b bb=[(0,0)]

改前已逐条核验：431 目标 DID 唯一、目标 byte.bit 唯一、改后在该文件内
与任何现有条目都不撞车（bb 与 lid 两轴同时判重，撞车 0 条）。

安全设计（与 fix-models-bytebit.py 同构）
----------------------------------------
不重序列化。逐字节定点替换 lid / byte / bit（以及 id 末尾严格等于
`:byte.bit` 时的同步），强制四条强不变量：
  1. lid/byte/bit/id 四个字段的出现次数 == items 条数
  2. 除目标字段外逐字节相等（屏蔽目标区间后全文比对）
  3. JSON 可解析、items 数不变、byte<=255、bit<=7
  4. 改后值与计划完全一致、且文件内不产生重复 id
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
LID_RE = re.compile(r'"lid"\s*:\s*(\d+)')
BYTE_RE = re.compile(r'"byte"\s*:\s*(\d+)')
BIT_RE = re.compile(r'"bit"\s*:\s*(\d+)')
ID_RE = re.compile(r'"id"\s*:\s*"([^"]*)"')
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


def field_hits(text: str, rx: re.Pattern) -> List[Tuple[int, int, str]]:
    return [(m.start(1), m.end(1), m.group(1)) for m in rx.finditer(text)]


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

    plan: Dict[Path, List[Tuple[int, int, int]]] = {}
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
        if len(dids) != 1 or len(bbset) != 1:
            continue
        did = dids.pop()
        tb, tbit = next(iter(bbset))
        bad = [x for x in lst if (x[2]['byte'], x[2]['bit']) not in bbset and x[2]['lid'] != did]
        if not bad:
            continue
        good = [x for x in lst if (x[2]['byte'], x[2]['bit']) in bbset and x[2]['lid'] == did]
        if good:
            continue  # 有正确条目 → 属 del 脚本职责
        if tb > 255 or tbit > 7:
            raise SystemExit(f'FATAL: 非法目标 bb {tb}.{tbit}')
        for fp, i, it in bad:
            # 改后撞车复核（同文件内 bb+lid 两轴判重）
            others = [o for o in lst if o[2] is not it]
            if any(o[2]['byte'] == tb and o[2]['bit'] == tbit and o[2]['lid'] == did for o in others):
                stat['跳过:改后撞车'] += 1
                continue
            plan.setdefault(fp, []).append((i, did, tb, tbit))
            stat[f'改:{plat}'] += 1
            stat[f'rs:0x{rs:02x}'] += 1
            if len(samples) < 8:
                samples.append((fp.name, var, chain,
                                f"我方 b{it['byte']}.{it['bit']} lid=0x{it['lid']:x}",
                                f"→ b{tb}.{tbit} lid=0x{did:x}",
                                str(it.get('name', ''))[:16]))

    total = sum(len(v) for v in plan.values())
    print(f'\n待改文件 {len(plan)} · 待改条目 {total}')
    for k in sorted(stat):
        print(f'  {k}: {stat[k]}')
    print('\n样例:')
    for s in samples:
        print('   ', s)
    if args.dry_run:
        print('\nFIX_MODELS_DID208_FIX_OK DRY_RUN')
        return 0
    if not plan:
        print('无需修改')
        print('FIX_MODELS_DID208_FIX_OK')
        return 0

    changed_files = changed_total = 0
    for fp, todo in plan.items():
        original = fp.read_text(encoding='utf-8')
        obj = json.loads(original)
        n_items = len(obj.get('items', []))
        spans = item_spans(original)
        if len(spans) != n_items:
            raise SystemExit(f'FATAL {fp.name}: 解析出 {len(spans)} 个元素 != items {n_items}')
        lid_h = field_hits(original, LID_RE)
        byte_h = field_hits(original, BYTE_RE)
        bit_h = field_hits(original, BIT_RE)
        id_h = field_hits(original, ID_RE)
        for nm, h in (('lid', lid_h), ('byte', byte_h), ('bit', bit_h), ('id', id_h)):
            if len(h) != n_items:
                raise SystemExit(f'FATAL {fp.name}: "{nm}" 出现 {len(h)} 次 != items {n_items}')

        edits: List[Tuple[int, int, str]] = []
        expect: Dict[int, Tuple[int, int, int]] = {}
        for i, did, tb, tbit in todo:
            if not (0 <= i < n_items):
                raise SystemExit(f'FATAL {fp.name}: 索引越界 {i}')
            it = obj['items'][i]
            if not (0 <= tb <= 255 and 0 <= tbit <= 7):
                raise SystemExit(f'FATAL {fp.name}: 非法 bb {tb}.{tbit}')
            a, b, _ = lid_h[i]
            edits.append((a, b, str(did)))
            a, b, _ = byte_h[i]
            edits.append((a, b, str(tb)))
            a, b, _ = bit_h[i]
            edits.append((a, b, str(tbit)))
            old_id = id_h[i][2]
            suffix = f":{it['byte']}.{it['bit']}"
            if old_id.endswith(suffix):
                a, b, _ = id_h[i]
                edits.append((a, b, old_id[:-len(suffix)] + f":{tb}.{tbit}"))
            expect[i] = (did, tb, tbit)

        # 不重叠校验
        spans_sorted = sorted(edits)
        for (a1, b1, _), (a2, b2, _) in zip(spans_sorted, spans_sorted[1:]):
            if b1 > a2:
                raise SystemExit(f'FATAL {fp.name}: 替换区间重叠 [{a1},{b1}) vs [{a2},{b2})')

        text = original
        # 正序重建并同步维护新区间 —— 替换值长度可能变化（lid 1 位→3 位等），
        # 不能用原区间去屏蔽新文本，否则「目标字段之外逐字节相等」会被误判。
        buf: List[str] = []
        new_edits: List[Tuple[int, int, str]] = []
        pos = 0
        prev = 0
        for a, b, val in sorted(edits):
            buf.append(original[prev:a])
            pos += a - prev
            new_edits.append((pos, pos + len(val), val))
            buf.append(val)
            pos += len(val)
            prev = b
        buf.append(original[prev:])
        text = ''.join(buf)

        # 强不变量 2：除目标字段外逐字节相等
        def mask(s: str, es: List[Tuple[int, int, str]]) -> str:
            out, p = [], 0
            for a, b, _ in sorted(es):
                out.append(s[p:a])
                p = b
            out.append(s[p:])
            return ''.join(out)

        if mask(original, edits) != mask(text, new_edits):
            raise SystemExit(f'FATAL {fp.name}: 目标字段之外文本被改动')

        # 强不变量 3 / 4
        after = json.loads(text)
        if len(after.get('items', [])) != n_items:
            raise SystemExit(f'FATAL {fp.name}: items 数变化')
        for i, (did, tb, tbit) in expect.items():
            it = after['items'][i]
            if it['lid'] != did or it['byte'] != tb or it['bit'] != tbit:
                raise SystemExit(f'FATAL {fp.name}: 第 {i} 条改后值不符 '
                                 f'{it["lid"]}/{it["byte"]}.{it["bit"]} != {did}/{tb}.{tbit}')
            if not (0 <= it['byte'] <= 255 and 0 <= it['bit'] <= 7):
                raise SystemExit(f'FATAL {fp.name}: 第 {i} 条 bb 越界')
        ids = [it['id'] for it in after['items']]
        if len(ids) != len(set(ids)):
            dup = [k for k, v in Counter(ids).items() if v > 1]
            raise SystemExit(f'FATAL {fp.name}: 改后产生重复 id {dup[:3]}')

        fp.write_text(text, encoding='utf-8')
        changed_files += 1
        changed_total += len(todo)

    print(f'\n已写盘 {changed_files} 个文件 · 修改 {changed_total} 条')
    print('FIX_MODELS_DID208_FIX_OK')
    return 0


if __name__ == '__main__':
    sys.exit(main())
