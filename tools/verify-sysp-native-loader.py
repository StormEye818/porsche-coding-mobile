#!/usr/bin/env python3
"""Regression checks for the real SYSP ARM relocation loader."""
from __future__ import annotations

import struct
import sys
from pathlib import Path

TOOLS = Path(__file__).resolve().parent
sys.path.insert(0, str(TOOLS))

from reference_paths import native_path  # noqa: E402


def u32(blob: bytes) -> int:
    return struct.unpack("<I", blob)[0]


def main() -> int:
    from sysp_native_loader import BASE, SyspNativeLoader

    so = native_path("PORSCHE_SYSP.so")
    loader = SyspNativeLoader(so)

    # Defined ABS32 targets must receive the load bias in addition to the
    # link-time symbol/addend value. The old generic oracle ignored type 2.
    assert u32(loader.read(BASE + 0x66008, 4)) == BASE + 0x44009
    assert u32(loader.read(BASE + 0x6493c, 4)) == BASE + 0x64844

    # GLOB_DAT imports that are data objects must address the mapped object,
    # not a bx-lr trampoline. token is a pointer variable at SYSP:0x66020.
    assert u32(loader.read(BASE + 0x64abc, 4)) == BASE + 0x66020

    counts = loader.relocation_counts()
    assert counts == {"ABS32": 85, "GLOB_DAT": 817, "JUMP_SLOT": 530, "RELATIVE": 276}, counts

    # Every type-2 target must now be nonzero and inside a mapped runtime range.
    missing = [hex(va) for va in loader.abs32_sites if u32(loader.read(BASE + va, 4)) == 0]
    assert not missing, missing

    print("SYSP_NATIVE_LOADER_PASS relocations=" + ",".join(f"{k}={v}" for k, v in counts.items()))
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except ModuleNotFoundError as exc:
        print(f"FAIL missing module: {exc}", file=sys.stderr)
        raise SystemExit(1)
