#!/usr/bin/env python3
"""Build the byte-bound programming IR from the 431 package.

Inputs are the 11 ``*_FLASHCMDS.BIN`` files (LSCWHL + zlib XML members) and
``libPORSCHE_PROGRAMMING.so``.  The output is an offline planning IR only: it
does not enable ECU flashing and does not contain a transport implementation.
"""
from __future__ import annotations

import collections
import hashlib
import json
import re
import struct
import sys
import zlib
from pathlib import Path
from xml.etree import ElementTree as ET

from capstone import CS_ARCH_ARM, CS_MODE_LITTLE_ENDIAN, CS_MODE_THUMB, Cs

from reference_paths import REF_ROOT


REPO = Path(__file__).resolve().parent.parent
OUT = REPO / "data" / "programming-ir.json"
V2458 = REF_ROOT / "porche-v24.58" / "V24.58"
SO_PATH = V2458 / "libPORSCHE_PROGRAMMING.so"

EXPECTED_PLATFORMS = {
    "918S", "992", "9X1", "CAJUN", "CS1", "E2", "E3", "G1", "G2", "G3", "J1",
}
HEADER_SIZE = 16
ENTRY_SIZE = 88
NAME_SIZE = 80
MAGIC = b"LSCWHL"

FLASH_EXPORTS = {
    "PorscheProgrammingFunc": {"va": 0x1DBE8, "size": 0xB4},
    "PorschePreProgramming": {"symbol": "_Z21PorschePreProgrammingP5TOKENP13FLASHFILEINFO", "va": 0x1DDEC, "size": 0x224},
    "PorscheDoProgramming": {"symbol": "_Z20PorscheDoProgrammingP5TOKENP13FLASHFILEINFO", "va": 0x1E010, "size": 0xC},
    "PorschePostProgramming": {"symbol": "_Z22PorschePostProgrammingP5TOKENP13FLASHFILEINFO", "va": 0x1E01C, "size": 0xFC},
    "PorscheEraseAndFlashBlock": {"symbol": "_Z25PorscheEraseAndFlashBlockiiiP13FLASHFILEINFO", "va": 0x1E48C, "size": 0x380},
}


def sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def elf_segments(blob: bytes):
    phoff = struct.unpack_from("<I", blob, 28)[0]
    phentsize, phnum = struct.unpack_from("<HH", blob, 42)
    out = []
    for i in range(phnum):
        off = phoff + i * phentsize
        p_type, p_offset, p_vaddr, _paddr, p_filesz, p_memsz, _flags, _align = (
            struct.unpack_from("<IIIIIIII", blob, off)
        )
        if p_type == 1:
            out.append((p_vaddr, p_memsz, p_offset, p_filesz))
    return out


def va_to_file_offset(segments, va: int) -> int:
    for vaddr, _memsz, offset, filesz in segments:
        if vaddr <= va < vaddr + filesz:
            return offset + (va - vaddr)
    raise ValueError(f"VA 0x{va:X} outside PT_LOAD")


def read_va(blob: bytes, segments, va: int, length: int) -> bytes:
    off = va_to_file_offset(segments, va)
    data = blob[off:off + length]
    if len(data) != length:
        raise ValueError(f"VA 0x{va:X} read short")
    return data


def dyn_symbols(blob: bytes):
    shoff = struct.unpack_from("<I", blob, 32)[0]
    shentsize, shnum, shstrndx = struct.unpack_from("<HHH", blob, 46)
    sections = {}
    for i in range(shnum):
        off = shoff + i * shentsize
        fields = struct.unpack_from("<IIIIIIIIII", blob, off)
        name_off = fields[0]
        sections[i] = fields
    shstr_off = sections[shstrndx][4]

    def section_name(idx: int) -> str:
        start = shstr_off + sections[idx][0]
        end = blob.index(b"\0", start)
        return blob[start:end].decode("latin1")

    by_name = {section_name(i): sections[i] for i in range(shnum)}
    dynsym, dynstr = by_name[".dynsym"], by_name[".dynstr"]
    sym_off, sym_size = dynsym[4], dynsym[5]
    str_off = dynstr[4]
    out = {}
    for pos in range(sym_off, sym_off + sym_size, 16):
        st_name, st_value, st_size, _info, _other, st_shndx = struct.unpack_from("<IIIBBH", blob, pos)
        if st_shndx == 0:
            continue
        end = blob.index(b"\0", str_off + st_name)
        name = blob[str_off + st_name:end].decode("latin1")
        out[name] = {"value": st_value, "size": st_size}
    return out


def attr_dict(element) -> dict:
    return {str(k): str(v) for k, v in sorted(element.attrib.items())}


def element_counts(root) -> dict:
    counts = collections.Counter(el.tag for el in root.iter())
    return {k: counts[k] for k in sorted(counts)}


def strict_xml(raw: bytes):
    """Parse package XML, allowing TinyXML's unescaped ampersands only."""
    text = raw.decode("utf-8-sig", "replace")
    safe, replacements = re.subn(
        r"&(?!#\d+;|#x[0-9A-Fa-f]+;|[A-Za-z_][\w.-]*;)", "&amp;", text,
    )
    try:
        return ET.fromstring(safe), replacements, None
    except ET.ParseError as exc:
        return None, replacements, str(exc)


def parse_ecus(parent, tag: str) -> list[dict]:
    holder = parent.find(tag)
    if holder is None:
        return []
    return [attr_dict(el) for el in holder.findall("FlashRuleEcu")]


def parse_flash_rules(root):
    rules = []
    for index, rule in enumerate(root.findall("FlashRule")):
        actions = []
        for action in rule.findall("Action"):
            for child in list(action):
                if child.tag in ("SelectFlashware", "SelectFlashmedium"):
                    actions.append({"kind": child.tag, "attributes": attr_dict(child)})
        rules.append({
            "index": index,
            "attributes": attr_dict(rule),
            "currentStateECUs": parse_ecus(rule, "currentStateECUs"),
            "targetStateECUs": parse_ecus(rule, "targetStateECUs"),
            "actions": actions,
        })
    return rules


def parse_control_primitives(root):
    sections = []
    for section in list(root):
        counts = collections.Counter(el.tag for el in section.iter())
        sections.append({
            "tag": section.tag,
            "attributes": attr_dict(section),
            "directChildren": len(list(section)),
            "requestParameters": counts.get("RequestParameter", 0),
            "responseParameters": counts.get("ResponseParameter", 0),
        })
    return sections


def parse_diag_services(root):
    services = []
    for svc in root.findall("Service"):
        services.append({
            "name": svc.attrib.get("name"),
            "defaultpdu": svc.attrib.get("defaultpdu"),
            "pduMinLength": svc.attrib.get("pduMinLength"),
            "pduMaxLength": svc.attrib.get("pduMaxLength"),
            "requestParameters": len(svc.findall(".//Request/RequestParameter")),
            "responseParameters": len(svc.findall(".//ResponseParameter")),
        })
    return services


def parse_vehicle_information(root):
    links = []
    flash_jobs = []
    for link in root.iter("LogicalLink"):
        job = link.find("FlashJob")
        links.append({
            "shortName": link.attrib.get("shortName"),
            "protocol": link.attrib.get("protocol"),
            "ecuBaseVariant": link.attrib.get("ecuBaseVariant"),
            "hasFlashJob": job is not None,
        })
        if job is not None:
            flash_jobs.append({
                "logicalLink": link.attrib.get("shortName"),
                "attributes": attr_dict(job),
                "requestParameters": [
                    {
                        "name": p.attrib.get("name"),
                        "default": (p.text or "").strip() if len(p) == 0 else (
                            (p.find("DefaultKey").text or "").strip() if p.find("DefaultKey") is not None else ""
                        ),
                    }
                    for p in job.findall(".//Request/RequestParameter")
                ],
            })
    return {"logicalLinks": links, "flashJobs": flash_jobs}


def parse_lscwhl(path: Path):
    blob = path.read_bytes()
    if len(blob) < HEADER_SIZE or blob[:6] != MAGIC:
        raise ValueError(f"{path.name}: bad LSCWHL magic")
    header_version = int.from_bytes(blob[6:8], "big")
    reserved = int.from_bytes(blob[8:10], "little")
    data_start = struct.unpack_from("<I", blob, 10)[0]
    count = struct.unpack_from("<H", blob, 14)[0]
    table_end = HEADER_SIZE + count * ENTRY_SIZE
    if header_version != 1 or reserved != 0:
        raise ValueError(f"{path.name}: unsupported LSCWHL header")
    if data_start != table_end + 1:
        raise ValueError(f"{path.name}: data start {data_start} != table end+1 {table_end + 1}")
    members = []
    expected_offset = data_start
    for index in range(count):
        base = HEADER_SIZE + index * ENTRY_SIZE
        name_raw = blob[base:base + NAME_SIZE]
        name = name_raw.split(b"\0", 1)[0].decode("ascii", "strict")
        if not re.fullmatch(r"[0-9A-F]{32}\.BIN", name):
            raise ValueError(f"{path.name}[{index}]: invalid member name {name!r}")
        raw_offset, raw_length = struct.unpack_from("<II", blob, base + NAME_SIZE)
        if raw_offset != expected_offset:
            raise ValueError(f"{path.name}[{index}]: non-contiguous raw offset")
        raw = blob[raw_offset:raw_offset + raw_length]
        if len(raw) != raw_length:
            raise ValueError(f"{path.name}[{index}]: compressed slice out of range")
        dec = zlib.decompressobj()
        xml = dec.decompress(raw) + dec.flush()
        if not dec.eof or dec.unused_data:
            raise ValueError(f"{path.name}[{index}]: zlib stream did not terminate exactly")
        root, amp_replacements, parse_error = strict_xml(xml)
        member = {
            "index": index,
            "fileName": name,
            "origin": {
                "artifactSha256": sha256(blob),
                "member": path.name,
                "tableOffset": base,
                "tableLength": ENTRY_SIZE,
                "rawOffset": raw_offset,
                "rawLength": raw_length,
            },
            "compressedSha256": sha256(raw),
            "xmlSha256": sha256(xml),
            "xmlLength": len(xml),
            "xmlEncoding": "utf-8",
            "ampersandEscapes": amp_replacements,
            "root": root.tag if root is not None else None,
            "state": "parsed" if root is not None else "quarantined",
            "disposition": "parsed" if root is not None else "XML_PARSE_ERROR",
        }
        if parse_error:
            member["parseError"] = parse_error
        if root is not None:
            member["elementCounts"] = element_counts(root)
        else:
            match = re.search(rb"<([A-Za-z_][A-Za-z0-9_.-]*)", xml)
            member["root"] = match.group(1).decode("ascii") if match else None
        members.append((member, root))
        expected_offset = raw_offset + raw_length
    if expected_offset != len(blob):
        raise ValueError(f"{path.name}: final member end {expected_offset} != file size {len(blob)}")
    artifact = {
        "platform": path.name.removesuffix("_FLASHCMDS.BIN"),
        "file": path.name,
        "size": len(blob),
        "sha256": sha256(blob),
        "container": {
            "magic": "LSCWHL",
            "version": header_version,
            "reserved": reserved,
            "dataStart": data_start,
            "tableEnd": table_end,
            "memberCount": count,
            "entrySize": ENTRY_SIZE,
            "nameBytes": NAME_SIZE,
            "compression": "zlib",
        },
        "members": [m for m, _root in members],
    }
    return artifact, members


def instruction_at(blob: bytes, segments, va: int) -> dict:
    code = read_va(blob, segments, va, 4)
    md = Cs(CS_ARCH_ARM, CS_MODE_THUMB | CS_MODE_LITTLE_ENDIAN)
    ins = next(md.disasm(code, va))
    return {"va": f"0x{va:X}", "bytesHex": ins.bytes.hex(), "mnemonic": ins.mnemonic, "opStr": ins.op_str}


def template(blob: bytes, segments, ident: str, va: int, length: int, role: str, **extra) -> dict:
    raw = read_va(blob, segments, va, length)
    out = {
        "id": ident,
        "role": role,
        "sourceVa": f"0x{va:X}",
        "length": length,
        "bytesHex": raw.hex(),
        "sha256": sha256(raw),
        "crc32": f"{zlib.crc32(raw) & 0xffffffff:08x}",
    }
    out.update(extra)
    return out


def immediate_template(ident: str, bytes_hex: str, source_va: str, role: str, **extra) -> dict:
    raw = bytes.fromhex(bytes_hex)
    out = {
        "id": ident,
        "role": role,
        "sourceVa": source_va,
        "sourceKind": "decoded_immediate",
        "length": len(raw),
        "bytesHex": raw.hex(),
        "sha256": sha256(raw),
        "crc32": f"{zlib.crc32(raw) & 0xffffffff:08x}",
    }
    out.update(extra)
    return out


def build_so_ir():
    blob = SO_PATH.read_bytes()
    segments = elf_segments(blob)
    syms = dyn_symbols(blob)
    exports = []
    for public_name, spec in FLASH_EXPORTS.items():
        symbol = spec.get("symbol", public_name)
        sym = syms.get(symbol)
        if not sym:
            raise ValueError(f"missing export {symbol}")
        va, size = sym["value"] & ~1, sym["size"]
        if va != spec["va"] or size != spec["size"]:
            raise ValueError(f"{symbol}: VA/size drift 0x{va:X}/0x{size:X}")
        code = read_va(blob, segments, va, size)
        exports.append({
            "name": public_name,
            "symbol": symbol,
            "va": f"0x{va:X}",
            "size": size,
            "fileOffset": va_to_file_offset(segments, va),
            "sha256": sha256(code),
        })

    evidence_specs = [
        ("PorscheProgrammingFunc", 0x1DC32, "read TOKEN+0x63d"),
        ("PorscheProgrammingFunc", 0x1DC36, "compare TOKEN+0x63d with 0x10"),
        ("PorscheProgrammingFunc", 0x1DC3C, "dispatch UDS flash job"),
        ("PorschePreProgramming", 0x1DE3C, "send pre query 1"),
        ("PorschePreProgramming", 0x1DE60, "send pre query 2"),
        ("PorschePreProgramming", 0x1DE68, "validate flash attempt counters"),
        ("PorschePreProgramming", 0x1DE88, "send pre query 3"),
        ("PorschePreProgramming", 0x1DEC0, "send pre query 4 without response check"),
        ("PorschePreProgramming", 0x1DED6, "send pre query 5 without response check"),
        ("PorschePreProgramming", 0x1DEEC, "send pre query 6"),
        ("PorschePreProgramming", 0x1DF9A, "send final preprogramming frame"),
        ("PorscheDoProgramming", 0x1E014, "delegate to flashEntireData"),
        ("PorschePostProgramming", 0x1E050, "first postprogramming gate"),
        ("PorschePostProgramming", 0x1E072, "fixed one-second wait"),
        ("PorschePostProgramming", 0x1E0C8, "delegate to doPostFlashing"),
        ("PorscheEraseAndFlashBlock", 0x1E516, "send erase frame"),
        ("PorscheEraseAndFlashBlock", 0x1E5E2, "copy 14-byte flash header template"),
        ("PorscheEraseAndFlashBlock", 0x1E60C, "send 14-byte flash header"),
        ("PorscheEraseAndFlashBlock", 0x1E680, "run download loop"),
        ("PorscheEraseAndFlashBlock", 0x1E69E, "send post-download confirmation"),
        ("PorscheEraseAndFlashBlock", 0x1E76E, "send 26-byte security frame"),
        ("PorscheEraseAndFlashBlock", 0x1E77E, "read response byte for security result"),
        ("flashEntireData", 0x1E3C4, "compare DATABLOCK TYPE with ERASE"),
        ("flashEntireData", 0x1E3FE, "call block erase/flash function"),
        ("PorscheDoDownload", 0x1EBAE, "unsigned division for chunk count"),
        ("PorscheDoDownload", 0x1EC32, "patch sequence byte into download header"),
        ("PorscheDoDownload", 0x1EC6A, "build download frame and send"),
        ("GetXmlFileInfo", 0x2111A, "locate CHECKSUN section"),
        ("GetXmlFileInfo", 0x211C4, "locate SESSIONS section"),
        ("GetXmlFileInfo", 0x211D6, "locate DATABLOCKS section"),
        ("GetXmlFileInfo", 0x211E8, "locate FLASHDATAS section"),
        ("GetXmlFileInfo", 0x211FA, "locate ECU-MEM-CONNECTORS section"),
    ]
    evidence = []
    for fn_name, va, meaning in evidence_specs:
        ins = instruction_at(blob, segments, va)
        evidence.append({"function": fn_name, **ins, "meaning": meaning})

    templates = [
        template(blob, segments, "pre.query1", 0x61B5F, 4, "preprogramming", order=1, response="nonempty", callVa="0x1DE3C"),
        template(blob, segments, "pre.query2", 0x61B64, 4, "preprogramming", order=2, response="nonempty", callVa="0x1DE60"),
        template(blob, segments, "pre.query3", 0x61B69, 6, "preprogramming", order=3, response="nonempty_and_tail_zero_from_4", callVa="0x1DE88"),
        template(blob, segments, "pre.query4", 0x61B70, 7, "preprogramming", order=4, response="unchecked", callVa="0x1DEC0"),
        template(blob, segments, "pre.query5", 0x61B78, 5, "preprogramming", order=5, response="unchecked", callVa="0x1DED6"),
        template(blob, segments, "pre.query6", 0x61B7E, 4, "preprogramming", order=6, response="nonempty", callVa="0x1DEEC"),
        template(blob, segments, "pre.final", 0x667B8, 14, "preprogramming", order=7, response="nonempty", callVa="0x1DF9A",
                 patches=[{"offset": 5, "length": 3, "source": "preflightValue24BE", "range": [0, 0xFFFFFF]}]),
        template(blob, segments, "post.gate", 0x61C79, 6, "postprogramming", order=1, response="nonempty_or_abort", callVa="0x1E050"),
        template(blob, segments, "post.query", 0x61C80, 4, "postprogramming", order=2, response="unchecked", callVa="0x1E068"),
        {"id": "post.sleep", "role": "postprogramming", "order": 3, "durationUs": 1_000_000, "sourceVa": "0x1E06A", "response": "none"},
        template(blob, segments, "doPost.query1", 0x667D8, 4, "post.flash", order=1, response="unchecked", callVa="0x1ED52"),
        template(blob, segments, "doPost.query2", 0x667DD, 7, "post.flash", order=2, response="unchecked", callVa="0x1ED5E"),
        template(blob, segments, "doPost.query3", 0x667E5, 5, "post.flash", order=3, response="unchecked", callVa="0x1ED6A"),
        template(blob, segments, "doPost.query4", 0x667EB, 4, "post.flash", order=4, response="unchecked", callVa="0x1ED76"),
        immediate_template("erase.header", "01063101ff000100", "0x1E4EC", "erase",
                           compose=[
                               {"va": "0x1E4FC", "bytesHex": "01063101"},
                               {"va": "0x1E4F8", "bytesHex": "ff000100"},
                           ], response="nonempty_or_abort", callVa="0x1E516"),
        template(blob, segments, "flash.header", 0x667C8, 14, "flash.header",
                 patches=[
                     {"offset": 5, "length": 1, "source": "segment.sourceStartLowByte", "range": [0, 0xFF]},
                     {"offset": 7, "length": 3, "source": "segment.compressedSize24BE", "range": [0, 0xFFFFFF]},
                 ], response="nonempty_and_chunk_window", callVa="0x1E60C"),
        immediate_template("download.header", "01023601", "0x1EC1C", "flash.download",
                           patches=[
                               {"offset": 1, "length": 1, "source": "chunkLength+2", "range": [2, 255]},
                               {"offset": 3, "length": 1, "source": "sequence", "range": [1, 255]},
                           ], callVa="0x1EC74"),
        template(blob, segments, "download.ack", 0x61C6E, 3, "flash.download", response="nonempty_or_abort", callVa="0x1E69E"),
        immediate_template("security.header", "011831010202", "0x1E6E4", "flash.security",
                           compose=[
                               {"va": "0x1E6F8", "bytesHex": "01183101"},
                               {"va": "0x1E6EA", "bytesHex": "0202"},
                           ], append="security[0].FW-SIGNATURE.value as hex bytes, zero padded to 20",
                           sendLength=26, callVa="0x1E76E", response="byte3_zero"),
    ]

    # Critical immediate checks: fail generation if control flow moved.
    expected_instructions = {
        0x1DC32: "94f83d06", 0x1DC36: "1028", 0x1DC3C: "fef7bce8",
        0x1E014: "fdf7f4ee", 0x1E3FE: "fdf760ed", 0x1E516: "9847",
        0x1E60C: "9847", 0x1E69E: "9847", 0x1E76E: "9847",
        0x1E4EC: "c048", 0x1E4EE: "ff21", 0x1E4F0: "c0f20101",
        0x1E4F8: "cdf84c14", 0x1E4FC: "40f20161", 0x1E502: "c0f23111",
        0x1E5E2: "4ccd", 0x1E60A: "0e21",
        0x1E6E4: "40f20220", 0x1E6EA: "adf84c04", 0x1E6EE: "41f60100",
        0x1E6F4: "c0f23110", 0x1E6F8: "cdf84804",
        0x1EC1C: "40f20120", 0x1EC22: "c0f23610", 0x1EC2A: "0af10200",
        0x1EC32: "8df82b94", 0x1EC66: "011d", 0x1EC6A: "c0f30723",
    }
    for va, expected in expected_instructions.items():
        actual = read_va(blob, segments, va, len(expected) // 2).hex()
        if actual != expected:
            raise ValueError(f"instruction drift at 0x{va:X}: {actual} != {expected}")

    xml_contract = {
        "root": "root first child; root name is not checked by GetXmlFileInfo",
        "sections": [
            {"tag": "CHECKSUN", "attributes": ["FileSize", "CRC32"], "va": "0x61ECA"},
            {"tag": "SESSIONS", "va": "0x61EE2", "children": ["SESSION", "SECURITYS", "SECURITY"]},
            {"tag": "DATABLOCKS", "va": "0x61EEB", "children": ["DATABLOCK", "SEGMENTS", "SEGMENT", "SECURITYS", "OWN-IDENTS"]},
            {"tag": "FLASHDATAS", "va": "0x61EF6", "children": ["FLASHDATA", "DATAFILE", "LATEBOUND-DATAFILE", "DATA"]},
            {"tag": "ECU-MEM-CONNECTORS", "va": "0x61F01", "children": ["PARTNUMBER", "LAYER-REFS", "IDENT-DESCS"]},
        ],
        "segment": {
            "fields": ["SHORT-NAME", "LONG-NAME", "SOURCE-START-ADDRESS", "COMPRESSED-SIZE", "UNCOMPRESSED-SIZE"],
            "flashReads": {
                "sourceStart": "SEGMENT+0x0C via strtoul at 0x1E594",
                "compressedSize": "SEGMENT+0x10 via atoi at 0x1E5BC",
            },
        },
        "security": {
            "fields": ["FW-SIGNATURE", "SECURITY-METHOD", "FW-CHECKSUM"],
            "securityFrameSource": "SECURITY[0] FW-SIGNATURE.value copied at 0x1E714..0x1E756",
        },
    }

    state_machine = {
        "entry": "PorscheProgrammingFunc",
        "tokenDispatch": {"offset": "0x63d", "udsValue": "0x10", "nonUdsDisposition": "failed_no_flash"},
        "phases": [
            {"id": "preprogramming", "function": "PorschePreProgramming",
             "templates": ["pre.query1", "pre.query2", "pre.query3", "pre.query4", "pre.query5", "pre.query6", "pre.final"],
             "onFailure": "failed"},
            {"id": "flashBlocks", "function": "flashEntireData", "blockFunction": "PorscheEraseAndFlashBlock", "onComplete": "postprogramming"},
            {"id": "postprogramming", "function": "PorschePostProgramming",
             "templates": [
                 "post.gate", "post.query", "post.sleep",
                 "pre.query1", "pre.query2", "pre.query4", "pre.query5", "pre.query6",
                 "doPost.query1", "doPost.query2", "doPost.query3", "doPost.query4",
             ], "runsAfterFlashFailure": True},
        ],
        "blockDispatch": {
            "eraseOnlyType": "ERASE",
            "flashOnlyTypes": ["DRIVER", "ERASE_PROGRAMMING_ROUTINE", "ERASE_ROUTINE"],
            "observed431OtherTypes": "flash_only_result_unused_at_0x1E3EC_falls_through_to_flash",
            "ourDesignOtherTypes": "fail_closed_before_frames",
        },
        "eraseAndFlash": {
            "eraseTemplate": "erase.header",
            "flashHeaderTemplate": "flash.header",
            "downloadHeaderTemplate": "download.header",
            "downloadAckTemplate": "download.ack",
            "securityTemplate": "security.header",
            "chunkCapacitySource": "flash.header response bytes [1..2], big-endian, minus 2 at 0x1E676..0x1E67A",
            "downloadCountSource": "PorscheDoDownload@0x1EBAA: total<chunk ->1 else floor(total/chunk)+1",
        },
        "ourDesign": {
            "transportAttached": False,
            "realExecutionEnabled": False,
            "maxSourceStart": 255,
            "maxCompressedSize": 0xFFFFFF,
            "maxChunkLength": 253,
            "maxSecurityBytes": 20,
            "zeroRemainderDownload": "quarantined_for_execution_but_preserved_as_observed_boundary",
        },
    }

    return {
        "sha256": sha256(blob),
        "size": len(blob),
        "exports": exports,
        "instructionEvidence": evidence,
        "templates": templates,
        "xmlContract": xml_contract,
        "stateMachine": state_machine,
    }


def build(check: bool = False):
    if REF_ROOT is None:
        raise SystemExit("找不到 431 证据根目录；请设置 PORSCHE_REF_ROOT")
    paths = sorted(V2458.glob("*_FLASHCMDS.BIN"))
    platforms = {p.name.removesuffix("_FLASHCMDS.BIN") for p in paths}
    if platforms != EXPECTED_PLATFORMS:
        raise SystemExit(f"FLASHCMDS platform set drift: missing={EXPECTED_PLATFORMS - platforms} extra={platforms - EXPECTED_PLATFORMS}")
    if not SO_PATH.is_file():
        raise SystemExit(f"missing {SO_PATH}")

    artifacts = []
    flash_rules = []
    command_databases = []
    totals = collections.Counter()
    for path in paths:
        artifact, members = parse_lscwhl(path)
        artifacts.append(artifact)
        platform = artifact["platform"]
        db = {
            "platform": platform,
            "artifactSha256": artifact["sha256"],
            "controlPrimitives": [],
            "diagServices": [],
            "vehicleInformations": [],
            "otherRoots": [],
        }
        for member, root in members:
            totals["members"] += 1
            totals["xmlBytes"] += member["xmlLength"]
            if root is None:
                totals["quarantined"] += 1
                continue
            totals["parsed"] += 1
            if root.tag == "FlashRegeln":
                parsed_rules = parse_flash_rules(root)
                action_count = sum(len(r["actions"]) for r in parsed_rules)
                state = "no_rules" if not parsed_rules else ("rules_and_actions" if action_count else "rules_only")
                flash_rules.append({
                    "platform": platform,
                    "artifactSha256": artifact["sha256"],
                    "memberIndex": member["index"],
                    "fileName": member["fileName"],
                    "origin": member["origin"],
                    "xmlSha256": member["xmlSha256"],
                    "state": state,
                    "disposition": state.upper(),
                    "ruleCount": len(parsed_rules),
                    "actionCount": action_count,
                    "rules": parsed_rules,
                })
            elif root.tag == "ControlPrimitives":
                db["controlPrimitives"].append({
                    "memberIndex": member["index"],
                    "fileName": member["fileName"],
                    "origin": member["origin"],
                    "sections": parse_control_primitives(root),
                })
            elif root.tag == "DiagServices":
                db["diagServices"].append({
                    "memberIndex": member["index"],
                    "fileName": member["fileName"],
                    "origin": member["origin"],
                    "services": parse_diag_services(root),
                })
            elif root.tag == "VehicleInformations":
                db["vehicleInformations"].append({
                    "memberIndex": member["index"],
                    "fileName": member["fileName"],
                    "origin": member["origin"],
                    **parse_vehicle_information(root),
                })
            else:
                db["otherRoots"].append({
                    "memberIndex": member["index"],
                    "fileName": member["fileName"],
                    "root": root.tag,
                    "elementCounts": member["elementCounts"],
                })
        command_databases.append(db)
        totals["rules"] += sum(
            1 for obj in flash_rules
            if obj["platform"] == platform for rule in obj["rules"]
        )

    # Counts over all accumulated flash rule objects.
    totals["rules"] = sum(obj["ruleCount"] for obj in flash_rules)
    totals["actions"] = sum(obj["actionCount"] for obj in flash_rules)
    totals["controlPrimitives"] = sum(len(x["controlPrimitives"]) for x in command_databases)
    totals["diagServicesMembers"] = sum(len(x["diagServices"]) for x in command_databases)
    totals["diagServices"] = sum(len(m["services"]) for x in command_databases for m in x["diagServices"])

    so = build_so_ir()
    ir = {
        "schemaVersion": 1,
        "kind": "programming-ir",
        "generatedBy": "tools/build-programming-ir.py",
        "sourcePolicy": "original 431 package bytes only; no prior repository data or git history",
        "summary": dict(sorted(totals.items())),
        "artifacts": artifacts,
        "flashRuleSets": flash_rules,
        "commandDatabases": command_databases,
        "programmingSo": so,
    }
    OUT.parent.mkdir(parents=True, exist_ok=True)
    rendered = json.dumps(ir, ensure_ascii=False, separators=(",", ":")) + "\n"
    if check:
        if not OUT.is_file() or OUT.read_text(encoding="utf-8") != rendered:
            raise SystemExit("programming IR differs from a fresh parse of the 431 package")
    else:
        OUT.write_text(rendered, encoding="utf-8")
    print(
        f"PROGRAMMING_IR_{'CHECK_PASS' if check else 'WRITTEN'} artifacts={len(artifacts)} members={totals['members']} "
        f"parsed={totals['parsed']} quarantined={totals['quarantined']} rules={totals['rules']} "
        f"actions={totals['actions']} diagServices={totals['diagServices']} bytes={len(rendered.encode('utf-8'))}"
    )


if __name__ == "__main__":
    build(check="--check" in sys.argv[1:])
