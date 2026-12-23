#!/usr/bin/env python3
"""export-drivelinks-v3.py — 把 PORSCHE_DRIVELINKS.BIN 全量解成「模块 → 行 → 记录 → 候选/模板」。

为什么这个工具：
  参考诊断仪进模块 = 选行 → 取记录 → 0/1 帧绑定。schemaVersion 5 把“结构定位”和
  “字段解码”分开：目录/块/行/记录指针全量且可追溯；只有完整验证的载荷才标 decoded。
  0x1000 解四元组，0x1005 解完整 u32 数组，0x1001/0x1002 解 u16 count +
  count×14B 原始条目；0x1010 保留完整原始描述符（业务语义未解）。

结构（逐指令依据见 RE-DISCOVERY-20261110 §1/§2）：
  目录 8B/条  [u32 sysId][u32 blockOffset]，sysId==0x7FFFFFFF 结束
  block       [u8 count][count × 6B [u16 blockKey][u32 addrBlock]]
  addrBlock   [4B prefix][u8 rowCount][u8 candidateCount][candidateCount×u32][rowCount×11B]
              特例：首字节 0x1d 时 +4 为 u32 state，rowCount/candidateCount 从 +8 开始
  行 11B      [u8 idx][u16 internal][u16 flags][u32 cmdptr][u16 mode]
  记录        [u16 mode][u8 tag][u8 n][u32 × n] 之后按记录自己的 mode 分派

用法：
  python3 tools/export-drivelinks-v3.py            # 生成 data/drivelinks-v3.json + 覆盖率报告
  python3 tools/export-drivelinks-v3.py --check    # 锚点 + 声明行数/未知行结构自检
  python3 tools/verify-drivelinks-v3-completeness.py  # 独立 BIN/MAP/v3/bind-plan 对账
"""
import bisect
import hashlib
import json
import struct
import subprocess
import sys
from collections import Counter
from pathlib import Path

from reference_paths import reference_file

ROOT = Path(__file__).resolve().parents[1]
DL = reference_file('decoded', 'PORSCHE_DRIVELINKS.BIN')
OUT = ROOT / 'data' / 'drivelinks-v3.json'
SMALL_DL = ROOT / 'data' / 'drivelinks.json'


# ────────────────────────────────────────────────────────────────
# ★ 2026-11-13 T03-f：seed/key 生产链证据字段 modeVerified
#
# 语义 = 「记录复合 u32 的低字节（mode/state）确能铸造出包内 SO 绑定的 provider」。
# 必须同时满足 JS resolveKey 可算、SO oracle 向量一致、manifest 字节签名绑定通过。
# mode 0x1D 还要求当前 ECU 的 DRIVELINKS rec+4 state 唯一且非缺失；否则保持 false。
# ────────────────────────────────────────────────────────────────
MODE_VERIFY_JS = (
    "import { makeResolverProvider } from './src/seedkey-resolver.js';"
    "import { seedKeyProviderVerified } from './src/seedkey.js';"
    "const combos = JSON.parse(process.argv[1]);"
    "const out = combos.map(({mode, state}) => {"
    "  const ctx = {};"
    "  if (mode === 0x1d) {"
    "    if (!Number.isInteger(state) || state < 0 || state > 0xffffffff) return false;"
    "    ctx.state = state >>> 0;"
    "  }"
    "  try { return seedKeyProviderVerified(makeResolverProvider(mode, ctx)); }"
    "  catch (e) { return false; }"
    "});"
    "process.stdout.write(JSON.stringify(out));"
)


def verified_provider_combos(combos):
    """实跑运行时 provider 工厂，返回每个 (mode, state) 是否有 SO 向量绑定。"""
    proc = subprocess.run(
        ['node', '--input-type=module', '-e', MODE_VERIFY_JS, json.dumps(combos)],
        cwd=str(ROOT), capture_output=True, text=True, check=True,
    )
    return [bool(x) for x in json.loads(proc.stdout.strip() or '[]')]


def annotate_mode_verified(doc):
    """就地把 modeVerified 写进 drivelinks.json 文档的每条记录（仅该字段）。"""
    rows = [r for arr in doc.get('ecu', {}).values() for r in arr]
    modes = sorted({
        int(r['mode']) for r in rows
        if isinstance(r.get('mode'), int) and r['mode'] != 0x1d
    })
    states = sorted({
        int(r['state']) for r in rows
        if r.get('mode') == 0x1d and isinstance(r.get('state'), int)
        and 0 <= r['state'] <= 0xffffffff
    })
    combos = [{'mode': m} for m in modes] + [{'mode': 0x1d, 'state': s} for s in states]
    verdicts = verified_provider_combos(combos)
    verified_modes = {m for m, ok in zip(modes, verdicts[:len(modes)]) if ok}
    verified_states = {s for s, ok in zip(states, verdicts[len(modes):]) if ok}
    true_count = 0
    for arr in doc.get('ecu', {}).values():
        rows1d = [r for r in arr if r.get('mode') == 0x1d]
        rows1d_states = [r.get('state') for r in rows1d]
        state_ok = bool(rows1d) and all(
            isinstance(v, int) and 0 <= v <= 0xffffffff for v in rows1d_states
        ) and len(set(rows1d_states)) == 1
        state_val = (int(rows1d_states[0]) & 0xffffffff) if state_ok else None
        for r in arr:
            if r.get('mode') == 0x1d:
                is_verified = state_ok and state_val in verified_states
            else:
                is_verified = r.get('mode') in verified_modes
            r['modeVerified'] = bool(is_verified)
            if is_verified:
                true_count += 1
    doc.setdefault('stats', {})['modeVerified'] = {
        'true': true_count,
        'false': len(rows) - true_count,
        'verifiedModes': sorted(verified_modes),
        'verifiedMode1DStates': sorted(verified_states),
        'policy': 'resolveKey(mode,seed,{state}) + SO oracle vectors + seedKeyProviderVerified(makeResolverProvider(...))；0x1D 需每 ECU 唯一 DRIVELINKS rec+4 state',
        'source': 'src/seedkey-resolver.js + src/seedkey.js + tools/seedkey-provider-manifest.json + PORSCHE_DRIVELINKS 记录复合低字节/state',
        'repro': 'python3 tools/export-drivelinks-v3.py --annotate-mode-verified',
    }
    return true_count, len(rows)


def annotate_drivelinks_file():
    """独立复跑入口：读 data/drivelinks.json → 写回带 modeVerified 的版本。"""
    doc = json.loads(SMALL_DL.read_text(encoding='utf-8'))
    true_count, total = annotate_mode_verified(doc)
    SMALL_DL.write_text(json.dumps(doc, ensure_ascii=False, separators=(',', ':')), encoding='utf-8')
    print(f'data/drivelinks.json: modeVerified=true {true_count}/{total} 条'
          f'（未验证 {total - true_count} 条回落名字分发）')
    return 0

# 已证锚点：sysId → (internal, 说明)。用来确认解析没跑偏。
ANCHORS = {
    0x0B13: (0x04CB, 'PASM  tx 0x7D0'),
    0x0B12: (0x04C1, 'PDC   tx 0x7CF'),
    0x0B01: (0x0538, 'DME   tx 0x7E0'),
    0x0B08: (0x026B, 'IC    地址未决'),
    0x0E02: (0x0192, 'PDK   0x0102 块 / 请求键 0x00000192'),
    0x0E44: (0x0192, 'Waehlhebel 0x0102 块 / 请求键 0x00000192'),
}


def parse_directory(dl):
    """目录 → [(sysId, blockOffset)]"""
    out, i = [], 0
    while i + 8 <= len(dl):
        sys_id, off = struct.unpack_from('<II', dl, i)
        if sys_id == 0x7FFFFFFF:
            break
        out.append((sys_id, off))
        i += 8
    return out


# 原厂 Xml_GetDriveLinksAddress@libPORSCHE_FILE.so:0x18A6C 只特判首字节 0x1D；
# 普通块直接读 addrBlock+4 的 count，再按 11B 行读取 A/B/C，不按 magic 分派。
# 0x0304/0x0000 之外，原包还有 0x0102：25 个目录块，覆盖 0x0C/0x0D/0x0E 的
# Tiptronic 与 Waehlhebel。旧导出器自创 magic 白名单，导致 #31 整块丢失。
VALID_MODES = (0x1000, 0x1001, 0x1002, 0x1005, 0x1010)
PLACEHOLDER_MODE = 0xFFFF
DESCRIPTOR_0X1010_BYTES = 0x230


def _hex_bytes(raw):
    return raw.hex(' ')


def parse_block(dl, ab):
    """addrBlock → (state, rows, header)，严格按原生读取顺序解出。

    Xml_GetDriveLinksAddress 读取首字节：0x1D 时先保存 +4 的 state 并从 +8 继续，
    其余从 +4 继续。随后读 1 字节行数、1 字节 SpecArray 候选数、候选 u32 数组，
    最后读行数×11B。因此 0x28D3 的 +4=0x14、+5=0x01 是普通原厂路径的
    rowCount=20 / candidateCount=1，不是推断出来的扩展头。
    """
    if ab < 0 or ab + 6 > len(dl):
        return None, [], {'kind': 'out-of-range', 'bytes': 0}
    first = dl[ab]
    state = None
    if first == 0x1D:
        if ab + 10 > len(dl):
            return None, [], {'kind': 'special-truncated', 'bytes': 0}
        group = struct.unpack_from('<H', dl, ab)[0]
        magic = struct.unpack_from('<H', dl, ab + 2)[0]
        state = struct.unpack_from('<I', dl, ab + 4)[0]
        count_off = ab + 8
        kind = 'special-0x1d'
    else:
        group, magic = struct.unpack_from('<HH', dl, ab)
        count_off = ab + 4
        kind = 'normal'
    if count_off + 2 > len(dl):
        return None, [], {'kind': 'count-truncated', 'bytes': 0}
    count = dl[count_off]
    candidate_count = dl[count_off + 1]
    q = count_off + 2
    candidates = []
    if candidate_count > 32 or q + 4 * candidate_count > len(dl):
        return None, [], {'kind': 'specarray-truncated', 'bytes': 0,
                          'declaredRows': count, 'candidateCount': candidate_count}
    for i in range(candidate_count):
        candidates.append(f'0x{struct.unpack_from("<I", dl, q + 4 * i)[0]:08X}')
    q += 4 * candidate_count
    if kind == 'normal' and candidate_count:
        kind = 'normal-with-specarray'
    header = {'kind': kind, 'bytes': q - ab, 'group': group, 'magic': magic,
              'count': count, 'candidateCount': candidate_count,
              'blockCandidates': candidates}
    if state is not None:
        header['state'] = state
    rows = []
    for _ in range(min(count, 512)):      # 上限只防异常文件拖死；超限会进入诊断
        if q + 11 > len(dl):
            break
        idx = dl[q]
        internal, flags, cmdptr, mode = struct.unpack_from('<HHIH', dl, q + 1)
        if mode in VALID_MODES:
            row_status = 'active'
        elif mode == PLACEHOLDER_MODE:
            row_status = 'placeholder'
        else:
            row_status = 'unsupported-mode'
        rows.append({'idx': idx, 'internal': internal, 'flags': flags,
                     'bindKey': (flags << 16) | internal,
                     'cmdptr': cmdptr, 'mode': mode, 'rowOff': q,
                     'rowStatus': row_status})
        q += 11
    header['parsedRows'] = len(rows)
    return state, rows, header


def _finish_record(dl, rec, raw_end, layout_status, error=None):
    """附加可复核的原始区间、长度与哈希；绝不把不完整解析标成已解码。"""
    raw_end = max(rec['off'], min(int(raw_end), len(dl)))
    raw = dl[rec['off']:raw_end]
    rec['layoutStatus'] = layout_status
    rec['rawRange'] = {'off': rec['off'], 'len': len(raw)}
    rec['rawSha256'] = hashlib.sha256(raw).hexdigest()
    rec['rawHex'] = _hex_bytes(raw)
    if error:
        rec['error'] = error
    return rec


def parse_record(dl, off, raw_limit):
    """解析绑定所需的记录头/SpecArray；载荷只在其完整形态有证据时解码。"""
    if off + 4 > len(dl):
        return {'mode': None, 'tag': None, 'n': None, 'off': off, 'decoded': False,
                'layoutStatus': 'invalid', 'error': 'header-out-of-range',
                'rawRange': {'off': off, 'len': 0}, 'rawSha256': None, 'rawHex': ''}
    mode, tag, n = struct.unpack_from('<HBB', dl, off)
    rec = {'mode': mode, 'tag': tag, 'n': n, 'off': off, 'decoded': False}
    if mode not in VALID_MODES:
        return _finish_record(dl, rec, min(off + 16, len(dl)), 'invalid', 'not-a-record')
    pos = off + 4
    if n > 32:
        return _finish_record(dl, rec, min(pos, len(dl)), 'invalid', f'n 异常 {n}')
    cand_end = pos + 4 * n
    if cand_end > len(dl):
        return _finish_record(dl, rec, len(dl), 'invalid', 'SpecArray 越界')
    rec['candidates'] = [f'0x{struct.unpack_from("<I", dl, pos + 4 * i)[0]:08X}' for i in range(n)]
    rec['payloadOffset'] = cand_end
    if mode == 0x1000:
        end = cand_end + 16
        if end > len(dl):
            return _finish_record(dl, rec, len(dl), 'truncated', 'quad 越界')
        rec['quad'] = [f'0x{struct.unpack_from("<I", dl, cand_end + 4 * i)[0]:08X}' for i in range(4)]
        rec['decoded'] = True
        return _finish_record(dl, rec, end, 'decoded')
    if mode == 0x1005:
        if cand_end + 2 > len(dl):
            return _finish_record(dl, rec, len(dl), 'truncated', 'countField 越界')
        cnt = struct.unpack_from('<H', dl, cand_end)[0]
        rec['countField'] = cnt
        end = cand_end + 2 + 4 * cnt
        if cnt > 512 or end > len(dl):
            return _finish_record(dl, rec, len(dl), 'truncated', f'u32Array 越界 count={cnt}')
        rec['u32Array'] = [f'0x{struct.unpack_from("<I", dl, cand_end + 2 + 4 * i)[0]:08X}'
                           for i in range(cnt)]
        rec['decoded'] = True
        return _finish_record(dl, rec, end, 'decoded')
    if mode in (0x1001, 0x1002):
        # Xml_GetDriveLinksData 对 0x1001/0x1002 读取 u16 count，再连续读取
        # count×14B；原厂长度由 count 决定，不以下一个 cmdptr 为边界。记录可以
        # 与前一条大记录重叠，仍按各自的 cmdptr 独立进入原厂消费路径。
        if cand_end + 2 > len(dl):
            return _finish_record(dl, rec, len(dl), 'truncated', 'countField 越界')
        cnt = struct.unpack_from('<H', dl, cand_end)[0]
        rec['countField'] = cnt
        end = cand_end + 2 + 14 * cnt
        if cnt > 512 or end > len(dl):
            return _finish_record(dl, rec, len(dl), 'truncated', f'records14 越界 count={cnt}')
        rec['records14'] = [dl[cand_end + 2 + 14 * i:cand_end + 2 + 14 * (i + 1)].hex(' ')
                            for i in range(cnt)]
        rec['decoded'] = True
        rec['decoder'] = 'count-u16-plus-records14'
        return _finish_record(dl, rec, end, 'decoded')
    # mode == 0x1010：0x230 条目描述符尚无逐字段语义，完整保留原始载荷。
    end = min(len(dl), cand_end + DESCRIPTOR_0X1010_BYTES)
    rec['payloadHex'] = _hex_bytes(dl[cand_end:end])
    rec['payloadLength'] = end - cand_end
    rec['decoded'] = False
    rec['decoder'] = 'todo-0x1010'
    err = None if end - cand_end == DESCRIPTOR_0X1010_BYTES else 'descriptor-truncated'
    return _finish_record(dl, rec, end, 'opaque' if err is None else 'truncated', err)


def main():
    if '--annotate-mode-verified' in sys.argv:
        return annotate_drivelinks_file()
    check_only = '--check' in sys.argv
    dl = DL.read_bytes()
    source_sha256 = hashlib.sha256(dl).hexdigest()
    dirc = parse_directory(dl)

    all_rows = []
    blocks = []
    rejected_entries = []
    directory_raw_total = 0
    directory_accepted_total = 0
    # RE-GAPVERIFY §2：目录 count 可能把邻块头多算一项，容量以相邻 blockOff 间距为准。
    block_offs = sorted({off for _, off in dirc})
    for sys_id, boff in dirc:
        if boff >= len(dl):
            rejected_entries.append({'sysId': f'0x{sys_id:04x}', 'directoryOffset': boff,
                                     'reason': 'directory-out-of-range'})
            continue
        raw_cnt = dl[boff]
        directory_raw_total += raw_cnt
        j = bisect.bisect_right(block_offs, boff)
        span = (block_offs[j] - boff) if j < len(block_offs) else (len(dl) - boff)
        max_n = max((span - 1) // 6, 0)
        accepted_cnt = min(raw_cnt, max_n, 64)
        directory_accepted_total += accepted_cnt
        if raw_cnt > accepted_cnt:
            for k in range(accepted_cnt, min(raw_cnt, 64)):
                er = boff + 1 + 6 * k
                bk0, ab0 = (struct.unpack_from('<HI', dl, er) if er + 6 <= len(dl)
                            else (None, None))
                item = {'sysId': f'0x{sys_id:04x}', 'directoryOffset': boff,
                        'rawCount': raw_cnt, 'span': span, 'maxEntries': max_n,
                        'rejectedIndex': k, 'reason': 'count-overlaps-next-directory-block'}
                if bk0 is not None:
                    item['decodedBlockKey'] = f'0x{bk0:04x}'
                    item['decodedAddrBlock'] = ab0
                rejected_entries.append(item)
        q = boff + 1
        for k in range(accepted_cnt):
            if q + 6 > len(dl):
                break
            bk, ab = struct.unpack_from('<HI', dl, q)
            q += 6
            if (bk >> 8) != (sys_id & 0xff):
                rejected_entries.append({'sysId': f'0x{sys_id:04x}', 'directoryOffset': boff,
                                         'index': k, 'blockKey': f'0x{bk:04x}',
                                         'reason': 'block-key-high-byte-ne-sysid-low-byte'})
                continue
            state, rows, header = parse_block(dl, ab)
            blocks.append({'sysId': sys_id, 'directoryOffset': boff, 'blockKey': bk,
                           'addrBlock': ab, 'state': state, 'header': header, 'rows': rows})
            for r in rows:
                r['sysId'] = sys_id
                r['blockKey'] = bk
                all_rows.append(r)

    # raw_limit 只用于不透明载荷留证；绝不拿下一个 cmdptr 当已解布局的截断依据。
    ptrs = sorted({r['cmdptr'] for r in all_rows if 0 < r['cmdptr'] < len(dl)})
    next_ptr = {p: (ptrs[i + 1] if i + 1 < len(ptrs) else p + 0x400) for i, p in enumerate(ptrs)}
    rec_cache = {}
    for r in all_rows:
        p = r['cmdptr']
        if not p or p >= len(dl):
            r['record'] = None
            r['recordBindingStatus'] = 'invalid-pointer'
            r['bindingFieldsVerified'] = False
            r['requestKeyEligible'] = r['rowStatus'] == 'active'
            continue
        if p not in rec_cache:
            rec_cache[p] = parse_record(dl, p, next_ptr[p])
        base = rec_cache[p]
        # 行内保留消费者需要的紧凑记录视图；大块原始证据按 cmdptr 去重放顶层 records。
        evidence_only = {'rawRange', 'rawSha256', 'rawHex', 'payloadHex'}
        view = {k: v for k, v in base.items() if k not in evidence_only}
        header_valid = base.get('mode') in VALID_MODES and 'candidates' in base
        if r['rowStatus'] == 'placeholder':
            binding_status = 'placeholder-row'
        elif r['rowStatus'] == 'inferred-layout':
            binding_status = 'inferred-layout-unverified'
        elif r['rowStatus'] != 'active':
            binding_status = 'unsupported-row-mode'
        elif not header_valid:
            binding_status = 'invalid-record-header'
        else:
            binding_status = 'verified'
        # 原厂 Xml_GetDriveLinksData 只按记录头自己的 mode 分派，从不把行 mode
        # 与记录 mode 做相等比较；两者可以合法地属于不同枚举域。
        view['rowMode'] = f'0x{r["mode"]:04x}'
        view['rowModeEqualsRecordMode'] = base.get('mode') == r['mode']
        view['bindingStatus'] = binding_status
        r['record'] = view
        r['recordBindingStatus'] = binding_status
        r['bindingFieldsVerified'] = binding_status == 'verified'
        r['requestKeyEligible'] = r['rowStatus'] == 'active'

    # 同一物理行被多个 sysId/变体共享，统计按 rowOff 去重。
    uniq = {}
    for r in all_rows:
        uniq.setdefault(r['rowOff'], r)
    urows = list(uniq.values())
    modes = Counter(r['record']['mode'] for r in urows if r.get('record'))
    ns = Counter(r['record']['n'] for r in urows if r.get('record'))
    decoded = Counter(bool(r['record'].get('decoded')) for r in urows if r.get('record'))
    active_rows = [r for r in all_rows if r['rowStatus'] == 'active']
    placeholder_rows = [r for r in all_rows if r['rowStatus'] == 'placeholder']
    active_urows = [r for r in urows if r['rowStatus'] == 'active']
    placeholder_urows = [r for r in urows if r['rowStatus'] == 'placeholder']
    inferred_urows = [r for r in urows if r['rowStatus'] == 'inferred-layout']
    binding_counts = Counter(r['recordBindingStatus'] for r in urows)
    layouts = Counter(x.get('layoutStatus') for x in rec_cache.values())
    headers = Counter(b['header']['kind'] for b in blocks)
    short_blocks = [b for b in blocks
                    if b['header'].get('parsedRows') != b['header'].get('count')]
    print(f'\n唯一行 {len(urows)}（有效 {len(active_urows)} + 占位 {len(placeholder_urows)}） / '
          f'总行 {len(all_rows)}（有效 {len(active_rows)} + 占位 {len(placeholder_rows)}）')

    fails = []
    for sid, (internal, note) in ANCHORS.items():
        hit = [r for r in all_rows if r['sysId'] == sid and r['internal'] == internal]
        if not hit:
            fails.append(f'{note}: sysId 0x{sid:04x} 缺 internal 0x{internal:04x} 行')
            continue
        rec = hit[0].get('record') or {}
        print(f'  ok  {note}: 行 internal=0x{internal:04x} mode=0x{rec.get("mode", 0):04X} '
              f'n={rec.get("n")} cands={rec.get("candidates")}')
    for b in short_blocks:
        h = b['header']
        fails.append(f'块 0x{b["sysId"]:04x}@0x{b["directoryOffset"]:x}→0x{b["addrBlock"]:x} '
                     f'声明 {h.get("count")} 行，仅读 {h.get("parsedRows")} 行')
    if any(r['rowStatus'] == 'unsupported-mode' for r in all_rows):
        fails.append('存在未登记的 row mode')
    print(f'\n行 {len(all_rows)} · 唯一 {len(urows)} · 目录块 {len(blocks)} · '
          f'记录指针 {len(rec_cache)} · mode {[(hex(k), v) for k, v in modes.most_common(7)]}')
    print(f'记录布局: {dict(layouts)} · 绑定字段: {dict(binding_counts)}')
    print(f'候选数 n: {sorted(ns.items())} · 已解载荷: {dict(decoded)}')
    if fails:
        print('\n'.join('  FAIL ' + f for f in fails))
        return 1
    if check_only:
        print('\n自检通过')
        return 0

    ecu = {}
    for b in blocks:
        key = f'0x{b["sysId"]:04x}'
        e = ecu.setdefault(key, {'blocks': []})
        h = b['header']
        hout = {'kind': h['kind'], 'bytes': h.get('bytes', 0),
                'group': h.get('group'), 'magic': h.get('magic'),
                'declaredRows': h.get('count'),
                'parsedRows': h.get('parsedRows', len(b['rows']))}
        for extra_key in ('candidateCount', 'blockCandidates', 'state'):
            if extra_key in h:
                hout[extra_key] = h[extra_key]
        e['blocks'].append({
            'blockKey': f'0x{b["blockKey"]:04x}',
            'addrBlock': b['addrBlock'],
            'directoryOffset': b['directoryOffset'],
            'state': b['state'],
            'specialHeader': h['kind'] == 'special-0x1d',
            'header': hout,
            'rows': [{
                'idx': r['idx'], 'internal': f'0x{r["internal"]:04x}',
                'flags': f'0x{r["flags"]:04x}', 'bindKey': f'0x{r["bindKey"]:08X}',
                'mode': f'0x{r["mode"]:04x}', 'cmdptr': f'0x{r["cmdptr"]:04x}',
                'rowOff': r['rowOff'], 'rowStatus': r['rowStatus'],
                'requestKeyEligible': r['requestKeyEligible'],
                'recordBindingStatus': r['recordBindingStatus'],
                'bindingFieldsVerified': r['bindingFieldsVerified'],
                'record': r['record'],
            } for r in b['rows']],
        })
    valid_record_headers = sum(
        1 for x in rec_cache.values()
        if x.get('mode') in VALID_MODES and 'candidates' in x
    )
    doc = {
        'schemaVersion': 5,
        'source': 'PORSCHE_DRIVELINKS.BIN (decoded) — 目录→块→行→记录 全量，未知行显式保留',
        'sourceFile': {'name': 'PORSCHE_DRIVELINKS.BIN', 'bytes': len(dl), 'sha256': source_sha256},
        'note': 'bindKey = 参考诊断仪绑定入参 A（flags<<16|internal）；candidates = SpecArray；'
                'decoded 只表示完整载荷已按原生消费者结构化；行 mode 与记录 mode 分属不同字段，'
                '绑定按记录头验证；opaque 保留完整原始区间；无效记录头继续 fail-closed',
        'stats': {
            'directoryEntriesRaw': directory_raw_total,
            'directoryEntriesAccepted': directory_accepted_total,
            'directoryEntriesRejected': len(rejected_entries),
            'blocks': len(blocks), 'headerKinds': dict(headers),
            'rows': len(all_rows), 'uniqueRows': len(urows),
            'effectiveRows': len(active_rows), 'effectiveUniqueRows': len(active_urows),
            'placeholderRows': len(placeholder_rows), 'placeholderUniqueRows': len(placeholder_urows),
            'inferredRows': len(all_rows) - len(active_rows) - len(placeholder_rows),
            'inferredUniqueRows': len(inferred_urows),
            'recordPointers': len(rec_cache), 'records': valid_record_headers,
            'modes': {f'0x{k:04x}': v for k, v in modes.items()},
            'nHistogram': {str(k): v for k, v in sorted(ns.items())},
            'decoded': {'true': decoded.get(True, 0), 'false': decoded.get(False, 0)},
            'recordLayouts': dict(layouts),
            'bindingStatus': dict(binding_counts),
        },
        'diagnostics': {'rejectedDirectoryEntries': rejected_entries},
        'records': {f'0x{off:x}': rec for off, rec in sorted(rec_cache.items())},
        'ecu': ecu,
    }
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(doc, ensure_ascii=False, indent=1), encoding='utf-8')
    print(f'\n写出 {OUT.relative_to(ROOT)}  {OUT.stat().st_size / 1024:.0f}KB · {len(ecu)} 个 ECU')
    return 0


if __name__ == '__main__':
    sys.exit(main())
