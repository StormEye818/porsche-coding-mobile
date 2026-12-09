#!/usr/bin/env python3
"""重算 ``data/models/*/*.json`` 里 readSid=0x22 条目的 ``lid``（v0.8.5 阶段 1.1）。

背景
----
实车 31/31 NRC31 的根因：shipped ``data/models`` 的 ``lid`` 丢了 UDS 0x22 DID 的
高字节（实测 1,097,211 条 0x22 条目里 823,489 条错误 = 75.05%，其中 99.7% 是
「高字节丢失」）。修复必须**从 ALLDATA 前缀重算**，不许打值补丁。

真值源
------
``tools/allmodel-did-truth.json``（由 ``tools/alldata-parse.py`` 从 14 个
``*_ALLDATA.BIN`` 提取），结构为
``{platform: {module: {variant: {chain: [[byte, bit, prefixHex], ...]}}}}``。
DID 由 7B prefix **现场重算**，不信任任何已存 DID：
``readSid==0x22 → (prefix[4]<<8)|prefix[3]``。

匹配与安全口径
--------------
对每条 readSid=0x22 条目按 ``(platform, module, variant, chain)`` 查表，
且**只考虑 prefix[0]==0x22 的真值记录**（0x22 条目绝不能拿 0x1A/0x21 的 KWP
记录算 DID）：

1. **精确匹配**：表内存在 ``(byte, bit)`` 相同的记录 → 用其 prefix 重算；
   若多条精确记录重算出不同 DID → 判为歧义，**跳过不改**。
2. **唯一回退**：无 ``(byte, bit)`` 精确匹配，但该 chain 下所有 0x22 记录重算出的
   DID 完全一致 → 采用该 DID。
3. **跨变体唯一回退**（v0.8.5 阶段 1 补丁）：本变体查不到该 chain 时，按
   ``(platform, module, chain)`` 聚合**同模块全部变体**的 0x22 真值；若 DID 唯一
   且现值恰为 ``target & 0xFF``（纯高字节丢失）→ 采用该 DID。
   **只修纯高字节丢失**；现值不是 ``target & 0xFF`` 的一律不改并计数上报，
   避免把「变体归属语义不同」误当成 DID 错误。
4. **其余一律跳过**：查不到 chain、该 chain 下无 0x22 记录、或 DID 不唯一 →
   **保留现值不动**。

**背景**：阶段 1 首版只做 1/2/4，把「本变体查不到真值」一律跳过，于是
**变体错挂**（chain 实际属于同模块另一变体的合法段）的高字节丢失条目被漏修——
实测 67,305 条 / 1853 文件，全部是纯高字节丢失（其他不符 0 条）。

**KWP（readSid 0x21 / 0x1A）绝不触碰**——套 16 位会写坏帧。

写盘方式（关键）
----------------
**逐字节定点替换**，不做 JSON 反序列化再序列化。shipped 的 4588 个文件格式并不
统一（多数是 ``indent=1``，但 EV_DashBoard* 等大文件是**单行紧凑** JSON），整体
重序列化会把紧凑文件展开成 20 万行的巨型 diff，污染本次改动。

已实测不变量：**4588 个文件里 ``"lid": <数字>`` 的出现次数 == items 条数**
（0 个例外），因此可以安全地按**出现顺序**把第 i 处对应到第 i 个 item。
脚本额外做「解析出的 lid 与正则捕获的数字必须相等」的双重校验，不等即 abort。

只替换数字本身，``"lid"`` 前后的空白/冒号/缩进/换行/键序全部逐字节保留。

用法
----
::

    python3 tools/recompute-models-did.py --dry-run    # 只统计，不写盘
    python3 tools/recompute-models-did.py              # 执行重算

任一强不变量失败立即 exit 1，不写任何文件。
"""
from __future__ import annotations

import argparse
import json
import re
import sys
from collections import Counter, defaultdict
from pathlib import Path
from typing import Dict, List, Optional, Tuple

ROOT: Path = Path(__file__).resolve().parent.parent
TRUTH: Path = ROOT / 'tools' / 'allmodel-did-truth.json'
MODELS: Path = ROOT / 'data' / 'models'

# 只捕获 "lid" 键 + 可选空白 + 冒号 + 可选空白 + 数字；仅替换数字分组。
LID_RE = re.compile(rb'("lid"\s*:\s*)(\d+)')


def did_from_prefix(pre: bytes, read_sid: int) -> int:
    """从 7B 前缀重算 DID / LID（与 alldata-parse.py 同一语义）。"""
    if read_sid == 0x22 and len(pre) >= 7:
        return (pre[4] << 8) | pre[3]
    return pre[3] if len(pre) > 3 else 0


def build_index(truth: Dict) -> Tuple[Dict[Tuple[str, str, str, str], List[Tuple[int, int, int]]],
                                     Dict[Tuple[str, str, str], set]]:
    """把真值压成两层索引。

    Returns:
        ``(index, cross)``：
        * ``index``  ``(plat, mod, var, chain) -> [(byte, bit, did), ...]``
        * ``cross``  ``(plat, mod, chain) -> {did, ...}``（同模块跨变体聚合）

    只保留 readSid==0x22 的记录——本脚本只重算 0x22 条目。
    """
    index: Dict[Tuple[str, str, str, str], List[Tuple[int, int, int]]] = defaultdict(list)
    cross: Dict[Tuple[str, str, str], set] = defaultdict(set)
    for plat, mods in truth.items():
        for mod, variants in mods.items():
            for var, chains in variants.items():
                for chain, entries in chains.items():
                    for byte, bit, prefix_hex in entries:
                        pre = bytes.fromhex(prefix_hex)
                        if len(pre) < 7 or pre[0] != 0x22:
                            continue
                        did = did_from_prefix(pre, pre[0])
                        index[(plat, mod, var, chain)].append((byte, bit, did))
                        cross[(plat, mod, chain)].add(did)
    return index, cross


def resolve(entries: List[Tuple[int, int, int]], byte: int,
            bit: int) -> Tuple[Optional[int], str]:
    """为一条条目决定目标 DID。

    Returns:
        ``(did, reason)``。did 为 None 表示**不改**。
    """
    exact = [did for (b, t, did) in entries if b == byte and t == bit]
    if exact:
        if len(set(exact)) == 1:
            return exact[0], 'exact'
        return None, 'ambiguous_exact'
    all_dids = {did for (_, _, did) in entries}
    if len(all_dids) == 1:
        return entries[0][2], 'unique_fallback'
    return None, 'ambiguous_chain'


def main() -> int:
    """CLI 入口。"""
    ap = argparse.ArgumentParser(description='重算 data/models 的 readSid=0x22 lid')
    ap.add_argument('--dry-run', action='store_true', help='只统计，不写盘')
    args = ap.parse_args()

    if not TRUTH.is_file():
        print(f'FATAL: 真值源不存在: {TRUTH}（先跑 tools/alldata-parse.py）')
        return 1
    if not MODELS.is_dir():
        print(f'FATAL: 目录不存在: {MODELS}')
        return 1

    truth = json.loads(TRUTH.read_text(encoding='utf-8'))
    index, cross = build_index(truth)
    print(f'真值 0x22 chain 键数: {len(index)} · 跨变体键数: {len(cross)}')

    stats: Counter = Counter()
    changed_files = 0

    for path in sorted(MODELS.glob('*/*.json')):
        raw = path.read_bytes()
        obj = json.loads(raw.decode('utf-8'))
        items = obj.get('items', [])
        matches = list(LID_RE.finditer(raw))

        # 强不变量：lid 出现次数必须等于 items 条数，否则按序替换不成立。
        if len(matches) != len(items):
            print(f'FATAL: {path} lid 出现次数 {len(matches)} != items {len(items)}')
            return 1

        # 双重校验：解析出的 lid 必须等于正则捕获的数字。
        for item, m in zip(items, matches):
            if int(m.group(2)) != item.get('lid'):
                print(f'FATAL: {path} lid 顺序错位 '
                      f'(json={item.get("lid")} raw={int(m.group(2))})')
                return 1

        replacements: Dict[int, int] = {}  # match 序号 -> 目标 lid
        for i, item in enumerate(items):
            if item.get('readSid') != 0x22:
                continue
            stats['items_0x22'] += 1
            key = (item.get('platform'), item.get('module'),
                   item.get('variant'), item.get('chain'))
            entries = index.get(key)
            if not entries:
                stats['no_truth'] += 1
                # 跨变体唯一回退：本变体无此 chain，但同模块其他变体有唯一 DID。
                ck = (item.get('platform'), item.get('module'), item.get('chain'))
                cands = cross.get(ck)
                if not cands:
                    stats['cross_none'] += 1
                    continue
                if len(cands) != 1:
                    stats['cross_ambiguous'] += 1
                    continue
                target = next(iter(cands))
                old = item.get('lid')
                if old == target:
                    stats['cross_already_correct'] += 1
                    continue
                if old == (target & 0xFF):
                    stats['cross_fix_highbyte_lost'] += 1
                    replacements[i] = target
                else:
                    # 现值不是纯高字节丢失 → 可能是变体语义不同，不改，仅上报。
                    stats['cross_other_mismatch'] += 1
                continue
            target, reason = resolve(entries, item.get('byte'), item.get('bit'))
            stats[f'reason_{reason}'] += 1
            if target is None:
                continue
            old = item.get('lid')
            if old == target:
                stats['already_correct'] += 1
                continue
            if old == (target & 0xFF):
                stats['fix_highbyte_lost'] += 1
            else:
                stats['fix_other'] += 1
            replacements[i] = target

        if not replacements:
            continue

        # 逐字节重建：只替换数字分组，其余字节原样保留。
        out = bytearray()
        last = 0
        for i, m in enumerate(matches):
            out += raw[last:m.start(2)]
            out += str(replacements[i]).encode('ascii') if i in replacements \
                else m.group(2)
            last = m.end(2)
        out += raw[last:]

        changed_files += 1
        if not args.dry_run:
            path.write_bytes(bytes(out))

    # 强不变量：KWP 路径必须保持单字节。
    kwp_over = 0
    for path in MODELS.glob('*/*.json'):
        for item in json.loads(path.read_text(encoding='utf-8')).get('items', []):
            if item.get('readSid') in (0x21, 0x1A) and item.get('lid', 0) > 0xFF:
                kwp_over += 1

    print('\n=== 统计 ===')
    print(f'readSid=0x22 条目总数 : {stats["items_0x22"]}')
    print(f'  精确 (byte,bit) 匹配 : {stats["reason_exact"]}')
    print(f'  唯一 DID 回退        : {stats["reason_unique_fallback"]}')
    print(f'  歧义跳过(精确)       : {stats["reason_ambiguous_exact"]}')
    print(f'  歧义跳过(chain)      : {stats["reason_ambiguous_chain"]}')
    print(f'  查不到真值(保留现值) : {stats["no_truth"]}')
    print(f'    ├ 跨变体无此 chain : {stats["cross_none"]}')
    print(f'    ├ 跨变体 DID 歧义  : {stats["cross_ambiguous"]}')
    print(f'    ├ 跨变体本已正确   : {stats["cross_already_correct"]}')
    print(f'    ├ 跨变体高字节丢失 : {stats["cross_fix_highbyte_lost"]}')
    print(f'    └ 跨变体其他不符   : {stats["cross_other_mismatch"]}（不改，需人工裁决）')
    print(f'  本已正确             : {stats["already_correct"]}')
    print(f'  修复:高字节丢失      : {stats["fix_highbyte_lost"]}')
    print(f'  修复:其他            : {stats["fix_other"]}')
    print(f'\n改动文件数 : {changed_files}')
    print(f'KWP lid>255 条数（必须为 0）: {kwp_over}')

    if kwp_over:
        print('FATAL: KWP 路径出现 16 位 lid，违反单字节约束')
        return 1
    print('\n(--dry-run：未写盘)' if args.dry_run else '\n已写盘')
    return 0


if __name__ == '__main__':
    sys.exit(main())
