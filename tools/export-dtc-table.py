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

from package_ir import LANG, gag_payload_origin
from reference_paths import reference_file

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "data" / "dtc.json"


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
    preferred, map_stats = preferred_raw_codes(rows, map_path)
    failure_types = failure_type_table()
    doc = {
        "schemaVersion": 3,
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
            "preferredRaw": preferred,
            "failureTypes": failure_types,
            "mapArtifact": {
                "member": "PORSCHEDTCMAP.BIN",
                "sha256": sha256(map_path),
                "entryShape": "[3B raw code][u8 flag=1][u32le TCODE text id]",
                "acceptance": "reversed raw bytes must equal the referenced TCODE_CN code",
            },
            "stats": {
                **map_stats,
                "failureTypes": len(failure_types),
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
        f"preferredRaw={len(preferred)} failureTypes={len(failure_types)}"
    )


if __name__ == "__main__":
    main()
