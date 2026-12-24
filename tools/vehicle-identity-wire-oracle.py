#!/usr/bin/env python3
"""Replay original FILE FromCmdIdToCmdBuff for real GAG identity commands.

Command IDs are recovered from the encrypted raw COMMAND.GAG index and its
decoded bodies.  The original ARM function resolves each ID through the
SearchID API.  Only that external lookup is supplied by a host hook; its input
and output are the original package bytes.  The returned COMM buffer is
[flag][len][payload...]; payloadHex is the diagnostic request consumed by the
transport layer.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import struct
import sys
from pathlib import Path

TOOLS = Path(__file__).resolve().parent
sys.path.insert(0, str(TOOLS))

from lib_oracle import BASE, HEAP_BASE  # noqa: E402
from reference_paths import add_analysis_to_path, native_path, reference_file  # noqa: E402
from sysp_native_loader import SyspNativeLoader  # noqa: E402

add_analysis_to_path()
import gag_codec  # noqa: E402

FILE_SO = native_path('PORSCHE_FILE.so', required=True)
GAG_BIN = reference_file('decoded', 'GAG_COMMAND.GAG.bin')
FROM_CMD_VA = 0x17748
FROM_CMD_SIZE = 0xB0
OUT_VA = HEAP_BASE + 0x80000

TARGET_FRAMES = (
    '221102', '221101', '22F190', '1A90', '2151', '1A87', '1A9B',
    '2150', '1A9A', '22140A', '22F19E',
)


def raw_gag_index(path: Path) -> tuple[dict[int, bytes], dict[str, list[int]]]:
    st = gag_codec.parse_text_gag(path.read_bytes())
    graph = st['gag']
    stride = st['keylen'] + 4
    base = st['index_off'] + 5
    mask = st['ctx'][0x87:0x87 + st['keylen']]
    lookup: dict[int, bytes] = {}
    by_frame: dict[str, list[int]] = {frame: [] for frame in TARGET_FRAMES}
    for i in range(st['count']):
        encrypted = graph[base + i * stride:base + i * stride + st['keylen']]
        plain = bytes(b ^ m for b, m in zip(encrypted, mask))
        command_id = int.from_bytes(plain, 'big')
        _, body = gag_codec.decode_record(st, i)
        frame = bytes(body)
        lookup[command_id] = frame
        if len(frame) > 2:
            key = frame[2:].hex().upper()
            if key in by_frame:
                by_frame[key].append(command_id)
    return lookup, by_frame


def make_file_oracle(lookup: dict[int, bytes]):
    oracle = SyspNativeLoader(FILE_SO)
    oracle.register_hook('dlopen', lambda event: 0x100)
    oracle.register_hook('dlclose', lambda event: 0)
    oracle.register_hook('AndroidLoadDLL', lambda event: 0x100)
    oracle.register_hook('dlsym', lambda event: oracle._ensure_hook(
        oracle.read_cstr(event['r1'])) | 1)

    def id_search(event):
        key = bytes(oracle.uc.mem_read(event['r0'], 4))
        frame = lookup.get(int.from_bytes(key, 'big'))
        if frame is None or len(frame) > event['r2']:
            return 0
        oracle.uc.mem_write(event['r1'], frame)
        return len(frame)

    oracle.register_hook('IdSearch', id_search)
    for name in ('GetTextFromTextLib', 'SearchIdOpenFile', 'SearchIdCloseFile',
                 'SetFixTextIdBuffer', 'DelIdBuffer', 'FromIdGetBinaryString'):
        oracle.register_hook(name, lambda event: 0)
    return oracle


def execute_command(oracle: SyspNativeLoader, command_id: int) -> bytes:
    oracle.write(OUT_VA, b'\x00' * 0x200)
    oracle.call(BASE + FROM_CMD_VA, [OUT_VA, 0x200, command_id])
    raw = oracle.read(OUT_VA, 0x200)
    flag, length = raw[0], raw[1]
    if length > 0x1fe or length == 0:
        raise AssertionError(f'bad COMM length {length} for command 0x{command_id:x}')
    return raw[:2 + length]


def sha(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument('--output', type=Path,
                    default=Path(__file__).with_name('vehicle-identity-wire-vectors.json'))
    args = ap.parse_args()

    lookup, by_frame = raw_gag_index(GAG_BIN)
    oracle = make_file_oracle(lookup)
    vectors = []
    for expected in TARGET_FRAMES:
        for command_id in sorted(by_frame[expected]):
            original = lookup[command_id]
            observed = execute_command(oracle, command_id)
            if observed != original:
                raise AssertionError(
                    f'0x{command_id:08x}: native={observed.hex()} gag={original.hex()}')
            payload = observed[2:]
            if payload.hex().upper() != expected:
                raise AssertionError(f'payload mismatch for 0x{command_id:08x}')
            second = execute_command(oracle, command_id)
            if second != observed:
                raise AssertionError(f'nondeterministic command 0x{command_id:08x}')
            vectors.append({
                'commandId': f'0x{command_id:08x}',
                'flag': observed[0],
                'length': observed[1],
                'commandBufferHex': observed.hex(),
                'payloadHex': payload.hex().upper(),
                'wireComplete': True,
                'responseClassification': 'requires-ecu-response',
            })

    raw_file = FILE_SO.read_bytes()
    raw_gag = GAG_BIN.read_bytes()
    doc = {
        'schemaVersion': 1,
        'artifacts': [
            {'name': 'libPORSCHE_FILE.so', 'bytes': len(raw_file), 'sha256': sha(raw_file)},
            {'name': 'GAG_COMMAND.GAG.bin', 'bytes': len(raw_gag), 'sha256': sha(raw_gag)},
        ],
        'nativeFunction': {
            'name': 'FromCmdIdToCmdBuff', 'va': f'0x{FROM_CMD_VA:05x}',
            'size': FROM_CMD_SIZE,
            'sha256': sha(raw_file[FROM_CMD_VA:FROM_CMD_VA + FROM_CMD_SIZE]),
            'executed': True,
        },
        'hostBoundary': {
            'api': 'IdSearch',
            'reason': 'external SearchID library lookup replaced by original encrypted GAG_COMMAND data',
            'input': 'raw command ID bytes',
            'output': 'raw GAG command body',
        },
        'missingTargets': [frame for frame in TARGET_FRAMES if not by_frame[frame]],
        'vectors': vectors,
        'summary': {'targets': len(TARGET_FRAMES), 'foundTargets': len(TARGET_FRAMES) - sum(not v for v in by_frame.values()),
                    'vectors': len(vectors)},
    }
    text = json.dumps(doc, ensure_ascii=False, sort_keys=True, indent=2) + '\n'
    args.output.write_text(text)
    print(f'vehicle identity wire vectors: {len(vectors)}/{len(TARGET_FRAMES)} targets')
    print(f'SHA256 {sha(text.encode())}  {args.output}')
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
