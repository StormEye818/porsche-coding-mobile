#!/usr/bin/env python3
"""Apply the ARM relocations of libPORSCHE_SYSP.so in an isolated Unicorn image.

The loader contains no identity policy.  ``read``, ``write`` and ``call`` accept
the ``BASE``-biased addresses used by the Unicorn image; relocation tables keep
their original ELF link-time offsets.  External calls are recorded and fail
closed until a caller registers a hook for their exact symbol name.
"""
from __future__ import annotations

import struct
from pathlib import Path
from typing import Callable

from unicorn import UC_HOOK_CODE
from unicorn.arm_const import (
    UC_ARM_REG_LR,
    UC_ARM_REG_R0,
    UC_ARM_REG_R1,
    UC_ARM_REG_R2,
    UC_ARM_REG_R3,
    UC_ARM_REG_SP,
)

from lib_oracle import BASE, LibOracle
from lib_oracle import BX_LR, HOOK_BASE


class UnboundExternal(RuntimeError):
    """The emulated code called an external symbol with no registered hook."""

    def __init__(self, name: str, address: int):
        self.name = name
        self.address = address
        super().__init__(f'unhandled native external call: {name} at 0x{address:08x}')


class SyspNativeLoader(LibOracle):
    """Relocatable SYSP image with explicit, observable external hooks."""

    def __init__(self, so_path: Path, trace: bool = False):
        self._registered_hooks: dict[str, Callable[[dict], int | None]] = {}
        self._hook_addr: dict[str, int] = {}
        self.external_calls: list[dict] = []
        self.unimplemented_externals: list[str] = []
        self._pthread_next_key = 1
        self._pthread_values: dict[int, int] = {}
        super().__init__(so_path=Path(so_path), trace=trace)
        for address, joined in self._hooks.items():
            for name in joined.split('/'):
                self._hook_addr[name] = address

    def call(self, va: int, args: list[int] | None = None, timeout_us: int = 20_000_000) -> int:
        return super().call(va, args or [], timeout_us=timeout_us)

    def read(self, va: int, size: int) -> bytes:
        return super().read(va, size)

    def read_cstr(self, va: int, limit: int = 4096) -> str:
        out = bytearray()
        for offset in range(limit):
            byte = bytes(self.uc.mem_read(va + offset, 1))[0]
            if byte == 0:
                return out.decode('latin1')
            out.append(byte)
        raise ValueError(f'unterminated string at 0x{va:08x}')

    def write(self, va: int, data: bytes) -> None:
        super().write(va, data)

    def register_hook(self, name: str, handler: Callable[[dict], int | None]) -> None:
        if not isinstance(name, str) or not name:
            raise ValueError('hook name must be a non-empty string')
        if not callable(handler):
            raise TypeError(f'hook for {name} is not callable')
        self._registered_hooks[name] = handler
        self._ensure_hook(name)

    def _ensure_hook(self, name: str) -> int:
        address = self._hook_addr.get(name)
        if address is None:
            address = HOOK_BASE + 0x100 + len(self._hooks) * 0x20
            self.uc.mem_write(address, BX_LR)
            self._hooks[address] = name
            self._hook_addr[name] = address
        return address

    def bind_api(self, name: str, handler: Callable[[dict], int | None]) -> int:
        """Bind one host-filled API slot to a deterministic local hook.

        The ELF exposes API slots as four-byte variables in ``.bss``.  Native
        code loads the slot address from the GOT and then calls the function
        pointer stored in that slot.  This method performs only that documented
        input setup; the slot address and hook address are included in traces.
        """
        if name not in self.syms:
            raise KeyError(f'not a defined native API slot: {name}')
        self.register_hook(name, handler)
        trampoline = self._ensure_hook(name)
        value_va, size = self.syms[name]
        if size != 4:
            raise ValueError(f'API slot {name} has unexpected size {size}')
        slot = BASE + value_va
        self.write(slot, struct.pack('<I', (trampoline | 1) & 0xFFFFFFFF))
        return trampoline

    def relocation_counts(self) -> dict[str, int]:
        return dict(self._relocation_counts)

    @property
    def abs32_sites(self) -> tuple[int, ...]:
        return tuple(self._abs32_sites)

    def relocation_type(self, offset: int) -> int | None:
        """Return the ARM relocation type whose target is ``offset``, if any."""
        data = self.data
        for section_name in ('.rel.dyn', '.rel.plt'):
            section = self.secs.get(section_name)
            if not section:
                continue
            for i in range(section['size'] // 8):
                r_offset, r_info = struct.unpack_from('<II', data, section['off'] + i * 8)
                if r_offset == offset:
                    return r_info & 0xFF
        return None

    def _on_code(self, uc, address, size, user_data):
        names = self._hooks.get(address)
        if not names:
            return
        aliases = names.split('/')
        args = [uc.reg_read(r) for r in (UC_ARM_REG_R0, UC_ARM_REG_R1, UC_ARM_REG_R2, UC_ARM_REG_R3)]
        sp = uc.reg_read(UC_ARM_REG_SP)
        lr = uc.reg_read(UC_ARM_REG_LR)
        event = {
            'names': tuple(aliases),
            'args': tuple(args),
            'r0': args[0], 'r1': args[1], 'r2': args[2], 'r3': args[3],
            'sp': sp, 'lr': lr,
            'hookAddress': address,
            'kind': 'native-external-input',
        }
        self.external_calls.append(event)

        for alias in aliases:
            handler = self._registered_hooks.get(alias)
            if handler is not None:
                event['name'] = alias
                event['handledBy'] = 'registered-hook'
                result = handler(event)
                if result is not None:
                    uc.reg_write(UC_ARM_REG_R0, int(result) & 0xFFFFFFFF)
                return
        if self._builtin_hook(aliases, args, uc):
            event['name'] = aliases[0]
            event['handledBy'] = 'builtin-libc'
            return

        name = '/'.join(aliases)
        event['name'] = name
        event['handledBy'] = 'unhandled'
        if name not in self.unimplemented_externals:
            self.unimplemented_externals.append(name)
        raise UnboundExternal(name, address)

    def _builtin_hook(self, aliases: tuple[str, ...], args: list[int], uc) -> bool:
        def any_name(*wanted: str) -> bool:
            for alias in aliases:
                for name in wanted:
                    if name.endswith('*') and alias.startswith(name[:-1]):
                        return True
                    if alias == name:
                        return True
            return False

        r0, r1, r2 = args[:3]
        if any_name('memcpy', '__aeabi_memcpy*', 'memmove', '__aeabi_memmove*'):
            uc.mem_write(r0, bytes(uc.mem_read(r1, r2)))
            return True
        if any_name('memset'):
            uc.mem_write(r0, bytes([r1 & 0xFF] * r2))
            return True
        if any_name('__aeabi_memset*'):
            # ABI order is (dest, n, byte), unlike C memset(dest, byte, n).
            uc.mem_write(r0, bytes([r2 & 0xFF] * r1))
            return True
        if any_name('__aeabi_memclr*', 'bzero'):
            uc.mem_write(r0, b'\x00' * r1)
            return True
        if any_name('malloc', 'calloc'):
            is_calloc = 'calloc' in aliases
            size = r0 * r1 if is_calloc else r0
            pointer = self._heap_alloc(size)
            if is_calloc:
                uc.mem_write(pointer, b'\x00' * size)
            uc.reg_write(UC_ARM_REG_R0, pointer)
            return True
        if any_name('free'):
            return True
        if any_name('realloc'):
            if r0 == 0:
                uc.reg_write(UC_ARM_REG_R0, self._heap_alloc(r1))
            return True
        if any_name('__stack_chk_fail'):
            raise RuntimeError('__stack_chk_fail invoked: native stack canary was corrupted')
        if any_name('strlen'):
            n = 0
            while bytes(uc.mem_read(r0 + n, 1))[0] != 0:
                n += 1
            uc.reg_write(UC_ARM_REG_R0, n)
            return True
        if any_name('strcmp'):
            n = 0
            while True:
                a = bytes(uc.mem_read(r0 + n, 1))[0]
                b = bytes(uc.mem_read(r1 + n, 1))[0]
                if a != b or a == 0:
                    uc.reg_write(UC_ARM_REG_R0, (a - b) & 0xFFFFFFFF)
                    return True
                n += 1
        if any_name('strncmp'):
            for n in range(r2):
                a = bytes(uc.mem_read(r0 + n, 1))[0]
                b = bytes(uc.mem_read(r1 + n, 1))[0]
                if a != b or a == 0:
                    uc.reg_write(UC_ARM_REG_R0, (a - b) & 0xFFFFFFFF)
                    return True
            uc.reg_write(UC_ARM_REG_R0, 0)
            return True
        if any_name('strchr'):
            ch = r1 & 0xFF
            n = 0
            while True:
                byte = bytes(uc.mem_read(r0 + n, 1))[0]
                if byte == ch:
                    uc.reg_write(UC_ARM_REG_R0, r0 + n)
                    return True
                if byte == 0:
                    uc.reg_write(UC_ARM_REG_R0, 0)
                    return True
                n += 1
        if any_name('strcpy'):
            n = 0
            while True:
                byte = bytes(uc.mem_read(r1 + n, 1))
                uc.mem_write(r0 + n, byte)
                if byte == b'\x00':
                    break
                n += 1
            uc.reg_write(UC_ARM_REG_R0, r0)
            return True
        if any_name('strcat'):
            n = 0
            while bytes(uc.mem_read(r0 + n, 1))[0] != 0:
                n += 1
            m = 0
            while True:
                byte = bytes(uc.mem_read(r1 + m, 1))
                uc.mem_write(r0 + n + m, byte)
                if byte == b'\x00':
                    break
                m += 1
            uc.reg_write(UC_ARM_REG_R0, r0)
            return True
        if any_name('memcmp'):
            for n in range(r2):
                a = bytes(uc.mem_read(r0 + n, 1))[0]
                b = bytes(uc.mem_read(r1 + n, 1))[0]
                if a != b:
                    uc.reg_write(UC_ARM_REG_R0, (a - b) & 0xFFFFFFFF)
                    return True
            uc.reg_write(UC_ARM_REG_R0, 0)
            return True
        if any_name('memchr'):
            target = r1 & 0xFF
            for n in range(r2):
                if bytes(uc.mem_read(r0 + n, 1))[0] == target:
                    uc.reg_write(UC_ARM_REG_R0, r0 + n)
                    return True
            uc.reg_write(UC_ARM_REG_R0, 0)
            return True
        if any_name('strstr'):
            hay = bytearray()
            p = r0
            while (b := bytes(uc.mem_read(p, 1))[0]) != 0:
                hay.append(b); p += 1
            needle = bytearray()
            p = r1
            while (b := bytes(uc.mem_read(p, 1))[0]) != 0:
                needle.append(b); p += 1
            pos = hay.find(needle)
            uc.reg_write(UC_ARM_REG_R0, r0 + pos if pos >= 0 else 0)
            return True
        if any_name('__cxa_atexit', '__aeabi_atexit', '__cxa_finalize'):
            # Static destructors are irrelevant to oracle processes; retain the
            # registration event in external_calls and report success.
            return True
        if any_name('pthread_key_create'):
            key = self._pthread_next_key
            self._pthread_next_key += 1
            if r0:
                uc.mem_write(r0, struct.pack('<I', key))
            uc.reg_write(UC_ARM_REG_R0, 0)
            return True
        if any_name('pthread_getspecific'):
            uc.reg_write(UC_ARM_REG_R0, self._pthread_values.get(r0, 0))
            return True
        if any_name('pthread_setspecific'):
            self._pthread_values[r0] = r1
            uc.reg_write(UC_ARM_REG_R0, 0)
            return True
        if any_name('pthread_key_delete', 'pthread_mutex_init', 'pthread_mutex_destroy',
                    'pthread_mutex_lock', 'pthread_mutex_unlock', 'pthread_detach',
                    'pthread_cond_init', 'pthread_cond_destroy', 'pthread_cond_signal',
                    'pthread_cond_broadcast', 'pthread_cond_wait', 'pthread_join', 'sched_yield'):
            uc.reg_write(UC_ARM_REG_R0, 0)
            return True
        if any_name('pthread_self'):
            uc.reg_write(UC_ARM_REG_R0, 1)
            return True
        return False


def _word_at(loader: SyspNativeLoader, va: int) -> int:
    return struct.unpack('<I', loader.read(va, 4))[0]


if __name__ == '__main__':
    import argparse

    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument('so', type=Path)
    ap.add_argument('--inspect', action='store_true', help='print relocation counts and selected GOT words')
    ns = ap.parse_args()
    image = SyspNativeLoader(ns.so)
    if ns.inspect:
        for va in (0x66008, 0x6493C, 0x64ABC, 0x66004):
            print(f'0x{va:08x}: type={image.relocation_type(va)} word=0x{_word_at(image, BASE + va):08x}')
