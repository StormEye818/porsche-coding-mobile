#!/usr/bin/env python3
"""ALLDATA 解析器 —— 从 x431 ALLDATA.BIN 提取 (platform, module, variant, chain) 的
7 字节 UDS 前缀真值，供 DID 重算与门禁使用。

背景
----
实车 31/31 NRC31 的根因是 shipped ``data/models`` 的 ``lid`` 丢了 UDS 0x22 DID 的
高字节（v0.8.5 阶段 1）。修复必须**从 ALLDATA 重算**，不许打值补丁，因此需要一个
能完整、正确解析 ALLDATA 的解析器。

本脚本相对 ``porsche-mapper/ref/analysis/lid_sid_extract.py`` 修正了三处：

1. **变体表记录步进**（主因）。记录布局是
   ``[u16 len][name\\0][u32 ptr]``，且**记录之间有 4 字节间隙，末条没有**。
   旧实现按 ``2+len+4`` 步进，读到间隙的 4 个 0 字节当成长度 0 → ``break``，
   于是**每个模块只解析出 1 个变体**（ACC3 声明 9 实际 1，BCM_vorne 声明 34 实际 1）。
   修正后 14 个 BIN 共 4533 个变体。

2. **模块索引**（证伪了「off 错位一位」的说法）。格式是
   ``[u8 count][u16 len][name\\0][u32 ptr]``；``d[0]`` 是 **count**（9X1 为 0x38=56），
   不是偏移的低字节。56/56 模块的 ptr 都指向「首变体名以模块名开头」的变体表，
   **不存在错位**。

3. **pool 边界**。变体段头是 5 个 u32 指针；**pool 值为 0 表示该子段为空**，
   子段上界必须取**下一个非零 pool**（末段取下一变体 ptr）。旧实现只取
   ``pools[2]:pools[3]`` 一个子段，且对含 0 pool 的变体整体丢弃。

子段语义（穷举 prelen 4-12 × suflen 4-14 找「恰好消费完」的布局后确定）
----------------------------------------------------------------------
======  ==========================  ==============  ==========================
子段    记录布局                    实测链数        说明
======  ==========================  ==============  ==========================
pools[0] ``[7B pre][u16 len][name\\0][7B suf]``  单段链      readSid 全 0x22
pools[1] ——                          不解析          非链记录
pools[2] ``[7B pre][u16 len][name\\0][8B suf]``  多段链      readSid 全 0x22/0x2e
pools[3] ——                          不解析          u32 偏移表（非链记录）
pools[4] ——                          不解析          非链记录
======  ==========================  ==============  ==========================

只有 pools[0] / pools[2] 产出**合法 readSid** 的链记录；pools[3]/pools[4] 虽然正则
能误命中若干次，但 readSid 为 0x00/0x77 等非法值，**必须排除**。

后缀字段（用 shipped 数据做 Rosetta 反推并验证）
------------------------------------------------
* pools[0]（7B）: ``[type][byte][bit][u32 express LE]``  → byte=suf[1], bit=suf[2]
* pools[2]（8B）: ``[type][byte][?][bit][u32 express LE]`` → byte=suf[1], bit=suf[3]

DID 语义
--------
**所有 readSid** → ``DID = (prefix[4] << 8) | prefix[3]``。
（旧文档说 0x21/0x1A 保持单字节，2026-12-10 已推翻：真值表实测 77 条 KWP 的
prefix[4] ≠ 0，参考诊断仪按 pid 值发 1 或 2 字节。位宽属帧构造，不属 DID 值。）

用法
----
::

    python3 tools/alldata-parse.py                       # 生成 tools/allmodel-did-truth.json
    python3 tools/alldata-parse.py --decoded-dir DIR     # 指定 decoded BIN 目录
    python3 tools/alldata-parse.py --stats-only          # 只打印统计，不写盘

decoded BIN 目录默认取 ``$ALLDATA_DECODED_DIR``，否则由 reference_paths
解析 431 证据根目录下的 ``decoded/``。**找不到目录即 exit 1**（fail-closed）：
门禁的真值源不允许静默缺失。
"""
from __future__ import annotations

import argparse
import json
import os
import struct
import sys
from collections import Counter, defaultdict
from pathlib import Path
from typing import Dict, List, Optional, Tuple

import reference_paths

ROOT: Path = Path(__file__).resolve().parent.parent
DEFAULT_DECODED: Path = reference_paths.DECODED or Path('')
TRUTH_OUT: Path = ROOT / 'tools' / 'allmodel-full-truth.json'

# 子段 → (prefix 长度, suffix 长度)。仅这两个子段是合法链记录段。
SEG_LAYOUTS: Dict[int, Tuple[int, int]] = {0: (7, 7), 2: (7, 8)}
# 子段 → 后缀中 bit 字段的偏移（byte 恒为 suf[1]）。
SEG_BIT_POS: Dict[int, int] = {0: 2, 2: 3}

Record = Tuple[bytes, str, bytes]  # (prefix, chain, suffix)


def did_from_prefix(pre: bytes, read_sid: int) -> int:
    """按统一语义从 7B 前缀重算 DID / LID。

    Args:
        pre: 7 字节前缀 ``[readSid][writeSid][00][pid_lo][pid_hi][00][00]``。
        read_sid: 读 SID。

    Returns:
        一律返回 16 位 DID ``(pre[4]<<8)|pre[3]``。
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


def parse_modules(blob: bytes) -> Optional[List[Tuple[str, int]]]:
    """解析模块索引 ``[u8 count][u16 len][name\\0][u32 ptr]``。

    Args:
        blob: 整个 ALLDATA.BIN。

    Returns:
        ``[(模块名, 变体表偏移), ...]``；格式不合法时返回 None。
    """
    if len(blob) < 1:
        return None
    count = blob[0]
    if not (1 <= count <= 250):
        return None
    pos = 1
    out: List[Tuple[str, int]] = []
    for _ in range(count):
        if pos + 6 > len(blob):
            return None
        name_len = struct.unpack_from('<H', blob, pos)[0]
        if not (1 <= name_len <= 255) or pos + 2 + name_len + 4 > len(blob):
            return None
        raw = blob[pos + 2:pos + 2 + name_len]
        if not raw.endswith(b'\x00'):
            return None
        name = raw[:-1].decode('latin1')
        if not name or not all(32 <= ord(ch) < 127 for ch in name):
            return None
        out.append((name, struct.unpack_from('<I', blob, pos + 2 + name_len)[0]))
        pos += 2 + name_len + 4
    return out


def parse_variants(blob: bytes, off: int, end: int) -> Optional[List[Tuple[str, int]]]:
    """解析一个模块的变体表。

    布局：``[u32 count][u8 pad]`` + N × ``[u16 len][name\\0][u32 ptr]``，
    **记录之间有 4 字节间隙，末条没有**。

    Args:
        blob: 整个 ALLDATA.BIN。
        off: 变体表起始偏移。
        end: 变体表上界（下一模块的偏移）。

    Returns:
        ``[(变体名, 变体段偏移), ...]``；格式不合法时返回 None。
    """
    if off + 5 > len(blob):
        return None
    count = struct.unpack_from('<I', blob, off)[0]
    if not (1 <= count <= 5000):
        return None
    pos = off + 5
    out: List[Tuple[str, int]] = []
    for i in range(count):
        if pos + 2 > end:
            return None
        name_len = struct.unpack_from('<H', blob, pos)[0]
        if not (1 <= name_len <= 255) or pos + 2 + name_len + 4 > end:
            return None
        raw = blob[pos + 2:pos + 2 + name_len]
        if not raw.endswith(b'\x00'):
            return None
        name = raw[:-1].decode('latin1')
        if not name or not all(32 <= ord(ch) < 127 for ch in name):
            return None
        out.append((name, struct.unpack_from('<I', blob, pos + 2 + name_len)[0]))
        # 记录间 4 字节间隙；末条无间隙（表紧接下一模块）。
        pos += 2 + name_len + 4 + (4 if i < count - 1 else 0)
    return out


def parse_chain_segment(seg: bytes, pre_len: int, suf_len: int) -> Optional[List[Record]]:
    """解析一个子段为 ``[7B pre][u16 len][name\\0][suf]`` 记录序列。

    只有**恰好消费完整个子段**才返回，否则返回 None（宁可放弃也不产出脏记录）。

    Args:
        seg: 子段字节。
        pre_len: 前缀长度。
        suf_len: 后缀长度。

    Returns:
        ``[(prefix, chain, suffix), ...]``；无法恰好消费时返回 None。
    """
    if len(seg) < 4:
        return None
    count = struct.unpack_from('<I', seg, 0)[0]
    if not (1 <= count <= 100000):
        return None
    pos = 4
    out: List[Record] = []
    for _ in range(count):
        if pos + pre_len + 2 > len(seg):
            return None
        pre = seg[pos:pos + pre_len]
        name_len = struct.unpack_from('<H', seg, pos + pre_len)[0]
        if not (1 <= name_len <= 255):
            return None
        name_end = pos + pre_len + 2 + name_len
        if name_end + suf_len > len(seg):
            return None
        raw = seg[pos + pre_len + 2:name_end]
        if not raw.endswith(b'\x00'):
            return None
        if not all(32 <= c < 127 for c in raw[:-1]):
            return None
        out.append((pre, raw[:-1].decode('latin1'),
                    seg[name_end:name_end + suf_len]))
        pos = name_end + suf_len
    return out if pos == len(seg) else None


def extract(decoded_dir: Path) -> Tuple[Dict, Counter]:
    """从 decoded 目录的全部 ALLDATA.BIN 提取真值。

    Args:
        decoded_dir: 含 ``*_ALLDATA.BIN`` 的目录。

    Returns:
        ``(truth, stats)``。truth 形如
        ``{platform: {module: {variant: {chain: [[byte, bit, prefixHex], ...]}}}}``。

    Raises:
        SystemExit: 目录不存在或没有任何 ALLDATA.BIN。
    """
    if not decoded_dir.is_dir():
        raise SystemExit(f'FATAL: decoded BIN 目录不存在: {decoded_dir}')
    bins = sorted(decoded_dir.glob('*_ALLDATA.BIN'))
    if not bins:
        raise SystemExit(f'FATAL: 目录内没有 *_ALLDATA.BIN: {decoded_dir}')

    truth: Dict[str, Dict[str, Dict[str, Dict[str, List[List]]]]] = {}
    stats: Counter = Counter()

    for bin_path in bins:
        platform = bin_path.name.split('_')[0]
        blob = bin_path.read_bytes()
        mods = parse_modules(blob)
        if mods is None:
            stats['module_index_fail'] += 1
            continue
        stats['modules'] += len(mods)

        # pass 1：收集全部变体 ptr，用于确定 pools[4] 的上界（下一变体）。
        variants_by_mod: Dict[int, List[Tuple[str, int]]] = {}
        for i, (_, off) in enumerate(mods):
            nxt = mods[i + 1][1] if i + 1 < len(mods) else len(blob)
            table = parse_variants(blob, off, nxt)
            if table is None:
                table = parse_variants(blob, off, len(blob))
            variants_by_mod[i] = table or []
            stats['variants'] += len(variants_by_mod[i])

        ptrs = sorted({p for v in variants_by_mod.values() for _, p in v})

        for i, (mod_name, _) in enumerate(mods):
            for var_name, var_ptr in variants_by_mod[i]:
                nxt_ptr = min((p for p in ptrs if p > var_ptr), default=len(blob))
                if var_ptr + 20 > len(blob):
                    stats['variant_ptr_oob'] += 1
                    continue
                pools = struct.unpack_from('<5I', blob, var_ptr)
                # 逐 pool 判定有效性：只有落在 (var_ptr, nxt_ptr) 且严格递增的才当作段偏移，
                # 其余非零值视为该段为空。
                #
                # 旧格式平台（9X6/9X7/E1）的 pools 布局与新格式（9X1 等）不同：
                #   pools[3] 是递增**序号**（0x1/0x2/0x3 …），不是偏移；
                #   pools[4] 指向文件后部的**全局共享区**（超出本变体段、但仍在文件内）。
                # 早先「任一非零 pool 越界就整变体 reject」会把这些平台整个丢掉：
                # 9X6 只剩 10 条、9X7/E1 直接 0 条，真值表因此严重不完整，
                # 导致我方这三个平台的 21,598 条条目完全无法被门禁验证。
                #
                # 新判据是旧判据的严格超集：旧判据通过的变体，其全部 pool 都落在
                # (var_ptr, nxt_ptr) 且单调递增，eff 必等于 pools，既有真值逐条不变。
                eff: List[int] = []
                last = var_ptr
                for x in pools:
                    if x != 0 and var_ptr < x < nxt_ptr and x > last:
                        eff.append(x)
                        last = x
                    else:
                        if x != 0:
                            stats['pool_dropped'] += 1
                        eff.append(0)
                pools = tuple(eff)

                for seg_idx in range(5):
                    seg_start = pools[seg_idx]
                    if seg_start == 0:
                        stats[f'seg{seg_idx}_empty'] += 1
                        continue
                    # 上界 = 下一个非零 pool；没有则取下一变体 ptr。
                    seg_end = nxt_ptr
                    for k in range(seg_idx + 1, 5):
                        if pools[k] != 0:
                            seg_end = pools[k]
                            break
                    if seg_end <= seg_start:
                        stats[f'seg{seg_idx}_empty'] += 1
                        continue
                    layout = SEG_LAYOUTS.get(seg_idx)
                    if layout is None:
                        stats[f'seg{seg_idx}_skipped'] += 1
                        continue
                    recs = parse_chain_segment(
                        blob[seg_start:seg_end], layout[0], layout[1])
                    if recs is None:
                        stats[f'seg{seg_idx}_unparsed'] += 1
                        continue
                    stats[f'seg{seg_idx}_parsed'] += 1

                    bit_pos = SEG_BIT_POS[seg_idx]
                    for pre, chain, suf in recs:
                        if len(pre) < 7 or len(suf) <= max(1, bit_pos):
                            stats['record_short'] += 1
                            continue
                        # ★ 2026-12-14：补 readSid / writeSid / lid，形成**模块·变体级**真值。
                        #   写服务有两个存放位且互补：b[1] ∈ {00,2E,3B} 时 b[2] 恒 0（884,587 条）；
                        #   b[1] ∉ 该集合（0x10/0x04/0x07）时 b[2] 恒 2E/3B（2,458 条）。
                        #   故 writeSid = b[2] 非零取 b[2]，否则 b[1]。
                        #   lid 沿用门禁口径 (pre[4]<<8)|pre[3]，与 u32LE@pre+3 等价。
                        _w = pre[2] if pre[2] != 0 else pre[1]
                        _l = (pre[4] << 8) | pre[3]
                        entry = [suf[1], suf[bit_pos], pre.hex(), pre[0], _w, _l]
                        truth.setdefault(platform, {}) \
                             .setdefault(mod_name, {}) \
                             .setdefault(var_name, {}) \
                             .setdefault(chain, []).append(entry)
                        stats['records'] += 1
                        stats[f'readsid_0x{pre[0]:02x}'] += 1

    return truth, stats


def main() -> int:
    """CLI 入口。"""
    ap = argparse.ArgumentParser(description='ALLDATA → DID 真值提取')
    ap.add_argument('--decoded-dir', type=Path,
                    default=Path(os.environ.get('ALLDATA_DECODED_DIR',
                                                str(DEFAULT_DECODED))))
    ap.add_argument('--stats-only', action='store_true', help='只打印统计，不写盘')
    args = ap.parse_args()

    truth, stats = extract(args.decoded_dir)

    print(f'decoded dir : {args.decoded_dir}')
    print(f'modules     : {stats["modules"]}')
    print(f'variants    : {stats["variants"]}')
    print(f'records     : {stats["records"]}')
    print('子段统计:')
    for idx in range(5):
        print(f'  pools[{idx}] parsed={stats[f"seg{idx}_parsed"]} '
              f'empty={stats[f"seg{idx}_empty"]} '
              f'unparsed={stats[f"seg{idx}_unparsed"]} '
              f'skipped={stats[f"seg{idx}_skipped"]}')
    print(f'pools_reject: {stats["pools_reject"]}')
    print('readSid 分布:')
    for key in sorted(k for k in stats if k.startswith('readsid_')):
        print(f'  {key[8:]}: {stats[key]}')

    if args.stats_only:
        return 0

    TRUTH_OUT.write_text(
        json.dumps(truth, ensure_ascii=False, sort_keys=True, separators=(',', ':')),
        encoding='utf-8')
    size_mb = TRUTH_OUT.stat().st_size / (1024 * 1024)
    print(f'\n→ {TRUTH_OUT.relative_to(ROOT)}  ({size_mb:.1f} MB)')
    return 0


if __name__ == '__main__':
    sys.exit(main())
