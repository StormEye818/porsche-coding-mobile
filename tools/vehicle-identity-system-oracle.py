#!/usr/bin/env python3
"""Build ELM-observable execution profiles for identity fallback systems."""
from __future__ import annotations
import hashlib, importlib.util, json, struct, sys
from pathlib import Path

TOOLS = Path(__file__).resolve().parent
sys.path.insert(0, str(TOOLS))
from lib_oracle import BASE  # noqa: E402
from reference_paths import reference_file  # noqa: E402

spec = importlib.util.spec_from_file_location('platform_identity', TOOLS / 'vehicle-identity-platform-oracle.py')
assert spec and spec.loader
platform = importlib.util.module_from_spec(spec); spec.loader.exec_module(platform)


def run_rows(h, fo, sys_id: int, cat: int, rows: list[list[int]]):
    captured = []
    def from_cmd(event):
        raw = platform.wire.execute_command(fo, event['r2'])
        h.o.write(event['r0'], raw[:event['r1']])
        captured.append({'commandId': f'0x{event["r2"]:08x}', 'commandBufferHex': raw.hex(),
                         'flag': raw[0], 'payloadHex': raw[2:].hex().upper()})
        return 0
    h.prepare(); h.override['FromCmdIdToCmdBuff'] = from_cmd
    h.o.write(platform.native.CTX + 0x63d, bytes([cat]))
    h.o.write(platform.native.CTX + 0x64e, bytes([len(rows)]))
    for ri, row in enumerate(rows):
        h.o.write(platform.native.CTX + 0x654 + ri, bytes([len(row)]))
        for ci, cid in enumerate(row):
            h.o.write(platform.native.CTX + 0x670 + ri * 40 + ci * 4, struct.pack('<I', cid))
    h.events = []; h.record = True
    returned = h.o.call(BASE + platform.native.DISPATCH_VA, [sys_id])
    assert len(captured) == sum(map(len, rows))
    return platform.native.s32(returned), captured, h.events


def main():
    path = reference_file('decoded', 'PORSCHE_SYS_DATA.BIN'); raw = path.read_bytes()
    h, fo = platform.build_oracles()
    profiles = []
    allowed = {0x0309, 0x0608, 0x0101}
    blocks = [b for b in platform.raw_comm_blocks(raw, allowed_sysids=allowed) if b['sysId'] in allowed]
    for block in blocks:
        cat = block['cat']
        if cat in (0x10, 0x20):
            rows = [sub['commds'] for sub in block['subs'] if sub['commds']]
            returned, captured, trace = run_rows(h, fo, block['sysId'], cat, rows)
            profiles.append({'id': f'{block["sysId"]:04x}-{cat:02x}-{block["commOff"]:x}',
                'sysId': f'0x{block["sysId"]:04x}', 'cat': f'0x{cat:02x}',
                'tx': block['subs'][0]['tx'], 'rx': block['subs'][0]['rx'],
                'nativeReturn': returned, 'commands': captured})
        elif cat in (1, 2):
            flat = block['subs'][0]['commds']
            for i, cid in enumerate(flat):
                returned, captured, _trace = platform.run_profile(h, fo, block['sysId'], cat, [cid])
                for command in captured:
                    command['flag'] = int(command['commandBufferHex'][:2], 16)
                profiles.append({'id': f'{block["sysId"]:04x}-{cat:02x}-{block["commOff"]:x}-{i}',
                    'sysId': f'0x{block["sysId"]:04x}', 'cat': f'0x{cat:02x}', 'tx': None, 'rx': None,
                    'nativeReturn': returned, 'commands': captured})
    doc = {'schemaVersion': 1, 'source': {'name': 'PORSCHE_SYS_DATA.BIN', 'sha256': hashlib.sha256(raw).hexdigest(), 'bytes': len(raw)},
           'profiles': profiles}
    out = TOOLS / 'vehicle-identity-system-profiles.json'
    out.write_text(json.dumps(doc, ensure_ascii=False, sort_keys=True, indent=2) + '\n')
    print(f'identity system profiles: {len(profiles)} returns={[p["nativeReturn"] for p in profiles]}')

if __name__ == '__main__': main()
