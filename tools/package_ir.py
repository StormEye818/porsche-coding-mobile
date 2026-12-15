"""Shared, read-only helpers for package-byte provenance and formula records.

All callers receive coordinates into the original PORSCHE_CN.GGP bytes.  The
decoder intentionally uses the package's LAH/WCX record structure instead of
copying text or formula content into code.
"""
from __future__ import annotations

import hashlib
import re
import sys
from decimal import Decimal
from functools import lru_cache
from pathlib import Path

TOOLS_DIR = Path(__file__).resolve().parent
if str(TOOLS_DIR) not in sys.path:
    sys.path.insert(0, str(TOOLS_DIR))

from reference_paths import resolve_reference_root

REF_ROOT = resolve_reference_root(required=True)
if str(REF_ROOT) not in sys.path:
    sys.path.insert(0, str(REF_ROOT))

import gag_codec  # noqa: E402
import x431_formula  # noqa: E402
from gag_lib import GgpLanguage  # noqa: E402

GGP_PATH = REF_ROOT / "porche-v24.58" / "V24.58" / "PORSCHE_CN.GGP"
LANG = GgpLanguage(GGP_PATH)


def sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def jsonable(value):
    if isinstance(value, Decimal):
        return int(value) if value == value.to_integral_value() else float(value)
    if isinstance(value, dict):
        return {str(k): jsonable(v) for k, v in value.items()}
    if isinstance(value, (list, tuple)):
        return [jsonable(v) for v in value]
    return value


def gag_payload_origin(member: str, index: int) -> dict:
    gf = LANG.files[member]
    st = gf.st
    keylen = st["keylen"]
    rec_size = keylen + 4
    row = st["index_off"] + 5 + index * rec_size
    if row < 0 or row + rec_size > len(st["gag"]):
        raise ValueError(f"{member}[{index}]: index row out of range")
    offb = bytearray(st["gag"][row + keylen:row + rec_size])
    gag_codec.gag_decrypt_modetable(offb, 0xB, st["ctx"])
    text_off = int.from_bytes(offb, "big")
    szb = bytearray(st["gag"][text_off:text_off + 2])
    gag_codec.gag_decrypt_modetable(szb, 0xC, st["ctx"])
    length = int.from_bytes(szb, "big") - 2
    if length < 0:
        raise ValueError(f"{member}[{index}]: negative payload length")
    payload_off = text_off + 2
    return {
        "artifactSha256": LANG.ggp_sha256.lower(),
        "member": f"PORSCHE_CN.GGP!{member}",
        "memberOffset": gf.offset,
        "memberLength": gf.size,
        "recordIndex": index,
        "recordOffset": gf.offset + row,
        "recordLength": rec_size,
        "payloadOffset": gf.offset + payload_off,
        "payloadLength": length,
        "rawOffset": gf.offset + payload_off,
        "rawLength": length,
        "decodedOffset": payload_off,
    }


@lru_cache(maxsize=200000)
def text_by_id(text_id: int) -> dict | None:
    row = LANG.lookup_id("TEXT_CN.GAG", int(text_id))
    if not row:
        return None
    fields = (row.get("structured") or {}).get("fields") or []
    text = next((f.get("text") for f in fields if f.get("text") is not None), None)
    return {
        "text": text,
        "id": int(text_id),
        "origin": gag_payload_origin("TEXT_CN.GAG", row["index"]),
    }


@lru_cache(maxsize=500000)
def dstream_by_id(stream_id: int) -> dict | None:
    row = LANG.lookup_id("DSTREAM_CN.GAG", int(stream_id))
    if not row:
        return None
    fields = (row.get("structured") or {}).get("fields") or []
    text = next((f.get("text") for f in fields if f.get("text") is not None), None)
    return {
        "text": text,
        "id": int(stream_id),
        "origin": gag_payload_origin("DSTREAM_CN.GAG", row["index"]),
    }


@lru_cache(maxsize=20000)
def unit_by_id(unit_id: int) -> dict | None:
    row = LANG.lookup_id("DSTREAMU_CN.GAG", int(unit_id))
    if not row:
        return None
    fields = (row.get("structured") or {}).get("fields") or []
    text = next((f.get("text") for f in fields if f.get("text") is not None), None)
    return {
        "text": text,
        "id": int(unit_id),
        "origin": gag_payload_origin("DSTREAMU_CN.GAG", row["index"]),
    }


def _resolve_unit(raw: str | None) -> tuple[int | None, dict | None]:
    if not raw:
        return None, None
    try:
        unit_id = int(str(raw), 0)
    except ValueError:
        return None, None
    return unit_id, unit_by_id(unit_id)


def _resolve_maps(parsed: dict) -> list:
    out = []
    for entry in parsed.get("maps") or []:
        lo, hi, tid = entry
        try:
            tid_int = int(str(tid), 16)
        except ValueError:
            tid_int = None
        row = text_by_id(tid_int) if tid_int is not None else None
        out.append({
            "lower": lo,
            "upper": hi,
            "textId": str(tid),
            "label": row.get("text") if row else None,
            "labelOrigin": row.get("origin") if row else None,
        })
    return out


def _normalize_bytefield_map_tokens(text: str) -> str:
    """Bare map literals in bytefield formulas are hexadecimal.

    For example the package formula
      TEXTTABLE:DataType=A_BYTEFIELD,[030100]->0xF000416F
    denotes the three wire bytes 03 01 00.  The generic parser treats a
    digit-only token as decimal, which would turn that key into 0x7594.
    Only bracket expressions of bytefield formulas are normalised; numeric
    formula literals keep their original decimal-vs-hex grammar.
    """
    if not re.search(r"(?:BaseDataType|DataType)=A_BYTEFIELD", text):
        return text

    def repl(match: re.Match) -> str:
        inner = match.group(1)
        vals = []
        for raw in inner.split(","):
            token = raw.strip()
            if re.fullmatch(r"\d+", token):
                token = "0x" + token
            vals.append(token)
        return "[" + ",".join(vals) + "]"

    return re.sub(r"\[([^\]]+)\]", repl, text)


def _codec_supported(parsed: dict, *, width: int, high_low) -> tuple[bool, str | None]:
    """Package-side support decision mirrored by src/value-codec.js.

    The runtime performs the final check too.  Keeping this decision in the IR
    prevents a generated row from claiming formula coverage that the browser
    cannot decode or invert.
    """
    if not parsed.get("ok"):
        return False, parsed.get("reason") or "malformed_formula"
    kind = parsed.get("kind")
    if kind not in {"IDENTICAL", "LINEAR", "TEXTTABLE", "SCALE-LINEAR", "TAB-INTP"}:
        return False, f"formula-kind-{kind}"
    if width < 1:
        return False, "missing-bit-width"
    if width > 4096:
        return False, "bit-width-too-large"
    storage = parsed.get("baseDataType") or parsed.get("dataType")
    result = parsed.get("dataType") or storage
    if storage not in {
        "A_UINT8", "A_UINT16", "A_UINT32", "A_UINT64",
        "A_INT8", "A_INT16", "A_INT32", "A_INT64",
        "A_FLOAT32", "A_FLOAT64", "A_BYTEFIELD",
        "A_ASCIISTRING", "A_UNICODE2STRING", "A_UTF8STRING",
    }:
        return False, f"unsupported-base-type-{storage}"
    mask = parsed.get("bitMask") or 0
    if mask:
        if mask < 0 or mask > ((1 << width) - 1):
            return False, "bit-mask-outside-width"
    text_storage = storage in {"A_BYTEFIELD", "A_ASCIISTRING", "A_UNICODE2STRING", "A_UTF8STRING"}
    text_result = result in {"A_BYTEFIELD", "A_ASCIISTRING", "A_UNICODE2STRING", "A_UTF8STRING"}
    if text_storage:
        if storage == "A_BYTEFIELD" and kind == "TEXTTABLE":
            return (bool(parsed.get("maps")), None if parsed.get("maps") else "texttable-empty")
        if kind != "IDENTICAL":
            return False, f"text-formula-{kind}"
        if storage == "A_BYTEFIELD":
            if result != "A_BYTEFIELD":
                return False, "bytefield-string-conversion-not-proven"
        elif result != "A_UNICODE2STRING":
            return False, f"unsupported-text-result-{result}"
        if high_low is not None and high_low not in (0, 1):
            return False, "invalid-high-low"
        return True, None
    if text_result:
        return False, f"numeric-to-text-{result}"
    if high_low not in (0, 1):
        return False, "missing-or-invalid-high-low"
    if kind == "LINEAR":
        coeff = [parsed.get("xa") or 0, parsed.get("xb"), parsed.get("xc")]
        if any(v is None for v in coeff) or coeff[1] == 0 or coeff[2] == 0:
            return False, "linear-coeff"
    if kind in {"SCALE-LINEAR", "TAB-INTP"}:
        segments = parsed.get("segments") or []
        if not segments:
            return False, "piecewise-segments-empty"
        for seg in segments:
            if any(seg.get(k) is None for k in ("lower", "upper", "xa", "xb", "xc")):
                return False, "piecewise-segment-incomplete"
            if seg.get("xb") == 0 or seg.get("xc") == 0:
                return False, "piecewise-coeff"
    if kind == "TEXTTABLE" and not parsed.get("maps"):
        return False, "texttable-empty"
    return True, None


@lru_cache(maxsize=100000)
def formula_definition(formula_id: int) -> dict:
    row = LANG.lookup_id("EXPRESS.GAG", int(formula_id))
    base = {
        "id": int(formula_id),
        "idHex": f"0x{int(formula_id):08X}",
        "ok": False,
        "reason": "missing_formula",
        "kind": None,
        "codecSupported": False,
    }
    if not row:
        return base
    fields = (row.get("structured") or {}).get("fields") or []
    text = next((f.get("text") for f in fields if f.get("text") is not None), "")
    parsed = x431_formula.parse_formula_text(_normalize_bytefield_map_tokens(text))
    origin = gag_payload_origin("EXPRESS.GAG", row["index"])
    unit_id, unit = _resolve_unit(parsed.get("unit"))
    kind = parsed.get("kind")
    width = parsed.get("bitLength")
    if not isinstance(width, int) or width < 1:
        max_len = parsed.get("maxLength")
        storage = parsed.get("baseDataType") or parsed.get("dataType")
        if isinstance(max_len, int) and max_len > 0:
            if storage == "A_UNICODE2STRING":
                width = max_len * 16
            elif storage in {"A_ASCIISTRING", "A_UTF8STRING", "A_BYTEFIELD"}:
                width = max_len * 8
    width = width if isinstance(width, int) else 0
    supported, unsupported_reason = _codec_supported(
        parsed, width=width, high_low=parsed.get("highLow")
    )
    maps = _resolve_maps(parsed)
    out = {
        **base,
        **jsonable(parsed),
        "sourceText": text,
        "parsedText": _normalize_bytefield_map_tokens(text),
        "unitId": unit_id,
        "unit": unit.get("text") if unit else None,
        "unitRaw": parsed.get("unit"),
        "unitOrigin": unit.get("origin") if unit else None,
        "maps": maps,
        "codecSupported": supported,
        "codecUnsupportedReason": unsupported_reason,
        "effectiveBitLength": width,
        "origin": origin,
    }
    return out


def formula_definition_json(formula_id: int) -> dict:
    return formula_definition(int(formula_id))
