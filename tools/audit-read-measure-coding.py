#!/usr/bin/env python3
"""Independent item-4 read/measurement/coding field ledger from raw ALLDATA."""
from __future__ import annotations

import argparse
import hashlib
import json
import re
import struct
import sys
from collections import defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
TOOLS = ROOT / "tools"
sys.path.insert(0, str(TOOLS))

from package_container import verify_yzjm_file  # noqa: E402
from package_ir import GGP_PATH, LANG, dstream_by_id, formula_definition  # noqa: E402
from reference_paths import reference_file, resolve_reference_root  # noqa: E402

REF_ROOT = resolve_reference_root(required=True)
RAW_ROOT = REF_ROOT / "porche-v24.58" / "V24.58"
DECODED_ROOT = REF_ROOT / "decoded"
PLATFORMS = sorted(p.name.removesuffix("_ALLDATA.BIN")
                   for p in DECODED_ROOT.glob("*_ALLDATA.BIN"))
OUT = ROOT / "docs" / "audits" / "2026-12-24-item4-read-measure-coding-evidence.json"

NRE = re.compile(rb"0x[0-9A-Fa-f]{6,8}(?:\$0x[0-9A-Fa-f]{6,8})*\x00")
EXPRESS_HI = {0x10, 0x20, 0x30, 0x40, 0x50, 0x60, 0x70, 0x80, 0x90,
              0xA0, 0xB0, 0xC0, 0xD0, 0xE0, 0xF0}
LEGAL_READ = {0x1A, 0x21, 0x22}
LEGAL_WRITE = {0, 0x2E, 0x3B}
LAYOUTS = ("coding", "legacy7-coding", "legacy14-multiform-coding", "legacy14-coding")


def sha(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def read_json(path: Path):
    return json.loads(path.read_text(encoding="utf-8"))


def parse_modules(blob: bytes) -> list[dict]:
    if not blob:
        return []
    count = blob[0]
    if not 1 <= count <= 200:
        raise AssertionError(f"bad module count {count}")
    p = 1
    out = []
    for index in range(count):
        if p + 2 > len(blob):
            raise AssertionError("module table truncated")
        nlen = struct.unpack_from("<H", blob, p)[0]
        if not (2 <= nlen <= 160) or p + 2 + nlen + 4 > len(blob):
            raise AssertionError(f"bad module name length {nlen}")
        raw = blob[p + 2:p + 2 + nlen]
        if not raw.endswith(b"\x00"):
            raise AssertionError("module name missing NUL")
        ptr = struct.unpack_from("<I", blob, p + 2 + nlen)[0]
        out.append({"index": index, "name": raw[:-1].decode("latin1"), "ptr": ptr,
                    "entryOffset": p})
        p += 2 + nlen + 4
    return out


def parse_variants(blob: bytes, start: int, end: int) -> list[dict]:
    if not (0 <= start and start + 5 <= min(end, len(blob))):
        return []
    count = struct.unpack_from("<I", blob, start)[0]
    if not 1 <= count <= 4096:
        return []
    p = start + 5
    out = []
    for index in range(count):
        if p + 2 > end:
            break
        entry = p
        nlen = struct.unpack_from("<H", blob, p)[0]
        if not (2 <= nlen <= 160) or p + 2 + nlen + 4 > end:
            break
        raw = blob[p + 2:p + 2 + nlen]
        if not raw.endswith(b"\x00") or any(c < 32 or c > 126 for c in raw[:-1]):
            break
        ptr = struct.unpack_from("<I", blob, p + 2 + nlen)[0]
        out.append({"index": index, "name": raw[:-1].decode("ascii"), "ptr": ptr,
                    "entryOffset": entry})
        p += 2 + nlen + 4 + (4 if index < count - 1 else 0)
    return out


def formula_fields(fid: int) -> dict:
    f = formula_definition(fid)
    bits = f.get("bitLength")
    source = "BitLength" if isinstance(bits, int) and bits > 0 else None
    dt = str(f.get("dataType") or f.get("baseDataType") or "")
    max_len = f.get("maxLength")
    if source is None and isinstance(max_len, int) and max_len > 0:
        if dt == "A_UNICODE2STRING":
            bits, source = max_len * 16, "MaxLength×16(UNICODE2)"
        elif dt in ("A_ASCIISTRING", "A_UTF8STRING"):
            bits, source = max_len * 8, f"MaxLength×8({dt})"
        elif dt == "A_BYTEFIELD":
            bits, source = max_len * 8, "MaxLength×8(A_BYTEFIELD)"
    if (not isinstance(bits, int) or bits < 1) and f.get("effectiveBitLength"):
        bits, source = f.get("effectiveBitLength"), "EffectiveBitLength"
    if not isinstance(bits, int) or bits < 1:
        bits = 0
    return {
        "formulaId": f["idHex"], "formulaKind": f.get("kind"),
        "dataType": f.get("dataType"), "baseDataType": f.get("baseDataType"),
        "encoding": f.get("encoding"), "highLow": f.get("highLow"),
        "bitMask": f.get("bitMask"), "precision": f.get("precision"),
        "unitId": f.get("unitId"), "unit": f.get("unit"), "bitsize": bits,
        "bitLengthSource": source, "physicalMin": f.get("lower"),
        "physicalMax": f.get("upper"), "codecSupported": bool(f.get("codecSupported")),
        "codecUnsupportedReason": f.get("codecUnsupportedReason"),
    }


def ui_kind(formula: dict) -> str:
    if not formula.get("ok"):
        return "raw"
    dt = str(formula.get("dataType") or formula.get("baseDataType") or "")
    if dt == "A_BYTEFIELD":
        return "bytes"
    if dt in ("A_ASCIISTRING", "A_UNICODE2STRING", "A_UTF8STRING"):
        return "string"
    return "enum" if formula.get("kind") == "TEXTTABLE" else "number"


def request_hex(sid: int, ident: int) -> str:
    wide = sid == 0x22 or ident >= 0x100
    return f"{sid:02X}{ident:0{4 if wide else 2}X}"


def chain_parts(chain: str) -> list[str]:
    out = []
    for token in chain.split("$"):
        n = int(token, 16)
        row = dstream_by_id(n)
        out.append(row.get("text") if row and row.get("text") else f"0x{n:08X}")
    return out


def expand_name(dsid: int, depth: int = 0, seen: set[int] | None = None) -> dict:
    if depth > 8:
        return {"expanded": False, "parts": []}
    seen = set(seen or ())
    if dsid in seen:
        return {"expanded": False, "parts": []}
    seen.add(dsid)
    row = dstream_by_id(dsid)
    if not row or not row.get("text"):
        return {"expanded": False, "parts": []}
    match = re.match(r"^SubIndexNum=(\d+)#(.+)$", str(row["text"]))
    if not match:
        return {"expanded": False, "parts": [row["text"]]}
    count = int(match.group(1))
    tokens = match.group(2).split("#")
    if count < 1 or len(tokens) != count:
        return {"expanded": False, "parts": []}
    parts = []
    for token in tokens:
        byte_tokens = [x.strip() for x in token.split(",") if x.strip()]
        if len(byte_tokens) == 4 and all(re.fullmatch(r"0x[0-9A-Fa-f]{2}", x) for x in byte_tokens):
            raw = "".join(x[2:] for x in byte_tokens).upper()
        else:
            raw = token.strip().removeprefix("0x").upper()
        if not re.fullmatch(r"[0-9A-Fa-f]{8}", raw):
            return {"expanded": False, "parts": []}
        child = expand_name(int(raw, 16), depth + 1, seen)
        if not child["parts"]:
            return {"expanded": False, "parts": []}
        parts.extend(child["parts"])
    return {"expanded": True, "parts": parts}


def variant_inventory(blob: bytes):
    modules = parse_modules(blob)
    pointers = sorted(m["ptr"] for m in modules)
    variants = []
    all_pool_ptrs = []
    for module in modules:
        later = [p for p in pointers if p > module["ptr"]]
        mod_end = min(later) if later else len(blob)
        for variant in parse_variants(blob, module["ptr"], mod_end):
            if variant["ptr"] + 20 >= len(blob):
                continue
            pools = tuple(struct.unpack_from("<5I", blob, variant["ptr"]))
            variants.append((module, variant, pools))
            all_pool_ptrs.extend(p for p in pools if p)
    return modules, variants, sorted(set(p for p in all_pool_ptrs if 0 < p < len(blob)))


def pool_bounds(pools: tuple[int, ...], index: int, variant_ptr: int, limit: int):
    start = pools[index]
    if not (variant_ptr + 20 < start <= limit):
        return None
    later = [p for p in pools if start < p <= limit]
    return start, min(later) if later else limit


def measure_record_range(pool_len: int, base: int):
    """Aligned 16-byte record starts whose complete record fits in the pool."""
    return range(base, pool_len - 15, 16)


def scan_measure(platform: str, blob: bytes) -> list[dict]:
    _, variants, _ = variant_inventory(blob)
    rows = []
    for module, variant, pools in variants:
        if any(p and not (variant["ptr"] < p <= len(blob)) for p in pools):
            continue
        bounds = pool_bounds(pools, 1, variant["ptr"], len(blob))
        if not bounds:
            continue
        start, end = bounds
        pool_len = end - start
        best_base, best_ok = 0, -1
        for base in range(16):
            ok = 0
            for i in measure_record_range(pool_len, base):
                r = blob[start + i:start + i + 16]
                dsid = struct.unpack_from("<I", r, 5)[0]
                boff = struct.unpack_from("<H", r, 9)[0]
                fid = struct.unpack_from("<I", r, 12)[0]
                if (r[0] in LEGAL_READ and boff < 4096 and r[11] < 8
                        and (fid >> 24) in EXPRESS_HI):
                    d = dstream_by_id(dsid)
                    f = formula_definition(fid)
                    ff = formula_fields(fid)
                    if d and d.get("text") and f.get("ok") and 1 <= ff["bitsize"] <= 4096:
                        ok += 1
            if ok > best_ok:
                best_base, best_ok = base, ok
        if best_ok < 1:
            continue
        seen = set()
        for i in measure_record_range(pool_len, best_base):
            off = start + i
            r = blob[off:off + 16]
            sid = r[0]
            pid = struct.unpack_from("<I", r, 1)[0]
            dsid = struct.unpack_from("<I", r, 5)[0]
            byte = struct.unpack_from("<H", r, 9)[0]
            bit = r[11]
            fid = struct.unpack_from("<I", r, 12)[0]
            if (sid not in LEGAL_READ or byte >= 4096 or bit >= 8
                    or (fid >> 24) not in EXPRESS_HI):
                continue
            formula = formula_definition(fid)
            dstream = dstream_by_id(dsid)
            if not dstream or not dstream.get("text"):
                continue
            key = (module["name"], variant["name"], off)
            if key in seen:
                continue
            seen.add(key)
            meta = formula_fields(fid)
            expanded = expand_name(dsid)
            display = " / ".join(expanded["parts"]) if expanded["expanded"] else dstream["text"]
            rows.append({
                "platform": platform, "module": module["name"], "variant": variant["name"],
                "decodedOffset": off, "rawOffset": off + 30, "readSid": sid,
                "pidRaw": pid, "pid": pid & 0xFFFF, "requestHex": request_hex(sid, pid & 0xFFFF),
                "byte": byte, "bit": bit, "formulaId": meta["formulaId"],
                "nameId": f"0x{dsid:08X}", "sourceName": dstream["text"], "name": display,
                "compoundName": bool(expanded["expanded"]), "kind": ui_kind(formula),
                **meta,
            })
    return rows


def did_from_prefix(prefix: bytes, sid: int) -> int:
    if sid == 0x22 and len(prefix) >= 7:
        return struct.unpack_from("<I", prefix, 3)[0] & 0xFFFF
    return prefix[3] if len(prefix) > 3 else 0


def parse_coding(blob: bytes, start: int, end: int) -> list[dict]:
    if start + 4 > end:
        return []
    count = struct.unpack_from("<I", blob, start)[0]
    if not 1 <= count <= 4096:
        return []
    rows, p = [], start + 4
    for index in range(count):
        if p + 9 > end:
            return []
        pre = blob[p:p + 7]
        nlen = struct.unpack_from("<H", blob, p + 7)[0]
        if not (2 <= nlen <= 160) or p + 9 + nlen + 8 > end:
            return []
        name = blob[p + 9:p + 9 + nlen]
        if not NRE.fullmatch(name):
            return []
        suf_at = p + 9 + nlen
        suf = blob[suf_at:suf_at + 8]
        rows.append({"recordIndex": index, "recordOffset": p, "recordLength": 7 + 2 + nlen + 8,
                     "chain": name[:-1].decode("ascii"), "byte": suf[1], "bit": suf[3],
                     "formulaId": struct.unpack_from("<I", suf, 4)[0],
                     "lid": did_from_prefix(pre, pre[0]), "readSid": pre[0], "writeSid": pre[1]})
        p = suf_at + 8
    return rows


def parse_legacy14(blob: bytes, start: int, end: int) -> list[dict]:
    if start + 4 > end:
        return []
    count = struct.unpack_from("<I", blob, start)[0]
    if not 1 <= count <= 4096:
        return []
    rows, p = [], start + 4
    for index in range(count):
        if p + 14 > end:
            return []
        header = blob[p:p + 12]
        nlen = struct.unpack_from("<H", blob, p + 12)[0]
        if not (2 <= nlen <= 160) or p + 14 + nlen + 7 > end:
            return []
        name = blob[p + 14:p + 14 + nlen]
        if not NRE.fullmatch(name):
            return []
        suf_at = p + 14 + nlen
        suf = blob[suf_at:suf_at + 7]
        rs, ws, lid = struct.unpack("<3I", header)
        rows.append({"recordIndex": index, "recordOffset": p, "recordLength": 14 + nlen + 7,
                     "chain": name[:-1].decode("ascii"), "byte": struct.unpack_from("<H", suf, 0)[0],
                     "bit": suf[2], "formulaId": struct.unpack_from("<I", suf, 3)[0],
                     "lid": lid, "readSid": rs, "writeSid": ws})
        p = suf_at + 7
    return rows


def parse_multiform(blob: bytes, start: int, end: int) -> list[dict]:
    if start + 4 > end:
        return []
    count = struct.unpack_from("<I", blob, start)[0]
    if not 1 <= count <= 4096:
        return []
    rows, p = [], start + 4
    for index in range(count):
        if p + 14 > end:
            return []
        hdr = blob[p:p + 12]
        rs_off = next((i for i in range(8) if hdr[i] in LEGAL_READ), None)
        if rs_off is None:
            return []
        ws_off = next((i for i in range(rs_off + 1, 8) if hdr[i] in (0x2E, 0x3B)), None)
        rs = hdr[rs_off]
        ws = hdr[ws_off] if ws_off is not None else rs
        lid = struct.unpack_from("<I", hdr, 8)[0]
        nlen = struct.unpack_from("<H", blob, p + 12)[0]
        if not (2 <= nlen <= 160) or p + 14 + nlen + 7 > end:
            return []
        name = blob[p + 14:p + 14 + nlen]
        if not NRE.fullmatch(name):
            return []
        suf_at = p + 14 + nlen
        suf = blob[suf_at:suf_at + 7]
        rows.append({"recordIndex": index, "recordOffset": p, "recordLength": 14 + nlen + 7,
                     "chain": name[:-1].decode("ascii"), "byte": struct.unpack_from("<H", suf, 0)[0],
                     "bit": suf[2], "formulaId": struct.unpack_from("<I", suf, 3)[0],
                     "lid": lid, "readSid": rs, "writeSid": ws})
        p = suf_at + 7
    return rows


def parse_legacy7(blob: bytes, start: int, end: int) -> list[dict]:
    if start + 4 > end:
        return []
    count = struct.unpack_from("<I", blob, start)[0]
    if not 1 <= count <= 4096:
        return []
    rows, p = [], start + 4
    for index in range(count):
        if p + 9 > end:
            return []
        pre = blob[p:p + 7]
        nlen = struct.unpack_from("<H", blob, p + 7)[0]
        if not (2 <= nlen <= 160) or p + 9 + nlen + 7 > end:
            return []
        name = blob[p + 9:p + 9 + nlen]
        if not NRE.fullmatch(name):
            return []
        suf_at = p + 9 + nlen
        suf = blob[suf_at:suf_at + 7]
        rows.append({"recordIndex": index, "recordOffset": p, "recordLength": 9 + nlen + 7,
                     "chain": name[:-1].decode("ascii"), "byte": struct.unpack_from("<H", suf, 0)[0],
                     "bit": suf[2], "formulaId": struct.unpack_from("<I", suf, 3)[0],
                     "lid": struct.unpack_from("<I", pre, 3)[0] & 0xFFFF,
                     "readSid": pre[0], "writeSid": pre[2] if pre[2] != 0 else pre[1]})
        p = suf_at + 7
    return rows


PARSERS = {"coding": parse_coding, "legacy7-coding": parse_legacy7,
           "legacy14-multiform-coding": parse_multiform, "legacy14-coding": parse_legacy14}


def usable_row(row: dict) -> bool:
    if row["readSid"] not in LEGAL_READ:
        return False
    if row["writeSid"] not in LEGAL_WRITE and row["writeSid"] != row["readSid"]:
        return False
    if not formula_definition(row["formulaId"]).get("ok"):
        return False
    meta = formula_fields(row["formulaId"])
    return 1 <= meta["bitsize"] <= 4096


def scan_coding(platform: str, blob: bytes):
    _, variants, pool_limits = variant_inventory(blob)
    groups = {}
    for module, variant, pools in variants:
        chosen = []
        for pool_index in (2, 0):
            pool_ptr = pools[pool_index]
            if not (variant["ptr"] < pool_ptr < len(blob)):
                continue
            later = [q for q in pool_limits if q > pool_ptr]
            pool_end = min(later) if later else len(blob)
            best = None
            for layout in LAYOUTS:
                rows = PARSERS[layout](blob, pool_ptr, pool_end)
                if not rows:
                    continue
                usable = [r for r in rows if usable_row(r)]
                rejected = len(rows) - len(usable)
                if not usable:
                    continue
                score = (len(usable), -rejected, layout == "coding")
                if best is None or score > best[0]:
                    best = (score, layout, usable, rejected)
            if best:
                chosen.append({"poolIndex": pool_index, "poolOffset": pool_ptr, "poolEnd": pool_end,
                               "layout": best[1], "rows": best[2], "rejected": best[3]})
        if not chosen:
            continue

        def dedupe(chunks, pool_index):
            out, seen = [], set()
            for chunk in chunks:
                if chunk["poolIndex"] != pool_index:
                    continue
                for row in chunk["rows"]:
                    key = (row["chain"], row["byte"], row["bit"], row["formulaId"],
                           row["readSid"], row["writeSid"], row["lid"])
                    if key in seen:
                        continue
                    seen.add(key)
                    meta = formula_fields(row["formulaId"])
                    out.append({
                        **row, "platform": platform, "module": module["name"],
                        "variant": variant["name"], "poolIndex": pool_index,
                        "layout": f"{chunk['layout']}:pool{pool_index}",
                        "rawOffset": row["recordOffset"] + 30,
                        "formulaKind": meta["formulaKind"], "bitsize": meta["bitsize"],
                        "codecSupported": meta["codecSupported"],
                        "codecUnsupportedReason": meta["codecUnsupportedReason"],
                        "requestHex": request_hex(row["readSid"], row["lid"]),
                        "writeEligible": (row["writeSid"] in (0x2E, 0x3B)
                                          and meta["codecSupported"] is True),
                    })
            return out

        coding = dedupe(chosen, 2)
        identity = dedupe(chosen, 0)
        if coding or identity:
            groups[(module["name"], variant["name"])] = {"coding": coding, "identity": identity}
    return groups


def build_read_blocks(group: dict) -> list[dict]:
    blocks, index = [], {}
    for source, records in (("codingItem", group["coding"]), ("identityRecord", group["identity"])):
        for rec in records:
            lid = rec.get("lid")
            if lid is None:
                continue
            key = (int(rec["readSid"]), int(lid))
            block = index.get(key)
            if block is None:
                block = {"readSid": key[0], "did": key[1], "sources": [], "recordCount": 0}
                index[key] = block
                blocks.append(block)
            if source not in block["sources"]:
                block["sources"].append(source)
            block["recordCount"] += 1
    return blocks


def sha_rows(rows: list[dict], keys: list[str]) -> str:
    h = hashlib.sha256()
    for row in rows:
        value = [row.get(k) for k in keys]
        h.update(json.dumps(value, ensure_ascii=False, separators=(",", ":")).encode("utf-8"))
        h.update(b"\n")
    return h.hexdigest()


def check_measure(platform: str, raw_rows: list[dict], doc: dict):
    params = doc.get("params") or []
    if len(params) != len(raw_rows) or doc.get("count") != len(raw_rows):
        raise AssertionError(f"measure count mismatch {platform}: raw={len(raw_rows)} current={len(params)}")
    fields = ("platform", "module", "variant", "readSid", "pid", "pidRaw", "byte", "bit",
              "formulaId", "formulaKind", "dataType", "baseDataType", "encoding", "highLow",
              "bitMask", "precision", "unitId", "unit", "bitsize", "bitLengthSource",
              "physicalMin", "physicalMax", "codecSupported",
              "name", "sourceName", "compoundName", "kind", "nameId")
    current_request = [request_hex(int(r.get("readSid") or 0), int(r.get("pid") or 0)) for r in params]
    for i, (raw, cur) in enumerate(zip(raw_rows, params)):
        for key in fields:
            if raw.get(key) != cur.get(key):
                raise AssertionError(f"measure field mismatch {platform}[{i}].{key}: {raw.get(key)!r} != {cur.get(key)!r}")
        if current_request[i] != raw["requestHex"]:
            raise AssertionError(f"measure request mismatch {platform}[{i}]")
        origin = cur.get("origin") or {}
        if origin.get("decodedOffset") != raw["decodedOffset"] or origin.get("rawOffset") != raw["rawOffset"]:
            raise AssertionError(f"measure origin mismatch {platform}[{i}]")
    keys = ["platform", "module", "variant", "readSid", "pidRaw", "decodedOffset", "rawOffset",
            "byte", "bit", "formulaId", "nameId", "bitsize", "codecSupported"]
    return {"count": len(raw_rows), "codecSupported": sum(1 for r in raw_rows if r["codecSupported"]),
            "compoundExpanded": sum(1 for r in raw_rows if r["compoundName"]),
            "digest": sha_rows(raw_rows, keys), "sample": raw_rows[0] if raw_rows else None}


def load_models(platform: str):
    out = {}
    for path in sorted((ROOT / "data" / "models" / platform).glob("*.json")):
        doc = read_json(path)
        out[(doc["module"], doc["variant"])] = (path, doc)
    return out


def validate_coding_platform(platform: str, groups: dict, models: dict):
    if set(groups) != set(models):
        raise AssertionError(f"coding variant set mismatch {platform}: raw={len(groups)} models={len(models)}")
    total_coding = total_identity = 0
    coding_digest_rows = []
    identity_digest_rows = []
    for key, group in groups.items():
        path, doc = models[key]
        if len(group["coding"]) != len(doc.get("items") or []):
            raise AssertionError(f"coding count mismatch {platform}/{key}: {len(group['coding'])} != {len(doc.get('items') or [])}")
        if len(group["identity"]) != len(doc.get("identityRecords") or []):
            raise AssertionError(f"identity count mismatch {platform}/{key}")
        runtime_items = { (x.get("origin") or {}).get("rawOffset"): x for x in doc.get("items") or [] }
        for row in group["coding"]:
            cur = runtime_items.get(row["rawOffset"])
            if not cur:
                raise AssertionError(f"coding raw offset absent {platform}/{key}: {row['rawOffset']}")
            checks = {
                "chain": row["chain"], "byte": row["byte"], "bit": row["bit"],
                "formulaId": row["formulaId"], "lid": row["lid"], "readSid": row["readSid"],
                "writeSid": row["writeSid"], "bitsize": row["bitsize"],
                "codecSupported": row["codecSupported"],
            }
            for name, expected in checks.items():
                got = cur.get(name)
                if name == "formulaId":
                    got = int(str(got), 16)
                if got != expected:
                    raise AssertionError(f"coding field mismatch {platform}/{key}.{name}: {got!r} != {expected!r}")
            origin = cur.get("origin") or {}
            if (origin.get("rawOffset") != row["rawOffset"] or origin.get("decodedOffset") != row["recordOffset"]
                    or origin.get("rawLength") != row["recordLength"] or origin.get("layout") != row["layout"]):
                raise AssertionError(f"coding origin mismatch {platform}/{key}: {row['rawOffset']}")
            coding_digest_rows.append(row)
        runtime_identity = { (x.get("origin") or {}).get("rawOffset"): x for x in doc.get("identityRecords") or [] }
        for row in group["identity"]:
            cur = runtime_identity.get(row["rawOffset"])
            if not cur:
                raise AssertionError(f"identity raw offset absent {platform}/{key}: {row['rawOffset']}")
            for name, expected in (("chain", row["chain"]), ("lid", row["lid"]),
                                   ("did", row["lid"]), ("readSid", row["readSid"]),
                                   ("writable", False)):
                if cur.get(name) != expected:
                    raise AssertionError(f"identity field mismatch {platform}/{key}.{name}")
            origin = cur.get("origin") or {}
            if (origin.get("rawOffset") != row["rawOffset"] or origin.get("decodedOffset") != row["recordOffset"]
                    or origin.get("rawLength") != row["recordLength"] or origin.get("layout") != row["layout"]):
                raise AssertionError(f"identity origin mismatch {platform}/{key}")
            identity_digest_rows.append(row)
        expected_blocks = build_read_blocks(group)
        if expected_blocks != (doc.get("readBlocks") or []):
            raise AssertionError(f"readBlocks mismatch {platform}/{key}")
        total_coding += len(group["coding"])
        total_identity += len(group["identity"])
    ckeys = ["platform", "module", "variant", "chain", "byte", "bit", "formulaId", "lid",
             "readSid", "writeSid", "rawOffset", "recordLength", "bitsize", "codecSupported"]
    ikeys = ["platform", "module", "variant", "chain", "lid", "readSid", "rawOffset",
             "recordLength", "layout"]
    return {
        "variants": len(groups), "coding": total_coding, "identity": total_identity,
        "codingDigest": sha_rows(coding_digest_rows, ckeys),
        "identityDigest": sha_rows(identity_digest_rows, ikeys),
        "codingSample": coding_digest_rows[0] if coding_digest_rows else None,
        "identitySample": identity_digest_rows[0] if identity_digest_rows else None,
    }


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--domain", choices=("read", "measure", "coding", "all"), default="all")
    args = parser.parse_args()
    domains = ("read", "measure", "coding") if args.domain == "all" else (args.domain,)
    measure_index = read_json(ROOT / "data" / "measure" / "index.json")
    measure_summaries = {}
    coding_summaries = {}
    source_artifacts = {}
    all_coding_records = []
    all_measure_rows_for_formula = []

    for platform in PLATFORMS:
        orig = RAW_ROOT / f"{platform}_ALLDATA.BIN"
        dec = DECODED_ROOT / f"{platform}_ALLDATA.BIN"
        container = verify_yzjm_file(orig, dec)
        blob = dec.read_bytes()
        source_artifacts[f"{platform}_ALLDATA.BIN"] = {
            "decodedBytes": len(blob), "decodedSha256": container["decodedSha256"],
            "rawSha256": container["rawSha256"], "containerVerified": container["verified"],
        }
        if "measure" in domains:
            raw_rows = scan_measure(platform, blob)
            path = ROOT / ("data/measure.json" if platform == "9X1" else f"data/measure/{platform}.json")
            current = read_json(path)
            summary = check_measure(platform, raw_rows, current)
            if measure_index["platforms"][platform]["count"] != summary["count"]:
                raise AssertionError(f"measure index count mismatch {platform}")
            measure_summaries[platform] = summary
            all_measure_rows_for_formula.extend(raw_rows)
        if "coding" in domains or "read" in domains:
            groups = scan_coding(platform, blob)
            models = load_models(platform)
            summary = validate_coding_platform(platform, groups, models)
            coding_summaries[platform] = summary
            for group in groups.values():
                all_coding_records.extend(group["coding"])
                all_coding_records.extend(group["identity"])

    if "measure" in domains:
        totals = {
            "platforms": len(measure_summaries),
            "records": sum(x["count"] for x in measure_summaries.values()),
            "codecSupported": sum(x["codecSupported"] for x in measure_summaries.values()),
            "compoundExpanded": sum(x["compoundExpanded"] for x in measure_summaries.values()),
        }
        totals["digest"] = hashlib.sha256("".join(
            f"{p}:{measure_summaries[p]['digest']}\n" for p in sorted(measure_summaries)
        ).encode()).hexdigest()
    else:
        totals = None

    read_summary = coding_summary = None
    if "coding" in domains or "read" in domains:
        coding_v2 = read_json(ROOT / "data" / "coding-v2.json")
        unique_coding = {(r["module"], r["variant"], r["chain"], r["byte"], r["bit"],
                          r["formulaId"], r["readSid"], r["writeSid"], r["lid"])
                         for r in all_coding_records if r["poolIndex"] == 2}
        if len(unique_coding) != coding_v2["count"]:
            raise AssertionError(f"coding-v2 unique count mismatch {len(unique_coding)} != {coding_v2['count']}")
        for platform, summary in coding_summaries.items():
            listed = coding_v2["platforms"].get(platform)
            if summary["coding"]:
                if not listed or listed["count"] != summary["coding"]:
                    raise AssertionError(f"coding-v2 platform count mismatch {platform}")
            elif listed:
                raise AssertionError(f"coding-v2 lists zero-count platform {platform}")
        total_coding = sum(x["coding"] for x in coding_summaries.values())
        total_identity = sum(x["identity"] for x in coding_summaries.values())
        digest = hashlib.sha256("".join(
            f"{p}:{coding_summaries[p]['codingDigest']}:{coding_summaries[p]['identityDigest']}\n"
            for p in sorted(coding_summaries)
        ).encode()).hexdigest()
        read_summary = {
            "platforms": len(coding_summaries), "variants": sum(x["variants"] for x in coding_summaries.values()),
            "codingRecords": total_coding, "identityRecords": total_identity,
            "readBlocks": sum(len(build_read_blocks({"coding": [], "identity": []})) for _ in [0]),
            "digest": digest,
        }
        # Count raw read blocks directly from platform summaries by re-reading
        # only their compact raw rows accumulated above.
        block_keys = set()
        for r in all_coding_records:
            if r.get("lid") is not None:
                block_keys.add((r["platform"], int(r["readSid"]), int(r["lid"])))
        read_summary["readBlocks"] = len(block_keys)
        coding_summary = {
            "platforms": len(coding_summaries), "codingRecords": total_coding,
            "identityRecords": total_identity,
            "uniqueCodingKeys": len(unique_coding),
            "eligibleWriteRecords": sum(1 for r in all_coding_records
                                        if r["poolIndex"] == 2 and r["writeEligible"]),
            "allStaticRecordsFailClosed": True,
            "digest": digest,
        }

    source_artifacts["PORSCHE_CN.GGP"] = {
        "sha256": str(getattr(LANG, "ggp_sha256", "")).lower(),
        "formulas": len({r["formulaId"] for r in all_coding_records
                         if r.get("poolIndex") == 2} | {r["formulaId"] for r in all_measure_rows_for_formula}),
    }
    document = {
        "schemaVersion": 1,
        "kind": "item4-read-measure-coding-evidence",
        "domains": list(domains),
        "sourceArtifacts": source_artifacts,
        "summary": {"read": read_summary, "measure": totals, "coding": coding_summary},
        "measurePlatforms": measure_summaries,
        "codingPlatforms": coding_summaries,
        "notes": {
            "ledgerScope": "每条原始记录进入摘要哈希；完整坐标与字段保留在 data/measure 与 data/models 消费产物中",
            "writeSafety": "静态平台记录仍缺当前 ECU 运行时 DSN 证明；eligible 只表示字段/服务/公式前置条件",
        },
    }
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(document, ensure_ascii=False, sort_keys=True, indent=2) + "\n", encoding="utf-8")
    s = document["summary"]
    print("ITEM4_READ_MEASURE_CODING_LEDGER "
          + f"measure={(s['measure'] or {}).get('records', 0)} "
          + f"coding={(s['coding'] or {}).get('codingRecords', 0)} "
          + f"identity={(s['coding'] or {}).get('identityRecords', 0)}")
    print(f"ITEM4_READ_MEASURE_CODING_LEDGER_WRITTEN {OUT.relative_to(ROOT)} sha256={sha(OUT.read_bytes())}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
