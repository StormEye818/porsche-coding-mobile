#!/usr/bin/env python3
"""Extract module-scoped identity rules from DSN.BIN (issue #13).

The extractor keeps one copy of every physical record and stores all platform/
module references separately.  Parsing is deliberately strict: malformed
records remain visible in the integrity summary instead of being skipped.

Usage:
  python3 tools/build-ident-rules.py
  python3 tools/build-ident-rules.py --verify-anchor-only   # read-only
"""
from __future__ import annotations

import json
import hashlib
import struct
import sys
from collections import Counter, defaultdict
from pathlib import Path

from package_ir import formula_definition, jsonable
from reference_paths import reference_file

ROOT = Path(__file__).resolve().parents[1]
DSN = reference_file("decoded", "DSN.BIN")
OUT = ROOT / "data" / "ident-rules.json"
STATS = ROOT / "tools" / "ident-rules-stats.json"

VALUE_ITEM_LEN = 0x33
VALUE_ITEM_STRIDE = 2 + VALUE_ITEM_LEN
RUNTIME_SELECTOR_SIDS = (0x22, 0x1A, 0x21)

ANCHORS = (
    {
        "platform": "9X1",
        "module": "Steering_Control_Unit",
        "recPtr": 0x21FC3,
        "variant": "EPS_A2_3",
        "setPtr": 0x22177,
        "rule": "_EPS_#000005#nein",
    },
    {
        "platform": "9X1",
        "module": "PASM_PADM",
        "recPtr": 0x2049D,
        "variant": "PASM_9x1_a2_1",
        "setPtr": 0x2072C,
        "rule": "000003#PASM",
    },
    {
        "platform": "9X1",
        "module": "DME_BDE_Continental",
        "recPtr": 0x1D77E,
        "variant": "SDI9_1_981_3_4L_EU5",
        "setPtr": 0x1DC11,
        "rule": "P200",
    },
)


class AnchorCheckError(ValueError):
    """Raised when a DSN identity-rule anchor no longer matches raw bytes."""


def _printable(raw: bytes) -> bool:
    return bool(raw) and all(32 <= byte < 127 for byte in raw)


def _ref_hex(ptr: int) -> str:
    return f"0x{int(ptr):X}"


def _formula_hex(formula_id: int) -> str:
    return f"0x{int(formula_id):08X}"


def parse_platform_index(blob: bytes) -> list[dict]:
    out = []
    p = 1
    for _ in range(22):
        if p + 3 > len(blob):
            raise ValueError("platform index exhausted")
        name_len = struct.unpack_from("<H", blob, p + 1)[0]
        if name_len < 2 or p + 3 + name_len + 4 > len(blob):
            raise ValueError(f"platform index row {p:#x}: invalid name length")
        raw = blob[p + 3:p + 3 + name_len]
        if raw[-1] != 0 or not _printable(raw[:-1]):
            raise ValueError(f"platform index row {p:#x}: invalid name")
        out.append({
            "id": blob[p],
            "name": raw[:-1].decode("latin1"),
            "payloadOff": struct.unpack_from("<I", blob, p + 3 + name_len)[0],
        })
        p += 3 + name_len + 4
    return out


def parse_module_table(blob: bytes, off: int) -> list[dict]:
    rows = []
    i = off + 2
    while i + 9 <= len(blob):
        name_len = struct.unpack_from("<H", blob, i + 1)[0]
        if name_len < 2 or i + 3 + name_len + 6 > len(blob):
            break
        raw = blob[i + 3:i + 3 + name_len]
        if raw[-1] != 0 or not _printable(raw[:-1]):
            break
        rows.append({
            "rowOffset": i,
            "low": blob[i],
            "name": raw[:-1].decode("latin1"),
            "recPtr": struct.unpack_from("<I", blob, i + 3 + name_len)[0],
            "flag": struct.unpack_from("<H", blob, i + 3 + name_len + 4)[0],
        })
        i += 3 + name_len + 6
    return rows


def _read_name(blob: bytes, p: int) -> tuple[str | None, int, str | None]:
    if p + 2 > len(blob):
        return None, p, "name-length-out-of-range"
    name_len = struct.unpack_from("<H", blob, p)[0]
    if name_len < 2 or p + 2 + name_len > len(blob):
        return None, p, "name-out-of-range"
    raw = blob[p + 2:p + 2 + name_len]
    if raw[-1] != 0:
        return None, p, "name-missing-nul"
    if not _printable(raw[:-1]):
        return None, p, "name-not-printable"
    return raw[:-1].decode("latin1"), p + 2 + name_len, None


def _selector_request(sid: int, did: int) -> str:
    if sid == 0x22:
        return f"{sid:02X}{did:04X}"
    if did <= 0xFF:
        return f"{sid:02X}{did:02X}"
    return f"{sid:02X}{did:04X}"


def parse_record(blob: bytes, rec_ptr: int) -> tuple[dict | None, str | None]:
    """Parse one physical record using the strict layout from ARCH."""
    if rec_ptr <= 0 or rec_ptr >= len(blob):
        return None, "record-out-of-range"
    padding = 0
    while padding < 4 and rec_ptr + padding < len(blob) and blob[rec_ptr + padding] == 0:
        padding += 1
    if padding >= 4:
        return None, "four-or-more-leading-zero-bytes"
    p = rec_ptr + padding
    if p >= len(blob):
        return None, "record-out-of-range"
    selector_count = blob[p]
    p += 1
    selectors = []
    for _ in range(selector_count):
        name, p, err = _read_name(blob, p)
        if err:
            return None, err
        if p + 11 > len(blob):
            return None, "selector-out-of-range"
        sid, did, byte_offset = struct.unpack_from("<HHH", blob, p)
        bit_offset = blob[p + 6]
        formula_id = struct.unpack_from("<I", blob, p + 7)[0]
        p += 11
        if bit_offset > 7:
            return None, "bit-offset-out-of-range"
        selectors.append({
            "sid": sid,
            "did": did,
            "request": _selector_request(sid, did),
            "name": name,
            "byteOffset": byte_offset,
            "bitOffset": bit_offset,
            "formula": _formula_hex(formula_id),
            "formulaId": formula_id,
        })

    if p >= len(blob):
        return None, "variant-count-out-of-range"
    variant_count = blob[p]
    p += 1
    variants = []
    for _ in range(variant_count):
        name, p, err = _read_name(blob, p)
        if err:
            return None, err
        if p + 4 > len(blob):
            return None, "variant-set-pointer-out-of-range"
        set_ptr = struct.unpack_from("<I", blob, p)[0]
        p += 4
        variants.append({"name": name, "setPtr": _formula_hex(set_ptr)})
    return {"leadingPadding": padding, "selectors": selectors, "variants": variants}, None


def parse_value_set(blob: bytes, ptr: int) -> tuple[list[str] | None, dict | None]:
    if ptr < 0 or ptr + 2 > len(blob):
        return None, {"setPtr": _formula_hex(ptr), "reason": "value-set-out-of-range"}
    count = struct.unpack_from("<H", blob, ptr)[0]
    end = ptr + 2 + count * VALUE_ITEM_STRIDE
    if end > len(blob):
        return None, {"setPtr": _formula_hex(ptr), "reason": "value-set-out-of-range"}
    rules = []
    q = ptr + 2
    for index in range(count):
        item_len = struct.unpack_from("<H", blob, q)[0]
        if item_len != VALUE_ITEM_LEN:
            return None, {
                "setPtr": _formula_hex(ptr), "item": index,
                "reason": f"unexpected-item-length-0x{item_len:X}",
            }
        raw = blob[q + 2:q + 2 + item_len]
        cut = raw.find(b"\x00")
        if cut < 0:
            return None, {
                "setPtr": _formula_hex(ptr), "item": index,
                "reason": "missing-nul",
            }
        if any(raw[cut:]):
            return None, {
                "setPtr": _formula_hex(ptr), "item": index,
                "reason": "non-zero-padding",
            }
        if not _printable(raw[:cut]):
            return None, {
                "setPtr": _formula_hex(ptr), "item": index,
                "reason": "non-printable-rule",
            }
        rules.append(raw[:cut].decode("latin1"))
        q += VALUE_ITEM_STRIDE
    return rules, None


def collect(blob: bytes) -> dict:
    index = parse_platform_index(blob)
    platforms: dict[str, dict[str, list[str]]] = {}
    module_tables: dict[str, dict[str, list]] = {}
    records: dict[str, dict] = {}
    seen_ptrs: set[int] = set()
    all_refs: list[tuple[str, str, str, int]] = []
    unparsed: dict[str, dict] = {}
    value_set_errors: list[dict] = []

    for ent in index:
        if not ent["payloadOff"]:
            continue
        platform = ent["name"].upper()
        mods = platforms.setdefault(platform, {})
        table = module_tables.setdefault(platform, {"moduleOrder": [], "moduleRows": []})
        for row in parse_module_table(blob, ent["payloadOff"]):
            ptr = row["recPtr"]
            ref = _ref_hex(ptr)
            module = row["name"]
            table["moduleOrder"].append(module)
            table["moduleRows"].append({
                "name": module,
                "rowOffset": row["rowOffset"],
                "recPtr": ref,
            })
            all_refs.append((platform, module, ref, ptr))
            mod_refs = mods.setdefault(module, [])
            if ref not in mod_refs:
                mod_refs.append(ref)
            if ptr in seen_ptrs:
                continue
            seen_ptrs.add(ptr)
            record, reason = parse_record(blob, ptr)
            if record is None:
                unparsed[ref] = {"recordRef": ref, "reason": reason or "strict-layout"}
                continue
            for variant in record["variants"]:
                set_ptr = int(variant["setPtr"], 16)
                rules, error = parse_value_set(blob, set_ptr)
                if error:
                    variant["rules"] = None
                    value_set_errors.append({
                        **error,
                        "recordRef": ref,
                        "variant": variant["name"],
                    })
                else:
                    variant["rules"] = rules
            records[ref] = record

    refs_by_key: dict[str, list[dict]] = defaultdict(list)
    for platform, module, ref, _ in all_refs:
        item = {"platform": platform, "module": module}
        if item not in refs_by_key[ref]:
            refs_by_key[ref].append(item)

    unparsed_rows = []
    for ref in sorted(unparsed, key=lambda value: int(value, 16)):
        unparsed_rows.append({**unparsed[ref], "references": refs_by_key[ref]})

    return {
        "platforms": platforms,
        "moduleTables": module_tables,
        "sourceSha256": hashlib.sha256(blob).hexdigest(),
        "records": records,
        "seen_ptrs": seen_ptrs,
        "all_refs": all_refs,
        "unparsed": unparsed_rows,
        "value_set_errors": value_set_errors,
    }


def summarize(data: dict, formulas: dict[str, dict]) -> dict:
    records = data["records"]
    hash_records = set()
    ja_nein_records = set()
    selector_sid_distribution: Counter[str] = Counter()
    variants_parsed = 0
    max_rules_per_variant = 0

    for ref, record in records.items():
        selector_sid_distribution.update(
            f"0x{int(selector['sid']):02X}" for selector in record["selectors"]
        )
        variants_parsed += len(record["variants"])
        all_rules = []
        for variant in record["variants"]:
            rules = variant.get("rules") or []
            all_rules.extend(rules)
            max_rules_per_variant = max(max_rules_per_variant, len(rules))
        if any("#" in rule for rule in all_rules):
            hash_records.add(ref)
        if any("#nein" in rule or "#ja" in rule for rule in all_rules):
            ja_nein_records.add(ref)

    def scope_for(record_refs: set[str]) -> dict:
        modules = set()
        platforms = set()
        for platform, module, ref, _ in data["all_refs"]:
            if ref not in record_refs:
                continue
            modules.add(module)
            platforms.add(platform)
        selector_counts = Counter(
            str(len(records[ref]["selectors"]))
            for ref in record_refs
            if ref in records
        )
        return {
            "records": len(record_refs),
            "modules": len(modules),
            "platformFamilies": sorted(platforms),
            "selectorCountDistribution": dict(sorted(
                selector_counts.items(), key=lambda item: int(item[0])
            )),
        }

    formula_status = {
        "identical": 0,
        "textTable": 0,
        "calcExpression": 0,
        "calcSpecial": 0,
        "calcEmpty": 0,
        "linearFamily": 0,
        "missingOrUnsupported": 0,
    }
    runtime_dependencies = []
    for key, formula in formulas.items():
        kind = formula.get("kind")
        if formula.get("ok") and kind == "IDENTICAL":
            formula_status["identical"] += 1
        elif formula.get("ok") and kind == "TEXTTABLE":
            formula_status["textTable"] += 1
        elif formula.get("ok") and kind == "CALC_EXPRESSION":
            formula_status["calcExpression"] += 1
        elif formula.get("ok") and kind in {"CALC_SYSP_7F", "CALC_SYSP_8F", "CALC_SYSP_FF"}:
            formula_status["calcSpecial"] += 1
        elif formula.get("ok") and kind == "CALC_EMPTY":
            formula_status["calcEmpty"] += 1
        elif formula.get("ok") and kind in {"LINEAR", "SCALE-LINEAR", "TAB-INTP"}:
            formula_status["linearFamily"] += 1
        else:
            formula_status["missingOrUnsupported"] += 1
        dependency = formula.get("runtimeDependency")
        if dependency:
            runtime_dependencies.append({
                "formula": key,
                **dependency,
            })

    module_entries = 0
    affected_module_entries = 0
    affected_by_platform = {}
    for platform, module_map in data["platforms"].items():
        platform_total = len(module_map)
        platform_affected = 0
        for refs in module_map.values():
            module_entries += 1
            bad = False
            for ref in refs:
                record = records.get(ref)
                if not record:
                    # Strict-record parse failures are accounted separately in
                    # recordsUnparsed and are not formula-coverage gaps.
                    continue
                for selector in record.get("selectors") or []:
                    formula = formulas.get(selector.get("formula"))
                    if (not formula or formula.get("ok") is not True
                            or formula.get("identityRuleSupported") is not True):
                        bad = True
                        break
                if bad:
                    break
            if bad:
                affected_module_entries += 1
                platform_affected += 1
        affected_by_platform[platform] = {
            "total": platform_total,
            "affected": platform_affected,
        }

    return {
        "sourceSha256": data["sourceSha256"],
        "platforms": len(data["platforms"]),
        "moduleTableRows": sum(
            len(table["moduleOrder"]) for table in data["moduleTables"].values()
        ),
        "moduleTableReferences": len(data["all_refs"]),
        "uniqueRecords": len(data["seen_ptrs"]),
        "recordsParsed": len(records),
        "recordsUnparsed": len(data["unparsed"]),
        "duplicateReferences": len(data["all_refs"]) - len(data["seen_ptrs"]),
        "valueSetErrorCount": len(data["value_set_errors"]),
        "valueSetErrors": data["value_set_errors"],
        "variantsParsed": variants_parsed,
        "maxRulesPerVariant": max_rules_per_variant,
        "selectorSidDistribution": dict(sorted(selector_sid_distribution.items())),
        "referencedFormulaCount": len(formulas),
        "formulaStatus": formula_status,
        "formulaRuntimeDependencies": runtime_dependencies,
        "formulaCoverage": {
            "moduleEntries": module_entries,
            "affectedModuleEntries": affected_module_entries,
            "supportedModuleEntries": module_entries - affected_module_entries,
            "byPlatform": affected_by_platform,
        },
        "hashRules": scope_for(hash_records),
        "jaNeinRules": scope_for(ja_nein_records),
        "unparsed": data["unparsed"],
    }


def _anchor_rule_item(blob: bytes, set_ptr: int, rule: str) -> int | None:
    """Return the file offset of the exact 0x33-byte raw rule item, if present."""
    raw_rule = rule.encode("latin1")
    if len(raw_rule) >= VALUE_ITEM_LEN:
        return None
    expected = raw_rule + b"\x00" * (VALUE_ITEM_LEN - len(raw_rule))
    count = struct.unpack_from("<H", blob, set_ptr)[0]
    for index in range(count):
        item_off = set_ptr + 2 + index * VALUE_ITEM_STRIDE + 2
        if blob[item_off:item_off + VALUE_ITEM_LEN] == expected:
            return item_off
    return None


def verify_anchors(blob: bytes) -> list[str]:
    """Verify the three raw-DSN anchors without writing generated artifacts."""
    index = parse_platform_index(blob)
    results = []
    for spec in ANCHORS:
        platform = spec["platform"].upper()
        platform_entries = [
            entry for entry in index if entry["name"].upper() == platform
        ]
        if not platform_entries:
            raise AnchorCheckError(f"{platform}: platform index row missing")

        module_rows = []
        for entry in platform_entries:
            if not entry["payloadOff"]:
                continue
            for row in parse_module_table(blob, entry["payloadOff"]):
                if row["name"] == spec["module"]:
                    module_rows.append(row)
        if not module_rows:
            raise AnchorCheckError(
                f"{platform}/{spec['module']}: module table row missing"
            )
        rec_ptrs = {row["recPtr"] for row in module_rows}
        if rec_ptrs != {spec["recPtr"]}:
            found = ", ".join(_ref_hex(ptr) for ptr in sorted(rec_ptrs))
            raise AnchorCheckError(
                f"{platform}/{spec['module']}: recPtr {found} != "
                f"{_ref_hex(spec['recPtr'])}"
            )

        record, reason = parse_record(blob, spec["recPtr"])
        if record is None:
            raise AnchorCheckError(
                f"{platform}/{spec['module']} @ {_ref_hex(spec['recPtr'])}: {reason}"
            )
        variants = [
            variant for variant in record["variants"]
            if variant["name"] == spec["variant"]
        ]
        if not variants:
            raise AnchorCheckError(
                f"{platform}/{spec['module']}: variant {spec['variant']} missing"
            )
        set_ptrs = {int(variant["setPtr"], 16) for variant in variants}
        if set_ptrs != {spec["setPtr"]}:
            found = ", ".join(_ref_hex(ptr) for ptr in sorted(set_ptrs))
            raise AnchorCheckError(
                f"{platform}/{spec['module']}/{spec['variant']}: setPtr {found} != "
                f"{_ref_hex(spec['setPtr'])}"
            )

        rules, error = parse_value_set(blob, spec["setPtr"])
        if error:
            raise AnchorCheckError(
                f"{platform}/{spec['module']}/{spec['variant']}: "
                f"value set error {error['reason']}"
            )
        if spec["rule"] not in rules:
            raise AnchorCheckError(
                f"{platform}/{spec['module']}/{spec['variant']}: rule "
                f"{spec['rule']!r} missing from {rules!r}"
            )
        item_off = _anchor_rule_item(blob, spec["setPtr"], spec["rule"])
        if item_off is None:
            raise AnchorCheckError(
                f"{platform}/{spec['module']}/{spec['variant']}: raw rule item "
                f"for {spec['rule']!r} differs byte-for-byte"
            )

        results.append(
            f"PASS {platform}/{spec['module']} -> {_ref_hex(spec['recPtr'])} / "
            f"{spec['variant']} -> {_ref_hex(spec['setPtr'])} -> "
            f"{spec['rule']!r} (item @{_ref_hex(item_off)})"
        )
    return results


def verify_anchor_files() -> int:
    try:
        results = verify_anchors(DSN.read_bytes())
    except AnchorCheckError as exc:
        print(f"FAIL anchor: {exc}", file=sys.stderr)
        return 1
    for line in results:
        print(line)
    return 0


def main(argv: list[str] | None = None) -> int:
    args = list(sys.argv[1:] if argv is None else argv)
    if args == ["--verify-anchor-only"]:
        return verify_anchor_files()
    if args:
        print("usage: build-ident-rules.py [--verify-anchor-only]", file=sys.stderr)
        return 2

    blob = DSN.read_bytes()
    data = collect(blob)
    records = data["records"]
    formula_ids = sorted({
        int(selector["formulaId"])
        for record in records.values()
        for selector in record["selectors"]
    })
    formulas = {_formula_hex(formula_id): formula_definition(formula_id)
                for formula_id in formula_ids}
    stats = summarize(data, formulas)

    # Python dict insertion order is the DSN physical order.  Keep modules in
    # their first physical row position, and leave the full (including repeated)
    # table provenance in moduleTables below.
    platforms = {}
    for platform, mods in data["platforms"].items():
        ordered_modules = dict.fromkeys(data["moduleTables"][platform]["moduleOrder"])
        platforms[platform] = {module: mods[module] for module in ordered_modules}
    module_tables = {
        platform: data["moduleTables"][platform]
        for platform in data["platforms"]
    }
    sorted_records = {
        ref: records[ref]
        for ref in sorted(records, key=lambda value: int(value, 16))
    }
    out = {
        "schemaVersion": 4,
        "kind": "ident-rules",
        "source": "DSN.BIN（顶层索引→平台模块表→唯一物理记录→值集规则）",
        "sourceSha256": data["sourceSha256"],
        "selectorLayout": {
            "leadingPadding": "0..3 bytes, each 0x00",
            "selectorCount": "u8",
            "selector": [
                "u16 nameLen", "printable name + NUL", "u16 SID", "u16 DID/LID",
                "u16 byteOffset", "u8 bitOffset", "u32 formulaId",
            ],
            "variant": ["u16 nameLen", "printable variant + NUL", "u32 setPtr"],
        },
        "valueSetLayout": {
            "count": "u16",
            "itemLength": "u16 == 0x33",
            "item": "0x33 bytes: printable rule + NUL + zero padding",
            "stride": "0x35",
        },
        "formulas": formulas,
        "records": sorted_records,
        "platforms": platforms,
        "moduleTables": module_tables,
    }
    OUT.write_text(json.dumps(jsonable(out), ensure_ascii=False, indent=1) + "\n")
    STATS.write_text(json.dumps(jsonable(stats), ensure_ascii=False, indent=1) + "\n")

    hash_stats = stats["hashRules"]
    ja_nein = stats["jaNeinRules"]
    print(
        f"references={stats['moduleTableReferences']} unique={stats['uniqueRecords']} "
        f"parsed={stats['recordsParsed']} unparsed={stats['recordsUnparsed']} "
        f"duplicates={stats['duplicateReferences']}"
    )
    print(
        f"hash={hash_stats['records']}/{hash_stats['modules']}/"
        f"{len(hash_stats['platformFamilies'])} "
        f"jaNein={ja_nein['records']}/{ja_nein['modules']}/"
        f"{len(ja_nein['platformFamilies'])}"
    )
    print(f"-> {OUT}\n-> {STATS}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
