#!/usr/bin/env python3
"""Validate identity wire vectors against original FILE and GAG bytes."""
from __future__ import annotations

import hashlib
import json
import sys
from pathlib import Path

TOOLS = Path(__file__).resolve().parent
sys.path.insert(0, str(TOOLS))

from reference_paths import native_path, reference_file  # noqa: E402


def sha(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def main() -> int:
    vectors = json.loads((TOOLS / 'vehicle-identity-wire-vectors.json').read_text())
    file_raw = native_path('PORSCHE_FILE.so', required=True).read_bytes()
    gag_raw = reference_file('decoded', 'GAG_COMMAND.GAG.bin').read_bytes()
    artifacts = {row['name']: row for row in vectors['artifacts']}
    assert artifacts['libPORSCHE_FILE.so'] == {
        'name': 'libPORSCHE_FILE.so', 'bytes': len(file_raw), 'sha256': sha(file_raw)}
    assert artifacts['GAG_COMMAND.GAG.bin'] == {
        'name': 'GAG_COMMAND.GAG.bin', 'bytes': len(gag_raw), 'sha256': sha(gag_raw)}
    fn = vectors['nativeFunction']
    assert fn['executed'] is True and fn['size'] == 0xb0
    assert fn['sha256'] == sha(file_raw[0x17748:0x17748 + fn['size']])

    rows = vectors['vectors']
    assert rows and len(rows) == vectors['summary']['vectors']
    by_payload = {}
    for row in rows:
        buffer = bytes.fromhex(row['commandBufferHex'])
        payload = bytes.fromhex(row['payloadHex'])
        assert buffer == bytes([row['flag'], row['length']]) + payload
        assert row['flag'] in (0, 1) and len(payload) == row['length']
        assert row['wireComplete'] is True
        assert row['responseClassification'] == 'requires-ecu-response'
        assert payload.hex().upper() == row['payloadHex']
        by_payload.setdefault(row['payloadHex'], set()).add(row['commandId'])

    required = {'221102', '221101', '22F190', '1A90', '2151', '1A87', '1A9B', '2150', '1A9A', '22F19E'}
    assert required <= set(by_payload)
    assert by_payload['221102'] == {'0x0030008e'}
    assert len(by_payload['22F190']) == 2
    assert len(by_payload['2151']) == 2
    assert vectors['missingTargets'] == ['22140A']
    print(f"VEHICLE_IDENTITY_WIRE_PASS vectors={len(rows)} payloads={len(by_payload)} missing=22140A")
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
