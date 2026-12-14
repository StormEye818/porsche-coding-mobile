#!/usr/bin/env python3
"""修 data/models 的「精确匹配 DID 错」（v0.8.5 阶段1补丁4 · 9X6/9X7）。

背景
----
真值表补全 9X6/9X7/E1 后，门禁暴露 328 条 DID_MISMATCH，其中 120 条是
**最明确的一类**：我方条目的 ``byte.bit`` 在本变体 431 记录里**精确命中**，
且该 ``byte.bit`` 对应的 DID 唯一，但我方 ``lid`` 写错了。

字节级已验证（回原始 ALLDATA 的 pools[0] 段）：
  - 9X6 ``9x6_DME_M_5_2_2_08`` chain ``0x70000006``
    prefix ``1a 00 00 9b 00 00 00`` → 真值 pid_lo=0x9b，我方 lid=0x9f
  - 9X6 同变体 ``0x7000049C`` → 真值 0x9a，我方 0x9f
  - 9X6 同变体 ``0x70000002`` → 真值 0x92，我方 0x93
  - 9X7 ``_9x7_pcm2_cdc_BaseSys`` chain ``0x60000001``
    prefix ``1a 10 2e 9c 00 00 00`` → 真值 pid_lo=0x9c，我方 0x9f

本脚本**只修 exact 层**（byte.bit 精确命中 + DID 唯一）。

故意**不修** ``unique_fallback`` 层：真值表目前只覆盖 pools[0]（identity）与
pools[2]（coding），而我方条目还含 **pools[1]（measurement，16B 定宽记录）**
段条目。这些条目在 pools[0]/pools[2] 里查不到 byte.bit，会被 unique_fallback
**误判红**——修它们会把正确的 measurement 条目（如 9X6 轮速
``0x70000009~0x7000000C`` rs=0x21）改错。

写盘方式：**逐字节定点替换** ``"lid": <N>`` 的数字本身，字段顺序、缩进、
分隔符、换行逐字节保持（禁止 json.dumps 整体重序列化）。从后往前替换避免
偏移漂移。任一强不变量失败立即 exit 1。

用法::

    python3 tools/fix-models-did-exact.py --dry-run     # 只统计
    python3 tools/fix-models-did-exact.py               # 写盘
"""
from __future__ import annotations

import argparse
import json
import re
import sys
from collections import Counter
from pathlib import Path
from typing import Dict, Set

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


def load_truth() -> dict:
    """载入真值，压成本变体层索引（键用 tuple，无歧义）。"""
    truth = json.loads(TRUTH.read_text(encoding='utf-8'))
    index: dict = {}
    for plat, mods in truth.items():
        for mod, variants in mods.items():
            for variant, chains in variants.items():
                for chain, recs in chains.items():
                    index[(plat, mod, variant, chain)] = [
                        (r[0], r[1], bytes.fromhex(r[2])) for r in recs
                    ]
    return index


def mask_lids(data: bytes) -> bytes:
    """把所有 ``"lid":N`` 数字替换为定长占位符，用于证明「只改 lid」。"""
    return LID_RE.sub(rb'"lid":<N>', data)


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('--dry-run', action='store_true', help='只统计并校验，不写盘')
    args = ap.parse_args()

    if not TRUTH.is_file():
        raise SystemExit(f'FATAL: 真值表不存在: {TRUTH}')
    index = load_truth()
    print(f'TRUTH chain键={len(index)}  DRY_RUN={args.dry_run}')

    fixes: Dict[Path, Dict[int, int]] = {}
    stat: Counter = Counter()
    samples = []
    for fp in sorted(MODELS.glob('*/*.json')):
        obj = json.loads(fp.read_text(encoding='utf-8'))
        per_file: Dict[int, int] = {}
        for i, it in enumerate(obj.get('items', [])):
            rs, lid = it['readSid'], it['lid']
            entries = index.get((it['platform'], it['module'], it['variant'], it['chain']))
            if entries is None:
                continue
            ents = [e for e in entries if e[2][0] == rs]
            if not ents:
                continue
            exact = [did_from_prefix(e[2], e[2][0]) for e in ents
                     if e[0] == it['byte'] and e[1] == it['bit']]
            if not exact:
                continue
            if len(set(exact)) != 1:
                stat['跳过:exact歧义'] += 1
                continue
            d = exact[0]
            if d == lid:
                stat['已正确'] += 1
                continue
            per_file[i] = d
            stat[f'修复:{it["platform"]}'] += 1
            stat[f'rs:0x{rs:02x}'] += 1
            if len(samples) < 8:
                samples.append((fp.name, it['variant'], it['chain'],
                                f"b{it['byte']}.{it['bit']}", f'0x{rs:02x}',
                                f'0x{lid:x}→0x{d:x}'))
        if per_file:
            fixes[fp] = per_file

    total = sum(len(v) for v in fixes.values())
    print(f'\n待修文件 {len(fixes)} · 待修条目 {total}')
    for k in sorted(stat):
        print(f'  {k}: {stat[k]}')
    print('\n样例:')
    for s in samples:
        print('   ', s)
    if args.dry_run:
        print('\nFIX_MODELS_DID_EXACT_OK DRY_RUN')
        return 0
    if not fixes:
        print('无需修复')
        print('FIX_MODELS_DID_EXACT_OK')
        return 0

    changed_files = changed_total = 0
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
        # 强不变量 2：除 lid 数字外逐字节相等。
        if mask_lids(original) != mask_lids(new):
            raise SystemExit(f'FATAL {fp.name}: 非 lid 字节发生变化')
        # 强不变量 3：新 lid 全部 <= 0xffff，JSON 仍可解析、items 数不变。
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
    print('FIX_MODELS_DID_EXACT_OK')
    return 0


if __name__ == '__main__':
    sys.exit(main())
