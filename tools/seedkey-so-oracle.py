#!/usr/bin/env python3
"""Replay every seed/key provider against the real package SO in Unicorn.

Input seeds for existing providers come from the checked-in provider manifest;
newly discovered DRIVELINKS modes and per-ECU 0x1D states use deterministic
non-zero seeds. Every key output is produced by executing the corresponding
function (or PORSCHESecurityModel) in libPORSCHE_ENTERSYSPASSWORD.so, then
written to tools/seedkey-so-oracle-vectors.json for the manifest builder to
cross-check against the shipped JavaScript implementation.
"""
from __future__ import annotations

import hashlib
import importlib.util
import json
import struct
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
TOOLS = ROOT / "tools"
sys.path.insert(0, str(TOOLS))

from lib_oracle import (  # noqa: E402
    BASE,
    HEADROOM,
    HEAP_BASE,
    HOOK_BASE,
    MAGIC_RET,
    STACK_ADDR,
    STACK_SIZE,
    LibOracle,
    SO,
)
from unicorn import UC_HOOK_CODE  # noqa: E402
from unicorn.arm_const import (  # noqa: E402
    UC_ARM_REG_LR,
    UC_ARM_REG_R0,
    UC_ARM_REG_R1,
    UC_ARM_REG_R2,
    UC_ARM_REG_R9,
    UC_ARM_REG_SP,
)

MANIFEST = TOOLS / "seedkey-provider-manifest.json"
OUT = TOOLS / "seedkey-so-oracle-vectors.json"
DRIVELINKS = ROOT / "data" / "drivelinks.json"

# Machine-code oracle for PORSCHESecurityModel.  A fresh emulator is created per
# mode/state because the original library keeps state in its data/BSS.
TOKEN_BASE = 0x20000000
TOKEN_SIZE = 0x00500000
CALL_STUB = HOOK_BASE + 0x1F100
SECURITY_MODEL_VA = 0x2054C
SECURITY_MODEL_COLLECT_VA = 0x20CF6
PToken_GOT_ADDR = BASE + 0x91110
PorscheSendCommandByIDEX_GOT_ADDR = BASE + 0x91E1C
STATE_OFFSET = 0x408838
MODE_SEEDS = [
    "12345678",
    "ffffffff",
    "80000001",
    "01020304",
    "00000001",
    "db5586ae",
    "c8764d7e",
    "336da9d8",
]


def load_asap_module():
    spec = importlib.util.spec_from_file_location("asap1a_call", TOOLS / "asap1a-call.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def so_sha(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def mode_symbol(o: LibOracle, mode: int) -> str:
    for name in (f"Porsche_Mode_{mode:X}", f"Porsche_Mode_{mode:02X}"):
        if name in o.syms:
            return name
    raise KeyError(f"missing Porsche_Mode function for 0x{mode:02X}")


def drivelinks_mode_evidence():
    """Return DRIVELINKS-used non-zero modes and 0x1D states from the package export."""
    doc = json.loads(DRIVELINKS.read_text(encoding="utf-8"))
    rows = [r for arr in (doc.get("ecu") or {}).values() for r in arr]
    used_modes = sorted({
        int(r["mode"]) for r in rows
        if r.get("mode") not in (None, 0, 0x1D)
    })
    states = sorted({
        int(r["state"]) for r in rows
        if r.get("mode") == 0x1D and isinstance(r.get("state"), int)
    })
    return used_modes, states


def make_security_model_oracle(state=None):
    """Run PORSCHESecurityModel through the real SO with a mocked seed command.

    The seed response is supplied in the same layout as `param_1 = 0x304`:
    one prefix byte followed by four big-endian seed bytes.  Execution stops at
    the common switch epilogue (0x20cf6) and reads R9 (the computed key), before
    any key command is sent.
    """
    o = LibOracle()
    o.uc.mem_map(TOKEN_BASE, TOKEN_SIZE)
    o.uc.mem_write(PToken_GOT_ADDR, struct.pack("<I", TOKEN_BASE))
    o.uc.mem_write(TOKEN_BASE + 0x2961, b"\x00")  # not the 0x7f sentinel
    if state is not None:
        o.uc.mem_write(TOKEN_BASE + STATE_OFFSET, struct.pack("<I", state & 0xFFFFFFFF))
    o.uc.mem_write(CALL_STUB, b"\x70\x47")  # bx lr
    o.uc.mem_write(PorscheSendCommandByIDEX_GOT_ADDR, struct.pack("<I", (CALL_STUB | 1) & 0xFFFFFFFF))

    current = {"seed": 0, "calls": 0}
    captured = []

    def seed_stub(uc, _address, _size, _user_data):
        buf = uc.reg_read(UC_ARM_REG_R2)
        uc.mem_write(buf + 1, int(current["seed"]).to_bytes(4, "big"))
        uc.reg_write(UC_ARM_REG_R0, 4)
        current["calls"] += 1

    def collect(uc, _address, _size, _user_data):
        captured.append(uc.reg_read(UC_ARM_REG_R9) & 0xFFFFFFFF)
        uc.emu_stop()

    o.uc.hook_add(UC_HOOK_CODE, seed_stub, begin=CALL_STUB, end=CALL_STUB)
    o.uc.hook_add(UC_HOOK_CODE, collect,
                  begin=BASE + SECURITY_MODEL_COLLECT_VA,
                  end=BASE + SECURITY_MODEL_COLLECT_VA)

    def call(mode: int, seed: int) -> int:
        if not seed:
            raise ValueError("PORSCHESecurityModel zero-seed path is not a key oracle")
        current["seed"] = seed & 0xFFFFFFFF
        current["calls"] = 0
        captured.clear()
        sp = STACK_ADDR + STACK_SIZE - HEADROOM
        o.uc.mem_write(sp, b"\x00" * HEADROOM)
        o._heap_ptr = HEAP_BASE
        o.uc.reg_write(UC_ARM_REG_R0, 0x304)
        o.uc.reg_write(UC_ARM_REG_R1, mode & 0xFFFFFFFF)
        o.uc.reg_write(UC_ARM_REG_SP, sp)
        o.uc.reg_write(UC_ARM_REG_LR, MAGIC_RET)
        o.uc.emu_start((BASE + SECURITY_MODEL_VA) | 1, MAGIC_RET,
                       timeout=5_000_000, count=20_000_000)
        if len(captured) != 1 or current["calls"] != 1:
            raise RuntimeError(
                f"PORSCHESecurityModel oracle incomplete mode=0x{mode:x} "
                f"calls={current['calls']} captured={len(captured)}"
            )
        return captured[0]

    return call


def mode_1d_provider_id(state: int) -> str:
    return f"mode:0x1d:state:0x{state:x}"


def main() -> None:
    manifest = json.loads(MANIFEST.read_text(encoding="utf-8"))
    o = LibOracle()
    asap = load_asap_module()
    out = {}
    for provider in manifest.get("providers") or []:
        pid = provider["id"]
        seeds = [v["seed"] for v in provider.get("vectors") or []]
        if not seeds:
            continue
        vectors = []
        if provider.get("algoKind") == "asap-variant":
            symbol = provider.get("symbol")
            if symbol not in o.syms:
                raise RuntimeError(f"{pid}: symbol not in SO: {symbol}")
            target = o.addr_of(symbol)
            for seed_hex in seeds:
                seed = bytes.fromhex(seed_hex)
                ret, key, outlen = asap.call5(o, target, seed)
                if not ret or outlen <= 0:
                    raise RuntimeError(f"{pid}: oracle failed seed={seed_hex} ret={ret} outlen={outlen}")
                vectors.append({
                    "seed": seed_hex.lower(),
                    "key": bytes(key[:outlen]).hex().lower(),
                    "outLen": outlen,
                })
            out[pid] = {
                "algoKind": "asap-variant",
                "symbol": symbol,
                "functionVa": provider.get("functionVa"),
                "vectors": vectors,
            }
        elif provider.get("algoKind") in ("mode-dispatch", "mode-dispatch-inline", "mode-dispatch-state"):
            algo_kind = provider.get("algoKind")
            mode = int(provider["params"]["mode"])
            state = int(provider["params"]["state"]) if algo_kind == "mode-dispatch-state" else None
            if algo_kind == "mode-dispatch":
                symbol = mode_symbol(o, mode)
                for seed_hex in seeds:
                    seed = int(seed_hex, 16) & 0xFFFFFFFF
                    key = o.call(symbol, [seed]) & 0xFFFFFFFF
                    vectors.append({
                        "seed": seed_hex.lower(),
                        "key": f"{key:08x}",
                        "outLen": 4,
                    })
                out[pid] = {
                    "algoKind": "mode-dispatch",
                    "symbol": symbol,
                    "mode": mode,
                    "vectors": vectors,
                }
                continue
            call_security = make_security_model_oracle(state)
            for seed_hex in seeds:
                seed = int(seed_hex, 16) & 0xFFFFFFFF
                key = call_security(mode, seed)
                vectors.append({
                    "seed": seed_hex.lower(),
                    "key": f"{key:08x}",
                    "outLen": 4,
                })
            out[pid] = {
                "algoKind": algo_kind,
                "symbol": "PORSCHESecurityModel",
                "mode": mode,
                "vectors": vectors,
            }
            if state is not None:
                out[pid]["state"] = state
    # The old manifest had only a subset of DRIVELINKS-used modes.  Discover the
    # remaining modes (and every 0x1D state) from the package export and replay
    # their actual production path through PORSCHESecurityModel.  Direct exported
    # helpers are used only when they reproduce the production path byte-for-byte.
    used_modes, states = drivelinks_mode_evidence()
    direct_o = LibOracle()
    for mode in used_modes:
        pid = f"mode:0x{mode:x}"
        if pid in out:
            continue
        seeds = MODE_SEEDS
        call_security = make_security_model_oracle()
        vectors = []
        for seed_hex in seeds:
            seed = int(seed_hex, 16) & 0xFFFFFFFF
            vectors.append({
                "seed": seed_hex.lower(),
                "key": f"{call_security(mode, seed):08x}",
                "outLen": 4,
            })
        direct_symbol = next((s for s in (f"Porsche_Mode_{mode:X}", f"Porsche_Mode_{mode:02X}")
                              if s in direct_o.syms), None)
        direct_matches = False
        if direct_symbol:
            direct_keys = []
            try:
                for seed_hex in seeds:
                    seed = int(seed_hex, 16) & 0xFFFFFFFF
                    direct_keys.append(f"{direct_o.call(direct_symbol, [seed]) & 0xFFFFFFFF:08x}")
                direct_matches = direct_keys == [v["key"] for v in vectors]
            except Exception:
                direct_matches = False
        out[pid] = ({
            "algoKind": "mode-dispatch",
            "symbol": direct_symbol,
            "mode": mode,
            "vectors": vectors,
        } if direct_matches else {
            "algoKind": "mode-dispatch-inline",
            "symbol": "PORSCHESecurityModel",
            "mode": mode,
            "vectors": vectors,
        })
    for state in states:
        pid = mode_1d_provider_id(state)
        if pid in out:
            continue
        call_security = make_security_model_oracle(state)
        vectors = []
        for seed_hex in MODE_SEEDS:
            seed = int(seed_hex, 16) & 0xFFFFFFFF
            vectors.append({
                "seed": seed_hex.lower(),
                "key": f"{call_security(0x1D, seed):08x}",
                "outLen": 4,
            })
        out[pid] = {
            "algoKind": "mode-dispatch-state",
            "symbol": "PORSCHESecurityModel",
            "mode": 0x1D,
            "state": state,
            "vectors": vectors,
        }
    artifact = manifest.get("artifact") or {}
    doc = {
        "schemaVersion": 1,
        "kind": "seedkey-so-oracle-vectors",
        "source": "Unicorn replay of libPORSCHE_ENTERSYSPASSWORD.so package machine code",
        "artifact": {
            "path": artifact.get("path"),
            "sha256": artifact.get("sha256"),
            "size": artifact.get("size"),
        },
        "providers": dict(sorted(out.items())),
    }
    if doc["artifact"]["sha256"] != so_sha(SO):
        raise RuntimeError("SO artifact hash mismatch")
    OUT.write_text(json.dumps(doc, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    print(f"SEEDKEY_SO_ORACLE providers={len(out)} vectors={sum(len(x['vectors']) for x in out.values())} -> {OUT}")


if __name__ == "__main__":
    main()
