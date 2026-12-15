#!/usr/bin/env python3
"""Export DTC descriptors referenced by PORSCHE_SYS_DATA.BIN.

GetDtcData@libPORSCHE_FILE.so:0x171c0 copies the eight-byte descriptor header
from the sysData record into TOKEN+0x6860..0x6867.  The native reader
(libPORSCHE_DTCF.so) proves the field offsets directly:
  PorscheReadDtc@0x15b50  ldrh [r8+0x6866] -> low byte is format-1,
                                             high byte is record count
  PorscheCalcDtcCount@0x17dac
    ldr [r6] / uxtb                    -> entryLen = descriptor+0
    ldrb [r6+2]                        -> headerLen = descriptor+2
    ldrb [r6+6]                        -> format = descriptor+6
The previous exporter used +10/+11 and therefore disagreed with the shipped
runtime.

Modern sysData records are a counted array of
  [u16 nameLen][ASCII name\0][6 x u32]
where the third u32 is the descriptor file offset.  The output keeps the
variant record coordinate, the pointer coordinate, and the descriptor bytes
so every runtime DTC decision can be traced back to the original package.
"""
from __future__ import annotations

import hashlib
import json
import struct
from collections import defaultdict
from pathlib import Path

from package_container import verify_yzjm_file
from reference_paths import reference_file, resolve_reference_root

ROOT = Path(__file__).resolve().parent.parent
COMM = ROOT / "data" / "sysdata-comm.json"
OUT = ROOT / "data" / "dtc-descriptors.json"
DECODED = reference_file("decoded", "PORSCHE_SYS_DATA.BIN")


def sha256(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def descriptor_at(blob: bytes, off: int) -> dict | None:
    if not (0 < off and off + 8 <= len(blob)):
        return None
    entry_len = blob[off]
    header_len = blob[off + 2]
    fmt = blob[off + 6]
    count = blob[off + 7]
    if not (1 <= entry_len <= 64 and 0 <= header_len <= 32 and 1 <= fmt <= 12 and count <= 64):
        return None
    return {
        "entryLen": entry_len,
        "headerLen": header_len,
        "format": fmt,
        "count": count,
        "rawHeaderHex": blob[off:off + 8].hex(" ").upper(),
    }


def parse_sysdata_names(blob: bytes, off: int) -> list[dict]:
    if not (0 <= off < len(blob)):
        return []
    count = blob[off]
    if not (1 <= count <= 128):
        return []
    p = off + 1
    out = []
    for i in range(count):
        if p + 2 > len(blob):
            return []
        nlen = struct.unpack_from("<H", blob, p)[0]
        if not (2 <= nlen <= 128) or p + 2 + nlen + 24 > len(blob):
            return []
        raw = blob[p + 2:p + 2 + nlen]
        if not raw.endswith(b"\x00") or any(c < 32 or c > 126 for c in raw[:-1]):
            return []
        name = raw[:-1].decode("ascii")
        meta_at = p + 2 + nlen
        meta = struct.unpack_from("<6I", blob, meta_at)
        out.append({
            "index": i,
            "name": name,
            "nameOffset": p,
            "metadataOffset": meta_at,
            "metadata": meta,
            "descriptorOffset": meta[2],
            "pointerOffset": meta_at + 8,
        })
        p = meta_at + 24
    return out


def main() -> None:
    blob = DECODED.read_bytes()
    comm = json.loads(COMM.read_text(encoding="utf-8"))
    ref_root = resolve_reference_root(required=True)
    original = ref_root / "porche-v24.58" / "V24.58" / "PORSCHE_SYS_DATA.BIN"
    container = verify_yzjm_file(original, DECODED)
    original_sha = container["rawSha256"]
    decoded_sha = container["decodedSha256"]

    by_sid: dict[str, dict] = {}
    stats = defaultdict(int)
    for sid, ecu in (comm.get("ecu") or {}).items():
        records = []
        for block in ecu.get("blocks") or []:
            so = int(block.get("sysDataOff"), 16)
            parsed = parse_sysdata_names(blob, so)
            stats["nameTables"] += int(bool(parsed))
            for row in parsed:
                desc_off = row["descriptorOffset"]
                desc = descriptor_at(blob, desc_off)
                if not desc:
                    stats["missingOrInvalidDescriptors"] += 1
                    continue
                desc = {
                    **desc,
                    "decodedOffset": desc_off,
                    "rawOffset": desc_off + 30,
                    "rawLength": 8,
                    "origin": {
                        "artifactSha256": original_sha,
                        "decodedSha256": decoded_sha,
                        "member": "PORSCHE_SYS_DATA.BIN",
                        "decodedOffset": desc_off,
                        "rawOffset": desc_off + 30,
                        "rawLength": 8,
                        "sysDataOff": so,
                        "variant": row["name"],
                        "variantRecordOffset": row["nameOffset"],
                        "descriptorPointerOffset": row["pointerOffset"],
                    },
                }
                records.append((row["name"], desc))
                stats["descriptorRefs"] += 1
        if not records:
            continue

        per_variant: dict[str, dict] = {}
        conflicts = set()
        for name, desc in records:
            sig = (desc["decodedOffset"], desc["entryLen"], desc["headerLen"],
                   desc["format"], desc["count"])
            if name in per_variant:
                old = per_variant[name]
                old_sig = (old["decodedOffset"], old["entryLen"], old["headerLen"],
                           old["format"], old["count"])
                if old_sig != sig:
                    conflicts.add(name)
            else:
                per_variant[name] = desc
        for name in conflicts:
            per_variant.pop(name, None)
        if conflicts:
            stats["conflictingVariants"] += len(conflicts)

        unique_by_sig = {}
        for desc in per_variant.values():
            sig = (desc["decodedOffset"], desc["entryLen"], desc["headerLen"],
                   desc["format"], desc["count"])
            unique_by_sig.setdefault(sig, desc)
        default = next(iter(unique_by_sig.values())) if len(unique_by_sig) == 1 else None
        by_sid[sid.lower()] = {
            "default": default,
            "byVariant": dict(sorted(per_variant.items())),
            "variantCount": len(per_variant),
            "uniqueDescriptors": len(unique_by_sig),
        }

    out = {
        "schemaVersion": 1,
        "kind": "dtc-descriptors",
        "source": "PORSCHE_SYS_DATA.BIN sysData name tables → descriptor pointers",
        "evidence": (
            "sysData record: [u8 count][u16 nameLen][name\\0][6 x u32]×count; "
            "metadata u32[2] is descriptor file offset; descriptor+0 entryLen, "
            "+2 headerLen, +6 format, +7 count, verified by "
            "PorscheReadDtc@0x15b50 and PorscheCalcDtcCount@0x17dac"
        ),
        "artifacts": {
            "original": original_sha,
            "decoded": decoded_sha,
            "yzjmHeaderBytes": 30,
            "containerVerified": container["verified"],
            "deviceIdArtifactSha256": container["deviceIdArtifactSha256"],
        },
        "stats": {
            **stats,
            "sysIdsWithDescriptors": len(by_sid),
            "sysIdsWithDefault": sum(1 for e in by_sid.values() if e["default"]),
            "sysIdsVariantSpecific": sum(1 for e in by_sid.values() if not e["default"]),
        },
        "bySysId": dict(sorted(by_sid.items())),
    }
    OUT.write_text(json.dumps(out, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    print(f"wrote {OUT.relative_to(ROOT)}: {len(by_sid)} sysIds, "
          f"{out['stats']['sysIdsWithDefault']} defaults, "
          f"{out['stats']['sysIdsVariantSpecific']} variant-specific")


if __name__ == "__main__":
    main()
