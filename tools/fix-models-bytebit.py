#!/usr/bin/env python3
"""修 A 类纯 byte.bit 错：431 该 chain 该 readSid 下 bb 唯一、且我方该 chain 无正确副本。

背景
----
门禁 `tools/verify-models-did-integrity.mjs` 新增 byte.bit 判红层后，实测
BYTEBIT_MISMATCH=6122 条（DID 恰好对、数据位置与 431 不符）。按同
(plat,mod,var,chain,readSid) 下是否已有 bb 正确且 DID 对的我方条目，分两类：

  A 类（本脚本）：无正确副本 → 唯一条目，改 bb 为 431 真值。实测 4630 条。
  B 类           ：已有正确副本 → 同一数据项的错误副本，应删除。实测 1492 条。

本脚本只处理 A 类，且**只修 bb 唯一**的情形（431 该 chain 该 readSid 下
bb 集合只有 1 个元素，实测 A 类 2101 组全部满足），目标值无歧义。

安全设计（与 tools/fix-models-did-exact.py 同构）
------------------------------------------------
逐字节定点替换，不做 json.dumps 整体重序列化（会破坏 pretty/compact 格式
与字段顺序）。按正则 finditer 的出现序号对应 items 索引，并强制四条强不变量：

  1. "byte" / "bit" / "id" 的出现次数与 items 条数一致（否则按索引对应不安全）
  2. 除 byte / bit 数字与 id 末尾 bb 段外，逐字节相等
  3. 改后 JSON 仍可解析、items 条数不变、byte<=255 / bit<=7
  4. 改后的值与计划完全一致

任一不变量失败立即 exit 1，不写盘。
"""
import argparse
import json
import re
import sys
from collections import Counter
from pathlib import Path
from typing import Dict, Tuple

ROOT = Path(__file__).resolve().parent.parent
MODELS = ROOT / 'data' / 'models'
TRUTH = ROOT / 'tools' / 'allmodel-did-truth.json'

KWP_SIDS = {0x21, 0x1A}

BYTE_RE = re.compile(rb'"byte":\s*(\d+)')
BIT_RE = re.compile(rb'"bit":\s*(\d+)')
ID_RE = re.compile(rb'"id":\s*"([^"]*)"')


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


def mask_bb(data: bytes) -> bytes:
    """把 byte / bit 数字与 id 末尾 bb 段替换为定长占位符，证明「只改这些」。"""
    d = BYTE_RE.sub(rb'"byte":<N>', data)
    d = BIT_RE.sub(rb'"bit":<N>', d)
    return ID_RE.sub(rb'"id":<ID>', d)


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('--dry-run', action='store_true', help='只统计并校验，不写盘')
    args = ap.parse_args()

    if not TRUTH.is_file():
        raise SystemExit(f'FATAL: 真值表不存在: {TRUTH}')
    index = load_truth()
    print(f'TRUTH chain键={len(index)}  DRY_RUN={args.dry_run}')

    # 第一遍：收集每个 (plat,mod,var,chain,rs) 下的我方条目
    mine: Dict[Tuple[str, str, str, str, int], list] = {}
    for fp in sorted(MODELS.glob('*/*.json')):
        obj = json.loads(fp.read_text(encoding='utf-8'))
        for i, it in enumerate(obj.get('items', [])):
            key = (it['platform'], it['module'], it['variant'], it['chain'], it['readSid'])
            mine.setdefault(key, []).append((fp, i, it))

    # 第二遍：判定 A 类
    fixes: Dict[Path, Dict[int, Tuple[int, int]]] = {}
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
            stat['跳过:该chain该rs的DID不唯一'] += 1
            continue
        did = dids.pop()
        if len(bbset) != 1:
            stat['跳过:431该chain该rs的bb不唯一'] += 1
            continue
        tgt_byte, tgt_bit = next(iter(bbset))

        good = [x for x in lst if (x[2]['byte'], x[2]['bit']) in bbset and x[2]['lid'] == did]
        bad = [x for x in lst if (x[2]['byte'], x[2]['bit']) not in bbset and x[2]['lid'] == did]
        if not bad:
            continue
        if good:
            stat['跳过:B类(已有正确副本,应删除)'] += len(bad)
            continue

        for fp, i, it in bad:
            if (it['byte'], it['bit']) == (tgt_byte, tgt_bit):
                continue
            fixes.setdefault(fp, {})[i] = (tgt_byte, tgt_bit)
            stat[f'修复:{plat}'] += 1
            stat[f'rs:0x{rs:02x}'] += 1
            if len(samples) < 8:
                samples.append((fp.name, var, chain,
                                f"b{it['byte']}.{it['bit']}→b{tgt_byte}.{tgt_bit}",
                                f'0x{rs:02x}', str(it.get('name', ''))[:16]))

    total = sum(len(v) for v in fixes.values())
    print(f'\n待修文件 {len(fixes)} · 待修条目 {total}')
    for k in sorted(stat):
        print(f'  {k}: {stat[k]}')
    print('\n样例:')
    for s in samples:
        print('   ', s)
    if args.dry_run:
        print('\nFIX_MODELS_BYTEBIT_OK DRY_RUN')
        return 0
    if not fixes:
        print('无需修复')
        print('FIX_MODELS_BYTEBIT_OK')
        return 0

    changed_files = changed_total = 0
    for fp, per_file in fixes.items():
        original = fp.read_bytes()
        obj = json.loads(original.decode('utf-8'))
        n_items = len(obj.get('items', []))
        bm = list(BYTE_RE.finditer(original))
        tm = list(BIT_RE.finditer(original))
        im = list(ID_RE.finditer(original))
        # 强不变量 1：出现次数与 items 条数一致（否则按索引对应不安全）。
        if len(bm) != n_items or len(tm) != n_items or len(im) != n_items:
            raise SystemExit(
                f'FATAL {fp.name}: byte={len(bm)} bit={len(tm)} id={len(im)} != items {n_items}')

        repls = []  # (start, end, newbytes) —— 统一倒序替换避免偏移漂移
        id_changed = 0
        for i, (nb, nt) in per_file.items():
            it = obj['items'][i]
            ob, ot = it['byte'], it['bit']
            m = bm[i]
            repls.append((m.start(1), m.end(1), str(nb).encode('ascii')))
            m = tm[i]
            repls.append((m.start(1), m.end(1), str(nt).encode('ascii')))
            # id 末尾若严格等于 :byte.bit，则同步改，保持数据自洽
            old_suffix = f':{ob}.{ot}'.encode('ascii')
            mid = im[i]
            idval = mid.group(1)
            if idval.endswith(old_suffix):
                new_id = idval[:-len(old_suffix)] + f':{nb}.{nt}'.encode('ascii')
                repls.append((mid.start(1), mid.end(1), new_id))
                id_changed += 1

        out = bytearray(original)
        for start, end, nb in sorted(repls, key=lambda x: x[0], reverse=True):
            out[start:end] = nb
        new = bytes(out)

        # 强不变量 2：除 byte / bit 数字与 id 末尾 bb 段外逐字节相等。
        if mask_bb(original) != mask_bb(new):
            raise SystemExit(f'FATAL {fp.name}: 非 byte/bit/id 字节发生变化')
        # 强不变量 3：JSON 仍可解析、items 数不变、取值合法。
        after = json.loads(new.decode('utf-8'))
        if len(after.get('items', [])) != n_items:
            raise SystemExit(f'FATAL {fp.name}: items 数变化')
        for it in after.get('items', []):
            if not (0 <= it['byte'] <= 255 and 0 <= it['bit'] <= 7):
                raise SystemExit(f'FATAL {fp.name}: byte/bit 越界 {it["byte"]}.{it["bit"]}')
        # 强不变量 4：改后的值与计划一致。
        for i, (nb, nt) in per_file.items():
            got = after['items'][i]
            if (got['byte'], got['bit']) != (nb, nt):
                raise SystemExit(f'FATAL {fp.name}: 第 {i} 条 bb != 计划值')
        fp.write_bytes(new)
        changed_files += 1
        changed_total += len(per_file)

    print(f'\n已写盘 {changed_files} 个文件 · {changed_total} 条')
    print('FIX_MODELS_BYTEBIT_OK')
    return 0


if __name__ == '__main__':
    sys.exit(main())
