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

import json
from pathlib import Path

from package_ir import LANG, gag_payload_origin

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "data" / "dtc.json"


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
    doc = {
        "schemaVersion": 2,
        "kind": "dtc-catalogue",
        "source": (
            "PORSCHE_CN.GGP!TCODE_CN.GAG complete record table; "
            "no ALL_EXDTCFILE stride scan"
        ),
        "artifactSha256": LANG.ggp_sha256.lower(),
        "count": len(rows),
        "codes": rows,
    }
    OUT.write_text(
        json.dumps(doc, ensure_ascii=False, separators=(",", ":")) + "\n",
        encoding="utf-8",
    )
    print(f"wrote {OUT.relative_to(ROOT)}: {len(rows)} TCODE records")


if __name__ == "__main__":
    main()
