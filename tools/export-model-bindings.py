#!/usr/bin/env python3
"""Build explicit model → platform bindings from the 431 package.

No model-name regex and no default-model absorption.  The two original
functions provide the key:
  PorscheGetModelByVehicleId (SYSP)
  PorscheGetVehiclePlatform  (SYSP)
For each vehicle id, this script decodes the model text key, resolves the text
through TEXT_CN.GAG, and resolves the platform string through the platform
table.  MENU.BIN supplies the actual model node.  Only an exact model label
(or an explicit slash-combined label whose suffix yields two exact labels) is
bound.  ``UNKNOW`` and unmatched labels stay ambiguous.
"""
from __future__ import annotations

import hashlib
import json
import struct
from collections import defaultdict
from pathlib import Path

from capstone import CS_ARCH_ARM, CS_MODE_THUMB, Cs
from capstone.arm import ARM_OP_IMM, ARM_OP_MEM, ARM_OP_REG

from package_ir import LANG, text_by_id
from reference_paths import reference_file, resolve_reference_root

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "data" / "model-bindings.json"
COMPAT = ROOT / "data" / "model-map.json"
JS_OUT = ROOT / "src" / "model-platform-table.js"
SYSP = reference_file("porche-v24.58", "V24.58", "libPORSCHE_SYSP.so")
MENU = reference_file("porche-v24.58", "V24.58", "MENU.BIN")


def sha256(source) -> str:
    data = source if isinstance(source, (bytes, bytearray)) else Path(source).read_bytes()
    return hashlib.sha256(data).hexdigest()


def dyn_symbols(blob: bytes) -> dict[str, tuple[int, int]]:
    shoff = struct.unpack_from("<I", blob, 0x20)[0]
    shentsize = struct.unpack_from("<H", blob, 0x2E)[0]
    shnum = struct.unpack_from("<H", blob, 0x30)[0]
    shstrndx = struct.unpack_from("<H", blob, 0x32)[0]
    secs = []
    for i in range(shnum):
        o = shoff + i * shentsize
        secs.append({
            "name": struct.unpack_from("<I", blob, o)[0],
            "type": struct.unpack_from("<I", blob, o + 4)[0],
            "off": struct.unpack_from("<I", blob, o + 16)[0],
            "size": struct.unpack_from("<I", blob, o + 20)[0],
            "link": struct.unpack_from("<I", blob, o + 24)[0],
            "entsize": struct.unpack_from("<I", blob, o + 36)[0],
        })
    shstr_sec = secs[shstrndx]
    shstr = blob[shstr_sec["off"]:shstr_sec["off"] + shstr_sec["size"]]
    def sname(sec):
        n = sec["name"]
        return shstr[n:shstr.find(b"\0", n)].decode("latin1", "replace")
    dyn = next(s for s in secs if sname(s) == ".dynsym")
    strsec = secs[dyn["link"]]
    strings = blob[strsec["off"]:strsec["off"] + strsec["size"]]
    out = {}
    for i in range(dyn["size"] // dyn["entsize"]):
        o = dyn["off"] + i * dyn["entsize"]
        name, value, size, _info, _other, _shndx = struct.unpack_from("<IIIBBH", blob, o)
        if not name:
            continue
        z = strings.find(b"\0", name)
        sym = strings[name:z].decode("latin1", "replace")
        out[sym] = (value & ~1, size)
    return out


def reg(ins, index: int) -> str:
    return ins.reg_name(ins.operands[index].reg)


def find_tbb(blob: bytes, entry: int, size: int) -> tuple[int, int, int]:
    md = Cs(CS_ARCH_ARM, CS_MODE_THUMB)
    md.detail = True
    insns = list(md.disasm(blob[entry:entry + size], entry))
    for i, ins in enumerate(insns):
        if ins.mnemonic == "tbb":
            table = ins.address + ins.size
            # The switch bound is a cmp rN,#imm immediately before the TBB.
            bound = None
            for prev in reversed(insns[max(0, i - 8):i]):
                if (prev.mnemonic == "cmp" and len(prev.operands) == 2
                        and prev.operands[1].type == ARM_OP_IMM):
                    bound = prev.operands[1].imm + 1
                    break
            if bound is None:
                raise SystemExit(f"cannot derive TBB bound at {ins.address:#x}")
            return table, bound, i
    raise SystemExit(f"no TBB in function {entry:#x}")


def model_key_for(blob: bytes, fn: int, size: int, vehicle_id: int) -> tuple[int | None, dict]:
    md = Cs(CS_ARCH_ARM, CS_MODE_THUMB)
    md.detail = True
    table, count, _ = find_tbb(blob, fn, size)
    if vehicle_id < 1 or vehicle_id > count:
        return None, {"reason": "vehicle-id-out-of-range", "table": table, "count": count}
    off = blob[table + vehicle_id - 1]
    target = table + 2 * off
    r0 = None
    r0_known = False
    # Establish the initial key from the prologue before TBB.
    for ins in md.disasm(blob[fn:table], fn):
        if ins.mnemonic == "movs" and reg(ins, 0) == "r0" and ins.operands[1].type == ARM_OP_IMM:
            r0 = ins.operands[1].imm
            r0_known = True
        elif ins.mnemonic == "movt" and reg(ins, 0) == "r0" and ins.operands[1].type == ARM_OP_IMM:
            r0 = ((r0 or 0) & 0xFFFF) | ((ins.operands[1].imm & 0xFFFF) << 16)
    if not r0_known:
        return None, {"reason": "initial-key-unresolved", "target": target}
    for ins in md.disasm(blob[target:target + 64], target):
        if ins.mnemonic == "ldr" and len(ins.operands) >= 1 and ins.operands[0].type == ARM_OP_REG and reg(ins, 0) == "r0":
            r0_known = False
        elif ins.mnemonic in ("movs", "movw") and reg(ins, 0) == "r0":
            imm = ins.operands[1].imm
            r0 = imm if (not r0_known or ins.mnemonic == "movw"
                         or r0 is None) else (r0 & 0xFFFF0000) | (imm & 0xFFFF)
            r0_known = True
        elif ins.mnemonic == "movt" and reg(ins, 0) == "r0":
            r0 = (r0 & 0xFFFF) | ((ins.operands[1].imm & 0xFFFF) << 16)
            r0_known = True
        elif ins.mnemonic == "adds" and reg(ins, 0) == "r0" and ins.operands[1].type == ARM_OP_IMM:
            r0 = ((r0 or 0) + ins.operands[1].imm) & 0xFFFFFFFF
        if ins.mnemonic.startswith("b"):
            break
    return r0, {"table": table, "slot": vehicle_id - 1, "offset": off, "target": target}


def platform_for(blob: bytes, fn: int, size: int, vehicle_id: int) -> tuple[str, dict]:
    md = Cs(CS_ARCH_ARM, CS_MODE_THUMB)
    md.detail = True
    table, count, _ = find_tbb(blob, fn, size)
    if vehicle_id < 1 or vehicle_id > count:
        return "UNKNOW", {"reason": "vehicle-id-out-of-range", "table": table, "count": count}
    off = blob[table + vehicle_id - 1]
    target = table + 2 * off
    lit_value = None
    add_pc = None
    for ins in md.disasm(blob[target:target + 32], target):
        if (ins.mnemonic == "ldr" and len(ins.operands) == 2
                and ins.operands[0].type == ARM_OP_REG and reg(ins, 0) == "r2"
                and ins.operands[1].type == ARM_OP_MEM):
            lit = ((ins.address + 4) & ~3) + ins.operands[1].mem.disp
            lit_value = struct.unpack_from("<I", blob, lit)[0]
        elif (ins.mnemonic == "add" and len(ins.operands) == 2
              and reg(ins, 0) == "r2" and reg(ins, 1) == "pc"):
            add_pc = ins.address + 4
        if ins.mnemonic.startswith("b") and lit_value is not None and add_pc is not None:
            break
    if lit_value is None or add_pc is None:
        return "UNKNOW", {"reason": "platform-string-unresolved", "target": target}
    string_off = lit_value + add_pc
    z = blob.find(b"\0", string_off)
    if z < 0:
        return "UNKNOW", {"reason": "platform-string-unterminated", "target": target}
    value = blob[string_off:z].decode("latin1", "replace")
    return value, {
        "artifactSha256": sha256(blob),
        "member": "libPORSCHE_SYSP.so",
        "table": table,
        "slot": vehicle_id - 1,
        "offset": off,
        "target": target,
        "stringOffset": string_off,
        "stringLength": z - string_off,
        "stringHex": blob[string_off:z].hex(),
    }


def parse_menu_model_nodes(menu: bytes) -> list[dict]:
    def node(off: int):
        if off < 0 or off + 0x23 > len(menu):
            return None
        total = struct.unpack_from("<H", menu, off)[0]
        if total < 0x23 or off + total > len(menu):
            return None
        text_id = struct.unpack_from("<I", menu, off + 6)[0]
        n = menu[off + 0x22]
        if total != 0x23 + 4 * n:
            return None
        kids = [struct.unpack_from("<I", menu, off + 0x23 + 4 * i)[0] for i in range(n)]
        tx = text_by_id(text_id)
        return {
            "offset": off,
            "length": total,
            "textId": text_id,
            "text": tx.get("text") if tx else f"?{text_id:08X}",
            "textOrigin": tx.get("origin") if tx else None,
            "ecu": menu[off + 0x20],
            "family": menu[off + 0x21],
            "children": kids,
        }

    nodes = {}
    q = [0]
    while q:
        off = q.pop(0)
        if off in nodes:
            continue
        n = node(off)
        if not n:
            continue
        nodes[off] = n
        q.extend(c for c in n["children"] if c not in nodes)
    models = []
    for off, n in nodes.items():
        if any(nodes.get(c, {}).get("text") == "系统选择" for c in n["children"]):
            models.append(n)
    return sorted(models, key=lambda x: x["offset"])


def combine_menu_labels(text: str) -> list[str]:
    # The package contains explicit combined labels such as
    # "Cayman/Boxster（981）".  The suffix belongs to every slash component.
    if "/" not in text:
        return [text]
    parts = text.split("/")
    last = parts[-1]
    suffix = ""
    for marker in ("（", "("):
        pos = last.rfind(marker)
        if pos > 0:
            suffix = last[pos:]
            break
    if not suffix:
        return [text]
    out = []
    for p in parts[:-1]:
        out.append(p + suffix)
    out.append(last)
    return out


def main() -> None:
    blob = SYSP.read_bytes()
    symbols = dyn_symbols(blob)
    model_fn, model_size = symbols["PorscheGetModelByVehicleId"]
    platform_fn, platform_size = symbols["PorscheGetVehiclePlatform"]
    menu_raw = MENU.read_bytes()
    menu_models = parse_menu_model_nodes(menu_raw)
    by_menu_text = defaultdict(list)
    for m in menu_models:
        by_menu_text[m["text"]].append(m)

    raw_bindings = []
    model_platform = defaultdict(set)
    model_evidence = defaultdict(list)
    for vid in range(1, 24):
        key, key_ev = model_key_for(blob, model_fn, model_size, vid)
        tx = text_by_id(key) if key is not None else None
        model_text = tx.get("text") if tx else None
        platform, plat_ev = platform_for(blob, platform_fn, platform_size, vid)
        labels = combine_menu_labels(model_text) if model_text else []
        menu_hits = []
        exact = bool(labels) and all(len(by_menu_text.get(x, [])) == 1 for x in labels)
        if exact:
            menu_hits = [by_menu_text[x][0] for x in labels]
        status = "verified" if (exact and platform not in ("UNKNOW", "")) else "modelAmbiguous"
        row = {
            "vehicleId": vid,
            "modelKey": f"0x{key:08X}" if key is not None else None,
            "modelText": model_text,
            "menuLabels": labels,
            "platform": platform if status == "verified" else None,
            "platformRaw": platform,
            "status": status,
            "reason": None if status == "verified" else (
                "platform-unknown" if platform in ("UNKNOW", "") else "menu-model-not-unique"
            ),
            "modelTextOrigin": tx.get("origin") if tx else None,
            "menuNodes": [
                {
                    "offset": m["offset"],
                    "length": m["length"],
                    "text": m["text"],
                    "textId": m["textId"],
                    "ecu": m["ecu"],
                } for m in menu_hits
            ],
            "modelTableEvidence": {
                "function": "PORSCHE_SYSP.so:PorscheGetModelByVehicleId",
                "functionVA": f"0x{model_fn:X}",
                **key_ev,
            },
            "platformEvidence": {
                "function": "PORSCHE_SYSP.so:PorscheGetVehiclePlatform",
                "functionVA": f"0x{platform_fn:X}",
                **plat_ev,
            },
        }
        raw_bindings.append(row)
        if status == "verified":
            for m in menu_hits:
                model_platform[m["text"]].add(platform)
                model_evidence[m["text"]].append(row)

    menu_out = {}
    for m in menu_models:
        # MENU model node's +0x20 byte is exactly the manual-select id passed to
        # PorscheGetVehiclePlatform.  Unlike the 24-row name table, it covers
        # both 981/982 and all menu-only labels (Macan, etc.).
        plat_raw, plat_ev = platform_for(blob, platform_fn, platform_size, m["ecu"])
        verified = plat_raw not in ("UNKNOW", "", "OUT")
        status = "verified" if verified else "modelAmbiguous"
        platform = plat_raw if verified else None
        evidence_rows = [{
            "vehicleId": m["ecu"],
            "modelText": m["text"],
            "platformRaw": plat_raw,
            "platform": platform,
            "status": status,
            "menuNode": {
                "offset": m["offset"],
                "length": m["length"],
                "rawHex": menu_raw[m["offset"]:m["offset"] + m["length"]].hex(),
                "textId": m["textId"],
                "ecu": m["ecu"],
            },
            "platformEvidence": {
                "function": "PORSCHE_SYSP.so:PorscheGetVehiclePlatform",
                "functionVA": f"0x{platform_fn:X}",
                **plat_ev,
            },
            "reason": None if verified else "platform-unknown",
        }]
        menu_out[m["text"]] = {
            "status": status,
            "platform": platform,
            "menuNode": {
                "offset": m["offset"],
                "length": m["length"],
                "rawHex": menu_raw[m["offset"]:m["offset"] + m["length"]].hex(),
                "textId": m["textId"],
                "text": m["text"],
                "ecu": m["ecu"],
                "textOrigin": m["textOrigin"],
            },
            "evidence": evidence_rows,
            "reason": None if verified else "platform-unknown",
        }

    doc = {
        "schemaVersion": 2,
        "kind": "model-bindings",
        "source": (
            "PORSCHE_SYSP.so PorscheGetModelByVehicleId/PorscheGetVehiclePlatform "
            "+ PORSCHE_CN.GGP TEXT_CN + MENU.BIN model nodes"
        ),
        "artifacts": {
            "syp": sha256(SYSP),
            "menu": sha256(MENU),
            "ggp": LANG.ggp_sha256.lower(),
        },
        "rule": (
            "Only a single exact package model/platform pair is verified. "
            "No regex/default absorption; UNKNOW and unmatched labels are modelAmbiguous."
        ),
        "rawVehicleBindings": raw_bindings,
        "models": menu_out,
    }
    OUT.write_text(json.dumps(doc, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")

    compat = {
        "schemaVersion": 2,
        "source": "generated from data/model-bindings.json; no isDefault fallback",
        "modelMap": {
            name: [{
                "platform": row["platform"],
                "status": row["status"],
                "vehicleIds": [ev["vehicleId"] for ev in row["evidence"]],
                "menuOffset": row["menuNode"]["offset"],
                "evidence": row["evidence"],
            }] if row["platform"] else []
            for name, row in menu_out.items()
        },
        "platformVariants": {},
    }
    COMPAT.write_text(json.dumps(compat, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")

    entries = []
    for name, row in menu_out.items():
        entries.append(
            f"  {json.dumps(name, ensure_ascii=False)}: "
            f"{json.dumps(row['platform']) if row['platform'] else 'null'},"
        )
    JS_OUT.write_text(
        "/** Generated by tools/export-model-bindings.py; do not edit by hand. */\n"
        "export const MODEL_PLATFORM = Object.freeze({\n"
        + "\n".join(entries)
        + "\n});\n\n"
        "export const MODEL_PLATFORM_STATUS = Object.freeze("
        + json.dumps({k: v["status"] for k, v in menu_out.items()}, ensure_ascii=False)
        + ");\n",
        encoding="utf-8",
    )
    print(
        f"wrote {OUT.relative_to(ROOT)}: {len(menu_out)} menu models, "
        f"{sum(1 for v in menu_out.values() if v['platform'])} exact platform bindings"
    )


if __name__ == "__main__":
    main()
