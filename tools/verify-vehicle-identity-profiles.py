#!/usr/bin/env python3
"""Validate recovered identity profiles against raw SYS_DATA and wire vectors."""
from __future__ import annotations

import hashlib
import importlib.util
import json
import sys
from collections import Counter
from pathlib import Path

TOOLS = Path(__file__).resolve().parent
sys.path.insert(0, str(TOOLS))

from reference_paths import reference_file  # noqa: E402


def main() -> int:
    doc = json.loads((TOOLS / 'vehicle-identity-platform-profiles.json').read_text())
    spec = importlib.util.spec_from_file_location('wire_identity', TOOLS / 'vehicle-identity-wire-oracle.py')
    assert spec and spec.loader
    wire_module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(wire_module)
    lookup, _ = wire_module.raw_gag_index(wire_module.GAG_BIN)
    raw = reference_file('decoded', 'PORSCHE_SYS_DATA.BIN').read_bytes()
    assert doc['source'] == {
        'name': 'PORSCHE_SYS_DATA.BIN', 'bytes': len(raw),
        'sha256': hashlib.sha256(raw).hexdigest(), 'kind': 'decoded-reference-bytes'}
    rows = doc['profiles']
    assert len(rows) == doc['profileCount'] == 406
    assert doc['byCategory'] == {'0x01': 9, '0x02': 26, '0x10': 353, '0x20': 18}
    assert len({row['sysId'] for row in rows}) == 377
    assert Counter(row['nativeReturn'] for row in rows) == {170: 371, 85: 35}

    observed_payloads = set()
    for row in rows:
        assert row['id'] and row['commands']
        wire_calls = [event for event in row['nativeTrace']
                      if event.get('name') == 'FromCmdIdToCmdBuff']
        comm_calls = [event for event in row['nativeTrace']
                      if event.get('name') == 'PorscheCommunicationPro']
        assert len(wire_calls) == len(row['commands'])
        assert len(comm_calls) == len(row['commands'])
        for command in row['commands']:
            cid = int(command['commandId'], 16)
            assert cid in lookup
            assert command['payloadHex'] == lookup[cid][2:].hex().upper()
            raw_buffer = bytes.fromhex(command['commandBufferHex'])
            assert raw_buffer[:2] == bytes([raw_buffer[0], len(raw_buffer) - 2])
            assert raw_buffer[2:].hex().upper() == command['payloadHex']
            observed_payloads.add(command['payloadHex'])
    assert {'1003', '22F1A2', '22F19E', '1A87', '1A9B'} <= observed_payloads
    assert '22F19E' in observed_payloads and '1003' in observed_payloads
    print(f'VEHICLE_IDENTITY_PROFILES_PASS profiles={len(rows)} sysIds=377 payloads={len(observed_payloads)}')
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
