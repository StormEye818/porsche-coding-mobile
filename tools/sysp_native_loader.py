#!/usr/bin/env python3
"""Unicorn loader for the package's ARM libPORSCHE_SYSP.so.

Addresses accepted by the public API are ELF file/virtual addresses.  The
loader maps them at ``BASE + va`` and keeps all relocations in that mapping.
External code symbols use Thumb trampolines; callers may register a Python
handler for any imported symbol that needs observable semantics.
"""
from __future__ import annotations

import struct
from pathlib import Path
from typing import Callable

from lib_oracle import BASE, LibOracle
from unicorn.arm_const import (
    UC_ARM_REG_LR, UC_ARM_REG_R0, UC_ARM_REG_R1, UC_ARM_REG_R2,
    UC_ARM_REG_R3, UC_ARM_REG_SP,
)


class UnboundExternal(RuntimeError):
    """Raised when executed native code reaches an undeclared external stub."""


class SyspNativeLoader(LibOracle):
    def __init__(self, so_path: str | Path, trace: bool = False):
        self._custom_handlers: dict[str, Callable[[dict[str, int]], int | None]] = {}
        super().__init__(so_path=Path(so_path), trace=trace)

    @property
    def abs32_sites(self) -> tuple[int, ...]:
        return tuple(self._abs32_sites)

    def relocation_counts(self) -> dict[str, int]:
        return dict(self._relocation_counts)

    def register_hook(self, name: str, handler: Callable[[dict[str, int]], int | None]) -> None:
        if not any(record.split('/').count(name) for record in self._hooks.values()):
            raise KeyError(f'imported symbol not present in GOT/PLT: {name}')
        self._custom_handlers[name] = handler

    def _on_code(self, uc, address, size, user_data):
        names = (self._hooks.get(address) or '').split('/')
        handled = [name for name in names if name in self._custom_handlers]
        if not handled:
            return super()._on_code(uc, address, size, user_data)
        regs = {
            'r0': uc.reg_read(UC_ARM_REG_R0), 'r1': uc.reg_read(UC_ARM_REG_R1),
            'r2': uc.reg_read(UC_ARM_REG_R2), 'r3': uc.reg_read(UC_ARM_REG_R3),
            'sp': uc.reg_read(UC_ARM_REG_SP), 'lr': uc.reg_read(UC_ARM_REG_LR),
        }
        for name in handled:
            result = self._custom_handlers[name](regs)
            if result is not None:
                uc.reg_write(UC_ARM_REG_R0, result & 0xFFFFFFFF)
                return
        raise UnboundExternal('/'.join(handled))

    def call(self, va: int, args=(), timeout_us: int = 20_000_000) -> int:
        return super().call(BASE + (va & ~1), args=list(args), timeout_us=timeout_us)

    def read(self, va: int, size: int) -> bytes:
        return bytes(self.uc.mem_read(BASE + va, size))

    def write(self, va: int, data: bytes) -> None:
        self.uc.mem_write(BASE + va, bytes(data))

    def read_u32(self, va: int) -> int:
        return struct.unpack('<I', self.read(va, 4))[0]

