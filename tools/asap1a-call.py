#!/usr/bin/env python3
"""
ASAP1A 变体的通用 oracle 调用器（**5 参数**：第 5 个在栈上）。

    python3 tools/asap1a-call.py call  <variantId|0xaddr> <seedHex>
    python3 tools/asap1a-call.py trace <variantId|0xaddr> <seedHex> [hookAddr ...]
    python3 tools/asap1a-call.py sample <variantId> [out.json]

签名（Ghidra 反编译口径）：
    ASAP1A_CCP_ComputeKeyFromSeed_<ID>(uchar *seed, ushort seedLen,
                                       uchar *key, ushort keyMaxLen,
                                       ushort *outLen)
→ r0..r3 + **[sp] = &outLen**（第 5 参在栈上，lib_oracle.call 只支持 4 参，故单独写）。
"""
import json
import struct
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from lib_oracle import (  # noqa: E402
    LibOracle, STACK_ADDR, STACK_SIZE, HEADROOM, MAGIC_RET,
    UC_ARM_REG_R0, UC_ARM_REG_R1, UC_ARM_REG_R2, UC_ARM_REG_R3,
    UC_ARM_REG_SP, UC_ARM_REG_LR, UC_HOOK_CODE,
)

# 栈底附近放缓冲；HEADROOM 清零区在栈顶，互不干扰
SEED_ADDR = STACK_ADDR + 0x400
KEY_ADDR = STACK_ADDR + 0x500
OUTLEN_ADDR = STACK_ADDR + 0x600
KEYMAX = 16

SEEDS = [
    0x00000000, 0x00000001, 0x00000002, 0x000000FF,
    0x00000100, 0x00008000, 0x0000FFFF, 0x00010000,
    0x00800000, 0x00FFFFFF, 0x01000000, 0x01234567,
    0x0F0F0F0F, 0x12345678, 0x1ABCDEF0, 0x23456789,
    0x3456789A, 0x456789AB, 0x56789ABC, 0x6789ABCD,
    0x789ABCDE, 0x7FFFFFFF, 0x80000000, 0x89ABCDEF,
    0x9ABCDEF0, 0xAABBCCDD, 0xABCDEF01, 0xDEADBEEF,
    0xF0F0F0F0, 0xFEDCBA98, 0xFF000000, 0xFFFFFFFF,
]


def sym_for(o, vid):
    """变体 ID（可短可长）→ 符号名。"""
    if vid.startswith('0x'):
        # ⚠️ 输入是 **Ghidra 地址**（= ELF vaddr），而 lib_oracle 映射在 vaddr + BASE
        return int(vid, 16) + 0x10000
    cands = [n for n in o.syms
             if 'ASAP1A_CCP_ComputeKeyFromSeed_' in n and vid in n]
    if not cands:
        raise KeyError(f'找不到含 {vid} 的 ASAP1A 符号；现有 {len(o.syms)} 个符号')
    # 取最长匹配里最短的那个（避免 _XXX / _XXX_FBL 混淆）
    return o.addr_of(min(cands, key=len))


def call5(o, target, seed_bytes, hooks=(), regs=(0, 1, 2, 3, 4, 5, 6, 9, 10, 11), log=None):
    uc = o.uc
    sp = STACK_ADDR + STACK_SIZE - HEADROOM
    uc.mem_write(SEED_ADDR, bytes(seed_bytes) + b'\x00' * 8)
    uc.mem_write(KEY_ADDR, b'\x00' * KEYMAX)
    uc.mem_write(OUTLEN_ADDR, b'\x00\x00')
    for i, v in enumerate([SEED_ADDR, len(seed_bytes), KEY_ADDR, KEYMAX]):
        uc.reg_write([UC_ARM_REG_R0, UC_ARM_REG_R1, UC_ARM_REG_R2, UC_ARM_REG_R3][i], v)
    uc.reg_write(UC_ARM_REG_SP, sp)
    uc.mem_write(sp, b'\x00' * HEADROOM)
    uc.mem_write(sp, struct.pack('<I', OUTLEN_ADDR))     # ← 第 5 参
    uc.reg_write(UC_ARM_REG_LR, MAGIC_RET)
    o._heap_ptr = 0x0D000000
    if hooks:
        for h in hooks:
            uc.hook_add(UC_HOOK_CODE, _mk_hook(o, log, regs), begin=h, end=h)
    uc.emu_start(target | 1, MAGIC_RET, timeout=10_000_000, count=20_000_000)
    ret = uc.reg_read(UC_ARM_REG_R0) & 0xFFFFFFFF
    key = bytes(uc.mem_read(KEY_ADDR, KEYMAX))
    outlen = struct.unpack('<H', bytes(uc.mem_read(OUTLEN_ADDR, 2)))[0]
    return ret, key, outlen


REG_IDS = {
    0: UC_ARM_REG_R0, 1: UC_ARM_REG_R1, 2: UC_ARM_REG_R2, 3: UC_ARM_REG_R3,
    4: UC_ARM_REG_R0 + 4, 5: UC_ARM_REG_R0 + 5, 6: UC_ARM_REG_R0 + 6,
    7: UC_ARM_REG_R0 + 7, 8: UC_ARM_REG_R0 + 8, 9: UC_ARM_REG_R0 + 9,
    10: UC_ARM_REG_R0 + 10, 11: UC_ARM_REG_R0 + 11,
}


def _mk_hook(o, log, regs):
    def _h(uc, address, size, user_data):
        row = [address - 0x10000]
        for r in regs:
            row.append(uc.reg_read(REG_IDS[r]) & 0xFFFFFFFF)
        if log is not None:
            log.append(row)
    return _h


def main():
    if len(sys.argv) < 3:
        print(__doc__)
        return 1
    mode, vid = sys.argv[1], sys.argv[2]
    o = LibOracle()
    tgt = sym_for(o, vid)
    name = vid if isinstance(tgt, int) else tgt
    print(f'# {name} @ 0x{tgt if isinstance(tgt,int) else o.syms[tgt][0]:x}')

    if mode == 'call':
        s = bytes.fromhex(sys.argv[3].replace('0x', '').rjust(8, '0'))
        ret, key, outlen = call5(o, tgt, s)
        print(f'ret=0x{ret:08x} outlen={outlen} key={bytes(key[:outlen]).hex()}')
    elif mode == 'trace':
        s = bytes.fromhex(sys.argv[3].replace('0x', '').rjust(8, '0'))
        # ⚠️ 同 sym_for：hook 地址也是 Ghidra 口径，要加 BASE
        hooks = [int(x, 16) + 0x10000 for x in sys.argv[4:]] \
            or [tgt]
        log = []
        ret, key, outlen = call5(o, tgt, s, hooks=hooks, log=log)
        print(f'ret=0x{ret:08x} outlen={outlen} key={bytes(key[:outlen]).hex()}')
        print('pc\t' + '\t'.join(f'R{r}' for r in (0, 1, 2, 3, 4, 5, 6, 9, 10, 11)))
        for row in log[:400]:
            print('0x%06x\t' % row[0] + '\t'.join('0x%08x' % v for v in row[1:]))
        print(f'# {len(log)} 条')
    elif mode == 'sample':
        out = sys.argv[3] if len(sys.argv) > 3 else None
        rows = []
        for s in SEEDS:
            b = s.to_bytes(4, 'big')
            try:
                ret, key, outlen = call5(o, tgt, b)
                k = bytes(key[:outlen]).hex().upper() if ret else None
            except Exception as e:
                k = None
                print('  !', f'{s:08X}', str(e)[:80])
            rows.append({'seed': f'{s:08X}', 'key': k, 'outlen': outlen})
        print('\n'.join(f'  {r["seed"]} -> {r["key"]}' for r in rows))
        if out:
            Path(out).write_text(json.dumps({vid: rows}, indent=1))
            print(f'→ {out}')
    else:
        print(__doc__)
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())
