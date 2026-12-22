"""Shared, read-only helpers for package-byte provenance and formula records.

All callers receive coordinates into the original PORSCHE_CN.GGP bytes.  The
decoder intentionally uses the package's LAH/WCX record structure instead of
copying text or formula content into code.
"""
from __future__ import annotations

import hashlib
import re
import struct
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
from calc_formula_vm import compile_expression, special_formula  # noqa: E402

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


@lru_cache(maxsize=256)
def _native_file_origin(member: str, va: int, length: int = 8) -> dict:
    """Resolve a native VA to its raw file offset and instruction bytes."""
    path = REF_ROOT / "porche-v24.58" / "V24.58" / member
    raw = path.read_bytes()
    if len(raw) < 52 or raw[:4] != b"\x7fELF":
        raise ValueError(f"{member}: not ELF")
    phoff, = struct.unpack_from("<I", raw, 28)
    phentsize, phnum = struct.unpack_from("<HH", raw, 42)
    file_offset = None
    for index in range(phnum):
        off = phoff + index * phentsize
        p_type, p_offset, p_vaddr, _p_paddr, p_filesz, _p_memsz, _flags, _align = (
            struct.unpack_from("<IIIIIIII", raw, off)
        )
        if p_type == 1 and p_vaddr <= va < p_vaddr + p_filesz:
            file_offset = p_offset + (va - p_vaddr)
            break
    if file_offset is None or file_offset + length > len(raw):
        raise ValueError(f"{member}: VA 0x{va:X} outside load segments")
    return {
        "artifactSha256": hashlib.sha256(raw).hexdigest(),
        "member": member,
        "size": len(raw),
        "va": f"0x{va:X}",
        "fileOffset": file_offset,
        "bytesHex": raw[file_offset:file_offset + length].hex(),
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


def _resolve_maps(parsed: dict, fields: tuple[str, ...] = ("maps",),
                  literal_targets: dict[str, str] | None = None) -> list:
    literals = literal_targets or {}
    out = []
    for field in fields:
      for entry in parsed.get(field) or []:
        lo, hi, tid = entry
        tid_key = str(tid).upper()
        if tid_key in literals:
            out.append({
                "lower": lo,
                "upper": hi,
                "textId": None,
                "label": literals[tid_key],
                "labelOrigin": None,
                "literal": True,
            })
            continue
        try:
            tid_int = int(tid_key, 16)
        except ValueError:
            tid_int = None
        row = text_by_id(tid_int) if tid_int is not None else None
        out.append({
            "lower": lo,
            "upper": hi,
            "textId": str(tid),
            "label": row.get("text") if row else None,
            "labelOrigin": row.get("origin") if row else None,
            "literal": False,
        })
    return out


def _protect_texttable_literal_targets(text: str) -> tuple[str, dict[str, str]]:
    """Make non-hex TEXTTABLE labels parseable without interpreting them.

    The shared formula parser only accepts hexadecimal map destinations.  For a
    TEXTTABLE, the destination is a literal label (for example ``nein`` or a
    label containing spaces/``+``).  Replace only those destinations with
    unique numeric tokens for parsing, then map the tokens back to the exact
    original labels.  This is generic for TEXTTABLE and does not special-case
    any label value.
    """
    if not re.match(r"^\s*TEXTTABLE\s*:", text, re.I):
        return text, {}
    if "]->" not in text:
        return text, {}

    out: list[str] = []
    literals: dict[str, str] = {}
    pos = 0
    token_index = 0
    for match in re.finditer(r"\]->", text):
        if match.start() < pos:
            continue
        target_start = match.end()
        if re.match(r"0x[0-9A-Fa-f]+", text[target_start:]):
            continue
        target_end = target_start
        while target_end < len(text):
            ch = text[target_end]
            if ch == ";":
                break
            if ch == "," and re.match(
                r",\s*(?:[A-Za-z][A-Za-z0-9]*=|Ic:)", text[target_end:], re.I
            ):
                break
            target_end += 1
        label = text[target_start:target_end]
        if not label:
            return text, {}
        while True:
            token = f"0x{0xF0000000 + token_index:08X}"
            token_index += 1
            tid = token[2:].upper()
            if token.lower() not in text.lower() and tid not in literals:
                break
        literals[tid] = label
        out.append(text[pos:target_start])
        out.append(token)
        pos = target_end
    out.append(text[pos:])
    return "".join(out), literals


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
            has_maps = bool(parsed.get("maps") or parsed.get("ic"))
            return (has_maps, None if has_maps else "texttable-empty")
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
    if kind == "TEXTTABLE" and not (parsed.get("maps") or parsed.get("ic")):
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
        "identityRuleSupported": False,
    }
    fields = (row.get("structured") or {}).get("fields") or [] if row else []
    text = next((f.get("text") for f in fields if f.get("text") is not None), "")
    origin = gag_payload_origin("EXPRESS.GAG", row["index"]) if row else None

    # GetCalcFormSidPid checks these branches before LoadScript(EXPRESS.GAG).
    # Keeping the dispatch first is material: 0xFF010001/2 do have EXPRESS
    # rows, but their text is not consumed by this path.
    special = special_formula(int(formula_id))
    if special is not None:
        special_vm = special.get("vm") or {}
        native_va = special_vm.get("handlerVa") or special_vm.get("functionVa") or special_vm.get("branchVa")
        native_member = "libPORSCHE_SYSP.so"
        native_origin = (
            _native_file_origin(native_member, int(str(native_va), 16), 8)
            if native_va else None
        )
        out = {
            **base,
            **special,
            "codecSupported": False,
            "identityRuleSupported": True,
            "sourceText": text,
            "parsedText": text,
            "sourcePresent": row is not None,
            "origin": origin,
            "dispatchOrigin": native_origin,
            "unitId": None,
            "unit": None,
            "unitRaw": None,
            "unitOrigin": None,
            "maps": [],
            "ic": [],
            "effectiveBitLength": 0,
            "codecUnsupportedReason": "value-codec-does-not-consume-sysp-formula",
        }
        dependency = (special.get("vm") or {}).get("runtimeDependency")
        if dependency:
            out["runtimeDependency"] = dependency
        return out
    if not row:
        return base
    if not text.strip():
        return {
            **base,
            "ok": True,
            "reason": None,
            "kind": "CALC_EMPTY",
            "codecSupported": False,
            "identityRuleSupported": True,
            "sourceText": text,
            "parsedText": text,
            "origin": origin,
            "unitId": None,
            "unit": None,
            "unitRaw": None,
            "unitOrigin": None,
            "maps": [],
            "ic": [],
            "effectiveBitLength": 0,
            "codecUnsupportedReason": "value-codec-does-not-consume-sysp-formula",
            "vm": {
                "engine": "porsche-calc",
                "mode": "empty",
                "loadScriptVa": "0x2B66E",
                "emptyResultVa": "0x2B6BA",
            },
        }
    normalized_text = _normalize_bytefield_map_tokens(text)
    parsed_text, literal_targets = _protect_texttable_literal_targets(normalized_text)
    parsed = x431_formula.parse_formula_text(parsed_text)
    if not parsed.get("ok"):
        compiled = compile_expression(text)
        if compiled.get("ok"):
            return {
                **base,
                "ok": True,
                "reason": None,
                "kind": compiled["kind"],
                "codecSupported": False,
                "identityRuleSupported": True,
                "sourceText": text,
                "parsedText": normalized_text,
                "origin": origin,
                "unitId": None,
                "unit": None,
                "unitRaw": None,
                "unitOrigin": None,
                "maps": [],
                "ic": [],
                "effectiveBitLength": 0,
                "codecUnsupportedReason": "value-codec-does-not-evaluate-calc-expression",
                "vm": compiled["vm"],
                "sourceUsed": True,
                "resultCalcFromScriptVa": "0x20B88",
            }
        return {
            **base,
            **jsonable(parsed),
            "ok": False,
            "reason": compiled.get("reason") or parsed.get("reason") or "malformed_formula",
            "kind": parsed.get("kind"),
            "codecSupported": False,
            "identityRuleSupported": False,
            "codecUnsupportedReason": compiled.get("reason") or parsed.get("reason"),
            "sourceText": text,
            "parsedText": normalized_text,
            "origin": origin,
            "unitId": None,
            "unit": None,
            "unitRaw": None,
            "unitOrigin": None,
            "maps": [],
            "ic": [],
            "effectiveBitLength": 0,
            "vm": None,
        }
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
    maps = _resolve_maps(parsed, ("maps",), literal_targets)
    ic = _resolve_maps(parsed, ("ic",), literal_targets)
    out = {
        **base,
        **jsonable(parsed),
        "sourceText": text,
        "parsedText": normalized_text,
        "unitId": unit_id,
        "unit": unit.get("text") if unit else None,
        "unitRaw": parsed.get("unit"),
        "unitOrigin": unit.get("origin") if unit else None,
        "maps": maps,
        "ic": ic,
        "codecSupported": supported,
        "identityRuleSupported": supported,
        "codecUnsupportedReason": unsupported_reason,
        "effectiveBitLength": width,
        "origin": origin,
    }
    if supported:
        out["sourceUsed"] = True
        out["formulaEngine"] = "value-codec"
    elif kind in {"COMPUCODE", "SPECALC"}:
        out["formulaFamilyReason"] = f"{kind.lower()}-not-consumed-by-dsn-formula-vm"
    return out


def formula_definition_json(formula_id: int) -> dict:
    return formula_definition(int(formula_id))
