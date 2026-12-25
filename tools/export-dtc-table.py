#!/usr/bin/env python3
"""Export the package DTC text catalogue with exact GGP coordinates.

The previous generator scanned ALL_EXDTCFILE.BIN with a four-byte stride and
accepted any accidental ``(integer, id)`` pair that happened to resolve in
TCODE_CN.  That file is actually a hierarchical system/variant/status tree,
not a flat 8-byte DTC table; the old output was fabricated.

TCODE_CN.GAG itself is the authoritative code/description catalogue.  Every
entry below is decoded from its own record and carries the exact GGP member,
index row, encrypted payload offset and decoded payload offset.
"""
from __future__ import annotations

import hashlib
import json
import struct
from pathlib import Path

from package_ir import LANG, gag_payload_origin, text_by_id
from reference_paths import reference_file

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "data" / "dtc.json"
DESCRIPTORS = ROOT / "data" / "dtc-descriptors.json"

# Exact TEXT_CN labels for the four status flags with a package translation.
# Other status flags remain protocol-defined translations until a matching
# package text id and native consumption path are both proven.
STATUS_TEXT_BINDINGS = {
    "pendingDTC": 0xF0004184,
    "confirmedDTC": 0xF0004185,
    "testNotCompletedSinceLastClear": 0xF0004186,
    "testFailedSinceLastClear": 0xF0004187,
}


def sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def preferred_raw_codes(rows: list[dict], artifact: Path) -> tuple[dict, dict]:
    """Read code -> exact text-id entries from the package DTC map.

    The verified record shape in the plaintext map segments is:
      [3 B raw code][u8 flag=1][u32le TCODE text id]
    where the displayed package code is the three bytes in big-endian hex.
    Accept an entry only when its text id resolves in TCODE_CN and the code in
    that TCODE row is byte-for-byte equal to the reversed three raw bytes.
    This rejects incidental byte patterns without guessing.
    """
    blob = artifact.read_bytes()
    by_id = {int(row["id"], 16): row for row in rows}
    candidates: dict[str, list[tuple[int, int, dict]]] = {}
    for off in range(max(0, len(blob) - 7)):
        if blob[off + 3] != 1:
            continue
        tid = struct.unpack_from("<I", blob, off + 4)[0]
        row = by_id.get(tid)
        if not row:
            continue
        code = bytes(reversed(blob[off:off + 3])).hex().upper()
        if str(row.get("code", "")).upper() != code:
            continue
        candidates.setdefault(code, []).append((off, tid, row))

    out = {}
    conflicts = []
    for code, hits in sorted(candidates.items()):
        tids = {tid for _, tid, _ in hits}
        if len(tids) != 1:
            conflicts.append({"code": code, "textIds": [f"0x{x:08x}" for x in sorted(tids)]})
            continue
        off, tid, row = hits[0]
        out[code] = {
            "textId": f"0x{tid:08X}",
            "recordId": row["id"],
            "desc": row["desc"],
            "decodedOffset": f"0x{off:X}",
            "artifactSha256": sha256(artifact),
        }
    stats = {
        "rawEntriesAccepted": sum(len(v) for v in candidates.values()),
        "rawCodesResolved": len(out),
        "rawCodeConflicts": conflicts,
    }
    return out, stats


def failure_type_table() -> dict:
    gf = LANG.files["TCODES_CN.GAG"]
    out = {}
    for i in range(gf.st["count"]):
        row = LANG.lookup_index("TCODES_CN.GAG", i)
        if not row:
            continue
        value = int(row["id"])
        if not 0 <= value <= 0xFF:
            continue
        fields = (row.get("structured") or {}).get("fields") or []
        text = fields[0].get("text") if fields else ""
        out[f"{value:02X}"] = {
            "value": value,
            "desc": text or "",
            "origin": gag_payload_origin("TCODES_CN.GAG", i),
        }
    return out


def status_text_table() -> dict:
    out = {}
    for key, text_id in STATUS_TEXT_BINDINGS.items():
        row = text_by_id(text_id)
        if not row or not row.get("text"):
            raise ValueError(f"missing TEXT_CN status label 0x{text_id:08X}")
        out[key] = {
            "textId": f"0x{text_id:08X}",
            "text": row["text"],
            "origin": row["origin"],
        }
    return out


def read_u32(blob: bytes, offset: int) -> int:
    if offset < 0 or offset + 4 > len(blob):
        raise ValueError(f"u32 outside map: 0x{offset:X}")
    return struct.unpack_from("<I", blob, offset)[0]


def read_route_table(blob: bytes, offset: int) -> dict[int, int]:
    """Read the map's big-endian key -> little-endian block offset table."""
    count = read_u32(blob, offset)
    if count > 512 or offset + 4 + count * 8 > len(blob):
        raise ValueError(f"invalid route table at 0x{offset:X}: count={count}")
    out = {}
    for index in range(count):
        row = offset + 4 + index * 8
        key = int.from_bytes(blob[row:row + 4], "big")
        target = read_u32(blob, row + 4)
        if key in out and out[key] != target:
            raise ValueError(f"conflicting route key 0x{key:X}")
        out[key] = target
    return out


def semantic_context_maps(blob: bytes, descriptors: dict) -> tuple[dict, dict]:
    """Recover descriptor-scoped raw-code -> TCODE mappings.

    The map header at +9 is a byte-keyed table selecting one of two route
    tables from the sysId high byte.  Each route table maps the descriptor
    selector at header byte 4 to a typed block.  Type 3 blocks contain a
    reversed 3-byte identifier; type 2 blocks contain a reversed 2-byte
    identifier in the first two bytes and a zero pad byte.  Byte 3 repeats the
    selector low byte.  Every row ends in a little-endian TCODE id.  Type 3
    rows are three-byte identifiers, so bytes ``04 80 00`` must retain the
    six-digit key ``008004``.  A type 3 row whose third byte is zero is also a
    valid format 1 value and receives the four-digit alias (for example
    ``01 00 00`` -> ``0001``).  One block can serve format 1 and format 2
    descriptors, so keeping both width keys avoids making the route choose a
    single interpretation from the numeric magnitude.
    """
    root_count_offset = 9
    root_count = blob[root_count_offset]
    if root_count > 32 or root_count_offset + 1 + root_count * 5 > len(blob):
        raise ValueError("invalid semantic route header")
    root_routes = {}
    for index in range(root_count):
        row = root_count_offset + 1 + index * 5
        root_routes[blob[row]] = read_u32(blob, row + 1)
    tables = {offset: read_route_table(blob, offset) for offset in set(root_routes.values())}

    wanted: dict[tuple[int, int], int] = {}
    for sys_id, entry in (descriptors.get("bySysId") or {}).items():
        root = (int(sys_id, 16) >> 8) & 0xff
        table_offset = root_routes.get(root)
        if table_offset is None:
            continue
        table = tables[table_offset]
        for descriptor in (entry.get("byVariant") or {}).values():
            fields = str(descriptor.get("rawHeaderHex") or "").split()
            if len(fields) < 5:
                continue
            key = int(fields[4], 16)
            target = table.get(key)
            if target is None:
                continue
            if wanted.get((root, key), target) != target:
                raise ValueError(f"conflicting mapping route root={root:02X} key={key:02X}")
            wanted[(root, key)] = target

    blocks = {}
    routes = {}
    stats = {"contexts": 0, "unresolvedContexts": 0,
             "routeEntries": 0, "routeEntriesByRecordType": {},
             "conflicts": 0}
    for (root, key), offset in sorted(wanted.items()):
        count = read_u32(blob, offset)
        record_type = read_u32(blob, offset + 4)
        end = offset + 8 + count * 8
        if record_type not in (2, 3) or count > 5000 or end > len(blob):
            stats["unresolvedContexts"] += 1
            continue
        entries = {}
        format1_aliases = 0
        conflicts = False
        for index in range(count):
            row = offset + 8 + index * 8
            # Type 2 stores a two-byte identifier followed by a zero pad.  Type
            # 3 stores all three bytes.  Add the format 1 alias only when the
            # canonical three-byte row can also be represented by two bytes.
            width = 3 if record_type == 3 else 2
            value = int.from_bytes(blob[row:row + width], "little")
            keys = [f"{value:0{width * 2}X}"]
            if record_type == 3 and value <= 0xFFFF:
                keys.append(f"{value:04X}")
            marker = blob[row + 3]
            if marker != (key & 0xff):
                conflicts = True
                break
            text_id = read_u32(blob, row + 4)
            for raw in keys:
                old = entries.get(raw)
                if old is not None and old != text_id:
                    conflicts = True
                    break
                entries[raw] = text_id
            if conflicts:
                break
            if len(keys) == 2:
                format1_aliases += 1
        if conflicts:
            stats["conflicts"] += 1
            stats["unresolvedContexts"] += 1
            continue
        block_id = f"{offset:X}"
        blocks[block_id] = {
            "recordType": record_type,
            "count": count,
            "entries": {raw: f"0x{tid:08X}" for raw, tid in sorted(entries.items())},
        }
        routes[f"{root:02X}:{key:02X}"] = block_id
        stats["contexts"] += 1
        stats["routeEntries"] += count
        stats["format1Aliases"] = stats.get("format1Aliases", 0) + format1_aliases
        type_key = str(record_type)
        stats["routeEntriesByRecordType"][type_key] = (
            stats["routeEntriesByRecordType"].get(type_key, 0) + count
        )
    stats["blocks"] = len(blocks)
    stats["entries"] = sum(len(block["entries"]) for block in blocks.values())
    stats["twoByteIdentifiers"] = sum(1 for block in blocks.values()
                                     for raw in block["entries"] if len(raw) == 4)
    stats["threeByteIdentifiers"] = sum(1 for block in blocks.values()
                                       for raw in block["entries"] if len(raw) == 6)
    return {"routes": routes, "blocks": blocks}, stats


def main() -> None:
    gf = LANG.files["TCODE_CN.GAG"]
    rows = []
    for i in range(gf.st["count"]):
        row = LANG.lookup_index("TCODE_CN.GAG", i)
        if not row:
            continue
        fields = (row.get("structured") or {}).get("fields") or []
        code = fields[0].get("text") if fields else None
        desc = fields[1].get("text") if len(fields) > 1 else ""
        if not code:
            continue
        rows.append({
            "id": row["id_hex"],
            "code": code,
            "desc": desc or "",
            "origin": gag_payload_origin("TCODE_CN.GAG", i),
        })
    rows.sort(key=lambda r: (r["code"], r["id"]))
    map_path = Path(reference_file("decoded", "PORSCHEDTCMAP.BIN"))
    # Keep the old unrestricted scan only as a diagnostic count.  It is not a
    # runtime lookup: the same raw code has different text ids by variant.
    preferred, map_stats = preferred_raw_codes(rows, map_path)
    descriptor_path = DESCRIPTORS
    descriptors = json.loads(descriptor_path.read_text(encoding="utf-8"))
    semantic_maps, context_stats = semantic_context_maps(map_path.read_bytes(), descriptors)
    valid_text_ids = {int(row["id"], 16) for row in rows}
    mapped_text_ids = {
        int(text_id, 16)
        for block in semantic_maps["blocks"].values()
        for text_id in block["entries"].values()
    }
    mapped_six_digit = {
        raw for block in semantic_maps["blocks"].values()
        for raw in block["entries"] if len(raw) == 6
    }
    catalogue_six_digit = {row["code"] for row in rows if len(row["code"]) == 6}
    context_stats["unresolvedEntryTextIds"] = len(mapped_text_ids - valid_text_ids)
    context_stats["catalogueSixDigitCodes"] = len(catalogue_six_digit)
    context_stats["catalogueSixDigitMapped"] = len(catalogue_six_digit & mapped_six_digit)
    context_stats["catalogueSixDigitUnmapped"] = len(catalogue_six_digit - mapped_six_digit)
    failure_types = failure_type_table()
    doc = {
        "schemaVersion": 4,
        "kind": "dtc-catalogue",
        "source": (
            "PORSCHE_CN.GGP!TCODE_CN.GAG complete record table + "
            "PORSCHEDTCMAP.BIN exact raw-code entries + TCODES_CN.GAG failure types; "
            "no ALL_EXDTCFILE stride scan"
        ),
        "artifactSha256": LANG.ggp_sha256.lower(),
        "count": len(rows),
        "semantics": {
            "schemaVersion": 1,
            "contextMaps": semantic_maps,
            "failureTypes": failure_types,
            "statusTexts": status_text_table(),
            "mapArtifact": {
                "member": "PORSCHEDTCMAP.BIN",
                "sha256": sha256(map_path),
                "entryShape": "[3B raw code][u8 flag=1][u32le TCODE text id]",
                "acceptance": "reversed raw bytes must equal the referenced TCODE_CN code",
            },
            "stats": {
                "legacyUnscopedRawCodes": len(preferred),
                "legacyUnscopedRawEntries": map_stats["rawEntriesAccepted"],
                "legacyUnscopedConflicts": len(map_stats["rawCodeConflicts"]),
                **context_stats,
                "failureTypes": len(failure_types),
                "statusTexts": len(STATUS_TEXT_BINDINGS),
            },
        },
        "codes": rows,
    }
    OUT.write_text(
        json.dumps(doc, ensure_ascii=False, separators=(",", ":")) + "\n",
        encoding="utf-8",
    )
    print(
        f"wrote {OUT.relative_to(ROOT)}: {len(rows)} TCODE records; "
        f"contexts={context_stats['contexts']} blocks={context_stats['blocks']} "
        f"entries={context_stats['entries']} failureTypes={len(failure_types)}"
    )


if __name__ == "__main__":
    main()
