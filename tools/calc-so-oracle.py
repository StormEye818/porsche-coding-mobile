#!/usr/bin/env python3
"""Replay CALC/SYSP identity formula branches in Unicorn and write vectors.

The output is checked in as ``tools/calc-formula-so-vectors.json`` so the
Node gate can validate the JavaScript VM without requiring Unicorn at test
time.  Run this script when the reference package or VM semantics change.
"""
from __future__ import annotations

import hashlib
import json
import math
import re
import struct
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
TOOLS = ROOT / "tools"
sys.path.insert(0, str(TOOLS))

from lib_oracle import BASE, HEAP_BASE, MAGIC_RET, LibOracle  # noqa: E402
from reference_paths import native_path  # noqa: E402
from calc_formula_vm import compile_expression, special_formula  # noqa: E402

try:
    from unicorn.arm_const import (
        UC_ARM_REG_C1_C0_2,
        UC_ARM_REG_D0,
        UC_ARM_REG_FPEXC,
        UC_ARM_REG_LR,
        UC_ARM_REG_R0,
        UC_ARM_REG_R1,
        UC_ARM_REG_R2,
        UC_ARM_REG_R3,
        UC_ARM_REG_SP,
    )
except ImportError as exc:  # pragma: no cover - optional offline tool
    raise SystemExit("需要 unicorn 才能重放 CALC SO；请安装后重跑。") from exc

CALC = native_path("PORSCHE_CALC.so", required=True)
SYSP = native_path("PORSCHE_SYSP.so", required=True)
READWRITE = native_path("PORSCHE_READWRITE.so", required=True)
COMM = native_path("PORSCHE_COMM.so", required=True)
OUT = TOOLS / "calc-formula-so-vectors.json"

STACK_ADDR = 0x0F000000
STACK_SIZE = 0x00200000


def sha(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


class NativeCalcOracle(LibOracle):
    """LibOracle with the package's ARM softfp and libc hooks."""

    def __init__(self, path: Path, extended_hooks: bool = False):
        super().__init__(so_path=path)
        self.unknown = set()
        self.extended_hooks = extended_hooks
        self.uc.reg_write(UC_ARM_REG_C1_C0_2, 0x00F00000)
        self.uc.reg_write(UC_ARM_REG_FPEXC, 0x40000000)
        self.uc.mem_map(0x0C000000, 0x10000)

    def cstr(self, address: int) -> bytes:
        out = bytearray()
        while True:
            byte = self.uc.mem_read(address + len(out), 1)[0]
            if byte == 0:
                return bytes(out)
            out.append(byte)

    def _format(self, fmt: str, args: list[int]) -> bytes:
        out = ""
        index = 0
        arg_i = 0
        while index < len(fmt):
            if fmt[index] != "%":
                out += fmt[index]
                index += 1
                continue
            if fmt[index:index + 2] == "%%":
                out += "%"
                index += 2
                continue
            match = re.match(
                r"%(?:[-+ #0]*)(\d*)(?:\.(\d+))?(?:hh|h|ll|l)?([diuoxXfFeEgGcs])",
                fmt[index:],
            )
            if not match:
                out += fmt[index]
                index += 1
                continue
            spec, width, precision, kind = match.group(0), match.group(1), match.group(2), match.group(3)
            index += len(spec)
            value = args[arg_i] if arg_i < len(args) else 0
            arg_i += 1
            if kind == "s":
                text = self.cstr(value).decode("latin1")
                out += ("%" + width + ("." + precision if precision else "") + "s") % text
            elif kind == "c":
                out += chr(value & 0xFF)
            else:
                if kind in "fFeEgG":
                    lo = value
                    hi = args[arg_i] if arg_i < len(args) else 0
                    arg_i += 1
                    value = struct.unpack("<d", struct.pack("<II", lo, hi))[0]
                elif kind in "di":
                    value = value if value < 0x80000000 else value - 0x100000000
                out += spec % value
        return out.encode("latin1")

    def _on_code(self, uc, address, size, user_data):
        names = (self._hooks.get(address) or "").split("/")
        regs = [uc.reg_read(r) for r in (UC_ARM_REG_R0, UC_ARM_REG_R1, UC_ARM_REG_R2, UC_ARM_REG_R3)]
        if any(n in ("_Znwj", "_Znaj") for n in names):
            uc.reg_write(UC_ARM_REG_R0, self._heap_alloc(regs[0]))
            return
        if any(n in ("_ZdlPv", "_ZdaPv", "free") for n in names):
            return
        if "strlen" in names:
            uc.reg_write(UC_ARM_REG_R0, len(self.cstr(regs[0])))
            return
        if any(n in ("sprintf", "SPRINTF") for n in names):
            fmt = self.cstr(regs[1]).decode("latin1")
            sp = uc.reg_read(UC_ARM_REG_SP)
            extra = [struct.unpack("<I", uc.mem_read(sp + i * 4, 4))[0] for i in range(8)]
            data = self._format(fmt, regs[2:4] + extra)
            uc.mem_write(regs[0], data + b"\0")
            uc.reg_write(UC_ARM_REG_R0, len(data))
            return
        if "strcat" in names:
            left = self.cstr(regs[0])
            right = self.cstr(regs[1])
            uc.mem_write(regs[0], left + right + b"\0")
            uc.reg_write(UC_ARM_REG_R0, regs[0])
            return
        if any(n in ("strcpy", "Strcpy") for n in names):
            uc.mem_write(regs[0], self.cstr(regs[1]) + b"\0")
            uc.reg_write(UC_ARM_REG_R0, regs[0])
            return
        if "strncmp" in names:
            left = self.cstr(regs[0])[:regs[2]]
            right = self.cstr(regs[1])[:regs[2]]
            uc.reg_write(UC_ARM_REG_R0, 0 if left == right else (1 if left > right else 0xFFFFFFFF))
            return
        if self.extended_hooks and "memcmp" in names:
            left = bytes(uc.mem_read(regs[0], regs[2]))
            right = bytes(uc.mem_read(regs[1], regs[2]))
            uc.reg_write(UC_ARM_REG_R0, 0 if left == right else (1 if left > right else 0xFFFFFFFF))
            return
        if self.extended_hooks and any(n in ("dlopen", "dlsym") for n in names):
            # OdxScript's locale/resource probes are not package-code targets.
            # Returning null keeps their optional resource paths disabled.
            uc.reg_write(UC_ARM_REG_R0, 0)
            return
        if self.extended_hooks and "readlink" in names:
            uc.reg_write(UC_ARM_REG_R0, 0xFFFFFFFF)
            return
        if "strtoul" in names or "strtol" in names:
            text = self.cstr(regs[0]).decode("latin1", errors="ignore")
            base = regs[2] or 10
            match = re.match(r"\s*([+-]?(?:0[xX][0-9a-fA-F]+|[0-9]+))", text)
            token = match.group(1) if match else ""
            try:
                value = int(token, 16 if token.lower().startswith(("0x", "-0x", "+0x")) else base) if token else 0
            except ValueError:
                value = 0
            uc.reg_write(UC_ARM_REG_R0, value & 0xFFFFFFFF)
            return
        if "strtod" in names:
            text = self.cstr(regs[0]).decode("latin1", errors="ignore")
            match = re.match(r"\s*([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?)", text)
            value = float(match.group(1)) if match else 0.0
            lo, hi = struct.unpack("<II", struct.pack("<d", value))
            uc.reg_write(UC_ARM_REG_R0, lo)
            uc.reg_write(UC_ARM_REG_R1, hi)
            return
        if "pow" in names:
            x = struct.unpack("<d", struct.pack("<II", regs[0], regs[1]))[0]
            y = struct.unpack("<d", struct.pack("<II", regs[2], regs[3]))[0]
            try:
                value = math.pow(x, y) if x >= 0 or float(y).is_integer() else float("nan")
            except ValueError:
                value = float("nan")
            lo, hi = struct.unpack("<II", struct.pack("<d", value))
            uc.reg_write(UC_ARM_REG_R0, lo)
            uc.reg_write(UC_ARM_REG_R1, hi)
            return
        if "__aeabi_idiv" in names:
            a = struct.unpack("<i", struct.pack("<I", regs[0]))[0]
            b = struct.unpack("<i", struct.pack("<I", regs[1]))[0]
            q = abs(a) // abs(b) if b else 0
            q = -q if (a < 0) ^ (b < 0) else q
            uc.reg_write(UC_ARM_REG_R0, q & 0xFFFFFFFF)
            if any(n.endswith("idivmod") for n in names):
                uc.reg_write(UC_ARM_REG_R1, (a - q * b) & 0xFFFFFFFF)
            return
        if names and names[0]:
            self.unknown.add("/".join(names))
        return super()._on_code(uc, address, size, user_data)

    def call_unchecked(self, target, args: list[int], timeout_us: int = 20_000_000,
                       reset_heap: bool = True) -> int:
        for i, value in enumerate(args[:4]):
            self.uc.reg_write((UC_ARM_REG_R0, UC_ARM_REG_R1, UC_ARM_REG_R2, UC_ARM_REG_R3)[i], value & 0xFFFFFFFF)
        sp = STACK_ADDR + STACK_SIZE - 0x2000
        self.uc.reg_write(UC_ARM_REG_SP, sp)
        for i, value in enumerate(args[4:]):
            self.uc.mem_write(sp + i * 4, struct.pack("<I", value & 0xFFFFFFFF))
        if reset_heap:
            self._heap_ptr = HEAP_BASE
        self.uc.reg_write(UC_ARM_REG_LR, MAGIC_RET)
        self.uc.emu_start(target | 1, MAGIC_RET, timeout=timeout_us, count=30_000_000)
        return self.uc.reg_read(UC_ARM_REG_R0) & 0xFFFFFFFF


EXPR_CASES = [
    (0x0000000B, "y=ASCII(x1,x2,x3,x4);", [0x00, 0x50, 0x32, 0x30, 0x30], 1),
    (0x0000000B, "y=ASCII(x1,x2,x3,x4);", [0x00, 0xFF, 0x41, 0x42, 0x43], 1),
    (0x0000000D, "y=HEX(x1);", [0x00, 0x00], 1),
    (0x0000000D, "y=HEX(x1);", [0x00, 0x0A], 1),
    (0x0000000D, "y=HEX(x1);", [0x00, 0xFF], 1),
    (0x0000000E, "y=HEX(x1,x2);", [0x00, 0x40, 0x00], 1),
    (0x0000000E, "y=HEX(x1,x2);", [0x00, 0x0A, 0xFF], 1),
    (0x00000010, "y=ASCII(x1,x2,x3);", [0x00, 0x42, 0x30, 0x34], 1),
    (0x00000010, "y=ASCII(x1,x2,x3);", [0x00, 0x41, 0x42, 0x43], 1),
    (0x00000048, "y=x;", [0x00], 0),
    (0x00000048, "y=x;", [0xFF], 0),
    (0x000000AA, "y=x1*256*256+x2*256+x3;", [0x00, 0x00, 0x00], 0),
    (0x000000AA, "y=x1*256*256+x2*256+x3;", [0x00, 0x3C, 0xC8], 0),
    (0x000000AA, "y=x1*256*256+x2*256+x3;", [0x01, 0x02, 0x03], 0),
    (0x00000450, "y=(HEX)(x1,x2);", [0x00, 0x40, 0x00], 1),
    (0x00000450, "y=(HEX)(x1,x2);", [0x00, 0x0A, 0xFF], 1),
    (0x00000451, "y=(HEX)(x1);", [0x00, 0x00], 1),
    (0x00000451, "y=(HEX)(x1);", [0x00, 0x0A], 1),
    (0x00002037, "y=x.bit6", [0x00], 0),
    (0x00002037, "y=x.bit6", [0x40], 0),
    (0x00002037, "y=x.bit6", [0xBF], 0),
    (0x00002037, "y=x.bit6", [0xFF], 0),
    # Non-DSN grammar coverage: arithmetic/if/bit-mask/switch oracles.
    (0x00000001, "y=x1*64/255+x2*64;", [0x04, 0x01], 0),
    (0x00000005, "if(x1<0x80) y=x*1.35-54.4;else y=x*1.35-400;", [0x00, 0x00], 0),
    (0x00000005, "if(x1<0x80) y=x*1.35-54.4;else y=x*1.35-400;", [0x00, 0x50], 0),
    (0x00000013, "y=(x1&0x07)*128+(x2>>1);", [0x03, 0x04], 0),
    (0x00000014, "switch(x1.bit0) 0:y=x2*256+x3;1:y=x2*256+x3+65536;", [0x00, 0x01, 0x02], 0),
    (0x00000014, "switch(x1.bit0) 0:y=x2*256+x3;1:y=x2*256+x3+65536;", [0x01, 0x01, 0x02], 0),
    (0x000005FD, "switch(x1%2)0:y=INT (2000+x2*0.25);default:y=INT (2064+x2*0.25);", [0x00, 0x04], 0),
    (0x000005FD, "switch(x1%2)0:y=INT (2000+x2*0.25);default:y=INT (2064+x2*0.25);", [0x01, 0x04], 0),
]

SPECIAL_7F_IDS = [0x7F000001 + index for index in range(0x1C)]


def main() -> None:
    calc = NativeCalcOracle(CALC)
    out_buf = 0x0C000000
    script_buf = 0x0C000200
    data_buf = 0x0C000400

    expressions = []
    for formula_id, source, data, offset in EXPR_CASES:
        calc.uc.mem_write(out_buf, b"\0" * 256)
        calc.uc.mem_write(script_buf, source.encode() + b"\0")
        calc.uc.mem_write(data_buf, b"\0" * 512)
        calc.uc.mem_write(data_buf, bytes(data))
        calc.call_unchecked(calc.addr_of("ResultCalcFromScript"), [out_buf, script_buf, data_buf, offset])
        expressions.append({
            "formulaId": f"0x{formula_id:08X}",
            "sourceText": source,
            "compiled": compile_expression(source),
            "dataHex": bytes(data).hex(),
            "byteOffset": offset,
            "output": calc.cstr(out_buf).decode("latin1"),
        })

    # DSN 0x8000056E is IDENTICAL:Standar, 16-bit A_BYTEFIELD, HighLow=1.
    # GetIDENTICAL returns the original identity-rule string through a hidden
    # std::string return object. Construct the formula and two std::string
    # objects with CALC's own constructor, then replay the real function on
    # the two PDK responses plus neighboring byte pairs from the DSN rules.
    calc = NativeCalcOracle(CALC, extended_hooks=True)
    bytefield_formula = (
        "IDENTICAL:Standar,BitMask=0,BaseDataType=A_BYTEFIELD,BitLength=16,"
        "Encoding=Undefined,HighLow=1,Radix=10,DataType=A_BYTEFIELD,"
        "Precision=null;"
    )
    formula_obj = 0x0C000800
    return_obj = 0x0C000840
    out_string = 0x0C000880
    cstr_buf = 0x0C000600
    # 0xC689C is the in-package basic_string(char const*) constructor used by
    # the identity consumer; preserve the heap between dependent calls.
    string_ctor_va = 0xC689C
    for index, (obj, text) in enumerate([
        (formula_obj, bytefield_formula), (return_obj, ""), (out_string, ""),
    ]):
        calc.uc.mem_write(cstr_buf, text.encode("latin1") + b"\0")
        calc.call_unchecked(
            BASE + string_ctor_va, [obj, cstr_buf, 0],
            timeout_us=1_000_000, reset_heap=index == 0,
        )

    def oracle_string(obj: int) -> str:
        ptr = struct.unpack("<I", bytes(calc.uc.mem_read(obj, 4)))[0]
        return calc.cstr(ptr).decode("latin1")

    bytefield_vectors = []
    for raw in [
        bytes([0x9F, 0x42, 0x10]),  # 981 Tiptronic -> PDK_A3_ohne_Quersperre
        bytes([0x9F, 0x01, 0x00]),  # 981 Waehlhebel -> WH
        bytes([0x9F, 0x40, 0x00]), bytes([0x9F, 0x41, 0x10]),
        bytes([0x9F, 0x02, 0x00]), bytes([0x9F, 0xFF, 0xFF]),
    ]:
        calc.uc.mem_write(data_buf, b"\0" * 512)
        calc.uc.mem_write(data_buf, raw)
        calc.call_unchecked(
            calc.addr_of("_Z12GetIDENTICALSsPhiRSsii"),
            [return_obj, formula_obj, data_buf, len(raw), out_string, 1, 0],
            timeout_us=5_000_000, reset_heap=False,
        )
        bytefield_vectors.append({
            "responseWithoutPositiveSidHex": raw.hex(),
            "byteOffset": 1,
            "bitOffset": 0,
            "output": oracle_string(return_obj),
        })

    sysp = NativeCalcOracle(SYSP)
    sysp_out = 0x0E010000
    sysp_data = 0x0E010100
    base = [0x9F, 0x10, 0x41, 0x30, 0x32, 0x55, 0x66, 0x77, 0x88, 0x99, 0xAA, 0xBB, 0xCC]
    special_7f = []
    for formula_id in SPECIAL_7F_IDS:
        index = formula_id - 0x7F000001
        lengths = [2] if index in (15, 16, 19) else ([3, 13] if index == 0 else [len(base)])
        for length in lengths:
            data = base[:length]
            byte_offset = 2 if index == 20 else 1
            sysp.uc.mem_write(sysp_out, b"\0" * 128)
            sysp.uc.mem_write(sysp_data, b"\0" * 512)
            sysp.uc.mem_write(sysp_data, bytes(data))
            sysp.call_unchecked(
                sysp.addr_of("_Z17GetSpeDsnCalcInfoiPcPhhsh"),
                [formula_id, sysp_out, sysp_data, length, byte_offset, 0],
            )
            special_7f.append({
                "formulaId": f"0x{formula_id:08X}",
                "handlerVa": f"0x{SPECIAL_7F_HANDLER_VA[index]:X}",
                "vm": special_formula(formula_id)["vm"],
                "dataHex": bytes(data).hex(),
                "byteOffset": byte_offset,
                "output": sysp.cstr(sysp_out).decode("latin1"),
            })
    # Short response + zeroed 0x200-byte GetCalcFormSidPid scratch buffer:
    # byte reads beyond responseLen observe 0x00 rather than stale memory.
    for formula_id, data in [
        (0x7F000003, [0x9F, 0x10]),
        (0x7F00001A, [0x9F, 0x7E, 0x91, 0x22, 0x33]),
        (0x7F00001B, [0x9F, 0x91]),
    ]:
        index = formula_id - 0x7F000001
        sysp.uc.mem_write(sysp_out, b"\0" * 128)
        sysp.uc.mem_write(sysp_data, b"\0" * 512)
        sysp.uc.mem_write(sysp_data, bytes(data))
        sysp.call_unchecked(
            sysp.addr_of("_Z17GetSpeDsnCalcInfoiPcPhhsh"),
            [formula_id, sysp_out, sysp_data, len(data), 1, 0],
        )
        special_7f.append({
            "formulaId": f"0x{formula_id:08X}",
            "handlerVa": f"0x{SPECIAL_7F_HANDLER_VA[index]:X}",
            "vm": special_formula(formula_id)["vm"],
            "dataHex": bytes(data).hex(),
            "byteOffset": 1,
            "output": sysp.cstr(sysp_out).decode("latin1"),
        })

    sysp.uc.mem_write(BASE + 0x44C08, b"\x70\x47")  # post-output cache assignment
    a87_cases = [
        [0x5A, 0x87, 0x30, 0x31, 0x30, 0x30, 0x00],
        [0x87, 0x00, 0x00, 0x30, 0x31, 0x30, 0x30, 0xFF],
        [0x87, 0x00, 0x00, 0x00, 0x00, 0x00, 0x30, 0x31, 0x30, 0x30],
        [0x87, 0x06, 0x50, 0x30, 0x31, 0x30, 0x30],
        [0x87, 0x0D, 0x55, 0x41, 0x42, 0x43, 0x44],
        [0x87, 0x06, 0x50, 0xFF, 0xFF, 0xFF, 0xFF],
    ]
    special_a87 = []
    for data in a87_cases:
        sysp.uc.mem_write(sysp_out, b"\0" * 64)
        sysp.uc.mem_write(sysp_data, b"\0" * 512)
        sysp.uc.mem_write(sysp_data, bytes(data))
        sysp.call_unchecked(
            sysp.addr_of("_Z21GetSpeDsn1A87CalcInfoiPcPhhsh"),
            [0x8F000001, sysp_out, sysp_data, len(data), 0, 0],
        )
        special_a87.append({
            "formulaId": "0x8F000001",
            "dataHex": bytes(data).hex(),
            "output": sysp.cstr(sysp_out).decode("latin1"),
        })

    rw = READWRITE.read_bytes()
    suffix_offset = 0x21ADCA
    suffix = rw[suffix_offset:suffix_offset + 8]
    assert suffix == bytes.fromhex("5f4675636b557361")
    md5_vectors = []
    for raw in [b"ABC", bytes.fromhex("01020304"), b"P200"]:
        md5_vectors.append({
            "inputHex": raw.hex(),
            "output": hashlib.md5(raw + suffix).hexdigest().upper(),
        })

    comm = COMM.read_bytes()
    # libPORSCHE_COMM.so:0x13240 is the live command entry called by 8F000002.
    command_bytes = bytes.fromhex("03022123")
    sysp_raw = SYSP.read_bytes()
    assert sysp_raw[0x5721B:0x5721F] == command_bytes
    assert comm[0x13240:0x13244] == bytes.fromhex("2de9f043")

    doc = {
        "schemaVersion": 1,
        "kind": "calc-formula-so-vectors",
        "source": "Unicorn replay of package CALC/SYSP machine code plus static MD5 suffix bytes",
        "artifacts": {
            "calc": {"path": CALC.name, "sha256": sha(CALC), "size": CALC.stat().st_size},
            "sysp": {"path": SYSP.name, "sha256": sha(SYSP), "size": SYSP.stat().st_size},
            "readwrite": {"path": READWRITE.name, "sha256": sha(READWRITE), "size": READWRITE.stat().st_size},
            "comm": {"path": COMM.name, "sha256": sha(COMM), "size": COMM.stat().st_size},
        },
        "expressions": expressions,
        "identicalBytefield": {
            "formulaId": "0x8000056E",
            "formulaText": bytefield_formula,
            "function": "GetIDENTICAL(std::string, unsigned char*, int, std::string&, int, int)",
            "functionSymbol": "_Z12GetIDENTICALSsPhiRSsii",
            "functionVa": "0x27090",
            "stringCtorVa": f"0x{string_ctor_va:X}",
            "input": "positive response body with response SID removed; byteOffset is relative to echo",
            "vectors": bytefield_vectors,
        },
        "sysp7f": special_7f,
        "sysp1a87": special_a87,
        "md5": {
            "function": "GetSpeDsn",
            "functionVa": "0xF3BAC",
            "implSo": "libPORSCHE_READWRITE.so:0x1058BC",
            "suffixSo": READWRITE.name,
            "suffixOffset": f"0x{suffix_offset:X}",
            "suffixHex": suffix.hex(),
            "hexCase": "upper",
            "vectors": md5_vectors,
        },
        "runtimeCommand": {
            "formulaId": "0x8F000002",
            "dispatchFunctionVa": "0x2BAF8",
            "hsaByteIndex": 19,
            "hsaMask": 8,
            "commandSo": SYSP.name,
            "commandOffset": "0x5721B",
            "commandHex": command_bytes.hex(),
            "commandLength": len(command_bytes),
            "targetSymbol": "PorscheSendCommandByIDEX",
            "targetSo": COMM.name,
            "targetVa": "0x13240",
            "resultByteIndex": 3,
            "resultRetainedValue": 24,
            "strings": ["HSA", "kein HSA", "Sondermodell", "kein Sondermodell"],
        },
    }
    OUT.write_text(json.dumps(doc, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    print(
        f"CALC_SO_VECTORS expressions={len(expressions)} "
        f"identicalBytefield={len(bytefield_vectors)} "
        f"sysp7f={len(special_7f)} sysp1a87={len(special_a87)} -> {OUT}"
    )


# Same jump-table order as tools/calc_formula_vm.py.
SPECIAL_7F_HANDLER_VA = (
    0x2B7AE, 0x2B7C0, 0x2B7F4, 0x2B7FA, 0x2B80E, 0x2B814, 0x2B81A, 0x2B820,
    0x2B826, 0x2B82C, 0x2B844, 0x2B850, 0x2B856, 0x2B866, 0x2B87A, 0x2B880,
    0x2B894, 0x2B8AA, 0x2B8BC, 0x2B8C4, 0x2B8DC, 0x2B8E8, 0x2B8F4, 0x2B900,
    0x2B90C, 0x2B918, 0x2B960, 0x2B978,
)


if __name__ == "__main__":
    main()
