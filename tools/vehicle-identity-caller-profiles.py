#!/usr/bin/env python3
"""Execute PorscheReadVehicleVin branch tree and record original requests.

Static selection evidence: REA evidence
ev_360860ac43251af4633b3c53a32d48bb4c2965204dbf2bb1dc48c08e09490344,
PorscheReadVehicleVin (Ghidra 0x3a4b4 / ELF VA 0x2a4b4). Each vector executes
the original SYSP function with controlled host returns; request bytes are read
from the original rodata pointer passed to PorscheSendCommandByIDEX.
"""
from __future__ import annotations

import hashlib
import importlib.util
import json
import sys
from pathlib import Path

TOOLS = Path(__file__).resolve().parent
sys.path.insert(0, str(TOOLS))

from lib_oracle import BASE  # noqa: E402


def load(name: str, filename: str):
    spec = importlib.util.spec_from_file_location(name, TOOLS / filename)
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


native = load('native_identity', 'vehicle-identity-native-oracle.py')

CASES = [
    {'id': 'can-obd-vin', 'connector': 1, 'canInit': [1], 'sendReturns': [1, 1], 'dispatch': []},
    {'id': 'can-service22-vin', 'connector': 0, 'canInit': [0, 1], 'sendReturns': [1, 1], 'dispatch': []},
    {'id': 'dispatcher-55-kwp-name-vin', 'connector': 0, 'canInit': [0, 0], 'sendReturns': [0, 0, 1], 'dispatch': [0x55]},
    {'id': 'dispatcher-aa-1a90', 'connector': 0, 'canInit': [0, 0], 'sendReturns': [0], 'dispatch': [0xAA]},
    {'id': 'dispatcher-other-system608-1a90', 'connector': 0, 'canInit': [0, 0], 'sendReturns': [0], 'dispatch': [-1, 1]},
    {'id': 'dispatcher-101-1a9a-then-1a90', 'connector': 0, 'canInit': [0, 0], 'sendReturns': [0, 0], 'dispatch': [-1, -1, 1]},
]


def run_case(case):
    h = native.Harness(intercept_dispatch=True)
    h.preload()
    h.prepare()
    requests = []
    send_returns = list(case['sendReturns'])
    h.override['Connector_Identify'] = case['connector']
    h.override['PorscheCanInitialize'] = list(case['canInit'])

    def send_command(event):
        raw = bytes(h.o.read(event['r0'], event['r1']))
        requests.append({'bufferVa': f'0x{event["r0"] - BASE:05x}',
                         'bufferHex': raw.hex(), 'flag': raw[0],
                         'declaredLength': raw[1], 'payloadHex': raw[2:].hex().upper()})
        # Positive buffers use stack offset +2 for CAN and +1/+3 for KWP.
        # Payload content is irrelevant to request selection; clear output is a
        # deterministic controlled response.
        return send_returns.pop(0) if send_returns else 0

    h.override['PorscheSendCommandByIDEX'] = send_command
    h.events = []
    h.record = True
    h.force = list(case['dispatch'])
    returned = h.o.call(BASE + native.CALLERS['PorscheReadVehicleVin']['va'],
                        native.CALLERS['PorscheReadVehicleVin']['args'])
    dispatches = [e for e in h.events if e['op'] == 'dispatch']
    return {
        'id': case['id'],
        'inputs': {'connectorIdentify': case['connector'], 'canInitialize': case['canInit'],
                   'sendReturns': case['sendReturns'], 'dispatchReturns': case['dispatch']},
        'requests': requests,
        'dispatches': dispatches,
        'return': native.s32(returned),
    }


def main():
    raw_so = native.SO.read_bytes()
    profiles = [run_case(case) for case in CASES]
    expected = {
        'can-obd-vin': ['0900', '0902'],
        'can-service22-vin': ['1003', '22F190'],
        'dispatcher-55-kwp-name-vin': ['1A9B', '2150', '2151'],
        'dispatcher-aa-1a90': ['1A90'],
        'dispatcher-other-system608-1a90': ['1A90'],
        'dispatcher-101-1a9a-then-1a90': ['1A9A', '1A90'],
    }
    for profile in profiles:
        got = [request['payloadHex'] for request in profile['requests']]
        assert got == expected[profile['id']], (profile['id'], got)
    doc = {
        'schemaVersion': 1,
        'artifact': {'name': 'libPORSCHE_SYSP.so', 'bytes': len(raw_so),
                     'sha256': hashlib.sha256(raw_so).hexdigest()},
        'staticEvidence': {
            'provider': 'REA/Ghidra',
            'evidenceId': 'ev_360860ac43251af4633b3c53a32d48bb4c2965204dbf2bb1dc48c08e09490344',
            'function': 'PorscheReadVehicleVin', 'ghidraAddress': '0x3a4b4',
            'elfVa': '0x2a4b4'},
        'profiles': profiles,
    }
    out = TOOLS / 'vehicle-identity-caller-profiles.json'
    text = json.dumps(doc, ensure_ascii=False, sort_keys=True, indent=2) + '\n'
    out.write_text(text)
    print(f'vehicle identity caller profiles: {len(profiles)} SHA256={hashlib.sha256(text.encode()).hexdigest()}')


if __name__ == '__main__':
    main()
