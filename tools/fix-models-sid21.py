#!/usr/bin/env python3
"""对齐 21 条 SID_MISMATCH 的 readSid / writeSid / sidPairOk / lid / byte.bit。

背景
----
门禁 SID_MISMATCH：我方 readSid 在 431 该 (plat,mod,var,chain) 下不存在。
实测两类：

A. _9x7_pcm2_amp（20 条 / 8 个 chain）
   431 变体 pcm3_amp_v70 的真值分布是 rs=0x1a/ws=0x00(14) + rs=0x1a/ws=0x2e(5)
   + rs=0x21/ws=0x00(8) —— 该变体**根本没有 rs=0x22**。
   我方写成 rs=0x22 ws=0x2e sidPairOk=True，431 实为 rs=0x21 ws=0x00。
   例：chain=0x6000001C  431 prefix=21 00 00 07 f0 00 00
       → rs=0x21 ws=0x00 DID=prefix[3]=0x07；我方 lid=0x7 **DID 已对**，
       仅 rs/ws/sidPairOk 错。

B. KLSM_unprogrammiertes_Steuergeraet（1 条）
   chain=0x4000561A  431 prefix=22 00 00 a2 f1 00 00
   → rs=0x22 ws=0x00 DID=(0xf1<<8)|0xa2=0xf1a2，bb 仅 b0.0。
   我方 rs=0x1a lid=0x9f b0.5 —— rs/DID/bb 三项全错。

DID 位数规则（真值表全量实测钉死）
----------------------------------
  0x1a / 0x21            → 8 位  = prefix[3]
  0x22 / 0x2e / 0x2f / 0x31 → 16 位 = (prefix[4]<<8) | prefix[3]

sidPairOk 规则（src/schema.js:87,96,279）
----------------------------------------
  WRITE_SIDS = [0x3B, 0x2E]；ws 不在其中 → 不可写 → sidPairOk 必须为 false
  （schema.js:279 `sidPairOk === false` 会阻断写入）。

安全设计（与 fix-models-did208-fix.py 同构）
-------------------------------------------
不重序列化，逐字节定点替换，强不变量：
  1. readSid/writeSid/sidPairOk/lid/byte/bit/id 出现次数 == items 条数
  2. 除目标字段外逐字节相等
  3. JSON 可解析、items 数不变、bb 合法
  4. 改后值与计划一致、文件内不产生重复 id、且 431 目标 bb 与 DID 唯一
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
WRITE_SIDS = {0x3B, 0x2E}
LID_RE = re.compile(r'"lid"\s*:\s*(\d+)')
BYTE_RE = re.compile(r'"byte"\s*:\s*(\d+)')
BIT_RE = re.compile(r'"bit"\s*:\s*(\d+)')
RS_RE = re.compile(r'"readSid"\s*:\s*(\d+)')
WS_RE = re.compile(r'"writeSid"\s*:\s*(\d+)')
SPO_RE = re.compile(r'"sidPairOk"\s*:\s*(true|false)')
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

    plan: Dict[Path, List[dict]] = {}
    stat: Counter = Counter()
    samples = []
    for fp in sorted(MODELS.glob('*/*.json')):
        obj = json.loads(fp.read_text(encoding='utf-8'))
        items = obj.get('items', [])
        for i, it in enumerate(items):
            key = (it['platform'], it['module'], it['variant'], it['chain'])
            recs = index.get(key)
            if recs is None:
                continue
            rs = it['readSid']
            if any(e[2][0] == rs for e in recs):
                continue  # 431 认这个 rs
            allrs = sorted({e[2][0] for e in recs})
            if len(allrs) != 1:
                stat['跳过:431该chain有多个rs(需裁决)'] += 1
                continue
            trs = allrs[0]
            ents = [e for e in recs if e[2][0] == trs]
            bbset = {(e[0], e[1]) for e in ents}
            dids = {did_from_prefix(e[2], trs) for e in ents}
            wss = {e[2][1] for e in ents}
            if len(dids) != 1 or len(wss) != 1 or len(bbset) != 1:
                stat['跳过:431目标DID/ws/bb不唯一(需裁决)'] += 1
                continue
            did = dids.pop()
            tws = wss.pop()
            tb, tbit = next(iter(bbset))
            if not (0 <= tb <= 255 and 0 <= tbit <= 7):
                raise SystemExit(f'FATAL: 非法目标 bb {tb}.{tbit}')
            tspo = tws in WRITE_SIDS
            # 改后撞车复核
            if any(o is not it and o['byte'] == tb and o['bit'] == tbit
                   and o['lid'] == did and o['readSid'] == trs for o in items):
                stat['跳过:改后撞车'] += 1
                continue
            plan.setdefault(fp, []).append({
                'i': i, 'rs': trs, 'ws': tws, 'spo': tspo, 'did': did,
                'tb': tb, 'tbit': tbit,
            })
            stat[f'改:{it["platform"]}'] += 1
            stat[f'{it["module"]}'] += 1
            if len(samples) < 10:
                samples.append((fp.name, it['module'], it['chain'],
                                f"我方 rs=0x{rs:02x} ws=0x{it['writeSid']:02x} "
                                f"spo={it['sidPairOk']} lid=0x{it['lid']:x} b{it['byte']}.{it['bit']}",
                                f"→ rs=0x{trs:02x} ws=0x{tws:02x} spo={tspo} "
                                f"lid=0x{did:x} b{tb}.{tbit}"))

    total = sum(len(v) for v in plan.values())
    print(f'\n待改文件 {len(plan)} · 待改条目 {total}')
    for k in sorted(stat):
        print(f'  {k}: {stat[k]}')
    print('\n样例:')
    for s in samples:
        print(f'    {s[0]} | {s[1]} | {s[2]}')
        print(f'       {s[3]}')
        print(f'       {s[4]}')
    if args.dry_run:
        print('\nFIX_MODELS_SID21_OK DRY_RUN')
        return 0
    if not plan:
        print('无需修改')
        print('FIX_MODELS_SID21_OK')
        return 0

    changed_files = changed_total = 0
    for fp, todo in plan.items():
        original = fp.read_text(encoding='utf-8')
        obj = json.loads(original)
        items = obj.get('items', [])
        n_items = len(items)
        spans = item_spans(original)
        if len(spans) != n_items:
            raise SystemExit(f'FATAL {fp.name}: 解析出 {len(spans)} 个元素 != items {n_items}')
        H = {
            'lid': field_hits(original, LID_RE),
            'byte': field_hits(original, BYTE_RE),
            'bit': field_hits(original, BIT_RE),
            'rs': field_hits(original, RS_RE),
            'ws': field_hits(original, WS_RE),
            'spo': field_hits(original, SPO_RE),
            'id': field_hits(original, ID_RE),
        }
        for nm, h in H.items():
            if len(h) != n_items:
                raise SystemExit(f'FATAL {fp.name}: "{nm}" 出现 {len(h)} 次 != items {n_items}')

        edits: List[Tuple[int, int, str]] = []
        expect: Dict[int, dict] = {}
        for t in todo:
            i = t['i']
            if not (0 <= i < n_items):
                raise SystemExit(f'FATAL {fp.name}: 索引越界 {i}')
            it = items[i]
            for nm, val in (('rs', str(t['rs'])), ('ws', str(t['ws'])),
                            ('spo', 'true' if t['spo'] else 'false'),
                            ('lid', str(t['did'])), ('byte', str(t['tb'])),
                            ('bit', str(t['tbit']))):
                a, b, _ = H[nm][i]
                edits.append((a, b, val))
            suffix = f":{it['byte']}.{it['bit']}"
            old_id = H['id'][i][2]
            if old_id.endswith(suffix):
                a, b, _ = H['id'][i]
                edits.append((a, b, old_id[:-len(suffix)] + f":{t['tb']}.{t['tbit']}"))
            expect[i] = t

        srt = sorted(edits)
        for (a1, b1, _), (a2, b2, _) in zip(srt, srt[1:]):
            if b1 > a2:
                raise SystemExit(f'FATAL {fp.name}: 替换区间重叠 [{a1},{b1}) vs [{a2},{b2})')

        # 正序重建文本并同步维护新区间 —— 替换值长度可能变化
        # （如 sidPairOk true→false，4→5 字符），不能用原区间去屏蔽新文本。
        buf: List[str] = []
        new_edits: List[Tuple[int, int, str]] = []
        pos = 0
        prev = 0
        for a, b, val in srt:
            buf.append(original[prev:a])
            pos += a - prev
            new_edits.append((pos, pos + len(val), val))
            buf.append(val)
            pos += len(val)
            prev = b
        buf.append(original[prev:])
        text = ''.join(buf)

        def mask(s: str, es: List[Tuple[int, int, str]]) -> str:
            out, p = [], 0
            for a, b, _ in sorted(es):
                out.append(s[p:a])
                p = b
            out.append(s[p:])
            return ''.join(out)

        if mask(original, edits) != mask(text, new_edits):
            raise SystemExit(f'FATAL {fp.name}: 目标字段之外文本被改动')

        after = json.loads(text)
        if len(after.get('items', [])) != n_items:
            raise SystemExit(f'FATAL {fp.name}: items 数变化')
        for i, t in expect.items():
            it = after['items'][i]
            if (it['readSid'] != t['rs'] or it['writeSid'] != t['ws']
                    or it['sidPairOk'] != t['spo'] or it['lid'] != t['did']
                    or it['byte'] != t['tb'] or it['bit'] != t['tbit']):
                raise SystemExit(f'FATAL {fp.name}: 第 {i} 条改后值不符')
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
    print('FIX_MODELS_SID21_OK')
    return 0


if __name__ == '__main__':
    sys.exit(main())
