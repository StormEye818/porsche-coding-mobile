#!/usr/bin/env python3
"""Audit item-4 write, routine/special and programming control-flow boundaries."""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import subprocess
import sys
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
TOOLS = ROOT / "tools"
sys.path.insert(0, str(TOOLS))

from reference_paths import native_path  # noqa: E402

OUT = ROOT / "docs" / "audits" / "2026-12-24-item4-write-controlflow-evidence.json"
READ_WRITE_SHA = "8f5aef6bf660b0b834dd85ab55e704760a21f7dde3e9d7e46ab96c6478583c7a"
SPECF_SHA = "e6ac6d3aeda6ca49749489f539549156dbd1628e37a75b9570d40863e9513634"

# REA retained analysis on the read/write library.  Addresses are ELF VAs.
REA_WRITE_EVIDENCE = {
    "artifactSha256": READ_WRITE_SHA,
    "searchEvidence": {
        "PorscheReadWrite": "ev_3e80a64d9e15bc165c9836d9464fac0b7f3a2e26a1b4355f7a9efae3b759e6c6",
        "SendUdsWriteSidPidCmd": "ev_4793a49589b128c249d89394d6e09651f0507a6b4daea52eeb7466325cb738c6",
        "PorscheMcrReadWriteFor9x7": "ev_3d2b20f628749ae1abe39c8d816d82887741c054b6a3d5783297ad91ffa511ed",
    },
    "functions": {
        "PorscheReadWrite": "0x102e30",
        "PorscheReadWrite9x7": "0x102edc",
        "PorscheEcuReplaceFunc": "0x107fd8",
        "PorscheEcuReplaceFunc9x7": "0x11c340",
        "PorscheMcrReadWriteFor9x7": "0x102d40",
        "PorscheMcrWriteCodeFuncFor9x7": "0x1195d4",
        "PorscheMcrMuxWriteCodeFor9x7": "0x1187cc",
        "McrCodeChileWriteFor9x7": "0x119c3c",
        "PorscheWriteSeedCodeMode": "0x10ee50",
        "SysTemReadData": "0x10830c",
        "SysTemWriteData": "0x10855c",
        "SysTemReadData9x7": "0x11aa6c",
        "SysTemWriteData9x7": "0x11c060",
        "PorscheWriteCodeEx": "0x108d4c",
        "PorscheWriteCode9x7": "0x11adb4",
        "PorscheReadAndReturnCodeEx": "0x112688",
        "PorscheReadAndReturnCode9x7": "0x11a654",
        "SendUdsWriteSidPidCmd": "0x10ded4",
        "SendUdsWriteSidPidCmdFor9x7": "0x1184c4",
    },
    "observedCalls": {
        "PorscheReadWrite": ["OpenDiagCommDll", "OpenDiagReadFileDll", "OpenPORSCHEEnterSysPassworddll", "PorscheEcuReplaceFunc"],
        "PorscheEcuReplaceFunc": ["OpenPORSCHEEnterSysPassworddll", "SysTemReadData", "SysTemWriteData"],
        "PorscheEcuReplaceFunc9x7": ["OpenPORSCHEEnterSysPassworddll", "SysTemReadData9x7", "SysTemWriteData9x7"],
        "PorscheWriteCodeEx": ["SendUdsReadSidPidCmd", "memcmp", "SendUdsWriteSidPidCmd"],
        "PorscheWriteCode9x7": ["SendUdsReadSidPidCmdFor9x7", "memcmp", "SendUdsWriteSidPidCmdFor9x7"],
        "PorscheMcrMuxWriteCodeFor9x7": ["SendUdsReadSidPidCmdFor9x7", "PorscheWriteSeedCodeMode", "SendUdsWriteSidPidCmdFor9x7"],
        "McrCodeChileWriteFor9x7": ["SendUdsReadSidPidCmdFor9x7", "PorscheWriteSeedCodeMode", "SendUdsWriteSidPidCmdFor9x7"],
        "SysTemWriteData": ["PorscheWriteSeedCodeMode", "PorscheWriteCodeEx", "PorscheWriteSysVin"],
        "SysTemWriteData9x7": ["PorscheWriteSeedCodeMode", "PorscheWriteCode9x7", "PorscheWriteVer9x7"],
    },
    "conclusions": {
        "readBeforeWrite": "oem-observed",
        "compareBeforeWrite": "oem-observed",
        "writeFrameBuilder": "oem-observed",
        "securityEntry": "oem-observed-high-level",
        "postWriteReadback": "not-observed-in-analyzed-wrappers",
        "autoRestore": "own-design-opt-in",
        "sessionBackupWriteReadbackTransaction": "current-js-safety-wrapper",
    },
    "limitations": [
        "Pseudocode is derived evidence; shipped bytes remain authoritative.",
        "Not observing a call in these wrappers does not prove it is absent in every other reference workflow.",
        "No real vehicle write was executed for this ledger.",
    ],
}


def sha(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def read_json(path: Path):
    return json.loads(path.read_text(encoding="utf-8"))


def read_request(sid: int, lid: int) -> str:
    wide = sid == 0x22 or lid >= 0x100
    return f"{sid:02X}{lid:0{4 if wide else 2}X}"


def write_template(platform: str, sid: int, lid: int) -> str:
    if sid == 0x2E:
        return f"2E{lid:04X}<DATA>"
    if platform.upper() == "9X7" and lid >= 0x100:
        return f"3B{lid:04X}<DATA>"
    if platform.upper() == "9X7" and lid == 0x0A:
        return "3B04<DATA>"
    return f"3B{lid & 0xFF:02X}<DATA>"


def session_map():
    doc = read_json(ROOT / "data" / "sysdata-comm.json")
    out = {}
    for sid, entry in doc.get("ecu", {}).items():
        found = []
        for block in entry.get("blocks") or []:
            for frame in block.get("frames") or []:
                if (isinstance(frame, list) and len(frame) >= 4 and frame[0] in (0, 1)
                        and frame[2] == 0x10):
                    found.append({"session": frame[3], "flag": frame[0]})
        out[sid.lower()] = found
    return out


def security_modes():
    doc = read_json(ROOT / "data" / "drivelinks.json")
    out = {}
    for sid, rows in (doc.get("ecu") or {}).items():
        modes = sorted({int(r["mode"]) for r in rows if r.get("mode") is not None})
        states = sorted({int(r["state"]) for r in rows
                         if r.get("mode") == 0x1D and isinstance(r.get("state"), int)})
        out[sid.lower()] = {"modes": [f"0x{x:x}" for x in modes],
                            "states1d": [f"0x{x:x}" for x in states]}
    return out


def write_ledger():
    relations = read_json(ROOT / "data" / "dsn-module-sysids.json").get("platforms") or {}
    sys_by_platform = {
        platform: (row.get("runtimeModules") or {})
        for platform, row in relations.items()
    }
    sessions = session_map()
    modes = security_modes()
    digest = hashlib.sha256()
    counts = Counter()
    samples = []
    files = 0
    for platform_dir in sorted((ROOT / "data" / "models").iterdir()):
        if not platform_dir.is_dir():
            continue
        platform = platform_dir.name
        module_sys = sys_by_platform.get(platform.lower()) or {}
        for path in sorted(platform_dir.glob("*.json")):
            doc = read_json(path)
            files += 1
            sys_id = module_sys.get(doc.get("module")) or module_sys.get(doc.get("module", "").upper())
            sid_key = str(sys_id).lower() if sys_id else None
            sess = sessions.get(sid_key) or []
            mode_row = modes.get(sid_key) or {"modes": [], "states1d": []}
            for item in doc.get("items") or []:
                counts["codingItems"] += 1
                ws = int(item.get("writeSid") or 0)
                if ws not in (0x2E, 0x3B):
                    counts["readOnlyItems"] += 1
                    continue
                counts["writeRecords"] += 1
                codec_ok = item.get("codecSupported") is True
                blocked = item.get("writeBlockedReason") or item.get("sidPairOk") is False
                classification = "unproven" if (not codec_ok or blocked) else "own-design"
                counts[f"class:{classification}"] += 1
                lid = int(item.get("lid") or 0)
                row = {
                    "recordId": item.get("id"), "platform": platform,
                    "module": doc.get("module"), "variant": doc.get("variant"),
                    "sysId": sid_key, "readSid": int(item.get("readSid") or 0),
                    "writeSid": ws, "lid": lid, "session": sess[0]["session"] if sess else None,
                    "sessionFrames": sess, "security": mode_row,
                    "readFrame": read_request(int(item.get("readSid") or 0), lid),
                    "writeFrameTemplate": write_template(platform, ws, lid),
                    "responseChecks": ["positive-sid", "nrc", "truncation"],
                    "backup": "oem-read-before-write",
                    "readback": "current-json-safety-wrapper-not-observed-after-write",
                    "restorePolicy": "none-by-default; autoRestore OWN_DESIGN opt-in",
                    "classification": classification,
                }
                digest.update(json.dumps(row, ensure_ascii=False, sort_keys=True,
                                          separators=(",", ":")).encode("utf-8"))
                digest.update(b"\n")
                if len(samples) < 16 and (not samples or samples[-1]["platform"] != platform):
                    samples.append(row)
    if counts["writeRecords"] == 0:
        raise AssertionError("no write records found")
    return {
        "summary": {"modelFiles": files, **dict(sorted(counts.items())),
                    "ledgerDigest": digest.hexdigest()},
        "samples": samples,
        "ownDesignIds": [
            "pending-keepalive-78", "pending-keepalive-deadline",
            "write-safety-range", "write-safety-level", "write-safety-addr-state",
            "write-safety-auto-restore", "write-safety-span",
            "adapter-request-key-roundtrip",
        ],
    }


def special_ledger():
    sequences = read_json(ROOT / "data" / "function-sequences.json")
    smap = read_json(ROOT / "data" / "special-function-map.json")
    routines = read_json(ROOT / "data" / "routines-verified.json")
    rows = []
    for func in sequences.get("functions") or []:
        rows.append({
            "symbol": func.get("symbol"), "name": func.get("name"),
            "address": func.get("addr"), "cmdCount": func.get("cmdCount", 0),
            "rids": func.get("rids") or [], "executable": False,
            "scope": "product-scope-deferred-issue-25",
            "reason": func.get("executableReason") or "CONTROL_FLOW_NOT_PROVEN",
        })
    return {
        "summary": {
            "symbols": len(rows), "executable": 0,
            "scope": "product-scope-deferred-issue-25",
            "specialMapItems": smap.get("count", 0), "mapped": smap.get("mapped", 0),
            "verifiedRoutineIds": routines.get("count", 0),
            "routineNoRid": routines.get("noRidCount", 0),
            "uiReadOnly": True,
        },
        "rows": rows,
        "sourceHashes": {
            "data/function-sequences.json": sha((ROOT / "data" / "function-sequences.json").read_bytes()),
            "data/special-function-map.json": sha((ROOT / "data" / "special-function-map.json").read_bytes()),
            "data/routines-verified.json": sha((ROOT / "data" / "routines-verified.json").read_bytes()),
        },
    }


def programming_ledger():
    env = dict(os.environ)
    run = subprocess.run(
        [sys.executable, str(TOOLS / "build-programming-ir.py"), "--check"],
        cwd=ROOT, env=env, text=True, capture_output=True, check=False,
    )
    if run.returncode != 0 or "PROGRAMMING_IR_CHECK_PASS" not in run.stdout:
        raise AssertionError((run.stdout + "\n" + run.stderr).strip()[:1000])
    ir = read_json(ROOT / "data" / "programming-ir.json")
    return {
        "checkCommand": "python3 tools/build-programming-ir.py --check",
        "checkMarker": "PROGRAMMING_IR_CHECK_PASS",
        "summary": ir.get("summary"),
        "stateMachine": ir.get("programmingSo", {}).get("stateMachine"),
        "memberFingerprint": hashlib.sha256(json.dumps(
            [(a.get("platform"), a.get("sha256"), len(a.get("members") or []))
             for a in ir.get("artifacts") or []], sort_keys=True).encode()).hexdigest(),
    }


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--domain", choices=("write", "special", "programming", "all"), default="all")
    args = parser.parse_args()
    domains = ("write", "special", "programming") if args.domain == "all" else (args.domain,)
    rw = native_path("PORSCHE_READWRITE.so", required=True).read_bytes()
    if sha(rw) != READ_WRITE_SHA:
        raise AssertionError("read/write native artifact hash changed")
    specf = native_path("PORSCHE_SPECF.so", required=True).read_bytes()
    if sha(specf) != SPECF_SHA:
        raise AssertionError("special-function native artifact hash changed")

    document = {
        "schemaVersion": 1,
        "kind": "item4-write-controlflow-evidence",
        "domains": list(domains),
        "sourceArtifacts": {
            "libPORSCHE_READWRITE.so": {"bytes": len(rw), "sha256": sha(rw)},
            "libPORSCHE_SPECF.so": {"bytes": len(specf), "sha256": sha(specf)},
        },
        "reaWriteEvidence": REA_WRITE_EVIDENCE,
    }
    if "write" in domains:
        document["write"] = write_ledger()
    if "special" in domains:
        document["special"] = special_ledger()
    if "programming" in domains:
        document["programming"] = programming_ledger()
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(document, ensure_ascii=False, sort_keys=True, indent=2) + "\n", encoding="utf-8")
    w = (document.get("write") or {}).get("summary", {})
    s = (document.get("special") or {}).get("summary", {})
    p = (document.get("programming") or {}).get("summary", {})
    print("ITEM4_WRITE_CONTROLFLOW_LEDGER "
          + f"writeRecords={w.get('writeRecords', 0)} specialSymbols={s.get('symbols', 0)} "
          + f"programmingMembers={(p or {}).get('members', 0)}")
    print(f"ITEM4_WRITE_CONTROLFLOW_LEDGER_WRITTEN {OUT.relative_to(ROOT)} sha256={sha(OUT.read_bytes())}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
