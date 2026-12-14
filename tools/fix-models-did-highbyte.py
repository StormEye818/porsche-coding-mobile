#!/usr/bin/env python3
"""修 data/models 的「丢高字节」DID（v0.8.5 阶段1补丁3 · 9X6/9X7/E1 真值补全后）。

背景
----
``tools/alldata-parse.py`` 修好「整变体 reject」缺陷后，9X6/9X7/E1 三个平台
首次有了真值（+8,875 条）。门禁随即暴露这三个平台的 DID 问题，其中最大、
最明确的一类是 **丢高字节**：我方 ``lid`` 只保留了 ``pid_lo``，而 431 真值是
16 位 DID（``pid_hi != 0``）。实车会发 ``22 00 A0`` 而 431 真值是
``22 04 A0``，ECU 回 ``7F 22 31``（DID 不存在）。

本脚本**只修这一种模式**（期望 DID 低字节 == 我方 lid，且期望高字节非 0）。
其余模式（我方 = 期望 ±1、其他差异）不在范围内，留待单独分析后再决定。

判据与 ``tools/verify-models-did-integrity.mjs`` 完全一致：
  - 本变体层：resolve(entries, byte, bit, readSid) → exact / unique_fallback
  - 回退层 1：同模块跨变体 (plat, mod, chain, readSid) 唯一 DID
  - 回退层 2：跨模块 (plat, chain, readSid) 唯一 DID（**KWP 跳过**，LID 模块局部）

写盘方式：**逐字节定点替换** ``"lid": <N>`` 的数字本身，字段顺序、缩进、
分隔符、换行逐字节保持（禁止 json.dumps 整体重序列化）。从后往前替换避免
偏移漂移。任一强不变量失败立即 exit 1。

用法::

    python3 tools/fix-models-did-highbyte.py --dry-run            # 只统计
    python3 tools/fix-models-did-highbyte.py --scope local        # 本变体+跨变体
    python3 tools/fix-models-did-highbyte.py --scope plat         # 追加跨模块层
"""
from __future__ import annotations

import argparse
import json
import re
import sys
from collections import Counter
from pathlib import Path
from typing import Dict, List, Optional, Set, Tuple

ROOT: Path = Path(__file__).resolve().parent.parent
TRUTH: Path = ROOT / 'tools' / 'allmodel-did-truth.json'
MODELS: Path = ROOT / 'data' / 'models'

KWP_SIDS: Set[int] = {0x21, 0x1A}

LID_RE: re.Pattern[bytes] = re.compile(rb'"lid"\s*:\s*(\d+)')


def did_from_prefix(pre: bytes, read_sid: int) -> int:
    """DID 位数规则（真值表全量实测钉死）。

    DID 值一律 (pre[4]<<8)|pre[3]（含 0x1a/0x21）。
    ★ 2026-12-10：旧规则「0x1a/0x21 只取 pre[3]」**是错的** —— 真值表实测 77 条
      0x1a/0x21 的 pre[4] ≠ 0（0x87/0xD0/0xF0）。铁证：① 参考诊断仪
      OdxSendUdsReadSidPidCmdStand@libPORSCHE_COMM.so:0x138c0 按 pid **值**分支
      （`cmp r6,#0x100` / `cmp r6,#0xff`），pid≥0x100 发 2 字节 BE；② 9X7 PAS 同模块
      同变体并存 `1a…9a000000`（版本：）与 `1a…9a870000`（ELV 数据记录版本），chain
      不同 —— prefix[4] 不算 DID 则二者是同一 DID 指向两个 chain，不成立。
      故 DID **值**一律 (pre[4]<<8)|pre[3]；**位宽**是帧构造的事：
        读 0x22/0x31 → 恒 2 字节 BE；读 0x1a/0x21 → pid<0x100 发 1 字节，≥0x100 发 2 字节
        写 0x2E → 恒 2 字节 BE；写 0x3B → 恒取低字节（0xfdf84 单次 `strb r6`）

    """
    if len(pre) >= 7:
        return (pre[4] << 8) | pre[3]
    return pre[3] if len(pre) > 3 else 0


def load_truth() -> Tuple[dict, dict, dict]:
    """载入真值，压成三层索引（键用 tuple，无歧义）。"""
    truth = json.loads(TRUTH.read_text(encoding='utf-8'))
    index: dict = {}
    cross: dict = {}
    cross_plat: dict = {}
    for plat, mods in truth.items():
        for mod, variants in mods.items():
            for variant, chains in variants.items():
                for chain, recs in chains.items():
                    lst = [(r[0], r[1], bytes.fromhex(r[2])) for r in recs]
                    index[(plat, mod, variant, chain)] = lst
                    for _b, _bt, pre in lst:
                        d = did_from_prefix(pre, pre[0])
                        cross.setdefault((plat, mod, chain, pre[0]), set()).add(d)
                        cross_plat.setdefault((plat, chain, pre[0]), set()).add(d)
    return index, cross, cross_plat


def resolve(entries, byte: int, bit: int, read_sid: int) -> Tuple[Optional[int], str]:
    """与门禁 resolve 同逻辑。返回 (did, reason)。"""
    ents = [e for e in entries if e[2][0] == read_sid]
    if not ents:
        exact_any = [e for e in entries if e[0] == byte and e[1] == bit]
        return None, ('sid_mismatch' if exact_any else 'orphan_entry')
    exact = [did_from_prefix(e[2], e[2][0]) for e in ents if e[0] == byte and e[1] == bit]
    if exact:
        uniq = set(exact)
        return (exact[0], 'exact') if len(uniq) == 1 else (None, 'ambiguous_exact')
    alls = {did_from_prefix(e[2], e[2][0]) for e in ents}
    if len(alls) == 1:
        return did_from_prefix(ents[0][2], ents[0][2][0]), 'unique_fallback'
    return None, 'ambiguous_chain'


def is_highbyte_loss(lid: int, expect: int) -> bool:
    """丢高字节：期望低字节 == 我方 lid，且期望高字节非 0。"""
    return (expect & 0xFF) == lid and (expect >> 8) != 0


def mask_lids(data: bytes) -> bytes:
    """把所有 ``"lid":N`` 数字替换为定长占位符，用于证明「只改 lid」。"""
    return LID_RE.sub(rb'"lid":<N>', data)


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('--scope', choices=['local', 'plat'], default='local',
                    help='local=本变体+同模块跨变体；plat=追加跨模块层')
    ap.add_argument('--dry-run', action='store_true', help='只统计并校验，不写盘')
    args = ap.parse_args()

    if not TRUTH.is_file():
        raise SystemExit(f'FATAL: 真值表不存在: {TRUTH}')
    index, cross, cross_plat = load_truth()
    print(f'TRUTH chain键={len(index)} 跨变体键={len(cross)} 跨模块键={len(cross_plat)}')
    print(f'SCOPE={args.scope} DRY_RUN={args.dry_run}')

    # 收集：file -> {item_index: new_lid}
    fixes: Dict[Path, Dict[int, int]] = {}
    stat: Counter = Counter()
    for fp in sorted(MODELS.glob('*/*.json')):
        obj = json.loads(fp.read_text(encoding='utf-8'))
        items = obj.get('items', [])
        per_file: Dict[int, int] = {}
        for i, it in enumerate(items):
            rs = it['readSid']
            lid = it['lid']
            key = (it['platform'], it['module'], it['variant'], it['chain'])
            entries = index.get(key)
            expect: Optional[int] = None
            layer: Optional[str] = None
            if entries is not None:
                d, reason = resolve(entries, it['byte'], it['bit'], rs)
                if d is not None and d != lid:
                    expect, layer = d, f'local:{reason}'
            else:
                cset = cross.get((it['platform'], it['module'], it['chain'], rs))
                if cset is not None:
                    if len(cset) == 1:
                        d = next(iter(cset))
                        if d != lid:
                            expect, layer = d, 'cross_variant'
                elif args.scope == 'plat' and rs not in KWP_SIDS:
                    pset = cross_plat.get((it['platform'], it['chain'], rs))
                    if pset is not None and len(pset) == 1:
                        d = next(iter(pset))
                        if d != lid:
                            expect, layer = d, 'cross_module'
            if expect is None:
                continue
            if not is_highbyte_loss(lid, expect):
                stat[f'跳过:{layer}:非丢高字节'] += 1
                continue
            per_file[i] = expect
            stat[f'修复:{layer}'] += 1
            stat[f'平台:{it["platform"]}'] += 1
        if per_file:
            fixes[fp] = per_file

    total = sum(len(v) for v in fixes.values())
    print(f'\n待修文件 {len(fixes)} · 待修条目 {total}')
    for k in sorted(stat):
        print(f'  {k}: {stat[k]}')
    if args.dry_run:
        print('\nFIX_MODELS_DID_HIGHBYTE_OK DRY_RUN')
        return 0
    if not fixes:
        print('无需修复')
        print('FIX_MODELS_DID_HIGHBYTE_OK')
        return 0

    changed_files = 0
    changed_total = 0
    for fp, per_file in fixes.items():
        original = fp.read_bytes()
        n_items = len(json.loads(original.decode('utf-8')).get('items', []))
        matches = list(LID_RE.finditer(original))
        # 强不变量 1：lid 出现次数 == items 条数（否则按索引对应不安全）。
        if len(matches) != n_items:
            raise SystemExit(f'FATAL {fp.name}: lid 出现 {len(matches)} != items {n_items}')
        out = bytearray(original)
        for i in sorted(per_file, reverse=True):
            m = matches[i]
            out[m.start(1):m.end(1)] = str(per_file[i]).encode('ascii')
        new = bytes(out)
        # 强不变量 2：除 lid 数字外逐字节相等（覆盖条目数/ID 集合/字段顺序/缩进）。
        if mask_lids(original) != mask_lids(new):
            raise SystemExit(f'FATAL {fp.name}: 非 lid 字节发生变化')
        # 强不变量 3：新 lid 全部 <= 0xffff，且 JSON 仍可解析、items 数不变。
        after_obj = json.loads(new.decode('utf-8'))
        if len(after_obj.get('items', [])) != n_items:
            raise SystemExit(f'FATAL {fp.name}: items 数变化')
        for it in after_obj.get('items', []):
            if it['lid'] > 0xFFFF:
                raise SystemExit(f'FATAL {fp.name}: lid 超出 16 位 {it["lid"]}')
        # 强不变量 4：改后的值与计划一致。
        for i, want in per_file.items():
            if after_obj['items'][i]['lid'] != want:
                raise SystemExit(f'FATAL {fp.name}: 第 {i} 条 lid != 计划值')
        fp.write_bytes(new)
        changed_files += 1
        changed_total += len(per_file)

    print(f'\n已写盘 {changed_files} 个文件 · {changed_total} 条')
    print('FIX_MODELS_DID_HIGHBYTE_OK')
    return 0


if __name__ == '__main__':
    sys.exit(main())
