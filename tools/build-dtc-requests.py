#!/usr/bin/env python3
"""Export DTC request frames from package bytes only.

Sources:
  * GAG_COMMAND.GAG.bin: every record whose body is a [flag][len][payload]
    frame with SID 0x18/0x19 (read) or 0x14 (clear).
  * data/sysdata-comm.json: exact per-sysId comm frames with the same shape,
    retaining the SYS_DATA block and frame coordinates.

The output keeps all observed frames so runtime can reject an invented
sub-function or clear group.  It also names the three observed defaults used
  when a sysId has no exact comm record: KWP 1800FF00, UDS 190289, clear 14FF00.

The former first-row fallback 18004000 is retained only as an observed GAG frame.
It has no DME-specific ownership evidence and was rejected by the 981 DME with
NRC 0x12.  The KWP default is 1800FF00: GAG_COMMAND record #932 contains it, and
libPORSCHE_SPEC_DME.so:0x1a8d2..0x1a8e8 sends the six-byte command record at
VA 0x6d7ac (05 04 18 00 ff 00) from the DME fault-memory flow.  This is reference
control-flow evidence, not a claim that the 981 ECU has accepted it on-car.
"""
from __future__ import annotations

import hashlib
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "tools"))

from reference_paths import reference_file  # noqa: E402

REF = ROOT.parent / "02-431-original"
if str(REF) not in sys.path:
    sys.path.insert(0, str(REF))
import gag_codec  # noqa: E402

GAG = reference_file("decoded", "GAG_COMMAND.GAG.bin")
SYS_COMM = ROOT / "data" / "sysdata-comm.json"
OUT_JSON = ROOT / "data" / "dtc-requests.json"
OUT_JS = ROOT / "src" / "dtc-request-table.js"


def sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def frame_payload(raw, *, from_gag: bool = False) -> bytes | None:
    body = bytes(raw)
    if len(body) < 3 or body[0] not in (0, 1):
        return None
    if body[1] != len(body) - 2:
        return None
    return body[2:]


def main() -> None:
    st = gag_codec.parse_text_gag(GAG.read_bytes())
    gag_rows: list[dict] = []
    for index in range(st["count"]):
        key, body = gag_codec.decode_record(st, index)
        payload = frame_payload(body, from_gag=True)
        if not payload or payload[0] not in (0x14, 0x18, 0x19):
            continue
        command_id = int.from_bytes(
            bytes(value ^ st["ctx"][0x87 + pos] for pos, value in enumerate(key)),
            "big",
        ) if len(key) == 4 else None
        gag_rows.append({
            "hex": payload.hex().upper(),
            "sid": f"0x{payload[0]:02X}",
            "gagRecordIndex": index,
            "commandId": f"0x{command_id:08X}" if command_id is not None else None,
            "bodyHex": body.hex(" ").upper(),
        })

    observed_read = {row["hex"]: row for row in gag_rows if row["sid"] in ("0x18", "0x19")}
    observed_clear = {row["hex"]: row for row in gag_rows if row["sid"] == "0x14"}

    defaults = {
        "kwpRead": "1800FF00",
        "udsRead": "190289",
        "clear": "14FF00",
    }
    for name, frame in defaults.items():
        pool = observed_clear if name == "clear" else observed_read
        if frame not in pool:
            raise SystemExit(f"GAG_COMMAND missing observed default {name}={frame}")

    comm = json.loads(SYS_COMM.read_text(encoding="utf-8"))
    by_sysid: dict[str, dict[str, list[dict]]] = {}
    for sysid, ecu in sorted((comm.get("ecu") or {}).items()):
        read_rows: list[dict] = []
        clear_rows: list[dict] = []
        for block_index, block in enumerate(ecu.get("blocks") or []):
            for frame_index, frame in enumerate(block.get("frames") or []):
                if not isinstance(frame, list):
                    continue
                payload = frame_payload(frame)
                if not payload:
                    continue
                row = {
                    "hex": payload.hex().upper(),
                    "commOff": block.get("commOff"),
                    "decodedOffset": block.get("decodedOffset"),
                    "blockIndex": block_index,
                    "frameIndex": frame_index,
                }
                if payload[0] in (0x18, 0x19):
                    if all(item["hex"] != row["hex"] for item in read_rows):
                        read_rows.append(row)
                elif payload[0] == 0x14:
                    if all(item["hex"] != row["hex"] for item in clear_rows):
                        clear_rows.append(row)
        if read_rows or clear_rows:
            by_sysid[sysid.lower()] = {"read": read_rows, "clear": clear_rows}

    doc = {
        "schemaVersion": 1,
        "kind": "dtc-requests",
        "source": "GAG_COMMAND.GAG.bin observed 18/19/14 frames + SYS_DATA comm exact frames",
        "artifacts": {
            "gagCommand": {
                "member": "GAG_COMMAND.GAG.bin",
                "sha256": sha256(GAG),
                "recordCount": st["count"],
            },
            "sysdataComm": {
                "path": "data/sysdata-comm.json",
                "sha256": sha256(SYS_COMM),
                "decodedSha256": (comm.get("artifacts") or {}).get("decodedSha256"),
            },
        },
        "defaults": {
            "kwpRead": observed_read[defaults["kwpRead"]],
            "udsRead": observed_read[defaults["udsRead"]],
            "clear": observed_clear[defaults["clear"]],
        },
        "observedRead": sorted(observed_read.values(), key=lambda x: (x["gagRecordIndex"], x["hex"])),
        "observedClear": sorted(observed_clear.values(), key=lambda x: (x["gagRecordIndex"], x["hex"])),
        "bySysId": by_sysid,
        "stats": {
            "observedRead": len(observed_read),
            "observedClear": len(observed_clear),
            "sysidsWithExactRead": sum(1 for row in by_sysid.values() if row["read"]),
            "sysidsWithExactClear": sum(1 for row in by_sysid.values() if row["clear"]),
            "fallbackBasis": "GAG_COMMAND observed frame; never an invented sub-function",
        },
    }
    OUT_JSON.write_text(json.dumps(doc, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")

    exact = {
        sysid: {
            "read": [row["hex"] for row in rows["read"]],
            "clear": [row["hex"] for row in rows["clear"]],
        }
        for sysid, rows in by_sysid.items()
    }
    js = "\n".join([
        "/**",
        " * dtc-request-table.js — generated by tools/build-dtc-requests.py. Do not edit.",
        " * Sources: GAG_COMMAND observed frames + SYS_DATA per-sysId comm frames.",
        " */",
        "export const DTC_REQUEST_TABLE = Object.freeze({",
        f"  familyDefaults: Object.freeze({json.dumps({'kwp': defaults['kwpRead'], 'uds': defaults['udsRead']}, ensure_ascii=False)}),",
        f"  clearDefault: {json.dumps(defaults['clear'])},",
        f"  observedClear: Object.freeze({json.dumps(sorted(observed_clear), ensure_ascii=False)}),",
        f"  observedRead: Object.freeze({json.dumps(sorted(observed_read), ensure_ascii=False)}),",
        f"  bySysId: Object.freeze({json.dumps(exact, ensure_ascii=False, sort_keys=True)}),",
        "});",
        "",
    ])
    OUT_JS.write_text(js, encoding="utf-8")
    print(f"dtc-requests: read={len(observed_read)} clear={len(observed_clear)} "
          f"exactReadSysIds={doc['stats']['sysidsWithExactRead']} "
          f"exactClearSysIds={doc['stats']['sysidsWithExactClear']}")


if __name__ == "__main__":
    main()
