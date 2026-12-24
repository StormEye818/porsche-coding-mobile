#!/usr/bin/env python3
"""Recover identity command profiles from raw SYS_DATA and replay 0x22450.

The script parses the original PORSCHE_SYS_DATA.BIN comm tables without using
generated data/*.json. Command IDs are resolved through the original GAG bytes
and converted by original FILE FromCmdIdToCmdBuff. The resulting token profile
is consumed by original SYSP FUN_00022450, whose requested wire payloads are
recorded for each ECU/comm record.
"""
from __future__ import annotations

import argparse
import hashlib
import importlib.util
import json
import struct
import sys
from collections import Counter
from pathlib import Path

TOOLS = Path(__file__).resolve().parent
sys.path.insert(0, str(TOOLS))

from lib_oracle import BASE  # noqa: E402
from reference_paths import reference_file  # noqa: E402


def _load(name: str, filename: str):
    spec = importlib.util.spec_from_file_location(name, TOOLS / filename)
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


native = _load('nature_identity', 'vehicle-identity-native-oracle.py')
wire = _load('wire_identity', 'vehicle-identity-wire-oracle.py')
lookup, _by_frame = wire.raw_gag_index(wire.GAG_BIN)
TARGET_PAYLOADS = set(wire.TARGET_FRAMES)


def parse_subs(raw: bytes, co: int, cat: int):
    n = raw[co + 4] if cat == 0x20 else raw[co + 2]
    if n > 16:
        return []
    p = co + 5 if cat == 0x20 else co + 3
    out = []
    for index in range(n):
        if p + 10 > len(raw):
            break
        a, c = struct.unpack_from('<II', raw, p)
        x = raw[p + 8]
        q = p + 9
        if x == 5:
            q += 4
        if q >= len(raw):
            break
        m = raw[q]
        q += 1
        if m > 64 or q + 4 * m > len(raw):
            break
        cmds = [struct.unpack_from('<I', raw, q + 4 * i)[0] for i in range(m)]
        encoded = ((a & 0xffff) << 16) | (c & 0xffff)
        out.append({'index': index, 'tx': (encoded >> 21) & 0x7ff,
                    'rx': (encoded & 0xffff) >> 5, 'commds': cmds,
                    'subOffset': p})
        p = q + 4 * m
    return out


def raw_comm_blocks(raw: bytes, allowed_sysids: set[int] | None = None):
    count = raw[0]
    blocks = []
    for type_index in range(count):
        gen = raw[1 + 5 * type_index]
        off = struct.unpack_from('<I', raw, 2 + 5 * type_index)[0]
        n_sys = raw[off]
        p = off + 1
        for _ in range(n_sys):
            if p + 3 > len(raw):
                break
            sys_id = struct.unpack_from('<H', raw, p)[0]
            n_comm = raw[p + 2]
            p += 3
            if n_comm > 16 or p + 8 * n_comm > len(raw):
                break
            for _ in range(n_comm):
                co, _so = struct.unpack_from('<II', raw, p)
                p += 8
                if co + 6 > len(raw):
                    continue
                cat = raw[co]
                if cat in (1, 2):
                    m = raw[co + (6 if cat == 1 else 5)]
                    q0 = co + (7 if cat == 1 else 6)
                    if m <= 64 and q0 + 4 * m <= len(raw):
                        cmds = [struct.unpack_from('<I', raw, q0 + 4 * i)[0] for i in range(m)]
                        if (allowed_sysids is not None and sys_id in allowed_sysids) or any(lookup.get(cid, b'')[2:].hex().upper() in TARGET_PAYLOADS for cid in cmds):
                            blocks.append({'sysId': sys_id, 'gen': gen, 'cat': cat,
                                           'commOff': co, 'subs': [{'index': 0, 'tx': None, 'rx': None,
                                                                    'commds': cmds, 'subOffset': co}]})
                elif cat in (0x10, 0x20):
                    subs = parse_subs(raw, co, cat)
                    if (allowed_sysids is not None and sys_id in allowed_sysids) or any(lookup.get(cid, b'')[2:].hex().upper() in TARGET_PAYLOADS
                           for s in subs for cid in s['commds']):
                        blocks.append({'sysId': sys_id, 'gen': gen, 'cat': cat,
                                       'commOff': co, 'subs': subs})
    return blocks


def build_oracles():
    h = native.Harness(intercept_dispatch=False)
    h.preload()
    h.override.update({
        'GetTryCommTimes': 1, 'GetCommData': 0, 'PorscheKwpInitialize': 0,
        'PorscheCanInitialize': 0, 'PorscheCommunicationPro': 0,
        'PorschePswCalc': 0, 'UpdateCanFilterId': 0, 'GetPrivateProFileInt': 0,
    })
    file_oracle = wire.make_file_oracle(lookup)
    return h, file_oracle


def run_profile(h, file_oracle, sys_id: int, cat: int, command_ids: list[int]):
    captured = []

    def from_cmd(event):
        raw = wire.execute_command(file_oracle, event['r2'])
        h.o.write(event['r0'], raw[:event['r1']])
        captured.append({'commandId': f'0x{event["r2"]:08x}',
                         'commandBufferHex': raw.hex(),
                         'payloadHex': raw[2:].hex().upper()})
        return 0

    h.prepare()
    h.override['FromCmdIdToCmdBuff'] = from_cmd
    h.o.write(native.CTX + 0x63d, bytes([cat]))
    h.o.write(native.CTX + 0x64e, bytes([1]))
    h.o.write(native.CTX + 0x654, bytes([len(command_ids)]))
    for index, command_id in enumerate(command_ids):
        h.o.write(native.CTX + 0x670 + 4 * index, struct.pack('<I', command_id))
    h.events = []
    h.record = True
    returned = h.o.call(BASE + native.DISPATCH_VA, [sys_id])
    if len(captured) != len(command_ids):
        raise AssertionError(f'0x{sys_id:04x} cat0x{cat:x}: captured {len(captured)}/{len(command_ids)}')
    return native.s32(returned), captured, h.events


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument('--output', type=Path,
                    default=TOOLS / 'vehicle-identity-platform-profiles.json')
    args = ap.parse_args()
    sys_path = reference_file('decoded', 'PORSCHE_SYS_DATA.BIN')
    raw = sys_path.read_bytes()
    blocks = raw_comm_blocks(raw)
    h, file_oracle = build_oracles()
    profiles = []
    for block in blocks:
        for sub in block['subs']:
            target_ids = [cid for cid in sub['commds']
                          if lookup.get(cid, b'')[2:].hex().upper() in TARGET_PAYLOADS]
            if not target_ids:
                continue
            cat = block['cat']
            # Flat cat1/2 records are invoked once per queued command. cat10/20
            # expose a count and command array consumed together by 0x22450.
            groups = [[cid] for cid in sub['commds']] if cat in (1, 2) else [sub['commds']]
            for group_index, commands in enumerate(groups):
                if not any(lookup.get(cid, b'')[2:].hex().upper() in TARGET_PAYLOADS
                           for cid in commands):
                    continue
                returned, captured, events = run_profile(h, file_oracle, block['sysId'], cat, commands)
                profiles.append({
                    'id': f'{block["sysId"]:04x}-{cat:02x}-{block["commOff"]:x}-{sub["index"]}-{group_index}',
                    'sysId': f'0x{block["sysId"]:04x}', 'generation': f'0x{block["gen"]:02x}',
                    'cat': f'0x{cat:02x}', 'commOff': block['commOff'],
                    'subIndex': sub['index'], 'tx': sub['tx'], 'rx': sub['rx'],
                    'nativeReturn': returned,
                    'commands': captured,
                    'nativeTrace': events,
                })

    doc = {
        'schemaVersion': 1,
        'source': {'name': 'PORSCHE_SYS_DATA.BIN', 'bytes': len(raw),
                   'sha256': hashlib.sha256(raw).hexdigest(), 'kind': 'decoded-reference-bytes'},
        'profileCount': len(profiles),
        'byCategory': dict(sorted(Counter(p['cat'] for p in profiles).items())),
        'profiles': profiles,
    }
    args.output.write_text(json.dumps(doc, ensure_ascii=False, sort_keys=True, indent=1) + '\n')
    print(f'identity platform profiles: {len(profiles)} categories={doc["byCategory"]}')
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
