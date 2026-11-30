#!/usr/bin/env python3
"""Build and apply coding-v2 DID evidence from the package-local 9X1 ALLDATA.

The v2-only rows have readSid=0x22 and a low-byte-only LID. The original
9X1_ALLDATA coding pool contains their complete 7-byte UDS prefixes:

    22 2E 00 <u32 LE pid> -> DID = pid & 0xffff

This tool is dry-run by default. With --apply it writes:
  - tools/coding-did-v2-evidence.json
  - tools/coding-did-truth.json
  - data/coding-v2.json

It never writes the source BIN or the 03/04 evidence products.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import re
import struct
from collections import Counter, defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
WORKSPACE = ROOT.parent
SOURCE_REL = '02-431-original/decoded/9X1_ALLDATA.BIN'
SOURCE_PATH = WORKSPACE / SOURCE_REL
EXPECTED_SOURCE_SHA = 'f32173d768ca9f8d2caf109bc7159fa43bde816f924fea5a91f1f202a2a76a2e'
EXPECTED_COUNT = 545
CODING_POOL = 2
EVIDENCE_REL = 'tools/coding-did-v2-evidence.json'
TRUTH_REL = 'tools/coding-did-truth.json'
CODING_V2_REL = 'data/coding-v2.json'

NAME_RE = re.compile(rb'0x[0-9A-Fa-f]{6,8}(?:\$0x[0-9A-Fa-f]{6,8})*\x00')


def sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def key_of(row: dict) -> tuple:
    return (row['module'], row['variant'], row['chain'], row['byte'], row['bit'])


def parse_modules(blob: bytes) -> list[dict]:
    count = blob[0]
    pos = 1
    modules = []
    for _ in range(count):
        if pos + 2 > len(blob):
            raise SystemExit('FATAL: truncated ALLDATA module index')
        name_len = struct.unpack_from('<H', blob, pos)[0]
        pos += 2
        raw = blob[pos:pos + name_len]
        pos += name_len
        if pos + 4 > len(blob):
            raise SystemExit('FATAL: truncated ALLDATA module pointer')
        ptr = struct.unpack_from('<I', blob, pos)[0]
        pos += 4
        if len(raw) != name_len or not raw.endswith(b'\x00'):
            raise SystemExit('FATAL: malformed ALLDATA module name')
        modules.append({'name': raw[:-1].decode('ascii'), 'ptr': ptr})
    return modules


def parse_variants(blob: bytes, module_ptr: int, module_end: int) -> list[dict]:
    if module_ptr + 5 > module_end:
        return []
    declared = struct.unpack_from('<I', blob, module_ptr)[0]
    pos = module_ptr + 5
    variants = []
    bad = 0
    for _ in range(min(declared * 3, 400)):
        if pos + 2 > module_end:
            break
        name_len = struct.unpack_from('<H', blob, pos)[0]
        raw = blob[pos + 2:pos + 2 + name_len]
        if (name_len == 0 or len(raw) != name_len or not raw.endswith(b'\x00')
                or not all(32 <= ch < 127 for ch in raw[:-1])):
            pos += 1
            bad += 1
            if bad > 200:
                break
            continue
        ptr_at = pos + 2 + name_len
        if ptr_at + 4 > module_end:
            break
        ptr = struct.unpack_from('<I', blob, ptr_at)[0]
        pos = ptr_at + 4
        bad = 0
        if ptr <= module_ptr or ptr + 20 > len(blob):
            continue
        variants.append({
            'name': raw[:-1].decode('ascii'),
            'ptr': ptr,
        })
    return variants


def parse_coding_candidates(blob: bytes) -> dict[tuple, list[dict]]:
    modules = parse_modules(blob)
    module_ptrs = sorted(m['ptr'] for m in modules)
    candidates: dict[tuple, list[dict]] = defaultdict(list)
    for module in modules:
        later = [ptr for ptr in module_ptrs if ptr > module['ptr']]
        module_end = min(later) if later else len(blob)
        for variant in parse_variants(blob, module['ptr'], module_end):
            pools = struct.unpack_from('<5I', blob, variant['ptr'])
            pool_start = pools[CODING_POOL]
            if pool_start == 0 or pool_start >= len(blob) or pool_start <= variant['ptr']:
                continue
            later_pools = [ptr for ptr in pools if ptr > pool_start]
            pool_end = min(later_pools) if later_pools else min(pool_start + 30000, module_end)
            if pool_end <= pool_start:
                continue
            for match in NAME_RE.finditer(blob, pool_start, pool_end):
                name_start = match.start()
                if name_start < pool_start + 9:
                    continue
                if struct.unpack_from('<H', blob, name_start - 2)[0] != len(match.group()):
                    continue
                suffix_start = name_start + len(match.group())
                if suffix_start + 8 > pool_end:
                    continue
                prefix_start = name_start - 9
                prefix = blob[prefix_start:name_start - 2]
                suffix = blob[suffix_start:suffix_start + 8]
                read_sid, write_sid = prefix[0], prefix[1]
                if read_sid != 0x22 or write_sid != 0x2e:
                    continue
                did = struct.unpack_from('<I', prefix, 3)[0] & 0xffff
                key = (
                    module['name'],
                    variant['name'],
                    match.group()[:-1].decode('ascii'),
                    suffix[1],
                    suffix[3],
                )
                candidates[key].append({
                    'module': key[0],
                    'variant': key[1],
                    'chain': key[2],
                    'byte': key[3],
                    'bit': key[4],
                    'readSid': read_sid,
                    'writeSid': write_sid,
                    'prefix': prefix.hex(' '),
                    'lid': did,
                    'did': did,
                    'express': f'0x{struct.unpack_from("<I", suffix, 4)[0]:08X}',
                    'source': {
                        'moduleOffset': module['ptr'],
                        'variantOffset': variant['ptr'],
                        'poolOffset': pool_start,
                        'recordOffset': name_start,
                        'prefixOffset': prefix_start,
                        'nameOffset': name_start,
                        'suffixOffset': suffix_start,
                    },
                })
    return candidates


def target_rows(coding_v2: dict, evidence: dict | None) -> list[dict]:
    by_id = {row['id']: row for row in coding_v2['params']}
    if evidence:
        targets = [by_id[row['id']] for row in evidence['rows']]
        if len(targets) != EXPECTED_COUNT:
            raise SystemExit(f'FATAL: evidence ids missing in coding-v2: {len(targets)}/{EXPECTED_COUNT}')
        return targets
    targets = [
        row for row in coding_v2['params']
        if row.get('readSid') == 0x22
        and row.get('writeSid') == 0x2e
        and isinstance(row.get('lid'), int)
        and row['lid'] <= 0xff
        and bool(row.get('writeBlockedReason'))
    ]
    if len(targets) != EXPECTED_COUNT:
        raise SystemExit(f'FATAL: expected {EXPECTED_COUNT} blocked coding-v2 rows, got {len(targets)}')
    return targets


def build_evidence(coding_v2: dict, blob: bytes, source_sha: str,
                   old_evidence: dict | None) -> dict:
    targets = target_rows(coding_v2, old_evidence)
    candidates = parse_coding_candidates(blob)
    rows = []
    for target in targets:
        key = key_of(target)
        matches = candidates.get(key, [])
        if not matches:
            raise SystemExit(f'FATAL: no coding-pool prefix for {target["id"]} key={key}')
        dids = sorted({row['did'] for row in matches})
        if len(dids) != 1:
            raise SystemExit(f'FATAL: conflicting coding-pool DIDs for {target["id"]}: {dids}')
        chosen = sorted(matches, key=lambda row: (
            row['source']['prefixOffset'], row['source']['poolOffset']))[0]
        rows.append({
            'id': target['id'],
            **key_fields(key),
            'readSid': chosen['readSid'],
            'writeSid': chosen['writeSid'],
            'oldLid': target['lid'],
            'lid': chosen['did'],
            'did': chosen['did'],
            'prefix': chosen['prefix'],
            'express': chosen['express'],
            'source': chosen['source'],
        })
    rows.sort(key=lambda row: row['id'])
    return {
        'schemaVersion': 1,
        'kind': 'coding-did-v2-evidence',
        'count': len(rows),
        'generatedFrom': {
            'file': SOURCE_REL,
            'sha256': source_sha,
            'pool': CODING_POOL,
            'poolName': 'coding',
            'prefixRule': 'last 7 bytes before u16 name length; readSid=0x22/writeSid=0x2E; did=u32LE(prefix,3)&0xffff',
            'generator': 'tools/apply-coding-did-v2-evidence.py',
        },
        'rows': rows,
    }


def key_fields(key: tuple) -> dict:
    return {
        'module': key[0],
        'variant': key[1],
        'chain': key[2],
        'byte': key[3],
        'bit': key[4],
    }


def apply_evidence(evidence: dict, truth: list[dict], coding_v2: dict) -> tuple[list[dict], dict, Counter]:
    stats = Counter()
    evidence_ids = {row['id'] for row in evidence['rows']}
    existing_truth = {
        key_of(row): row for row in truth if row.get('readSid') == 0x22
    }

    new_truth = list(truth)
    for row in evidence['rows']:
        key = key_of(row)
        if key in existing_truth:
            prior = existing_truth[key]
            prior_prefix = bytes.fromhex(prior['prefix'])
            prior_did = struct.unpack_from('<I', prior_prefix, 3)[0] & 0xffff
            if (prior_prefix != bytes.fromhex(row['prefix'])
                    or prior_did != row['did']
                    or prior.get('readSid') != row['readSid']
                    or prior.get('writeSid') != row['writeSid']):
                raise SystemExit(f'FATAL: evidence conflicts with existing truth: {row["id"]}')
            stats['truth_existing'] += 1
            continue
        new_truth.append({
            **key_fields(key),
            'express': row['express'],
            'lid': row['did'],
            'readSid': row['readSid'],
            'writeSid': row['writeSid'],
            'prefix': row['prefix'],
            'source': EVIDENCE_REL,
        })
        existing_truth[key] = row
        stats['truth_added'] += 1

    by_id = {row['id']: row for row in coding_v2['params']}
    for evidence_row in evidence['rows']:
        row = by_id[evidence_row['id']]
        if key_of(row) != key_of(evidence_row):
            raise SystemExit(f'FATAL: coding-v2 key changed for {row["id"]}')
        was_blocked = (
            row.get('sidPairOk') is False
            or bool(row.get('writeBlockedReason'))
            or row.get('provable') == 'OUR_DESIGN/derived'
        )
        if row['lid'] != evidence_row['did']:
            stats['lid_changed'] += 1
        row['lid'] = evidence_row['did']
        row['sidPairOk'] = True
        row.pop('writeBlockedReason', None)
        if row.get('provable') == 'OUR_DESIGN/derived':
            row.pop('provable', None)
        if was_blocked:
            stats['unblocked'] += 1

    for row in coding_v2['params']:
        if row['id'] in evidence_ids:
            continue
        if row.get('writeBlockedReason'):
            raise SystemExit(f'FATAL: unrelated blocked coding-v2 row remains: {row["id"]}')

    coding_v2['source'] = (
        '反编译转写+工程派生：ref/x431-porsche-v24.58/V24.58/*_ALLDATA.BIN 编码记录'
        '（rebuild-tree.py/rebuild-all.py）；DID 由 tools/coding-did-truth.json 的 7B prefix '
        '回填；v2-only 545 条由 decoded/9X1_ALLDATA.BIN coding 池补证，证据见 '
        'tools/coding-did-v2-evidence.json'
    )
    coding_v2['note'] = (
        '离线数据源全量设码条目（每模块标准变体）。level=source-defined 表示源定义、'
        '未上车验证。 【v0.8.4 批次2】545 条 v2-only 0x22/lid<=0xFF 记录已从 '
        '9X1_ALLDATA coding 池补齐 7B prefix，DID 高字节可复算并已解除写阻断；'
        '门禁仍只证明静态源数据一致，不等同于全部条目已上车验证。'
    )
    return new_truth, coding_v2, stats


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--apply', action='store_true', help='write evidence/truth/coding-v2')
    args = parser.parse_args()

    source = SOURCE_PATH.read_bytes()
    source_sha = sha256(source)
    if source_sha != EXPECTED_SOURCE_SHA:
        raise SystemExit(
            f'FATAL: source SHA mismatch actual={source_sha} expected={EXPECTED_SOURCE_SHA}')

    coding_v2 = json.loads((ROOT / CODING_V2_REL).read_text())
    evidence_path = ROOT / EVIDENCE_REL
    old_evidence = json.loads(evidence_path.read_text()) if evidence_path.exists() else None
    evidence = build_evidence(coding_v2, source, source_sha, old_evidence)
    truth = json.loads((ROOT / TRUTH_REL).read_text())
    new_truth, new_coding_v2, stats = apply_evidence(evidence, truth, coding_v2)

    print(f'SOURCE {SOURCE_REL} sha256={source_sha} pool={CODING_POOL}')
    print(f'EVIDENCE rows={evidence["count"]}')
    print(f'APPLY truth_added={stats["truth_added"]} '
          f'truth_existing={stats["truth_existing"]} '
          f'lid_changed={stats["lid_changed"]} unblocked={stats["unblocked"]}')

    if args.apply:
        evidence_path.write_text(
            json.dumps(evidence, ensure_ascii=False, indent=1) + '\n', encoding='utf-8')
        (ROOT / TRUTH_REL).write_text(
            json.dumps(new_truth, ensure_ascii=False, indent=1) + '\n', encoding='utf-8')
        (ROOT / CODING_V2_REL).write_text(
            json.dumps(new_coding_v2, ensure_ascii=False, separators=(',', ':')),
            encoding='utf-8')
        print('WROTE evidence/truth/coding-v2')
    else:
        print('DRY_RUN: no files written')
    print('APPLY_CODING_DID_V2_EVIDENCE_OK')
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
