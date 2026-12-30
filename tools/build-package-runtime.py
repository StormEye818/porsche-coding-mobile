#!/usr/bin/env python3
"""Rebuild runtime coding/measurement data with byte-level provenance.

The generated records keep both the original YZJM artifact coordinate and the
decoded ALLDATA coordinate.  Model files are platform-scoped (one physical
record is written once).  A model binding proves model→platform; ALLDATA proves
platform→module→variant→record; DSN/JOB selectors prove the runtime variant.
Those ownership scopes are emitted as explicit fields instead of a single
hard-coded ``modelAmbiguous`` boolean.  Unsupported formulas remain raw-only;
their bit widths and bytes are never replaced with defaults.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import re
import shutil
import struct
import sys
from collections import defaultdict
from pathlib import Path

TOOLS_DIR = Path(__file__).resolve().parent
if str(TOOLS_DIR) not in sys.path:
    sys.path.insert(0, str(TOOLS_DIR))

from package_ir import (
    LANG,
    dstream_by_id,
    formula_definition,
    formula_definition_json,
    jsonable,
    text_by_id,
)
from package_container import verify_yzjm_file
from reference_paths import reference_file, resolve_reference_root

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "data"
MODELS_OUT = DATA / "models"
CATALOG = DATA / "models-catalog.json"
FORMULAS = DATA / "express-formulas.json"
MEASURE = DATA / "measure.json"
MEASURE_DIR = DATA / "measure"
CODING_V2 = DATA / "coding-v2.json"

REF_ROOT = resolve_reference_root(required=True)
RAW_ROOT = REF_ROOT / "porche-v24.58" / "V24.58"
DECODED_ROOT = REF_ROOT / "decoded"
PLATFORMS = sorted(p.name.removesuffix("_ALLDATA.BIN")
                   for p in DECODED_ROOT.glob("*_ALLDATA.BIN"))

NRE = re.compile(rb"0x[0-9A-Fa-f]{6,8}(?:\$0x[0-9A-Fa-f]{6,8})*\x00")
EXPRESS_HI = {
    0x10, 0x20, 0x30, 0x40, 0x50, 0x60, 0x70, 0x80, 0x90,
    0xA0, 0xB0, 0xC0, 0xD0, 0xE0, 0xF0,
}
USED_FORMULAS: dict[int, dict] = {}
CODING_SEEN: set[tuple] = set()

# Record-level access allow-list.  0x22 RDBI / 0x21 KWP read / 0x1A KWP
# identification; write 0 means read-only, 0x2E UDS WriteDataByIdentifier and
# 0x3B KWP write.  Any other pair is not a chain record and is rejected (and
# counted in rejectedRowsInPool) rather than emitted.
LEGAL_READ_SIDS = (0x1A, 0x21, 0x22)
LEGAL_WRITE_SIDS = (0, 0x2E, 0x3B)

# Byte-proven: only pool 0 and pool 2 ever carry chain records on all 14
# platforms.  pool 1 = identity/measurement, pool 3 = routine/actuator (a u32
# offset table), pool 4 = DTC; none of them parses as chain records anywhere.
# pool 2 (main coding) is emitted first, pool 0 (read-only / supplementary)
# appended after it so existing per-file item ordering is preserved.
CHAIN_RECORD_POOLS = (2, 0)

# Every layout parser that can carry chain records.  legacy14-multiform is the
# general form of the 9X7 padded header and must win ties over the form-A-only
# legacy14 parser.
LAYOUT_PARSERS = (
    ("coding", "parse_coding_records"),
    ("legacy7-coding", "parse_legacy7_coding_records"),
    ("legacy14-multiform-coding", "parse_legacy14_multiform_coding_records"),
    ("legacy14-coding", "parse_legacy14_coding_records"),
)


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def safe_name(name: str) -> str:
    s = re.sub(r"[^A-Za-z0-9_.-]+", "_", str(name)).strip("._")
    return s[:120] or "unnamed"


def relation_key(platform: str, module: str, variant: str) -> str:
    """Stable key shared with tools/build-model-variant-relations.py."""
    return json.dumps([platform, module, variant], ensure_ascii=False,
                      separators=(",", ":"))


def record_origin_coverage(records: list[dict]) -> dict:
    origins = [row.get("origin") for row in records if isinstance(row, dict)]
    present = [row for row in origins if isinstance(row, dict)]
    raw_offsets = [int(row["rawOffset"]) for row in present
                   if isinstance(row.get("rawOffset"), int)]
    decoded_offsets = [int(row["decodedOffset"]) for row in present
                       if isinstance(row.get("decodedOffset"), int)]
    return {
        "count": len(records),
        "withOrigin": len(present),
        "missing": len(records) - len(present),
        "rawOffsetMin": min(raw_offsets) if raw_offsets else None,
        "rawOffsetMax": max(raw_offsets) if raw_offsets else None,
        "decodedOffsetMin": min(decoded_offsets) if decoded_offsets else None,
        "decodedOffsetMax": max(decoded_offsets) if decoded_offsets else None,
        "complete": len(present) == len(records)
                    and len(raw_offsets) == len(records)
                    and len(decoded_offsets) == len(records),
    }


def parse_modules(blob: bytes) -> list[dict]:
    if not blob:
        return []
    count = blob[0]
    if not 1 <= count <= 200:
        raise ValueError(f"bad module count {count}")
    p = 1
    out = []
    for i in range(count):
        at = p
        if p + 2 > len(blob):
            raise ValueError("truncated module table")
        nlen = struct.unpack_from("<H", blob, p)[0]
        if not (2 <= nlen <= 160) or p + 2 + nlen + 4 > len(blob):
            raise ValueError(f"bad module name length {nlen}")
        raw = blob[p + 2:p + 2 + nlen]
        if not raw.endswith(b"\x00"):
            raise ValueError("module name missing NUL")
        name = raw[:-1].decode("latin1")
        ptr = struct.unpack_from("<I", blob, p + 2 + nlen)[0]
        out.append({
            "index": i,
            "name": name,
            "entryOffset": at,
            "nameOffset": p + 2,
            "nameLength": nlen,
            "pointerOffset": p + 2 + nlen,
            "ptr": ptr,
        })
        p += 2 + nlen + 4
    return out


def parse_variants(blob: bytes, start: int, end: int) -> list[dict]:
    """Parse a module's variant table.

    Layout (byte-verified):
      ``[u32 count][u8 pad]`` followed by ``count`` records of
      ``[u16 nameLen][name\\0][u32 ptr]`` with a **4-byte gap between records**
      and **no gap after the last one** (the table ends exactly where the next
      module table begins).

    Stepping by ``2 + nlen + 4`` (the pre-v0.8.5 behaviour) landed on the gap and
    read a zero length, so only the first variant of every module survived
    (ACC3 declared 9 parsed 1, BCM_vorne declared 34 parsed 1).  That is why the
    shipped model set covered 1016 variants instead of the 4533 in the package.
    """
    if not (0 <= start and start + 5 <= min(end, len(blob))):
        return []
    n = struct.unpack_from("<I", blob, start)[0]
    if not 1 <= n <= 4096:
        return []
    p = start + 5
    out = []
    for i in range(n):
        if p + 2 > end:
            break
        entry = p
        nlen = struct.unpack_from("<H", blob, p)[0]
        if not (2 <= nlen <= 160) or p + 2 + nlen + 4 > end:
            break
        raw = blob[p + 2:p + 2 + nlen]
        if not raw.endswith(b"\x00") or any(c < 32 or c > 126 for c in raw[:-1]):
            break
        name = raw[:-1].decode("ascii")
        ptr = struct.unpack_from("<I", blob, p + 2 + nlen)[0]
        out.append({
            "index": len(out),
            "name": name,
            "entryOffset": entry,
            "nameOffset": p + 2,
            "nameLength": nlen,
            "pointerOffset": p + 2 + nlen,
            "ptr": ptr,
        })
        p += 2 + nlen + 4 + (4 if i < n - 1 else 0)
    return out


def did_from_prefix(prefix: bytes, read_sid: int) -> int:
    # In the seven-byte UDS prefix the DID is the low 16 bits at +3
    # (22 2E 00 f0 f1 00 00 -> DID 0xF1F0).  KWP LIDs in this same table
    # have a zero high byte, so taking the low byte is byte-identical for
    # the observed 21 rows and avoids widening a service that uses one-byte
    # local identifiers.
    if read_sid == 0x22 and len(prefix) >= 7:
        return struct.unpack_from("<I", prefix, 3)[0] & 0xFFFF
    return prefix[3] if len(prefix) > 3 else 0


def parse_coding_records(blob: bytes, start: int, end: int) -> list[dict]:
    """Modern 9X1-style records: u32 count + [7B prefix][name][8B suffix]."""
    if start + 4 > end:
        return []
    count = struct.unpack_from("<I", blob, start)[0]
    if not 1 <= count <= 4096:
        return []
    rows = []
    p = start + 4
    for index in range(count):
        if p + 9 > end:
            return []
        pre = blob[p:p + 7]
        nlen = struct.unpack_from("<H", blob, p + 7)[0]
        if not (2 <= nlen <= 160) or p + 9 + nlen + 8 > end:
            return []
        name_with_nul = blob[p + 9:p + 9 + nlen]
        if not NRE.fullmatch(name_with_nul):
            return []
        suf_at = p + 9 + nlen
        suf = blob[suf_at:suf_at + 8]
        chain = name_with_nul[:-1].decode("ascii")
        rid = (pre[0], pre[1])
        formula_id = struct.unpack_from("<I", suf, 4)[0]
        rows.append({
            "recordIndex": index,
            "recordOffset": p,
            "chainOffset": p + 9,
            "chainLength": len(name_with_nul),
            "recordLength": 7 + 2 + nlen + 8,
            "chain": chain,
            "byte": suf[1],
            "bit": suf[3],
            "formulaId": formula_id,
            "lid": did_from_prefix(pre, pre[0]),
            "readSid": rid[0],
            "writeSid": rid[1],
            "proxyPrefixHex": pre.hex(),
            "suffixHex": suf.hex(),
        })
        p = suf_at + 8
    return rows


def parse_legacy14_coding_records(blob: bytes, start: int, end: int) -> list[dict]:
    """Nine-byte-prefix legacy coding records.

    Exact layout observed at 9X7 pool 0x13AE8B:
      [u32 readSid][u32 writeSid][u32 lid][u16 nameLen][chain\\0]
      [u16 byte][u8 bit][u32 formula]

    The function has no resynchronisation or keyword matching.  Any malformed
    row invalidates the candidate for the whole pool.
    """
    if start + 4 > end:
        return []
    count = struct.unpack_from("<I", blob, start)[0]
    if not 1 <= count <= 4096:
        return []
    rows = []
    p = start + 4
    for index in range(count):
        if p + 14 > end:
            return []
        header = blob[p:p + 12]
        nlen = struct.unpack_from("<H", blob, p + 12)[0]
        if not (2 <= nlen <= 160) or p + 14 + nlen + 7 > end:
            return []
        name_with_nul = blob[p + 14:p + 14 + nlen]
        if not NRE.fullmatch(name_with_nul):
            return []
        suf_at = p + 14 + nlen
        suf = blob[suf_at:suf_at + 7]
        read_sid, write_sid, lid = struct.unpack("<3I", header)
        rows.append({
            "recordIndex": index,
            "recordOffset": p,
            "chainOffset": p + 14,
            "chainLength": len(name_with_nul),
            "recordLength": 14 + nlen + 7,
            "chain": name_with_nul[:-1].decode("ascii"),
            "byte": struct.unpack_from("<H", suf, 0)[0],
            "bit": suf[2],
            "formulaId": struct.unpack_from("<I", suf, 3)[0],
            "lid": lid,
            "readSid": read_sid,
            "writeSid": write_sid,
            "proxyPrefixHex": header.hex(),
            "suffixHex": suf.hex(),
        })
        p = suf_at + 7
    return rows


def parse_legacy14_multiform_coding_records(blob: bytes, start: int, end: int) -> list[dict]:
    """9X7 pool 2 coding records: a padded 12-byte header before the name.

    Record = ``[12B header][u16 nameLen][chain\\0][7B suffix]`` where the suffix
    is ``[u16 byte][u8 bit][u32 formula]`` (same as the legacy7 layout).

    The 12-byte header packs readSid / writeSid at varying byte offsets (34
    observed shapes over the 9X7 pool, all covered by one rule):
    readSid is the first header byte in {0x1A,0x21,0x22}, writeSid is the first
    following byte in {0x2E,0x3B}; a row with no such byte is read-only and its
    write SID repeats the read SID.  ``lid`` is always the u32 at +8.

    A header with no legal read SID invalidates the whole pool so a
    half-decoded table is never emitted.
    """
    if start + 4 > end:
        return []
    count = struct.unpack_from("<I", blob, start)[0]
    if not 1 <= count <= 4096:
        return []
    rows = []
    p = start + 4
    for index in range(count):
        if p + 14 > end:
            return []
        hdr = blob[p:p + 12]
        # Unified decode for the padded 12B header: the read SID is the first
        # byte in the header that is a legal read service, the write SID is the
        # first following byte that is a real write service (0x2E / 0x3B).  A
        # record with no such byte is a read-only row whose write SID repeats
        # the read SID (the five 9X7 `writeSid == 0x21` rows).  lid is the u32 at +8 in every observed shape.
        rs_off = next((i for i in range(8) if hdr[i] in LEGAL_READ_SIDS), None)
        if rs_off is None:
            return []
        ws_off = next((i for i in range(rs_off + 1, 8) if hdr[i] in (0x2E, 0x3B)), None)
        read_sid = hdr[rs_off]
        write_sid = hdr[ws_off] if ws_off is not None else read_sid
        lid = struct.unpack_from("<I", hdr, 8)[0]
        form = f"{rs_off}/{ws_off if ws_off is not None else 'ro'}"
        nlen = struct.unpack_from("<H", blob, p + 12)[0]
        if not (2 <= nlen <= 160) or p + 14 + nlen + 7 > end:
            return []
        name_with_nul = blob[p + 14:p + 14 + nlen]
        if not NRE.fullmatch(name_with_nul):
            return []
        suf_at = p + 14 + nlen
        suf = blob[suf_at:suf_at + 7]
        rows.append({
            "recordIndex": index,
            "recordOffset": p,
            "chainOffset": p + 14,
            "chainLength": len(name_with_nul),
            "recordLength": 14 + nlen + 7,
            "chain": name_with_nul[:-1].decode("ascii"),
            "byte": struct.unpack_from("<H", suf, 0)[0],
            "bit": suf[2],
            "formulaId": struct.unpack_from("<I", suf, 3)[0],
            "lid": lid,
            "readSid": read_sid,
            "writeSid": write_sid,
            "headerForm": form,
            "proxyPrefixHex": hdr.hex(),
            "suffixHex": suf.hex(),
        })
        p = suf_at + 7
    return rows


def parse_legacy7_coding_records(blob: bytes, start: int, end: int) -> list[dict]:
    """E1-style coding records: 7B prefix + name + 7B suffix."""
    if start + 4 > end:
        return []
    count = struct.unpack_from("<I", blob, start)[0]
    if not 1 <= count <= 4096:
        return []
    rows = []
    p = start + 4
    for index in range(count):
        if p + 9 > end:
            return []
        pre = blob[p:p + 7]
        nlen = struct.unpack_from("<H", blob, p + 7)[0]
        if not (2 <= nlen <= 160) or p + 9 + nlen + 7 > end:
            return []
        name_with_nul = blob[p + 9:p + 9 + nlen]
        if not NRE.fullmatch(name_with_nul):
            return []
        suf_at = p + 9 + nlen
        suf = blob[suf_at:suf_at + 7]
        rows.append({
            "recordIndex": index,
            "recordOffset": p,
            "chainOffset": p + 9,
            "chainLength": len(name_with_nul),
            "recordLength": 9 + nlen + 7,
            "chain": name_with_nul[:-1].decode("ascii"),
            "byte": struct.unpack_from("<H", suf, 0)[0],
            "bit": suf[2],
            "formulaId": struct.unpack_from("<I", suf, 3)[0],
            "lid": struct.unpack_from("<I", pre, 3)[0] & 0xFFFF,
            "readSid": pre[0],
            # 7B prefix: [0]=readSid, [1]=writeSid, [2]=writeSid-or-pad, [3..4]=DID.
            # 9X7 writes the write SID in byte 2 and puts a flag (0x10) in byte 1,
            # so the write SID is byte 2 whenever it is non-zero.
            "writeSid": pre[2] if pre[2] != 0 else pre[1],
            "proxyPrefixHex": pre.hex(),
            "suffixHex": suf.hex(),
        })
        p = suf_at + 7
    return rows


def pool_bounds(pools: tuple[int, ...], idx: int, variant_ptr: int, limit: int) -> tuple[int, int] | None:
    start = pools[idx]
    if not (variant_ptr + 20 < start < limit):
        return None
    later = [p for p in pools if start < p <= limit]
    end = min(later) if later else limit
    return start, end


def usable_coding_row(row: dict) -> bool:
    """Record-level access / formula gate for a parsed coding row.

    A row is emitted only when the read SID is a real read service, the write
    SID is a real write service (or the record carries no separate write SID and
    repeats the read SID, e.g. the five 9X7 ``writeSid == 0x21`` read-only
    rows), and the formula resolves to a positive bit width.  Everything else is
    counted in ``rejectedRowsInPool`` and never emitted silently.
    """
    if row["readSid"] not in LEGAL_READ_SIDS:
        return False
    if row["writeSid"] not in LEGAL_WRITE_SIDS and row["writeSid"] != row["readSid"]:
        return False
    if not formula_definition(row["formulaId"]).get("ok"):
        return False
    _, width_fields = formula_fields(row["formulaId"])
    return 1 <= width_fields["bitsize"] <= 4096


def chain_material(chain: str) -> tuple[list, str]:
    ids = [int(x, 16) for x in chain.split("$") if x]
    path = []
    for n in ids:
        row = dstream_by_id(n)
        path.append(row.get("text") if row and row.get("text") else f"0x{n:08X}")
    return ids, path


def formula_fields(fid: int) -> tuple[dict, dict]:
    f = formula_definition(fid)
    USED_FORMULAS[int(fid)] = f
    bits = f.get("bitLength")
    bit_source = "BitLength" if isinstance(bits, int) and bits > 0 else None
    dt_for_width = str(f.get("dataType") or f.get("baseDataType") or "")
    max_len = f.get("maxLength")
    if bit_source is None and isinstance(max_len, int) and max_len > 0:
        if dt_for_width == "A_UNICODE2STRING":
            bits = max_len * 16
            bit_source = "MaxLength×16(UNICODE2)"
        elif dt_for_width in ("A_ASCIISTRING", "A_UTF8STRING"):
            bits = max_len * 8
            bit_source = f"MaxLength×8({dt_for_width})"
        elif dt_for_width == "A_BYTEFIELD":
            bits = max_len * 8
            bit_source = "MaxLength×8(A_BYTEFIELD)"
    if (not isinstance(bits, int) or bits < 1) and f.get("effectiveBitLength"):
        bits = f.get("effectiveBitLength")
        bit_source = "EffectiveBitLength"
    if not isinstance(bits, int) or bits < 1:
        bits = 0
    bdt = f.get("baseDataType")
    dt = f.get("dataType")
    kind = f.get("kind")
    fields = {
        "formulaId": f["idHex"],
        "formulaKind": kind,
        "dataType": dt,
        "baseDataType": bdt,
        "encoding": f.get("encoding"),
        "highLow": f.get("highLow"),
        "bitMask": f.get("bitMask"),
        "precision": f.get("precision"),
        "unitId": f.get("unitId"),
        "unit": f.get("unit"),
        "bitsize": bits,
        "bitLengthSource": bit_source,
        "physicalMin": f.get("lower"),
        "physicalMax": f.get("upper"),
        "codecSupported": bool(f.get("codecSupported")),
        "codecUnsupportedReason": f.get("codecUnsupportedReason"),
    }
    return f, fields


def ui_kind(formula: dict) -> str:
    if not formula.get("ok"):
        return "raw"
    dt = str(formula.get("dataType") or formula.get("baseDataType") or "")
    if dt == "A_BYTEFIELD":
        return "bytes"
    if dt in ("A_ASCIISTRING", "A_UNICODE2STRING", "A_UTF8STRING"):
        return "string"
    if formula.get("kind") == "TEXTTABLE":
        return "enum"
    return "number"


def enum_from_formula(formula: dict) -> dict | None:
    if formula.get("kind") != "TEXTTABLE":
        return None
    out = {}
    for m in formula.get("maps") or []:
        if not isinstance(m, dict) or m.get("label") is None:
            continue
        lo, hi = m.get("lower"), m.get("upper")
        key = str(lo) if lo == hi else f"{lo}..{hi}"
        out[key] = str(m["label"])
    return out or None


def build_coding_item(platform: str, module: dict, variant: dict, row: dict,
                      pools: tuple[int, ...], pool: str, origin_base: dict) -> dict:
    formula = formula_definition(row["formulaId"])
    _, ff = formula_fields(row["formulaId"])
    ids, path = chain_material(row["chain"])
    name = next((x for x in reversed(path) if not x.startswith("0x")), path[-1] if path else row["chain"])
    bits = ff["bitsize"]
    if bits and bits <= 53:
        rmax = (1 << bits) - 1
        max_text = None
    elif bits:
        rmax = None
        max_text = str((1 << bits) - 1)
    else:
        rmax = None
        max_text = None
    kind = ui_kind(formula)
    enum = enum_from_formula(formula)
    rec_off = row["recordOffset"]
    item = {
        "id": (
            f"{platform.lower()}:{module['name']}:{variant['name']}:"
            f"{row['chain']}:{row['byte']}.{row['bit']}:0x{rec_off:X}"
        ),
        "platform": platform,
        "module": module["name"],
        "variant": variant["name"],
        "chain": row["chain"],
        "path": path,
        "name": name,
        "byte": row["byte"],
        "bit": row["bit"],
        "bitsize": bits,
        "min": 0,
        "max": rmax,
        "maxText": max_text,
        "kind": kind,
        "level": "source-defined",
        "risk": "high" if enum and len(enum) > 2 else "low",
        "lid": row["lid"],
        "readSid": row["readSid"],
        "writeSid": row["writeSid"],
        "sidPairOk": {0x21: 0x3B, 0x22: 0x2E, 0x1A: 0x3B}.get(row["readSid"]) == row["writeSid"],
        "ownershipRequired": True,
        **ff,
        "origin": {
            "artifactSha256": origin_base["artifactSha256"],
            "member": f"{platform}_ALLDATA.BIN",
            "rawOffset": rec_off + 30,
            "rawLength": row["recordLength"],
            "decodedOffset": rec_off,
            "recordIndex": row["recordIndex"],
            "layout": pool,
            "formulaOriginRef": f"data/express-formulas.json#{formula['idHex']}",
        },
    }
    return item


def build_identity_record(platform: str, module: dict, variant: dict, row: dict,
                          layout: str, origin_base: dict) -> dict:
    """pools[0] 只读身份/版本记录（2026-12-16 拆分）。

    431 编码页/写页只消费 pools[2]（codingItem）。pools[0] 是身份/版本/只读属性页
    （9X6/E1 是分组/控制单元标识），不得伪装为 codingItem：不继承
    bitsize / min / max / kind / enum / risk / level / formula 等编码域字段，
    也没有写服务（writeSid/sidPairOk 不出现，writable=false）。
    """
    _, path = chain_material(row["chain"])
    name = next((x for x in reversed(path) if not x.startswith("0x")),
                path[-1] if path else row["chain"])
    rec_off = row["recordOffset"]
    return {
        "id": (
            f"{platform.lower()}:{module['name']}:{variant['name']}:"
            f"{row['chain']}:{row['byte']}.{row['bit']}:0x{rec_off:X}"
        ),
        "platform": platform,
        "module": module["name"],
        "variant": variant["name"],
        "recordType": "identity",
        "writable": False,
        "chain": row["chain"],
        "path": path,
        "name": name,
        "lid": row["lid"],
        "did": row["lid"],
        "readSid": row["readSid"],
        "sourcePool": 0,
        "origin": {
            "artifactSha256": origin_base["artifactSha256"],
            "member": f"{platform}_ALLDATA.BIN",
            "rawOffset": rec_off + 30,
            "rawLength": row["recordLength"],
            "decodedOffset": rec_off,
            "recordIndex": row["recordIndex"],
            "layout": layout,
            "poolIndex": 0,
        },
    }


def build_read_blocks(items: list[dict], identity_records: list[dict]) -> list[dict]:
    """readBlocks = codingItem + identityRecord 的只读读块并集（按 readSid+lid 去重）。

    读码清单只关心「要发哪条读帧」（readSid + lid/DID），不关心记录是编码项还是
    身份项；写入仍只走 items（codingItem）。
    """
    blocks: list[dict] = []
    index: dict[tuple[int, int], dict] = {}
    for source, records in (("codingItem", items), ("identityRecord", identity_records)):
        for rec in records:
            lid = rec.get("lid")
            if lid is None:
                continue
            rs = int(rec.get("readSid") or 0)
            lid = int(lid)
            key = (rs, lid)
            blk = index.get(key)
            if blk is None:
                blk = {
                    "readSid": rs,
                    "did": int(rec.get("did", lid)),
                    "sources": [],
                    "recordCount": 0,
                }
                index[key] = blk
                blocks.append(blk)
            if source not in blk["sources"]:
                blk["sources"].append(source)
            blk["recordCount"] += 1
    return blocks


def record_pool_start(pools: tuple[int, ...], row: dict, pool: str) -> int:
    # The exact pool start is attached by the caller below; keeping this helper
    # explicit makes accidentally substituting a page offset impossible.
    return int(row.get("_poolStart", 0))


def write_platform_models(platform: str):
    orig_path = RAW_ROOT / f"{platform}_ALLDATA.BIN"
    dec_path = DECODED_ROOT / f"{platform}_ALLDATA.BIN"
    orig = orig_path.read_bytes()
    blob = dec_path.read_bytes()
    container = verify_yzjm_file(orig_path, dec_path)
    original_sha = container["rawSha256"]
    decoded_sha = container["decodedSha256"]
    bindings = json.loads((DATA / "model-bindings.json").read_text(encoding="utf-8"))
    verified_models = sorted(
        label for label, row in bindings["models"].items()
        if row.get("status") == "verified" and row.get("platform") == platform
    )
    modules = parse_modules(blob)
    pointers = sorted(m["ptr"] for m in modules)
    max_end = len(blob)
    by_module = defaultdict(dict)
    parsed_variants = []
    all_pool_pointers = []
    for m in modules:
        later = [p for p in pointers if p > m["ptr"]]
        mod_end = min(later) if later else max_end
        for v in parse_variants(blob, m["ptr"], mod_end):
            if v["ptr"] + 20 >= len(blob):
                continue
            pools = tuple(struct.unpack_from("<5I", blob, v["ptr"]))
            parsed_variants.append((m, v, pools))
            all_pool_pointers.extend(p for p in pools if p)

    # Pointer order gives a byte-proven upper bound for each pool.  The old
    # 30,000-byte ceiling truncated large valid coding tables and is gone.
    pool_limits = sorted(set(p for p in all_pool_pointers if 0 < p < len(blob)))
    for m, v, pools in parsed_variants:
        # The five pool slots are part of the package record, not guesses:
        # slot 0 identity, slot 1 measurement, slot 2 coding, slot 3
        # routine/actuator, slot 4 DTC.  A zero slot means absent.
        #
        # Byte evidence across all 14 platforms: chain records also live in
        # pool 0 (read-only / supplementary chains for the modern platforms and
        # the ONLY coding pool for 9X6 / E1), so hard-coding `pool_idx = 2`
        # silently dropped them (9X1 BCM_vorne GT4 lost 42 of 472 rows, 9X6 and
        # E1 produced no model directory at all).  Pools 1 / 3 / 4 never parse
        # as chain records on any platform and stay excluded.
        chosen = []
        for pool_idx in CHAIN_RECORD_POOLS:
            pool_ptr = pools[pool_idx]
            if not (v["ptr"] < pool_ptr < len(blob)):
                continue
            later = [q for q in pool_limits if q > pool_ptr]
            pool_end = min(later) if later else len(blob)
            best = None
            for layout, parser_name in LAYOUT_PARSERS:
                parser = globals()[parser_name]
                all_rows = parser(blob, pool_ptr, pool_end)
                if not all_rows:
                    continue
                parsed = []
                rejected = 0
                for row in all_rows:
                    if not usable_coding_row(row):
                        rejected += 1
                        continue
                    parsed.append(row)
                if not parsed:
                    continue
                # Layouts are deterministic byte grammars; prefer the one that
                # accounts for the most semantically complete records.
                score = (len(parsed), -rejected, layout == "coding")
                if best is None or score > best[0]:
                    best = (score, layout, parsed, rejected)
            if best is not None:
                chosen.append({
                    "poolIndex": pool_idx,
                    "poolOffset": pool_ptr,
                    "poolEnd": pool_end,
                    "layout": best[1],
                    "rows": best[2],
                    "rejectedRows": best[3],
                })
        if not chosen:
            continue

        def dedupe_pool_rows(chunks):
            out = []
            seen_rows = set()
            for pool_chunk in chunks:
                for row in pool_chunk["rows"]:
                    key = (row["chain"], row["byte"], row["bit"], row["formulaId"],
                           row["readSid"], row["writeSid"], row["lid"])
                    if key in seen_rows:
                        continue
                    seen_rows.add(key)
                    out.append({
                        **row,
                        "_layout": pool_chunk["layout"],
                        "_poolIndex": pool_chunk["poolIndex"],
                        "_poolStart": pool_chunk["poolOffset"],
                    })
            return out

        # ★ 2026-12-16 语义拆分：pools[2] = codingItem（431 编码/写页真实消费的池）；
        #   pools[0] = identityRecords（身份/版本/只读属性页，writable:false，
        #   不继承 bitsize/min/max/kind 等编码域字段）。两池各自独立去重。
        coding_chunks = [c for c in chosen if c["poolIndex"] == 2]
        identity_chunks = [c for c in chosen if c["poolIndex"] == 0]
        origin_base = {
            "artifactSha256": original_sha,
            "decodedSha256": decoded_sha,
            "rawContainerHeaderBytes": 30,
        }
        items = []
        for row in dedupe_pool_rows(coding_chunks):
            item = build_coding_item(
                platform, m, v, row, pools,
                f"{row['_layout']}:pool{row['_poolIndex']}", origin_base,
            )
            items.append(item)
            USED_FORMULAS[row["formulaId"]] = formula_definition(row["formulaId"])
            ck = (
                item.get("module"), item.get("variant"), item.get("chain"),
                item.get("byte"), item.get("bit"), item.get("formulaId"),
                item.get("readSid"), item.get("writeSid"), item.get("lid"),
            )
            if ck not in CODING_SEEN:
                CODING_SEEN.add(ck)
        identity_records = []
        for row in dedupe_pool_rows(identity_chunks):
            identity_records.append(build_identity_record(
                platform, m, v, row,
                f"{row['_layout']}:pool{row['_poolIndex']}", origin_base,
            ))
        read_blocks = build_read_blocks(items, identity_records)
        if items or identity_records:
            primary = max(chosen, key=lambda c: len(c["rows"]))
            by_module[m["name"]][v["name"]] = {
                "items": items,
                "identityRecords": identity_records,
                "readBlocks": read_blocks,
                "module": m,
                "variant": v,
                "poolLayout": "+".join(
                    f"{c['layout']}:pool{c['poolIndex']}" for c in chosen),
                "poolOffset": primary["poolOffset"],
                "poolEnd": primary["poolEnd"],
                "rejectedRowsInPool": sum(c["rejectedRows"] for c in chosen),
                "pools": [
                    {
                        "layout": c["layout"],
                        "poolIndex": c["poolIndex"],
                        "poolOffset": c["poolOffset"],
                        "poolEnd": c["poolEnd"],
                        "records": len(c["rows"]),
                        "rejectedRows": c["rejectedRows"],
                    }
                    for c in chosen
                ],
            }

    out_dir = MODELS_OUT / platform
    out_dir.mkdir(parents=True, exist_ok=True)
    index = {
        "platform": platform,
        "artifact": {
            "member": f"{platform}_ALLDATA.BIN",
            "artifactSha256": original_sha,
            "decodedSha256": decoded_sha,
            "rawContainerHeaderBytes": 30,
            "decode": "YZJM custom 32-bit transform (analysis/ykey.py)",
            "containerVerified": container["verified"],
            "deviceIdArtifactSha256": container["deviceIdArtifactSha256"],
            "keyRodataOffset": container["keyRodataOffset"],
            "keyRodataLength": container["keyRodataLength"],
        },
        "verifiedModels": verified_models,
        "modules": {},
    }
    groups_for_all = {}
    total = 0
    for mod_name, variants in sorted(by_module.items()):
        mod_slug = safe_name(mod_name)
        mod_out = {
            "module": mod_name,
            "count": sum(len(v["items"]) for v in variants.values()),
            "identityCount": sum(len(v["identityRecords"]) for v in variants.values()),
            "variants": [],
        }
        for var_name, entry in sorted(variants.items()):
            fname = f"{mod_slug}__{safe_name(var_name)}.json"
            url = f"data/models/{platform}/{fname}"
            single_variant = len(variants) == 1
            key = relation_key(platform, mod_name, var_name)
            ownership = {
                "scope": "platform-domain",
                "platform": platform,
                "platformModelStatus": "verified" if verified_models else "unresolved",
                "variantStatus": "runtime-required",
                "reasonCode": (
                    "platform-domain-single-variant" if single_variant
                    else "platform-domain-multiple-variants"
                ),
                "relationKey": key,
                "relationRef": f"data/model-variant-relations.json#{key}",
            }
            payload = {
                "schemaVersion": 5,
                "platform": platform,
                "module": mod_name,
                "variant": var_name,
                "modelOwnership": "platform-domain",
                "ownershipRequired": True,
                "ownership": ownership,
                "provenance": {
                    "artifactSha256": original_sha,
                    "decodedSha256": decoded_sha,
                    "member": f"{platform}_ALLDATA.BIN",
                    "rawContainerHeaderBytes": 30,
                    "decode": "YZJM custom 32-bit transform (analysis/ykey.py)",
                    "containerVerified": container["verified"],
                    "deviceIdArtifactSha256": container["deviceIdArtifactSha256"],
                    "keyRodataOffset": container["keyRodataOffset"],
                    "keyRodataLength": container["keyRodataLength"],
                    "moduleOffset": entry["module"]["ptr"],
                    "variantOffset": entry["variant"]["ptr"],
                    "variantEntryOffset": entry["variant"]["entryOffset"],
                    "pool": entry["poolLayout"],
                    "poolOffset": entry["poolOffset"],
                    "poolEnd": entry["poolEnd"],
                    "rejectedRowsInPool": entry["rejectedRowsInPool"],
                    "pools": entry["pools"],
                },
                "items": entry["items"],
                "identityRecords": entry["identityRecords"],
                "readBlocks": entry["readBlocks"],
            }
            payload_text = json.dumps(payload, ensure_ascii=False, separators=(",", ":"))
            (out_dir / fname).write_text(payload_text, encoding="utf-8")
            mod_out["variants"].append({
                "name": var_name,
                "file": fname,
                "url": url,
                "payloadSha256": hashlib.sha256(payload_text.encode("utf-8")).hexdigest(),
                "count": len(entry["items"]),
                "identityCount": len(entry["identityRecords"]),
                "readBlockCount": len(entry["readBlocks"]),
                "ownership": ownership,
                "platformScoped": True,
                "runtimeVariantRequired": True,
                "recordOriginCoverage": {
                    "coding": record_origin_coverage(entry["items"]),
                    "identity": record_origin_coverage(entry["identityRecords"]),
                },
                "recordOrigin": payload["provenance"],
            })
            total += len(entry["items"])
            groups = defaultdict(int)
            for item in entry["items"]:
                groups[(item.get("path") or ["(未命名)"])[0]] += 1
            for name, count in groups.items():
                groups_for_all.setdefault(mod_name, defaultdict(int))[name] += count
        mod_out["variants"].sort(key=lambda x: (0 if "BaseSys" in x["name"] else 1, x["name"]))
        mod_out["default"] = mod_out["variants"][0]["url"]
        mod_out["file"] = mod_out["variants"][0]["url"]
        mod_out["variant"] = mod_out["variants"][0]["name"]
        mod_out["platformScoped"] = True
        mod_out["runtimeVariantRequired"] = True
        index["modules"][mod_name] = mod_out
    index["count"] = total
    return index, groups_for_all


def expand_dstream_name(dsid: int, depth: int = 0, seen: set[int] | None = None) -> dict:
    """Expand a DSTREAM SubIndexNum composite into its component display names."""
    if depth > 8:
        return {"expanded": False, "parts": [], "sourceIds": [], "origins": []}
    seen = set(seen or ())
    if dsid in seen:
        return {"expanded": False, "parts": [], "sourceIds": [], "origins": []}
    seen.add(dsid)
    d = dstream_by_id(dsid)
    if not d or not d.get("text"):
        return {"expanded": False, "parts": [], "sourceIds": [], "origins": []}
    text = str(d.get("text") or "")
    m = re.match(r"^SubIndexNum=(\d+)#(.+)$", text)
    if not m:
        return {"expanded": False, "parts": [text], "sourceIds": [f"0x{dsid:08X}"], "origins": [d.get("origin")]}
    count = int(m.group(1))
    tokens = m.group(2).split("#")
    if count < 1 or len(tokens) != count:
        return {"expanded": False, "parts": [], "sourceIds": [f"0x{dsid:08X}"], "origins": [d.get("origin")]}
    parts, ids, origins = [], [], []
    for token in tokens:
        byte_tokens = [part.strip() for part in token.split(",") if part.strip()]
        if len(byte_tokens) == 4 and all(re.fullmatch(r"0x[0-9A-Fa-f]{2}", part) for part in byte_tokens):
            raw = "".join(part[2:] for part in byte_tokens).upper()
        else:
            raw = token.strip().removeprefix("0x").upper()
        if not re.fullmatch(r"[0-9A-Fa-f]{8}", raw):
            return {"expanded": False, "parts": [], "sourceIds": [], "origins": []}
        child_id = int(raw, 16)
        child = expand_dstream_name(child_id, depth + 1, seen)
        if not child["parts"]:
            return {"expanded": False, "parts": [], "sourceIds": [], "origins": []}
        parts.extend(child["parts"])
        ids.extend(child["sourceIds"] or [f"0x{child_id:08X}"])
        origins.extend(child["origins"] or [None])
    return {"expanded": True, "parts": parts, "sourceIds": ids, "origins": origins}


def measure_record_range(pool_len: int, base: int) -> range:
    """Aligned 16-byte record starts whose complete record fits in the pool.

    ``i + 16 <= pool_len``; the previous ``range(base, pool_len - 16, 16)``
    treated the end as exclusive and dropped the final complete record.
    """
    return range(base, pool_len - 15, 16)


def parse_measure_rows(platform: str, blob: bytes, original_sha: str, decoded_sha: str,
                       name_origins=None):
    modules = parse_modules(blob)
    pointers = sorted(m["ptr"] for m in modules)
    rows = []
    for m in modules:
        later = [p for p in pointers if p > m["ptr"]]
        mod_end = min(later) if later else len(blob)
        for v in parse_variants(blob, m["ptr"], mod_end):
            if v["ptr"] + 20 >= len(blob):
                continue
            pools = tuple(struct.unpack_from("<5I", blob, v["ptr"]))
            if any(p and not (v["ptr"] < p <= len(blob)) for p in pools):
                continue
            mb = pool_bounds(pools, 1, v["ptr"], len(blob))
            if not mb:
                continue
            mp, ce = mb
            pool_len = ce - mp
            best_base = 0
            best_ok = -1
            for base in range(16):
                okc = 0
                for i in measure_record_range(pool_len, base):
                    r = blob[mp + i:mp + i + 16]
                    dsid = struct.unpack_from("<I", r, 5)[0]
                    boff = struct.unpack_from("<H", r, 9)[0]
                    exp = struct.unpack_from("<I", r, 12)[0]
                    if (r[0] in (0x1A, 0x21, 0x22) and boff < 4096
                            and r[11] < 8 and (exp >> 24) in EXPRESS_HI):
                        d = dstream_by_id(dsid)
                        f = formula_definition(exp)
                        _, ff = formula_fields(exp)
                        if (d and d.get("text") and f.get("ok")
                                and 1 <= ff["bitsize"] <= 4096):
                            okc += 1
                if okc > best_ok:
                    best_base, best_ok = base, okc
            if best_ok < 1:
                continue
            seen = set()
            for i in measure_record_range(pool_len, best_base):
                off = mp + i
                r = blob[off:off + 16]
                sid = r[0]
                pid = struct.unpack_from("<I", r, 1)[0]
                dsid = struct.unpack_from("<I", r, 5)[0]
                byte = struct.unpack_from("<H", r, 9)[0]
                bit = r[11]
                fid = struct.unpack_from("<I", r, 12)[0]
                if (sid not in (0x1A, 0x21, 0x22) or byte >= 4096 or bit >= 8
                        or (fid >> 24) not in EXPRESS_HI):
                    continue
                f = formula_definition(fid)
                d = dstream_by_id(dsid)
                if not d or not d.get("text"):
                    continue
                key = (m["name"], v["name"], off)
                if key in seen:
                    continue
                seen.add(key)
                USED_FORMULAS[fid] = f
                _, ff = formula_fields(fid)
                expanded = expand_dstream_name(dsid)
                compound = bool(expanded.get("expanded"))
                display_name = " / ".join(expanded["parts"]) if compound else d["text"]
                supported = bool(ff.get("codecSupported"))
                name_ref = f"0x{dsid:08X}"
                if name_origins is not None:
                    name_origins[name_ref] = d.get("origin")
                rows.append({
                    "id": f"{platform.lower()}:{m['name']}:{v['name']}:{d['text']}:0x{off:X}",
                    "platform": platform,
                    "module": m["name"],
                    "variant": v["name"],
                    "name": display_name,
                    "sourceName": d["text"],
                    "compoundName": compound,
                    "nameParts": expanded["parts"] if compound else [],
                    "namePartIds": expanded["sourceIds"] if compound else [],
                    "nameId": f"0x{dsid:08X}",
                    "byte": byte,
                    "bit": bit,
                    "kind": ui_kind(f),
                    "enum": enum_from_formula(f),
                    "level": "source-defined",
                    "risk": "medium",
                    "readSid": sid,
                    "pid": pid & 0xFFFF,
                    "pidRaw": pid,
                    **ff,
                    "codecSupported": supported,
                    "formulaUnsupported": not supported,
                    "codecUnsupportedReason": ff.get("codecUnsupportedReason"),
                    "modelAmbiguous": True,
                    "origin": {
                        "artifactSha256": original_sha,
                        "member": f"{platform}_ALLDATA.BIN",
                        "rawOffset": off + 30,
                        "rawLength": 16,
                        "decodedOffset": off,
                        "recordIndex": i // 16,
                        "nameId": f"0x{dsid:08X}",
                        "nameOriginRef": name_ref,
                        "formulaOriginRef": f"data/express-formulas.json#{f['idHex']}",
                    },
                })
    return rows


def build_catalog(platform_indexes: dict, groups_by_platform: dict):
    bindings = json.loads((DATA / "model-bindings.json").read_text(encoding="utf-8"))
    models = {}
    for label, binding in bindings["models"].items():
        platform = binding.get("platform")
        if not platform or binding.get("status") != "verified":
            models[label] = {
                "slug": None,
                "platform": None,
                "status": "modelAmbiguous",
                "platformOwnership": {
                    "status": "unresolved",
                    "reason": binding.get("reason") or "no-exact-package-binding",
                    "ref": "data/model-variant-relations.json#" + json.dumps(
                        [label], ensure_ascii=False, separators=(",", ":")),
                },
                "variantOwnership": {
                    "status": "blocked-platform-ownership",
                    "runtimeVariantRequired": True,
                },
                "reason": binding.get("reason") or "no-exact-package-binding",
                "total": 0,
                "modules": [],
                "evidence": binding.get("evidence") or [],
            }
            continue
        pidx = platform_indexes[platform]
        mods = []
        for name, row in sorted(pidx["modules"].items()):
            mod = json.loads(json.dumps(row, ensure_ascii=False))
            mod["groups"] = [
                {"name": g, "count": c}
                for g, c in sorted(groups_by_platform[platform].get(name, {}).items(),
                                   key=lambda kv: (-kv[1], kv[0]))
            ]
            mods.append(mod)
        models[label] = {
            "slug": f"platform/{platform}",
            "platform": platform,
            "status": "verified",
            "platformOwnership": {
                "status": "verified",
                "reason": None,
                "ref": "data/model-variant-relations.json#" + json.dumps(
                    [label], ensure_ascii=False, separators=(",", ":")),
            },
            "variantOwnership": {
                "status": "runtime-required",
                "reasonCode": "platform-domain-variants-selected-by-runtime-identity",
                "runtimeVariantRequired": True,
            },
            "total": pidx["count"],
            "modules": mods,
            "evidence": binding.get("evidence") or [],
        }
    return {
        "schemaVersion": 4,
        "source": (
            "data/model-bindings.json + platform ALLDATA records with per-row origin "
            "+ platform-domain ownership; runtime variant proof is required"
        ),
        "models": models,
    }


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument(
        "--models-only", action="store_true",
        help="rebuild model files and catalog only (leave measure/formula outputs untouched)",
    )
    args = parser.parse_args()
    if MODELS_OUT.resolve() != (DATA / "models").resolve():
        raise SystemExit("refuse to clean unexpected models path")
    if MODELS_OUT.exists():
        shutil.rmtree(MODELS_OUT)
    MODELS_OUT.mkdir(parents=True)

    platform_indexes = {}
    groups_by_platform = {}
    for platform in PLATFORMS:
        idx, groups = write_platform_models(platform)
        platform_indexes[platform] = idx
        groups_by_platform[platform] = groups
        print(f"  {platform}: {idx['count']} coding records")

    catalog = build_catalog(platform_indexes, groups_by_platform)
    CATALOG.write_text(json.dumps(catalog, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")

    if args.models_only:
        print(f"catalog: {sum(1 for x in catalog['models'].values() if x['status'] == 'verified')}"
              f"/{len(catalog['models'])} exact model bindings (models-only)")
        return

    # Measurement IR is rebuilt for every platform.  data/measure.json remains
    # the 9X1 runtime/backward-compatible file; the other platforms live under
    # data/measure/<platform>.json, with a small provenance index alongside.
    if MEASURE_DIR.exists():
        shutil.rmtree(MEASURE_DIR)
    MEASURE_DIR.mkdir(parents=True)
    measure = []
    measure_index = {}
    for platform in PLATFORMS:
        orig_path = RAW_ROOT / f"{platform}_ALLDATA.BIN"
        dec_path = DECODED_ROOT / f"{platform}_ALLDATA.BIN"
        container = verify_yzjm_file(orig_path, dec_path)
        name_origins = {}
        rows = parse_measure_rows(
            platform, dec_path.read_bytes(),
            container["rawSha256"], container["decodedSha256"], name_origins,
        )
        doc = {
            "schemaVersion": 2,
            "source": f"decoded/{platform}_ALLDATA.BIN measurement pool with original-file coordinates",
            "kind": "measurement",
            "platform": platform,
            "artifacts": {
                "member": f"{platform}_ALLDATA.BIN",
                "rawSha256": container["rawSha256"],
                "decodedSha256": container["decodedSha256"],
                "rawOffsetForDecodedZero": 30,
                "deviceIdArtifactSha256": container["deviceIdArtifactSha256"],
                "containerVerified": True,
            },
            "count": len(rows),
            "params": rows,
            "nameOrigins": name_origins,
            "view": {
                "groupCap": 0,
                "note": "pagination is applied by the UI after filtering; no data truncation",
                "pages": [],
            },
        }
        file_rel = "data/measure.json" if platform == "9X1" else f"data/measure/{platform}.json"
        out_path = MEASURE if platform == "9X1" else MEASURE_DIR / f"{platform}.json"
        out_path.write_text(json.dumps(doc, ensure_ascii=False, separators=(",", ":")) + "\n",
                            encoding="utf-8")
        if platform == "9X1":
            measure = rows
        measure_index[platform] = {
            "file": file_rel,
            "count": len(rows),
            "codecSupported": sum(1 for row in rows if row.get("codecSupported") is True),
            "compoundExpanded": sum(1 for row in rows if row.get("compoundName") is True),
            "artifacts": doc["artifacts"],
        }
    (MEASURE_DIR / "index.json").write_text(json.dumps({
        "schemaVersion": 1,
        "kind": "measurement-index",
        "source": "all *_ALLDATA.BIN measurement pools rebuilt from package bytes",
        "platforms": measure_index,
    }, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")

    formula_keys = (
        "id", "idHex", "ok", "reason", "kind", "codecSupported",
        "codecUnsupportedReason", "effectiveBitLength", "bitLength",
        "bitMask", "highLow", "baseDataType", "dataType", "encoding",
        "xa", "xb", "xc", "segments", "lower", "upper", "precision",
        "minLength", "maxLength", "termination", "lengthInfo", "radix",
        "signedLiterals", "maps", "unitId", "unit", "unitRaw",
        "unitOrigin", "sourceText", "origin",
    )
    formulas = {
        f"0x{k:08X}": {
            key: jsonable(v.get(key))
            for key in formula_keys
            if key in v
        }
        for k, v in sorted(USED_FORMULAS.items())
    }
    FORMULAS.write_text(json.dumps({
        "schemaVersion": 1,
        "kind": "express-formulas",
        "source": "PORSCHE_CN.GGP!EXPRESS.GAG with byte coordinates",
        "count": len(formulas),
        "formulas": formulas,
    }, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")

    # This compatibility file used to duplicate every platform record.  The
    # duplicate exceeded GitHub's 100 MiB file limit and made one runtime
    # truth live in two mutable files.  It is now an explicit index into the
    # canonical model payloads; app.js and generators consume those payloads.
    CODING_V2.write_text(json.dumps({
        "schemaVersion": 3,
        "source": "tools/build-package-runtime.py",
        "kind": "coding-index",
        "count": len(CODING_SEEN),
        "catalog": "data/models-catalog.json",
        "platforms": {
            p: {
                "count": idx["count"],
                "files": [
                    v["url"]
                    for mod in idx["modules"].values()
                    for v in mod["variants"]
                ],
            }
            for p, idx in sorted(platform_indexes.items())
            if idx["count"]
        },
        "params": [],
        "note": (
            "Coding records are stored once in platform/variant model files. "
            "Each item carries raw/decoded ALLDATA coordinates and formulaId; "
            "data/express-formulas.json holds the formula byte origin."
        ),
    }, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")

    print(f"catalog: {sum(1 for x in catalog['models'].values() if x['status'] == 'verified')}"
          f"/{len(catalog['models'])} exact model bindings")
    print(f"measure: {len(measure)} rows; formulas: {len(formulas)}; coding-v2: {len(CODING_SEEN)}")


if __name__ == "__main__":
    main()
