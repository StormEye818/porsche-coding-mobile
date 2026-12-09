#!/usr/bin/env python3
"""阶段 2-A：补齐 431 有而我方缺失的 coding 条目（零风险范围）。

范围界定
--------
A. 共同变体的 chain 缺口 —— 该 (plat,mod,var) 我方已存在（slug 归属确定），
   补 431 有而我方无的 chain / 同 chain 缺失的 byte.bit。
B. 单一 slug 平台的缺失变体 —— 该平台全部现有变体都在同一个 slug
   （992/CAJUN/E1/E2/E3/G1/G2/G3/J1），slug 归属无歧义。

**不处理**多 slug 平台的缺失变体（918S/9X1/9X6/9X7/CS1）：431 的 ALLDATA
按平台组织、不含车型层级，"某变体适用哪些车型"在 431 中不存在；我方现有
的变体→slug 映射是工程推导（非 431 权威）。把变体放进可能不适用的车型会
让用户在该车型下选到不存在的变体并读错数据，比不补齐更糟。

字段来源
--------
431 权威（真值表 allmodel-did-truth.json）：
  chain / byte / bit / lid(DID) / readSid / writeSid / sidPairOk
  DID 位数：0x1a·0x21 → 8 位 prefix[3]；0x22·0x2e·0x2f·0x31 → 16 位
  sidPairOk：writeSid ∈ WRITE_SIDS([0x3B,0x2E])（src/schema.js:87,96,279）

语义借用（我方现有条目，按优先级）：
  1. 同 (plat,module,chain,byte,bit)
  2. 同 (plat,module,chain)
  3. 同 (plat,chain)
  借用 name/path/bitsize/min/max/maxText/level/kind/enum/risk。
  **完全借不到时不伪造中文名**：name 用 chain 字符串本身（431 的真实标识），
  path=[name]，bitsize=1/min=0/max=1/kind="number"。

id 规则
-------
  {model}:{variant}:{chain}:{byte}.{bit}
真值表中同 chain 下 bb 重复（4,229 chain / 4,397 条）时追加序号消歧，
保证文件内 id 唯一。

写入方式
--------
不重序列化既有文件。既有文件用 raw_decode 定位 items 数组，在末尾 `]`
之前插入新条目（按该文件 pretty/compact 风格生成）；新变体直接写新文件。
"""
import argparse
import json
import re
import sys
from collections import Counter, defaultdict
from pathlib import Path
from typing import Dict, List, Optional, Tuple

ROOT = Path(__file__).resolve().parent.parent
MODELS = ROOT / 'data' / 'models'
TRUTH = ROOT / 'tools' / 'allmodel-did-truth.json'
CATALOG = ROOT / 'data' / 'models-catalog.json'

KWP_SIDS = {0x21, 0x1A}
WRITE_SIDS = {0x3B, 0x2E}
ITEMS_RE = re.compile(r'"items"\s*:\s*\[')
SEM_FIELDS = ('name', 'path', 'bitsize', 'min', 'max', 'maxText',
              'level', 'kind', 'enum', 'risk')
BASE_FIELDS = ('id', 'model', 'platform', 'module', 'variant', 'chain',
               'path', 'name', 'byte', 'bit', 'bitsize', 'min', 'max',
               'maxText', 'lid', 'readSid', 'writeSid', 'sidPairOk',
               'level', 'kind')


def did_from_prefix(pre: bytes, rs: int) -> int:
    if rs not in KWP_SIDS and len(pre) >= 7:
        return (pre[4] << 8) | pre[3]
    return pre[3] if len(pre) > 3 else 0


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
    ap.add_argument('--dry-run', action='store_true')
    ap.add_argument('--platform', action='append', default=[],
                    help='只处理指定平台（可重复），默认全部单一 slug 平台')
    ap.add_argument('--limit-variants', type=int, default=0,
                    help='只处理前 N 个缺失变体（试点用）')
    args = ap.parse_args()

    truth = json.loads(TRUTH.read_text(encoding='utf-8'))
    cat = json.loads(CATALOG.read_text(encoding='utf-8'))
    slug2model = {v['slug']: k for k, v in cat['models'].items()}

    # ---- 扫我方现状 ----
    mine: Dict[Tuple[str, str, str], Dict[str, Dict[Tuple[int, int, int], int]]] = {}
    var_files: Dict[Tuple[str, str, str], set] = defaultdict(set)
    sem1: Dict[Tuple[str, str, str, int, int], dict] = {}
    sem2: Dict[Tuple[str, str, str], dict] = {}
    sem3: Dict[Tuple[str, str], dict] = {}
    plat_slugs: Dict[str, set] = defaultdict(set)
    for fp in sorted(MODELS.glob('*/*.json')):
        obj = json.loads(fp.read_text(encoding='utf-8'))
        slug = fp.parent.name
        for it in obj.get('items', []):
            k = (it['platform'], it['module'], it['variant'])
            mine.setdefault(k, {}).setdefault(it['chain'], {})[
                (it['byte'], it['bit'], it['readSid'])] = 1
            var_files[k].add(slug)
            plat_slugs[it['platform']].add(slug)
            s1 = (it['platform'], it['module'], it['chain'], it['byte'], it['bit'])
            sem1.setdefault(s1, it)
            sem2.setdefault((it['platform'], it['module'], it['chain']), it)
            sem3.setdefault((it['platform'], it['chain']), it)

    # ---- 单一 slug 平台判定 ----
    single = {p for p, s in plat_slugs.items() if len(s) == 1}
    targets = set(args.platform) if args.platform else single
    bad = targets - set(plat_slugs)
    if bad:
        raise SystemExit(f'FATAL: 未知平台 {sorted(bad)}')
    multi = targets - single
    if multi:
        raise SystemExit(f'FATAL: 以下平台非单一 slug，需人工裁决: {sorted(multi)}')

    # ---- 生成计划 ----
    new_files: Dict[Tuple[str, str], List[dict]] = {}
    appends: Dict[Path, List[dict]] = {}
    stat: Counter = Counter()
    sem_src: Counter = Counter()
    samples = []
    seen_ids: Dict[Tuple[str, str], set] = defaultdict(set)
    for k, chains in mine.items():
        for ch, bbs in chains.items():
            for (b, bt, rs) in bbs:
                seen_ids[(var_files[k] and k[0], ch)].add((b, bt, rs))

    nvar = 0
    for plat in sorted(targets):
        slug = next(iter(plat_slugs[plat]))
        model = slug2model[slug]
        for mod, variants in sorted(truth.get(plat, {}).items()):
            for var, chains in sorted(variants.items()):
                k = (plat, mod, var)
                is_missing_var = k not in mine
                if is_missing_var:
                    if args.limit_variants and nvar >= args.limit_variants:
                        continue
                    nvar += 1
                have = mine.get(k, {})
                todo = []
                for ch, recs in chains.items():
                    have_bb = have.get(ch, {})
                    for (b, bt, prefix_hex) in recs:
                        pre = bytes.fromhex(prefix_hex)
                        rs, ws = pre[0], pre[1]
                        if (b, bt, rs) in have_bb:
                            continue
                        todo.append((ch, b, bt, pre, rs, ws))
                if not todo:
                    continue
                ids = set()
                # 既有 id（用于消歧）
                for ch, bbs in have.items():
                    for (b, bt, rs) in bbs:
                        ids.add(f'{model}:{var}:{ch}:{b}.{bt}')
                items = []
                for (ch, b, bt, pre, rs, ws) in todo:
                    did = did_from_prefix(pre, rs)
                    base = f'{model}:{var}:{ch}:{b}.{bt}'
                    iid = base
                    seq = 1
                    while iid in ids:
                        iid = f'{base}#{seq}'
                        seq += 1
                    ids.add(iid)
                    src = (sem1.get((plat, mod, ch, b, bt))
                           or sem2.get((plat, mod, ch))
                           or sem3.get((plat, ch)))
                    if src is not None:
                        sem_src['exact' if (plat, mod, ch, b, bt) in sem1
                                else ('mod' if (plat, mod, ch) in sem2 else 'plat')] += 1
                        it = {f: src.get(f) for f in SEM_FIELDS}
                    else:
                        sem_src['none'] += 1
                        it = {'name': ch, 'path': [ch], 'bitsize': 1,
                              'min': 0, 'max': 1, 'maxText': None,
                              'level': None, 'kind': 'number',
                              'enum': None, 'risk': None}
                    rec = {
                        'id': iid, 'model': model, 'platform': plat,
                        'module': mod, 'variant': var, 'chain': ch,
                        'path': it['path'], 'name': it['name'],
                        'byte': b, 'bit': bt,
                        'bitsize': it['bitsize'], 'min': it['min'],
                        'max': it['max'], 'maxText': it['maxText'],
                        'lid': did, 'readSid': rs, 'writeSid': ws,
                        'sidPairOk': ws in WRITE_SIDS,
                        'level': it['level'], 'kind': it['kind'],
                    }
                    if it.get('enum') is not None:
                        rec['enum'] = it['enum']
                    if it.get('risk') is not None:
                        rec['risk'] = it['risk']
                    items.append(rec)
                    stat[f'{"新变体" if is_missing_var else "chain缺口"}:{plat}'] += 1
                    if len(samples) < 6:
                        samples.append((slug, mod, var, ch,
                                        f'b{b}.{bt} rs=0x{rs:02x} lid=0x{did:x}',
                                        str(rec['name'])[:24],
                                        'exact/mod/plat' if src else 'NONE'))
                if is_missing_var:
                    new_files.setdefault((slug, var), []).extend(items)
                else:
                    for s in sorted(var_files[k]):
                        fp = MODELS / s / f'{var}.json'
                        if fp.is_file():
                            appends.setdefault(fp, []).extend(items)
                            break
                    else:
                        # 变体存在于 merged 文件中 → 新建独立文件
                        new_files.setdefault((slug, var), []).extend(items)

    total_new = sum(len(v) for v in new_files.values())
    total_app = sum(len(v) for v in appends.values())
    print(f'TRUTH 平台 {len(truth)} · 目标平台 {sorted(targets)}')
    print(f'\n新建文件 {len(new_files)} 个 · {total_new} 条')
    print(f'追加文件 {len(appends)} 个 · {total_app} 条')
    print(f'合计 {total_new + total_app} 条')
    print('\n分类:')
    for kk in sorted(stat):
        print(f'  {kk}: {stat[kk]}')
    print('\n语义来源:')
    for kk, vv in sem_src.most_common():
        print(f'  {kk}: {vv}')
    print('\n样例:')
    for s in samples:
        print(f'    {s[0]}/{s[1]}/{s[2]} {s[3]} {s[4]} name={s[5]} 语义={s[6]}')
    if args.dry_run:
        print('\nSTAGE2_BACKFILL_OK DRY_RUN')
        return 0

    # ---- 写盘 ----
    written_files = written_items = 0
    for (slug, var), items in new_files.items():
        fp = MODELS / slug / f'{var}.json'
        if fp.exists():
            raise SystemExit(f'FATAL: 目标文件已存在 {fp}')
        mod = items[0]['module']
        obj = {'model': slug2model[slug], 'module': mod, 'variant': var,
               'items': items}
        fp.write_text(json.dumps(obj, ensure_ascii=False, separators=(',', ':')),
                      encoding='utf-8')
        written_files += 1
        written_items += len(items)

    for fp, items in appends.items():
        original = fp.read_text(encoding='utf-8')
        obj = json.loads(original)
        n_items = len(obj.get('items', []))
        spans = item_spans(original)
        if len(spans) != n_items:
            raise SystemExit(f'FATAL {fp.name}: 解析 {len(spans)} != items {n_items}')
        if not spans:
            raise SystemExit(f'FATAL {fp.name}: items 为空，无法定位插入点')
        last_end = spans[-1][1]
        j = original.index(']', last_end)
        pretty = original.count('\n') > 3
        if pretty:
            body = ',\n  ' + ',\n  '.join(
                json.dumps(it, ensure_ascii=False, indent=1)
                .replace('\n', '\n  ') for it in items)
        else:
            body = ',' + ','.join(
                json.dumps(it, ensure_ascii=False, separators=(',', ':'))
                for it in items)
        text = original[:j] + body + original[j:]
        after = json.loads(text)
        if len(after.get('items', [])) != n_items + len(items):
            raise SystemExit(f'FATAL {fp.name}: 追加后 items 数不符')
        for a, b in zip(after['items'][n_items:], items):
            if a != b:
                raise SystemExit(f'FATAL {fp.name}: 追加内容与计划不一致')
        ids = [it['id'] for it in after['items']]
        if len(ids) != len(set(ids)):
            dup = [k for k, v in Counter(ids).items() if v > 1]
            raise SystemExit(f'FATAL {fp.name}: 追加后 id 重复 {dup[:3]}')
        fp.write_text(text, encoding='utf-8')
        written_files += 1
        written_items += len(items)

    print(f'\n已写盘 {written_files} 个文件 · {written_items} 条')
    print('STAGE2_BACKFILL_OK')
    return 0


if __name__ == '__main__':
    sys.exit(main())
