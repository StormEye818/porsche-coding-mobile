#!/usr/bin/env python3
"""阶段 2-C：补齐共同变体的 chain 缺口（补到该变体所在的**所有** slug）。

与 stage2-backfill.py 的区别
----------------------------
stage2-backfill.py 处理「单一 slug 平台的缺失变体 + 共同变体 chain 缺口」，
且 chain 缺口只补到**第一个**命中的 slug。本脚本：

  1. 只处理**共同变体**（该 (plat,mod,var) 我方已存在）—— slug 归属确定。
     跳过缺失变体：431 的 ALLDATA 与 x431-tree-v2.json 都不含「变体→车型」
     映射（实测 tree 只含 47 个变体键且全部在我方已有数据中，对 397 个多 slug
     缺失变体能给出归属的为 0 个），强行补齐会把变体放进可能不适用的车型。
  2. chain 缺口补到该变体所在的**所有** slug（按 items 的 variant 定位文件，
     兼容 merged_all_variants 文件），不再只补第一个。

真值表冗余
----------
431 真值表中同 chain 下存在完全相同的重复记录（实测 4,229 chain / 4,397 条，
如 0x4000561A 的 [[0,0,'222e00a2f10000'],[0,0,'222e00a2f10000']]）。
按 (byte,bit,prefix) 去重后再比对，**不补重复记录** —— 补进去只会产生
完全相同的条目，id 还需加序号消歧，纯属噪声。

字段来源与写入方式与 stage2-backfill.py 一致。
"""
import argparse
import json
import re
import sys
from collections import Counter, defaultdict
from pathlib import Path
from typing import Dict, List, Tuple

ROOT = Path(__file__).resolve().parent.parent
MODELS = ROOT / 'data' / 'models'
TRUTH = ROOT / 'tools' / 'allmodel-did-truth.json'
CATALOG = ROOT / 'data' / 'models-catalog.json'

KWP_SIDS = {0x21, 0x1A}
WRITE_SIDS = {0x3B, 0x2E}
ITEMS_RE = re.compile(r'"items"\s*:\s*\[')
SEM_FIELDS = ('name', 'path', 'bitsize', 'min', 'max', 'maxText',
              'level', 'kind', 'enum', 'risk')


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
    ap.add_argument('--platform', action='append', default=[])
    args = ap.parse_args()

    truth = json.loads(TRUTH.read_text(encoding='utf-8'))
    cat = json.loads(CATALOG.read_text(encoding='utf-8'))
    slug2model = {v['slug']: k for k, v in cat['models'].items()}

    # ---- 扫盘：按 (plat,mod,var) 聚合，并记录每个 slug 下承载该变体的文件 ----
    have: Dict[Tuple[str, str, str], Dict[str, set]] = defaultdict(dict)
    var_files: Dict[Tuple[str, str, str], Dict[str, Path]] = defaultdict(dict)
    sem1: Dict[Tuple[str, str, str, int, int], dict] = {}
    sem2: Dict[Tuple[str, str, str], dict] = {}
    sem3: Dict[Tuple[str, str], dict] = {}
    for fp in sorted(MODELS.glob('*/*.json')):
        obj = json.loads(fp.read_text(encoding='utf-8'))
        slug = fp.parent.name
        for it in obj.get('items', []):
            k = (it['platform'], it['module'], it['variant'])
            have[k].setdefault(it['chain'], set()).add(
                (it['byte'], it['bit'], it['readSid'], it['writeSid'], it['lid']))
            var_files[k][slug] = fp
            sem1.setdefault((it['platform'], it['module'], it['chain'],
                             it['byte'], it['bit']), it)
            sem2.setdefault((it['platform'], it['module'], it['chain']), it)
            sem3.setdefault((it['platform'], it['chain']), it)

    targets = set(args.platform) if args.platform else set(truth)
    appends: Dict[Path, List[dict]] = {}
    # 原文件本就有重复 id（364 个文件，如 911_991_/Airbag_A2_4_9x1.json 112 条
    # 仅 56 个唯一 id —— 同文件含 9X1+CS1 两平台同变体条目，id 格式不含
    # platform/module）。故 id 集合必须**跨变体累积**，否则同一 merged 文件被
    # 多个 (plat,mod,var) 处理时后一次看不到前一次新增的 id，会产生冲突。
    file_ids: Dict[Path, set] = {}
    stat: Counter = Counter()
    sem_src: Counter = Counter()
    samples = []
    dup_skipped = 0
    for plat in sorted(targets):
        for mod, variants in sorted(truth.get(plat, {}).items()):
            for var, chains in sorted(variants.items()):
                k = (plat, mod, var)
                if k not in have:
                    continue  # 缺失变体 → 归属不明，跳过
                for ch, recs in chains.items():
                    uniq = {(r[0], r[1], r[2]) for r in recs}
                    dup_skipped += len(recs) - len(uniq)
                    want = {}
                    for (b, bt, px) in uniq:
                        pre = bytes.fromhex(px)
                        rs, ws = pre[0], pre[1]
                        want[(b, bt, rs, ws, did_from_prefix(pre, rs))] = pre
                    have_set = have[k].get(ch, set())
                    miss = [kk for kk in want if kk not in have_set]
                    if not miss:
                        continue
                    for slug, fp in sorted(var_files[k].items()):
                        model = slug2model[slug]
                        if fp not in file_ids:
                            obj = json.loads(fp.read_text(encoding='utf-8'))
                            file_ids[fp] = {it['id'] for it in obj.get('items', [])}
                        ids = file_ids[fp]
                        for kk in miss:
                            b, bt, rs, ws, did = kk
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
                                        else ('mod' if (plat, mod, ch) in sem2
                                              else 'plat')] += 1
                                s = {f: src.get(f) for f in SEM_FIELDS}
                            else:
                                sem_src['none'] += 1
                                s = {'name': ch, 'path': [ch], 'bitsize': 1,
                                     'min': 0, 'max': 1, 'maxText': None,
                                     'level': None, 'kind': 'number',
                                     'enum': None, 'risk': None}
                            rec = {
                                'id': iid, 'model': model, 'platform': plat,
                                'module': mod, 'variant': var, 'chain': ch,
                                'path': s['path'], 'name': s['name'],
                                'byte': b, 'bit': bt,
                                'bitsize': s['bitsize'], 'min': s['min'],
                                'max': s['max'], 'maxText': s['maxText'],
                                'lid': did, 'readSid': rs, 'writeSid': ws,
                                'sidPairOk': ws in WRITE_SIDS,
                                'level': s['level'], 'kind': s['kind'],
                            }
                            if s.get('enum') is not None:
                                rec['enum'] = s['enum']
                            if s.get('risk') is not None:
                                rec['risk'] = s['risk']
                            appends.setdefault(fp, []).append(rec)
                            stat[f'{plat}'] += 1
                            if len(samples) < 6:
                                samples.append((slug, mod, var, ch,
                                                f'b{b}.{bt} rs=0x{rs:02x} '
                                                f'ws=0x{ws:02x} lid=0x{did:x}',
                                                str(rec['name'])[:24]))

    total = sum(len(v) for v in appends.values())
    print(f'目标平台 {sorted(targets)}')
    print(f'\n追加文件 {len(appends)} 个 · {total} 条')
    print(f'跳过真值表重复记录 {dup_skipped} 条（不补重复）')
    print('\n平台分布:')
    for kk in sorted(stat):
        print(f'  {kk}: {stat[kk]}')
    print('\n语义来源:')
    for kk, vv in sem_src.most_common():
        print(f'  {kk}: {vv}')
    print('\n样例:')
    for s in samples:
        print(f'    {s[0]}/{s[1]}/{s[2]} {s[3]} {s[4]} name={s[5]}')
    if args.dry_run:
        print('\nSTAGE2_CHAIN_GAP_OK DRY_RUN')
        return 0
    if not appends:
        print('无需补齐')
        print('STAGE2_CHAIN_GAP_OK')
        return 0

    written_files = written_items = 0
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
        # 原文件本就有重复 id（364 个文件），故只校验**新增条目**：彼此不重复、
        # 且不与原文件已有 id 冲突。
        new_ids = [it['id'] for it in items]
        if len(new_ids) != len(set(new_ids)):
            dup = [k for k, v in Counter(new_ids).items() if v > 1]
            raise SystemExit(f'FATAL {fp.name}: 新增条目 id 互相重复 {dup[:3]}')
        existing = {it['id'] for it in obj.get('items', [])}
        clash = set(new_ids) & existing
        if clash:
            raise SystemExit(f'FATAL {fp.name}: 新增 id 与已有冲突 {sorted(clash)[:3]}')
        fp.write_text(text, encoding='utf-8')
        written_files += 1
        written_items += len(items)

    print(f'\n已写盘 {written_files} 个文件 · {written_items} 条')
    print('STAGE2_CHAIN_GAP_OK')
    return 0


if __name__ == '__main__':
    sys.exit(main())
