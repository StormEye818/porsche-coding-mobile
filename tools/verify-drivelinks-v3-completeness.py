#!/usr/bin/env python3
"""独立对账 PORSCHE_DRIVELINKS.BIN → drivelinks-v3.json → bind-plan.json。"""
import bisect
import hashlib
import json
import struct
import sys
from collections import Counter
from pathlib import Path

from reference_paths import reference_file

ROOT = Path(__file__).resolve().parents[1]
DL = reference_file('decoded', 'PORSCHE_DRIVELINKS.BIN').read_bytes()
MAP = json.loads(reference_file('analysis', 'DRIVELINKS-MAP.json').read_text())
V3 = json.loads((ROOT / 'data/drivelinks-v3.json').read_text())
PLAN = json.loads((ROOT / 'data/bind-plan.json').read_text())
MODES = {0x1000, 0x1001, 0x1002, 0x1005, 0x1010}
passed = []
failed = []


def ok(name, cond, detail=''):
    (passed if cond else failed).append(name)
    print(('  ok   ' if cond else '  FAIL ') + name + (' — ' + str(detail) if detail else ''))


def u16(b, o):
    return struct.unpack_from('<H', b, o)[0]


def u32(b, o):
    return struct.unpack_from('<I', b, o)[0]


def hx(v, w=4):
    return '0x' + format(v, '0%dx' % w)


def sha(b):
    return hashlib.sha256(b).hexdigest()


def spaced(b):
    return b.hex(' ')


print('\n[1] 原始目录与对账基线')
directory = []
p = 0
while p + 8 <= len(DL):
    sid, off = struct.unpack_from('<II', DL, p)
    if sid == 0x7fffffff:
        break
    directory.append((sid, off))
    p += 8
offs = sorted({off for _, off in directory})
raw_entries, rejected = [], []
for sid, table in directory:
    raw_count = DL[table]
    j = bisect.bisect_right(offs, table)
    span = (offs[j] if j < len(offs) else len(DL)) - table
    accepted = min(raw_count, max((span - 1) // 6, 0), 64)
    for k in range(accepted):
        q = table + 1 + 6 * k
        bk, ab = struct.unpack_from('<HI', DL, q)
        if (bk >> 8) != (sid & 0xff):
            rejected.append({'sysId': sid, 'table': table, 'k': k, 'reason': 'block-key-invariant'})
        else:
            raw_entries.append({'sysId': sid, 'table': table, 'k': k, 'blockKey': bk, 'addrBlock': ab})
    for k in range(accepted, raw_count):
        rejected.append({'sysId': sid, 'table': table, 'k': k, 'reason': 'directory-overlap'})


def raw_block(ab):
    if ab + 6 > len(DL):
        return {'kind': 'out-of-range', 'count': 0, 'rows': []}
    if DL[ab] == 0x1d:
        if ab + 10 > len(DL):
            return {'kind': 'special-truncated', 'count': 0, 'rows': []}
        count_off, kind = ab + 8, 'special-0x1d'
    else:
        count_off, kind = ab + 4, 'normal'
    count, candidate_count = DL[count_off], DL[count_off + 1]
    start = count_off + 2 + 4 * candidate_count
    candidates = [f'0x{u32(DL, count_off + 2 + 4 * i):08X}' for i in range(candidate_count)]
    if kind == 'normal' and candidate_count:
        kind = 'normal-with-specarray'
    rows = []
    for k in range(min(count, 512)):
        q = start + 11 * k
        if q + 11 > len(DL):
            break
        idx = DL[q]
        internal, flags, cmdptr, mode = struct.unpack_from('<HHIH', DL, q + 1)
        rows.append({'rowOff': q, 'idx': idx, 'internal': internal, 'flags': flags,
                     'cmdptr': cmdptr, 'mode': mode,
                     'rowStatus': 'active' if mode in MODES else
                                  'placeholder' if mode == 0xffff else 'unsupported-mode'})
    return {'kind': kind, 'count': count, 'candidateCount': candidate_count,
            'candidates': candidates, 'start': start, 'rows': rows}


expected_blocks = []
for e in raw_entries:
    expected_blocks.append(dict(e, raw=raw_block(e['addrBlock'])))
expected_rows = {}
for e in expected_blocks:
    for r in e['raw']['rows']:
        prev = expected_rows.setdefault(r['rowOff'], r)
        assert prev == r, '同一物理行内容冲突'
rows = list(expected_rows.values())
active = [r for r in rows if r['rowStatus'] == 'active']
placeholder = [r for r in rows if r['rowStatus'] == 'placeholder']
ph_occ = sum(r['rowStatus'] == 'placeholder' for e in expected_blocks for r in e['raw']['rows'])
occ = sum(len(e['raw']['rows']) for e in expected_blocks)
stats = V3.get('stats', {})
ok('RAW_SHA256_SIZE', sha(DL) == V3.get('sourceFile', {}).get('sha256') and len(DL) == V3.get('sourceFile', {}).get('bytes'), sha(DL))
ok('SCHEMA_V5', V3.get('schemaVersion') == 5)
ok('DIRECTORY_COUNTS', len(directory) == 209 and len(raw_entries) == 1070 and len(rejected) == 2,
   'dir=%d accepted=%d rejected=%d' % (len(directory), len(raw_entries), len(rejected)))
ok('PHANTOMS_EXPLAINED', sorted(hx(x['sysId']) for x in rejected) == ['0x0f41', '0x0f51']
   and all(x['reason'] == 'directory-overlap' for x in rejected) and stats.get('directoryEntriesRejected') == 2)
ok('HEADER_FAMILIES', stats.get('headerKinds') == {'normal': 1064, 'normal-with-specarray': 2, 'special-0x1d': 4}, stats.get('headerKinds'))
ok('DECLARED_ROWS_READ_IN_FULL', all(len(e['raw']['rows']) == e['raw']['count'] for e in expected_blocks),
   'declared=%d' % sum(e['raw']['count'] for e in expected_blocks))
ok('ROW_OCCURRENCES', occ == 10746 and stats.get('rows') == 10746, occ)
ok('EFFECTIVE_UNIQUE_ROWS', len(active) == 3063 and stats.get('effectiveUniqueRows') == 3063, len(active))
ok('PLACEHOLDERS_EXPLICIT', len(placeholder) == 12 and ph_occ == 31 and stats.get('placeholderUniqueRows') == 12 and stats.get('placeholderRows') == 31,
   'unique=%d occurrences=%d' % (len(placeholder), ph_occ))
inferred = [r for r in rows if r['rowStatus'] == 'inferred-layout']
ok('INFERRED_NATIVE_CLOSED', len(inferred) == 0 and stats.get('inferredUniqueRows') == 0 and stats.get('effectiveRows') == 10715,
   'unique=%d rows=%d' % (len(inferred), stats.get('effectiveRows')))

print('\n[2] BIN → v3 逐块逐行对账')
actual_blocks, actual_rows = [], {}
for sid_s, ent in V3.get('ecu', {}).items():
    for b in ent.get('blocks', []):
        actual_blocks.append((sid_s, b))
        for r in b.get('rows', []):
            actual_rows.setdefault(r['rowOff'], r)


def bsig_raw(e):
    return (e['sysId'], e['table'], e['blockKey'], e['addrBlock'])


actual_bsig = set((int(sid, 16), b['directoryOffset'], int(b['blockKey'], 16), b['addrBlock']) for sid, b in actual_blocks)
ok('BLOCK_SET_EXACT', len(expected_blocks) == len(actual_blocks) and actual_bsig == set(map(bsig_raw, expected_blocks)),
   'expected=%d actual=%d' % (len(expected_blocks), len(actual_blocks)))
ok('ROW_OFFSET_SET_EXACT', set(actual_rows) == set(expected_rows), 'expected=%d actual=%d' % (len(expected_rows), len(actual_rows)))
problems = []
for ro, raw in expected_rows.items():
    a = actual_rows.get(ro, {})
    bind = (raw['flags'] << 16) | raw['internal']
    if (a.get('idx'), a.get('internal'), a.get('flags'), a.get('bindKey'), a.get('cmdptr'), a.get('mode'), a.get('rowStatus')) != (
            raw['idx'], hx(raw['internal']), hx(raw['flags']), '0x%08X' % bind, hx(raw['cmdptr']), hx(raw['mode']), raw['rowStatus']):
        problems.append('row@0x%x' % ro)
for sid, b in actual_blocks:
    raw = raw_block(b['addrBlock'])
    if (b['header']['kind'], b['header']['declaredRows'], b['header']['parsedRows'], len(b['rows'])) != (
            raw['kind'], raw['count'], len(raw['rows']), len(raw['rows'])):
        problems.append('%s:%s' % (sid, b['blockKey']))
ok('ROW_FIELDS_AND_COUNTS_EXACT', not problems, problems[:8])
ext = [(sid, b) for sid, b in actual_blocks if b['addrBlock'] == 0x28d3]
ok('EXTENDED_0X28D3_ANCHOR', len(ext) == 2 and all(b['header']['kind'] == 'normal-with-specarray' and b['header']['declaredRows'] == 20 and b['header']['candidateCount'] == 1 and b['header']['blockCandidates'] == ['0x003005EE'] and len(b['rows']) == 20 and all(r['rowStatus'] == 'active' and r['bindingFieldsVerified'] for r in b['rows']) and b['rows'][0]['rowOff'] == 0x28dd and b['rows'][-1]['rowOff'] == 0x29ae for _, b in ext)
   and sorted(b['blockKey'] for _, b in ext) == ['0x017e', '0x017f'], [(s, len(b['rows'])) for s, b in ext])

print('\n[3] DRIVELINKS-MAP.json 对账')
map_rows = MAP['rows']
accepted_tuples = {(e['sysId'], e['table'], e['blockKey'], e['addrBlock']) for e in raw_entries}
map_tuples = {(x['ecu_id'], int(x['offset'], 16), (x['ecu_lo'] << 8) | x['variant_tag'], (x['lid'] << 8) | x['mode']) for x in map_rows}
matched = map_tuples & accepted_tuples
ok('MAP_RAW_980', len(map_rows) == 980 and MAP.get('record_count') == 980)
ok('MAP_RECONCILED_976_PLUS_2_REAL', len(matched) == 978 and (len(map_tuples) - len(matched)) == 2,
   'matched=%d missingRaw=%d realExtEntries=%d' % (len(matched), len(map_tuples) - len(matched), len(ext)))
outside_blocks = [(sid, b) for sid, b in actual_blocks
                  if (int(sid, 16), b['directoryOffset'], int(b['blockKey'], 16), b['addrBlock']) not in map_tuples]
outside_rows = [r for _, b in outside_blocks for r in b['rows']]
ok('MAP_92_OUTSIDE_SCOPE', len(accepted_tuples - map_tuples) == 92 and len(outside_blocks) == 92
   and len({int(sid, 16) for sid, _ in outside_blocks}) == 35
   and all(b['header']['kind'] == 'normal' and b['rows'] for _, b in outside_blocks)
   and sum(r['rowStatus'] == 'active' for r in outside_rows) == 1015
   and sum(r['rowStatus'] == 'placeholder' for r in outside_rows) == 6
   and sum(r['bindingFieldsVerified'] for r in outside_rows) == 1015,
   'blocks=92 sysIds=35 rows=%d verified=1015 placeholder=6' % len(outside_rows))
ok('MAP_2_PHANTOMS_NOT_ACCEPTED', not any((e['sysId'], e['blockKey']) in [(0x0f41, 0x8d02), (0x0f51, 0x7403)] for e in raw_entries))

print('\n[4] 记录证据与绑定字段 fail-closed')
recs = V3.get('records', {})
ok('RECORD_POINTER_COUNT', len(recs) == 1130 and stats.get('recordPointers') == 1130, len(recs))
problems = []
valid_headers = invalid_headers = 0
for ro, raw in expected_rows.items():
    a = actual_rows[ro]
    p = raw['cmdptr']
    if p == 0 or p >= len(DL):
        if a.get('record') is not None or a.get('bindingFieldsVerified'):
            problems.append('bad pointer @0x%x' % ro)
        continue
    rec = recs.get(hx(p))
    if rec is None:
        problems.append('missing record %s' % hx(p))
        continue
    hv = rec.get('mode') in MODES and isinstance(rec.get('candidates'), list)
    valid_headers += int(hv)
    invalid_headers += int(not hv)
    if hv:
        n = rec['n']
        if not (0 <= n <= 32 and rec['off'] + 4 + 4 * n <= len(DL)):
            problems.append('candidate range %s' % hx(p))
        else:
            for i in range(n):
                if rec['candidates'][i] != '0x%08X' % u32(DL, rec['off'] + 4 + 4 * i):
                    problems.append('candidate %s[%d]' % (hx(p), i))
    rr = rec.get('rawRange', {})
    start, length = rr.get('off'), rr.get('len')
    if start != rec['off'] or not isinstance(length, int) or length < 0 or start + length > len(DL):
        problems.append('rawRange %s' % hx(p))
    else:
        rawbytes = DL[start:start + length]
        if rec.get('rawSha256') != sha(rawbytes) or rec.get('rawHex') != spaced(rawbytes):
            problems.append('raw evidence %s' % hx(p))
    if rec.get('decoded'):
        if rec['mode'] == 0x1000:
            if len(rec.get('quad', [])) != 4 or length != 4 + 4 * rec['n'] + 16:
                problems.append('quad %s' % hx(p))
        elif rec['mode'] == 0x1005:
            if len(rec.get('u32Array', [])) != rec.get('countField') or length != 4 + 4 * rec['n'] + 2 + 4 * rec['countField']:
                problems.append('u32Array %s' % hx(p))
        elif rec['mode'] in (0x1001, 0x1002):
            count = rec.get('countField')
            rows14 = rec.get('records14', [])
            if (not isinstance(count, int) or count < 0 or len(rows14) != count
                    or length != 4 + 4 * rec['n'] + 2 + 14 * count
                    or any(len(x.split()) != 14 for x in rows14)):
                problems.append('records14 %s' % hx(p))
        else:
            problems.append('decoded mode %s' % hx(p))
    if rec['mode'] == 0x1010 and (rec.get('payloadLength') != 0x230 or length != 4 + 4 * rec['n'] + 0x230 or rec.get('payloadHex') != spaced(DL[rec['payloadOffset']:rec['payloadOffset'] + 0x230])):
        problems.append('descriptor raw %s' % hx(p))
    if rec['mode'] in (0x1001, 0x1002) and rec.get('decoder') != 'count-u16-plus-records14':
        problems.append('records14 decoder %s' % hx(p))
    # 原生 XML 消费者按记录自己的 mode 分派，不要求行 mode == 记录 mode。
    verified = raw['rowStatus'] == 'active' and hv
    if a.get('bindingFieldsVerified') != verified:
        problems.append('verified flag @0x%x' % ro)
    if raw['rowStatus'] == 'placeholder' and (a.get('requestKeyEligible') or a.get('recordBindingStatus') != 'placeholder-row'):
        problems.append('placeholder binding @0x%x' % ro)
    if raw['rowStatus'] == 'active' and not a.get('requestKeyEligible'):
        problems.append('active eligibility @0x%x' % ro)
    if a.get('record', {}).get('candidates') != rec.get('candidates'):
        problems.append('compact record drift %s' % hx(p))
ok('RECORD_RAW_RANGES_AND_HASHES', not problems, problems[:10])
ledger_valid = sum(1 for x in recs.values() if x.get('mode') in MODES and isinstance(x.get('candidates'), list))
ledger_invalid = len(recs) - ledger_valid
ok('RECORD_LEDGER_DEDUP', ledger_valid == 1118 and ledger_invalid == 12 and stats.get('records') == 1118 and stats.get('recordPointers') == 1130,
   'valid=%d invalid=%d' % (ledger_valid, ledger_invalid))
ok('DECODE_SCOPE_HONEST', stats.get('decoded') == {'true': 1141, 'false': 1934} and stats.get('recordLayouts') == {'opaque': 651, 'decoded': 467, 'invalid': 12}, stats.get('decoded'))
ok('BINDING_STATUS_COUNTS', stats.get('bindingStatus') == {'verified': 3036, 'placeholder-row': 12, 'invalid-record-header': 27}, stats.get('bindingStatus'))

print('\n[5] v3 → bind-plan 消费契约')
plan_problems = []
for sid, ent in V3['ecu'].items():
    rs = [r for b in ent['blocks'] for r in b['rows']]
    keys = set()
    for r in rs:
        if not r.get('requestKeyEligible') or r.get('rowStatus') != 'active':
            continue
        if r.get('bindKey'):
            keys.add('0x%08X' % int(r['bindKey'], 16))
        if r.get('internal') and r.get('flags'):
            keys.add('0x%08X' % (((int(r['flags'], 16) << 16) | int(r['internal'], 16)) & 0xffffffff))
    pe = PLAN.get('ecu', {}).get(sid)
    if not pe:
        plan_problems.append(sid + ':missing')
        continue
    if sorted(set(pe.get('requestKeys', []))) != sorted(keys):
        plan_problems.append(sid + ':requestKeys')
    vr = [r for r in rs if r.get('bindingFieldsVerified') is True]
    counts = Counter(r['record']['mode'] for r in vr)
    want_mode = ('0x%04x' % counts.most_common(1)[0][0]) if counts else None
    ns = [r['record']['n'] for r in vr]
    all_ns = [r['record']['n'] for r in rs if r.get('rowStatus') == 'active'
              and isinstance((r.get('record') or {}).get('n'), int)]
    want_mixed = bool(all_ns) and any(n != all_ns[0] for n in all_ns)
    want_n = ns[0] if ns and not want_mixed and all(n == ns[0] for n in ns) else None
    if pe.get('mode') != want_mode or pe.get('n') != want_n or pe.get('nMixed') != want_mixed:
        plan_problems.append(sid + ':mode-n')
    if pe.get('nMixed') and pe.get('bindDirect'):
        plan_problems.append(sid + ':mixed-direct')
ok('BIND_PLAN_REQUESTKEY_MODE_N_EXACT', not plan_problems, plan_problems[:10])
recovery = ['0x0b01', '0x0b1d', '0x0c1d', '0x0d1d', '0x0e1d', '0x0f1d', '0x0602']
ok('RECOVERED_ECUS_KEEP_FAIL_CLOSED', all(PLAN['ecu'][sid].get('bindDirect') is False for sid in recovery))
ok('REQUEST_KEYS_NEVER_BECOME_CAN', all(not (set(e.get('requestKeys', [])) & set(e.get('cands', []))) for e in PLAN['ecu'].values()))

print('\nDRIVELINKS_V3_COMPLETENESS_%s count=%d validUnique=%d inferred=%d placeholders=%d blocks=%d records=%d' % (
    'FAIL' if failed else 'PASS', len(passed), len(active), len(inferred), len(placeholder), len(actual_blocks), ledger_valid))
if failed:
    print('失败 %d 项: %s' % (len(failed), ', '.join(failed[:20])))
    sys.exit(1)
