#!/usr/bin/env python3
"""
通用 oracle：在 Unicorn 里跑 libPORSCHE_ENTERSYSPASSWORD.so 的任意函数。

    python3 tools/lib-oracle.py call Porsche_Mode_28 0x12345678
    python3 tools/lib-oracle.py trace Porsche_Mode_28 0x12345678
    python3 tools/lib-oracle.py sample Porsche_Mode_28 out.json [n]

设计要点（沿用 tools/sa2-unicorn-oracle.py 的映射/重定位逻辑，但不再绑死
calculateSecurityKeySA2 一个入口）：
  * 载入所有 PT_LOAD，按 load bias 重定位
  * 未定义外部符号 → hook 页里的 `bx lr` 桩，按名字做 memcpy/memclr 等副作用
  * 支持按符号名或裸地址调用，R0..R3 传参，返回 R0
"""
import json
import struct
import sys
from pathlib import Path

from unicorn import Uc, UC_ARCH_ARM, UC_MODE_THUMB, UC_HOOK_CODE
from unicorn.arm_const import (
    UC_ARM_REG_R0, UC_ARM_REG_R1, UC_ARM_REG_R2, UC_ARM_REG_R3,
    UC_ARM_REG_SP, UC_ARM_REG_LR, UC_ARM_REG_PC, UC_ARM_REG_R12,
)

from reference_paths import native_path

SO = native_path('PORSCHE_ENTERSYSPASSWORD.so', required=True)
BASE = 0x10000
STACK_ADDR = 0x0F000000
STACK_SIZE = 0x00200000
# 每次调用把 [SP, 栈顶) 清零：Porsche_Mode_6E/6F… 的 worker 会按 **字数** 读
# 4×blob 字节数，**越出自己的栈帧**（原厂就这么写的），多读到的必须确定为零
HEADROOM = 0x2000
HOOK_BASE = 0x0E000000
HOOK_SIZE = 0x00020000
HEAP_BASE = 0x0D000000          # malloc 的 bump 堆（Porsche_Mode_6E 族需要）
HEAP_SIZE = 0x00100000
CANARY_ADDR = HOOK_BASE + 0x1F000
MAGIC_RET = 0xDEAD0000
BX_LR = b'\x70\x47'


def parse_elf_loads(data):
    e_phoff, = struct.unpack_from('<I', data, 28)
    e_phentsize, e_phnum = struct.unpack_from('<HH', data, 42)
    loads = []
    for i in range(e_phnum):
        o = e_phoff + i * e_phentsize
        p_type, p_offset, p_vaddr, p_paddr, p_filesz, p_memsz, p_flags, p_align = struct.unpack_from('<IIIIIIII', data, o)
        if p_type == 1:
            loads.append((p_vaddr, p_offset, p_filesz, p_memsz))
    return loads


def page_align(x, up=True):
    return (x + 0xFFF) & ~0xFFF if up else x & ~0xFFF


def sections(data):
    e_shoff, = struct.unpack_from('<I', data, 32)
    e_shentsize, e_shnum, e_shstrndx = struct.unpack_from('<HHH', data, 46)
    shstr_off, = struct.unpack_from('<I', data, e_shoff + e_shstrndx * e_shentsize + 16)
    out = {}
    for i in range(e_shnum):
        o = e_shoff + i * e_shentsize
        f = struct.unpack_from('<IIIIIIIIII', data, o)
        nm = data[shstr_off + f[0]:shstr_off + f[0] + 64].split(b'\x00', 1)[0].decode('latin1')
        out[nm] = dict(addr=f[3], off=f[4], size=f[5], type=f[1])
    return out


def load_symbols(data, secs):
    ds, dsn = secs['.dynsym'], secs['.dynstr']

    def s_at(o):
        e = data.index(b'\x00', dsn['off'] + o)
        return data[dsn['off'] + o:e].decode('latin1')

    syms = {}
    for i in range(ds['size'] // 16):
        o = ds['off'] + i * 16
        st_name, st_value, st_size, st_info, st_other, st_shndx = struct.unpack_from('<IIIBBH', data, o)
        if st_shndx == 0:
            continue
        syms[s_at(st_name)] = (st_value & ~1, st_size)
    return syms


class LibOracle:
    def __init__(self, so_path=SO, trace=False):
        self.data = Path(so_path).read_bytes()
        self.secs = sections(self.data)
        self.syms = load_symbols(self.data, self.secs)
        self.uc = Uc(UC_ARCH_ARM, UC_MODE_THUMB)
        self._map()
        self._relocate()
        self.trace = trace
        self.trace_log = []
        self.uc.hook_add(UC_HOOK_CODE, self._on_code, begin=HOOK_BASE, end=HOOK_BASE + HOOK_SIZE - 1)
        if trace:
            self.uc.hook_add(UC_HOOK_CODE, self._on_trace,
                             begin=BASE + self.secs['.text']['addr'],
                             end=BASE + self.secs['.text']['addr'] + self.secs['.text']['size'] - 1)
        self.uc.reg_write(UC_ARM_REG_SP, STACK_ADDR + STACK_SIZE - 0x100)

    def _map(self):
        uc = self.uc
        for vaddr, off, filesz, memsz in parse_elf_loads(self.data):
            start = page_align(vaddr + BASE, up=False)
            end = page_align(vaddr + BASE + memsz, up=True)
            uc.mem_map(start, end - start)
            uc.mem_write(vaddr + BASE, self.data[off:off + filesz])
        uc.mem_map(STACK_ADDR, STACK_SIZE)
        uc.mem_map(HEAP_BASE, HEAP_SIZE)
        self._heap_ptr = HEAP_BASE
        uc.mem_map(page_align(HOOK_BASE, up=False), HOOK_SIZE)
        uc.mem_write(CANARY_ADDR, struct.pack('<I', 0x1234ABCD))

    def _relocate(self):
        uc, data = self.uc, self.data
        secs = self.secs
        ds, dsn = secs['.dynsym'], secs['.dynstr']

        def dstr(off):
            e = data.index(b'\x00', dsn['off'] + off)
            return data[dsn['off'] + off:e].decode('latin1')

        def sym_of(idx):
            o = ds['off'] + idx * 16
            st_name, st_value, st_size, st_info, st_other, st_shndx = struct.unpack_from('<IIIBBH', data, o)
            return dstr(st_name), st_value, st_shndx

        self._hooks = {}
        self._relocation_counts = {
            'ABS32': 0, 'GLOB_DAT': 0, 'JUMP_SLOT': 0, 'RELATIVE': 0,
        }
        self._abs32_sites = []
        next_tramp = [0]

        def trampoline_for(name):
            tramp = HOOK_BASE + 0x100 + next_tramp[0] * 0x20
            next_tramp[0] += 1
            uc.mem_write(tramp, BX_LR)
            self._hooks[tramp] = name
            return tramp

        for sect in ('.rel.dyn', '.rel.plt'):
            sec = secs.get(sect)
            if not sec:
                continue
            for i in range(sec['size'] // 8):
                o = sec['off'] + i * 8
                r_offset, r_info = struct.unpack_from('<II', data, o)
                r_type = r_info & 0xff
                sym_idx = r_info >> 8
                place = r_offset + BASE
                if r_type == 2:
                    # R_ARM_ABS32: memory holds the addend (REL, not RELA).
                    # Defined symbols need both symbol value and load bias;
                    # undefined code symbols need a Thumb-callable trampoline.
                    addend = struct.unpack('<I', bytes(uc.mem_read(place, 4)))[0]
                    if sym_idx == 0:
                        target = BASE + addend
                    else:
                        nm, val, shndx = sym_of(sym_idx)
                        if shndx != 0:
                            target = BASE + val + addend
                        else:
                            target = trampoline_for(nm) | 1
                    uc.mem_write(place, struct.pack('<I', target & 0xffffffff))
                    self._abs32_sites.append(r_offset)
                    self._relocation_counts['ABS32'] += 1
                elif r_type == 23:
                    addend = struct.unpack('<I', bytes(uc.mem_read(place, 4)))[0]
                    uc.mem_write(place, struct.pack('<I', (BASE + addend) & 0xFFFFFFFF))
                    self._relocation_counts['RELATIVE'] += 1
                elif r_type in (21, 22):
                    nm, val, shndx = sym_of(sym_idx)
                    if shndx != 0:
                        uc.mem_write(place, struct.pack('<I', (val + BASE) & 0xFFFFFFFF))
                    elif nm == '__stack_chk_guard':
                        uc.mem_write(place, struct.pack('<I', CANARY_ADDR))
                    else:
                        uc.mem_write(place, struct.pack('<I', trampoline_for(nm) | 1))
                    self._relocation_counts['GLOB_DAT' if r_type == 21 else 'JUMP_SLOT'] += 1

    def _on_code(self, uc, address, size, user_data):
        raw = self._hooks.get(address)
        if not raw:
            return
        names = raw.split('/')
        r0, r1, r2 = (uc.reg_read(r) for r in (UC_ARM_REG_R0, UC_ARM_REG_R1, UC_ARM_REG_R2))
        if any(n.startswith('__aeabi_memcpy') or n == 'memcpy' for n in names):
            uc.mem_write(r0, bytes(uc.mem_read(r1, r2)))
        elif any(n == 'memset' for n in names):
            uc.mem_write(r0, bytes([r1 & 0xFF] * r2))
        elif any(n.startswith('__aeabi_memclr') for n in names):
            uc.mem_write(r0, b'\x00' * r1)
        elif any(n == '__stack_chk_fail' for n in names):
            raise RuntimeError('__stack_chk_fail 触发 —— canary 被破坏')
        # ── 分配器：Porsche_Mode_6E/6F/… 会 malloc 一块输出缓冲 ──
        #    不实现的话桩只返回 `bx lr`，R0 仍是 size 本身 → 写未映射内存
        elif any(x in ('malloc', 'calloc') for x in names):
            is_calloc = 'calloc' in names
            size = r0 * r1 if is_calloc else r0
            p = self._heap_alloc(size)
            if is_calloc:
                uc.mem_write(p, b'\x00' * size)
            uc.reg_write(UC_ARM_REG_R0, p)
        elif 'free' in names:
            pass                      # bump 堆不回收
        elif 'realloc' in names:
            if r0 == 0:               # 只对 NULL 兜底，其余保持原指针
                uc.reg_write(UC_ARM_REG_R0, self._heap_alloc(r1))

    def _heap_alloc(self, n):
        n = (max(n, 4) + 15) & ~15
        if self._heap_ptr + n > HEAP_BASE + HEAP_SIZE:
            raise RuntimeError(f'oracle 堆耗尽（申请 {n} 字节）')
        p = self._heap_ptr
        self._heap_ptr += n
        return p

    def _on_trace(self, uc, address, size, user_data):
        pc = address - BASE
        if len(self.trace_log) < 4000:
            self.trace_log.append((pc, uc.reg_read(UC_ARM_REG_R0), uc.reg_read(UC_ARM_REG_R1),
                                   uc.reg_read(UC_ARM_REG_R2), uc.reg_read(UC_ARM_REG_R3)))

    def addr_of(self, name_or_hex):
        """返回**仿真运行地址**。.dynsym 的 st_value 是链接时 vaddr（= Ghidra 地址 - BASE），
        实际映射在 vaddr + BASE，所以这里要加回 BASE。"""
        if isinstance(name_or_hex, int):
            return name_or_hex
        if name_or_hex.startswith('0x'):
            return int(name_or_hex, 16)
        if name_or_hex not in self.syms:
            raise KeyError(f'符号 {name_or_hex} 不存在')
        return self.syms[name_or_hex][0] + BASE

    def call(self, target, args=(), timeout_us=3_000_000):
        if isinstance(target, str):
            target = self.addr_of(target)
        for i, v in enumerate(args[:4]):
            self.uc.reg_write([UC_ARM_REG_R0, UC_ARM_REG_R1, UC_ARM_REG_R2, UC_ARM_REG_R3][i], v & 0xFFFFFFFF)
        sp = STACK_ADDR + STACK_SIZE - HEADROOM
        self.uc.reg_write(UC_ARM_REG_SP, sp)
        self.uc.mem_write(sp, b'\x00' * HEADROOM)
        self._heap_ptr = HEAP_BASE          # 每次调用重置 bump 堆，避免跨调用污染
        self.uc.reg_write(UC_ARM_REG_LR, MAGIC_RET)
        self.uc.emu_start(target | 1, MAGIC_RET, timeout=timeout_us, count=20_000_000)
        return self.uc.reg_read(UC_ARM_REG_R0) & 0xFFFFFFFF

    def read(self, addr, n):
        return bytes(self.uc.mem_read(addr, n))

    def write(self, addr, b):
        self.uc.mem_write(addr, bytes(b))


def main():
    if len(sys.argv) < 3:
        print(__doc__)
        return
    mode, name = sys.argv[1], sys.argv[2]
    o = LibOracle(trace=(mode == 'trace'))
    seeds = [0x00000000, 0x00000001, 0x12345678, 0xFFFFFFFF, 0x80000000, 0x01020304]
    if mode == 'call':
        s = int(sys.argv[3], 16) if len(sys.argv) > 3 else 0x12345678
        print(f'{name}(0x{s:08x}) = 0x{o.call(name, [s]):08x}')
    elif mode == 'trace':
        s = int(sys.argv[3], 16) if len(sys.argv) > 3 else 0x12345678
        r = o.call(name, [s])
        print(f'ret 0x{r:08x}')
        print('pc\tR0\tR1\tR2\tR3')
        for pc, a, b, c, d in o.trace_log:
            print(f'0x{pc:06x}\t0x{a:08x}\t0x{b:08x}\t0x{c:08x}\t0x{d:08x}')
    elif mode == 'sample':
        rows = []
        for s in seeds:
            rows.append({'seed': f'{s:08X}', 'key': f'{o.call(name, [s]):08X}'})
        Path(sys.argv[3]).write_text(json.dumps({name: rows}, indent=1))
        print(f'→ {sys.argv[3]}')


if __name__ == '__main__':
    main()
