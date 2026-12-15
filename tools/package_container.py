#!/usr/bin/env python3
"""Verify package YZJM containers against their original bytes.

The 431 package contains both the original YZJM file and a decoded peer.  A
matching file length alone is not provenance.  This module applies the
package's 32-bit stream transform (libDEVICEID.so:andr_memfread@0x7758,
keygen@0x70D4) to the raw payload and requires the exact decoded SHA-256 and
bytes to match before a generator may emit decoded coordinates.
"""
from __future__ import annotations

import hashlib
import struct
from pathlib import Path

from reference_paths import reference_file

M32 = 0xFFFFFFFF
DEVICEID_SO = "libDEVICEID.so"
KEY_RODATA_OFFSET = 0xFB52
KEY_RODATA_LENGTH = 32


def sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def _ror32(x: int, n: int) -> int:
    x &= M32
    return ((x >> n) | (x << (32 - n))) & M32


def _rol8(x: int, n: int) -> int:
    n &= 7
    return ((x << n) | (x >> (8 - n))) & 0xFF


def _ror8(x: int, n: int) -> int:
    n &= 7
    return ((x >> n) | (x << (8 - n))) & 0xFF


def _make_key(rodata: bytes, brand: str, version: str, seed: int) -> bytes:
    if len(rodata) < KEY_RODATA_LENGTH or len(version) != 6:
        raise ValueError("invalid YZJM key inputs")
    buf = bytearray(16)
    for i in range(10):
        buf[i] = ord(brand[i % len(brand)])
    for i in range(6):
        buf[10 + i] = ord(version[i])
    for i in range(16):
        buf[i] = _rol8(buf[i], 5) if i % 4 == 0 else _ror8(buf[i], i % 4)
    seed_derived = _ror32(seed, 10)
    words = []
    for i in range(8):
        a = struct.unpack_from(">I", rodata, i * 4)[0]
        b = struct.unpack_from(">I", buf, (i % 4) * 4)[0]
        words.append(a ^ seed_derived ^ b)
    return b"".join(struct.pack(">I", word) for word in words)


def _transform_word(word: int) -> int:
    top = word & 0xFFFFFF00
    r5 = (((word << 23) & M32) | (top >> 9)) & M32
    r5 = (r5 >> 13) & M32
    return (r5 | (((top >> 9) << 19) & M32)) & M32


def decode_yzjm(raw_blob: bytes, rodata: bytes) -> tuple[bytes, dict]:
    if len(raw_blob) < 30 or raw_blob[2:6] != b"YZJM":
        raise ValueError("not a YZJM container")
    if len(raw_blob) < 30 or (len(raw_blob) - 30) % 4:
        raise ValueError("YZJM payload length is not 32-bit aligned")
    brand = raw_blob[9:16].decode("latin1")
    version = raw_blob[19:25].decode("latin1")
    seed = struct.unpack_from("<I", raw_blob, 26)[0]
    key = _make_key(rodata, brand, version, seed)
    payload = raw_blob[30:]
    out = bytearray(len(payload))
    for i in range(0, len(payload), 4):
        word = struct.unpack_from(">I", payload, i)[0]
        if word in (0, M32):
            plain = word
        else:
            plain = _transform_word(word) ^ struct.unpack_from(">I", key, (i // 4 % 8) * 4)[0]
        struct.pack_into(">I", out, i, plain)
    return bytes(out), {
        "brand": brand,
        "version": version,
        "seed": seed,
        "headerLength": 30,
        "payloadLength": len(payload),
        "plainLength": len(out),
    }


def verify_yzjm_file(raw_path: Path, decoded_path: Path) -> dict:
    raw = raw_path.read_bytes()
    decoded = decoded_path.read_bytes()
    device = reference_file("porche-v24.58", "V24.58", DEVICEID_SO)
    device_bytes = device.read_bytes()
    rodata = device_bytes[KEY_RODATA_OFFSET:KEY_RODATA_OFFSET + KEY_RODATA_LENGTH]
    recomputed, meta = decode_yzjm(raw, rodata)
    if len(decoded) != len(raw) - 30:
        raise ValueError(
            f"{raw_path.name}: decoded length {len(decoded)} != raw length - 30 ({len(raw) - 30})"
        )
    if recomputed != decoded:
        first = next((i for i, (a, b) in enumerate(zip(recomputed, decoded)) if a != b), None)
        raise ValueError(f"{raw_path.name}: YZJM recomputation differs at decoded offset {first}")
    return {
        **meta,
        "rawSha256": sha256_bytes(raw),
        "decodedSha256": sha256_bytes(decoded),
        "rawOffsetForDecodedZero": 30,
        "deviceIdArtifactSha256": sha256_bytes(device_bytes),
        "keyRodataOffset": KEY_RODATA_OFFSET,
        "keyRodataLength": KEY_RODATA_LENGTH,
        "transform": "libDEVICEID.so keygen@0x70D4 / andr_memfread@0x7758",
        "verified": True,
    }
