#!/usr/bin/env python3
"""Independent item-4 protocol/security ledger from decoded package bytes."""
from __future__ import annotations

import hashlib
import json
import struct
import sys
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
TOOLS = ROOT / "tools"
sys.path.insert(0, str(TOOLS))

from reference_paths import add_analysis_to_path, native_path, reference_file  # noqa: E402

add_analysis_to_path()
import gag_codec  # noqa: E402

SYS_DATA = reference_file("decoded", "PORSCHE_SYS_DATA.BIN")
GAG_FILE = reference_file("decoded", "GAG_COMMAND.GAG.bin")
OUT = ROOT / "docs" / "audits" / "2026-12-24-item4-protocol-security-evidence.json"
ROUTING_JSON = ROOT / "data" / "sysdata-routing.json"
COMM_JSON = ROOT / "data" / "sysdata-comm.json"
BIND_JSON = ROOT / "data" / "bind-plan.json"
MANIFEST_JSON = TOOLS / "seedkey-provider-manifest.json"
ORACLE_JSON = TOOLS / "seedkey-so-oracle-vectors.json"
SO_PATH = native_path("PORSCHE_ENTERSYSPASSWORD.so", required=True)

SIGS = {(1, 2), (3, 2), (1, 1)}
ROUTE_ANCHORS = {
    (0x0E02, 0x725), (0x0E04, 0x6F6), (0x0E04, 0x731), (0x0E05, 0x6E6),
    (0x0E05, 0x6EA), (0x0E07, 0x733), (0x0E07, 0x736), (0x0E08, 0x7F1),
    (0x0E0C, 0x7E1), (0x0C09, 0x7E0), (0x0C09, 0x7DF), (0x0C05, 0x7D0),
    (0x0C02, 0x7D0), (0x0C07, 0x7D8), (0x0B02, 0x724), (0x0C02, 0x759),
    (0x0D08, 0x7A3), (0x0F05, 0x750), (0x1008, 0x78B), (0x0A00, 0x7C0),
    (0x0607, 0x67B), (0x0302, 0x7E8),
}


def sha(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def read_json(path: Path):
    return json.loads(path.read_text(encoding="utf-8"))


def scan_routes(raw: bytes) -> list[dict]:
    records = []
    for off in range(len(raw) - 16):
        owner = struct.unpack_from("<I", raw, off)[0]
        sig = (raw[off + 4], raw[off + 5])
        can = struct.unpack_from("<I", raw, off + 8)[0]
        internal = struct.unpack_from("<I", raw, off + 12)[0]
        if (sig in SIGS and 0x600 <= can <= 0x7FF
                and 0 < internal < 0x10000 and 0 < owner < 0x10000):
            records.append({
                "off": off, "owner": owner, "sigA": sig[0], "sigB": sig[1],
                "sel": raw[off + 6], "ff": raw[off + 7],
                "can": can, "m": internal,
            })
    return records


def parse_root(raw: bytes) -> list[dict]:
    entries = []
    count = raw[0]
    cursor = 1
    for _ in range(count):
        if cursor + 5 > len(raw):
            raise AssertionError("root table truncated")
        gen = raw[cursor]
        off = struct.unpack_from("<I", raw, cursor + 1)[0]
        cursor += 5
        if off >= len(raw):
            raise AssertionError(f"root offset out of range: 0x{off:x}")
        sys_count = raw[off]
        if not 0 < sys_count <= 120:
            entries.append({"generation": gen, "rootOff": off, "sysIds": []})
            continue
        p = off + 1
        sysids = []
        for _ in range(sys_count):
            if p + 3 > len(raw):
                break
            sid = struct.unpack_from("<H", raw, p)[0]
            ncomm = raw[p + 2]
            p += 3
            if ncomm > 16 or p + 8 * ncomm > len(raw):
                break
            pairs = []
            for _ in range(ncomm):
                comm_off, sys_off = struct.unpack_from("<II", raw, p)
                p += 8
                pairs.append((comm_off, sys_off))
            sysids.append({"sysId": sid, "commPairs": pairs})
        entries.append({"generation": gen, "rootOff": off, "sysIds": sysids})
    return entries


def parse_flat(raw: bytes, co: int, cat: int):
    m_off = {1: 6, 2: 5, 4: 2}.get(cat)
    if m_off is None or co + m_off >= len(raw):
        return None
    m = raw[co + m_off]
    if m > 64:
        raise AssertionError(f"flat m too large at 0x{co:x}: {m}")
    p = co + m_off + 1
    cmds = []
    for _ in range(m):
        if p + 4 > len(raw):
            raise AssertionError(f"flat commands truncated at 0x{co:x}")
        cmds.append(struct.unpack_from("<I", raw, p)[0])
        p += 4
    return {"m": m, "cmds": cmds}


def parse_subs(raw: bytes, co: int, cat: int):
    n_off, sub_off = ((4, 5) if cat == 0x20 else (2, 3))
    if co + n_off >= len(raw):
        return None
    n = raw[co + n_off]
    if n > 16:
        raise AssertionError(f"sub count too large at 0x{co:x}: {n}")
    p = co + sub_off
    subs = []
    for _ in range(n):
        if p + 10 > len(raw):
            raise AssertionError(f"sub record truncated at 0x{p:x}")
        a = struct.unpack_from("<I", raw, p)[0]
        if cat == 0x60:
            c_raw = struct.unpack_from("<I", raw, p + 5)[0]
            encoded = ((a & 0xFFFF) << 16) | (c_raw & 0xFFFF)
            m = raw[p + 9]
            q = p + 10
        else:
            c_raw = struct.unpack_from("<I", raw, p + 4)[0]
            encoded = ((a & 0xFFFF) << 16) | (c_raw & 0xFFFF)
            q = p + 9
            if raw[p + 8] == 5:
                if q + 4 > len(raw):
                    raise AssertionError(f"sub extension truncated at 0x{q:x}")
                q += 4
            if q >= len(raw):
                raise AssertionError(f"sub m missing at 0x{q:x}")
            m = raw[q]
            q += 1
        if m > 64:
            raise AssertionError(f"sub command count too large at 0x{p:x}: {m}")
        cmds = []
        for _ in range(m):
            if q + 4 > len(raw):
                raise AssertionError(f"sub commands truncated at 0x{q:x}")
            cmds.append(struct.unpack_from("<I", raw, q)[0])
            q += 4
        subs.append({
            "decodedOffset": p, "recordLength": q - p,
            "tx": (encoded >> 16) >> 5, "rx": (encoded & 0xFFFF) >> 5,
            "raw": f"0x{encoded:08X}", "pairRawHex": raw[p:p + 8].hex(),
            "m": m, "cmds": cmds,
        })
        p = q
    return subs


def command_lookup():
    state = gag_codec.parse_text_gag(GAG_FILE.read_bytes())
    key_len = state["keylen"]
    record_len = key_len + 4
    base = state["index_off"] + 5
    blob = state["gag"]

    def lookup(cid: int):
        needle = bytearray(struct.pack(">I", cid))
        gag_codec.encrypt_number_strict(needle, state["ctx"])
        lo, hi = 0, state["count"] - 1
        while lo <= hi:
            mid = (lo + hi) // 2
            key = blob[base + mid * record_len:base + mid * record_len + key_len]
            if needle < key:
                hi = mid - 1
            elif needle > key:
                lo = mid + 1
            else:
                _, body = gag_codec.decode_record(state, mid)
                return list(body)
        return None

    return lookup


def build_comm(raw: bytes, roots: list[dict]):
    lookup = command_lookup()
    ecu: dict[str, dict] = {}
    stats = Counter()
    for root in roots:
        for item in root["sysIds"]:
            sid = item["sysId"]
            key = f"0x{sid:04x}"
            entry = ecu.setdefault(key, {"type": f"0x{root['generation']:02X}", "blocks": []})
            for comm_off, sys_off in item["commPairs"]:
                if comm_off + 3 > len(raw):
                    # The root-table walker mirrors GetCommData's bounds guard:
                    # malformed tail slots are skipped, never interpreted.
                    stats["skippedInvalidOffsets"] += 1
                    continue
                cat = raw[comm_off]
                block = {
                    "cat": cat, "commOff": comm_off, "sysDataOff": sys_off,
                    "decodedOffset": comm_off, "rawOffset": comm_off + 30,
                    "rawHeaderHex": raw[comm_off:comm_off + 16].hex(),
                }
                if cat in (1, 2, 4):
                    flat = parse_flat(raw, comm_off, cat)
                    if flat:
                        block.update(flat)
                elif cat in (0x10, 0x20, 0x30, 0x50, 0x60):
                    subs = parse_subs(raw, comm_off, cat)
                    if subs is not None:
                        block["subs"] = subs
                elif cat not in (3, 6):
                    raise AssertionError(f"unknown comm category {cat} at 0x{comm_off:x}")

                cmd_ids = list(block.get("cmds") or [])
                for sub in block.get("subs") or []:
                    cmd_ids.extend(sub["cmds"])
                frames = []
                for cid in cmd_ids:
                    frame = lookup(cid)
                    if frame is None:
                        raise AssertionError(f"command ID not in GAG: 0x{cid:08X}")
                    frames.append(frame)
                    stats["commandHits"] += 1
                    if len(frame) >= 4 and frame[0] in (0, 1) and frame[2] == 0x10:
                        stats[f"session0x{frame[3]:02X}"] += 1
                if cmd_ids:
                    block["frames"] = frames
                entry["blocks"].append(block)
                stats["blocks"] += 1
    return dict(sorted(ecu.items())), dict(sorted(stats.items()))


def json_comm_projection(doc: dict) -> dict:
    out = {}
    for sid, entry in sorted((doc.get("ecu") or {}).items()):
        blocks = []
        for b in entry.get("blocks") or []:
            row = {
                "cat": b["cat"], "commOff": int(str(b["commOff"]), 16),
                "sysDataOff": int(str(b["sysDataOff"]), 16),
                "decodedOffset": b["decodedOffset"], "rawOffset": b["rawOffset"],
                "rawHeaderHex": b["rawHeaderHex"],
            }
            if "m" in b:
                row["m"] = b["m"]
                row["cmds"] = [int(x, 16) for x in b.get("cmds") or []]
            if "subs" in b:
                row["subs"] = [{
                    "decodedOffset": s["decodedOffset"], "recordLength": s["recordLength"],
                    "tx": s["tx"], "rx": s["rx"], "raw": s["raw"],
                    "pairRawHex": s["pairRawHex"], "m": s["m"],
                    "cmds": [int(x, 16) for x in s.get("cmds") or []],
                } for s in b.get("subs") or []]
            if "frames" in b:
                row["frames"] = b["frames"]
            blocks.append(row)
        out[sid] = {"type": entry["type"], "blocks": blocks}
    return out


def project_raw_comm(raw_comm: dict) -> dict:
    out = {}
    for sid, entry in raw_comm.items():
        blocks = []
        for b in entry["blocks"]:
            row = {
                "cat": b["cat"], "commOff": b["commOff"], "sysDataOff": b["sysDataOff"],
                "decodedOffset": b["decodedOffset"], "rawOffset": b["rawOffset"],
                "rawHeaderHex": b["rawHeaderHex"],
            }
            if "m" in b:
                row["m"] = b["m"]
                row["cmds"] = b["cmds"]
            if "subs" in b:
                row["subs"] = b["subs"]
            if "frames" in b:
                row["frames"] = b["frames"]
            blocks.append(row)
        out[sid] = {"type": entry["type"], "blocks": blocks}
    return out


def sequences_for(entry: dict) -> tuple[list[dict], list[dict]]:
    sequences = []
    sessions = []
    for block in entry["blocks"]:
        frames = block.get("frames") or []
        groups = block.get("subs") or [{"tx": None, "rx": None, "m": len(frames)}]
        offset = 0
        for group in groups:
            count = group.get("m", 0)
            chunk = frames[offset:offset + count]
            offset += count
            encoded = []
            for frame in chunk:
                flag = frame[0]
                payload = bytes(frame[2:]).hex().upper()
                item = {
                    "flag": flag, "payloadHex": payload,
                    "wireHex": bytes(frame).hex().upper(), "script": flag == 3,
                }
                encoded.append(item)
                if len(frame) >= 4 and flag in (0, 1) and frame[2] == 0x10:
                    sessions.append({
                        "flag": flag, "requireResponse": flag == 1,
                        "session": frame[3], "wireHex": bytes(frame).hex().upper(),
                        "commOff": block["commOff"],
                    })
            if encoded:
                sequences.append({
                    "cat": block["cat"], "commOff": block["commOff"],
                    "tx": group.get("tx"), "rx": group.get("rx"),
                    "frames": encoded,
                })
    return sequences, sessions


def stable_json_digest(value) -> str:
    raw = json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False)
    return sha(raw.encode("utf-8"))


def main() -> int:
    raw = SYS_DATA.read_bytes()
    gag_raw = GAG_FILE.read_bytes()
    so_raw = SO_PATH.read_bytes()
    routing_doc = read_json(ROUTING_JSON)
    comm_doc = read_json(COMM_JSON)
    bind_doc = read_json(BIND_JSON)
    manifest = read_json(MANIFEST_JSON)
    oracle = read_json(ORACLE_JSON)

    routes = scan_routes(raw)
    current_routes = [{
        "off": r["off"], "owner": int(r["owner"], 16),
        "sigA": int(r["sig"].split()[0], 16), "sigB": int(r["sig"].split()[1], 16),
        "sel": r["sel"], "ff": r["ff"], "can": int(r["can"], 16), "m": int(r["m"], 16),
    } for r in routing_doc.get("records") or []]
    if routes != current_routes:
        raise AssertionError("raw routing scan differs from data/sysdata-routing.json")
    owners = sorted({r["owner"] for r in routes})
    missing_anchors = sorted(ROUTE_ANCHORS - {(r["owner"], r["can"]) for r in routes})
    if missing_anchors:
        raise AssertionError(f"routing anchors missing: {missing_anchors}")

    roots = parse_root(raw)
    raw_comm, comm_stats = build_comm(raw, roots)
    raw_projection = project_raw_comm(raw_comm)
    current_projection = json_comm_projection(comm_doc)
    if raw_projection != current_projection:
        raise AssertionError("raw comm parse differs from data/sysdata-comm.json")

    route_by_owner: dict[int, list[int]] = {}
    for row in routes:
        route_by_owner.setdefault(row["owner"], []).append(row["can"])

    cat10_pairs = []
    for sid, entry in raw_comm.items():
        for block in entry["blocks"]:
            if block["cat"] != 0x10:
                continue
            for sub in block.get("subs") or []:
                cat10_pairs.append({
                    "sysId": sid, "commOff": block["commOff"],
                    "decodedOffset": sub["decodedOffset"],
                    "tx": sub["tx"], "rx": sub["rx"], "raw": sub["raw"],
                })
    cat10_unique = {(p["sysId"], p["tx"], p["rx"]) for p in cat10_pairs}
    cat10_by_sys: dict[str, set[tuple[int, int]]] = {}
    for sid, tx, rx in cat10_unique:
        cat10_by_sys.setdefault(sid, set()).add((tx, rx))

    # A cat=0x30 subrecord is a record-specific ELM probe route only when the
    # same subrecord contains a 0x10 session-control frame.  This mirrors the
    # bind-plan producer and keeps vendor-only 0x26/0xA0 helper channels out.
    cat30_enter_by_sys: dict[str, set[tuple[int, int]]] = {}
    cat30_enter_pairs = []
    for sid, entry in raw_comm.items():
        for block in entry["blocks"]:
            if block["cat"] != 0x30:
                continue
            groups: dict[tuple[int, int], dict] = {}
            pos = 0
            for sub in block.get("subs") or []:
                frames = (block.get("frames") or [])[pos:pos + sub["m"]]
                pos += sub["m"]
                key = (sub["tx"], sub["rx"])
                group = groups.setdefault(key, {"hasSession": False, "offsets": []})
                group["offsets"].append(sub["decodedOffset"])
                if any(isinstance(f, list) and len(f) >= 3 and f[0] != 3 and f[2] == 0x10
                       for f in frames):
                    group["hasSession"] = True
            for (tx, rx), group in groups.items():
                if not group["hasSession"]:
                    continue
                cat30_enter_by_sys.setdefault(sid, set()).add((tx, rx))
                cat30_enter_pairs.append({
                    "sysId": sid, "tx": tx, "rx": rx,
                    "offsets": sorted(set(group["offsets"])),
                })

    bind_ecus = bind_doc.get("ecu") or {}
    static_pairs = []
    static_pair_ecus = 0
    for sid, entry in sorted(bind_ecus.items()):
        candidates = entry.get("pairs") or []
        if candidates:
            static_pair_ecus += 1
        for cand in candidates:
            pair = (int(cand["tx"], 0), int(cand["rx"], 0))
            static_pairs.append({"sysId": sid, "tx": pair[0], "rx": pair[1],
                                 "rxRule": cand.get("rxRule"), "provable": cand.get("provable")})
            if pair not in cat10_by_sys.get(sid, set()) and pair not in cat30_enter_by_sys.get(sid, set()):
                raise AssertionError(f"static bind-plan pair lacks raw comm truth: {sid} {pair}")

    ledger = []
    all_ids = sorted(set(raw_comm) | set(bind_ecus))
    for sid in all_ids:
        numeric = int(sid, 16)
        entry = raw_comm.get(sid) or {"blocks": []}
        sequences, sessions = sequences_for(entry) if entry["blocks"] else ([], [])
        bind = bind_ecus.get(sid) or {}
        pairs = sorted(cat10_by_sys.get(sid, set()))
        cat30_pairs = sorted(cat30_enter_by_sys.get(sid, set()))
        bound_pairs = {(int(c["tx"], 0), int(c["rx"], 0)) for c in bind.get("pairs") or []}
        cat30_bound = bool(bound_pairs & set(cat30_pairs))
        request_keys = list(bind.get("requestKeys") or [])
        route_cans = sorted(set(route_by_owner.get(numeric, [])))
        if (pairs or cat30_bound) and (bind.get("pairs") or []):
            classification = "verified"
        elif route_cans or request_keys or sessions:
            classification = "placeholder"
        else:
            classification = "unproven"
        ledger.append({
            "sysId": sid,
            "generation": f"0x{numeric >> 8:02X}",
            "requestKeys": request_keys,
            "staticCat10Pairs": [
                {"tx": tx, "rx": rx} for tx, rx in pairs
            ],
            "staticCat30EnterPairs": [
                {"tx": tx, "rx": rx}
                for tx, rx in sorted(cat30_enter_by_sys.get(sid, set()))
                if (tx, rx) in {(int(c["tx"], 0), int(c["rx"], 0)) for c in bind.get("pairs") or []}
            ],
            "rawRouteCans": [f"0x{x:03X}" for x in route_cans],
            "bindStaticPairs": [
                {"tx": int(c["tx"], 0), "rx": int(c["rx"], 0), "rxRule": c.get("rxRule")}
                for c in bind.get("pairs") or []
            ],
            "comm": {
                "blocks": len(entry.get("blocks") or []),
                "offsets": [b["commOff"] for b in entry.get("blocks") or []],
                "sequences": sequences,
                "sessionFrames": sessions,
            },
            "classification": classification,
        })

    oracle_rows = oracle.get("providers") or {}
    provider_ledger = []
    for p in manifest.get("providers") or []:
        oracle_row = oracle_rows.get(p["id"])
        if not oracle_row:
            raise AssertionError(f"provider absent from oracle: {p['id']}")
        expected_vectors = [{"seed": v["seed"].lower(), "key": v["key"].lower()}
                            for v in oracle_row.get("vectors") or []]
        actual_vectors = [{"seed": v["seed"].lower(), "key": v["key"].lower()}
                          for v in p.get("vectors") or []]
        if expected_vectors != actual_vectors:
            raise AssertionError(f"manifest vectors differ from oracle: {p['id']}")
        mode = (p.get("params") or {}).get("mode")
        state = (p.get("params") or {}).get("state")
        provider_ledger.append({
            "id": p["id"], "algoKind": p["algoKind"],
            "mode": f"0x{mode:X}" if isinstance(mode, int) else None,
            "state": f"0x{state:X}" if isinstance(state, int) else None,
            "symbol": p.get("symbol"), "functionVa": p.get("functionVa"),
            "fileOffset": p.get("fileOffset"), "functionLength": p.get("functionLength"),
            "functionBytesSha256": p.get("functionBytesSha256"),
            "seedWidths": p.get("seedWidths"), "vectorCount": len(actual_vectors),
            "verified": bool(p.get("verified")),
            "currentResolver": (
                "src/seedkey-registry.js:computeVariantKey"
                if p["algoKind"] == "asap-variant"
                else "src/seedkey-resolver.js:resolveKey"
            ),
        })

    digest_input = {
        "schema": manifest.get("schema"),
        "artifact": {"sha256": manifest["artifact"]["sha256"], "size": manifest["artifact"]["size"]},
        "providers": manifest.get("providers") or [],
    }
    manifest_digest = stable_json_digest(digest_input)
    if manifest_digest != manifest.get("bindingDigest"):
        raise AssertionError("manifest bindingDigest does not recompute independently")
    if manifest["artifact"]["sha256"] != sha(so_raw) or manifest["artifact"]["size"] != len(so_raw):
        raise AssertionError("manifest artifact hash/size differs from native bytes")

    session_count = sum(1 for row in ledger if row["comm"]["sessionFrames"])
    classification_counts = Counter(row["classification"] for row in ledger)
    summary = {
        "routeRecords": len(routes), "routeOwners": len(owners),
        "routeGenerations": len({r["owner"] >> 8 for r in routes}),
        "routeAnchorsPassed": len(ROUTE_ANCHORS),
        "rootTypes": len(roots), "commEcu": len(raw_comm), "commBlocks": comm_stats.get("blocks", 0),
        "commCommandHits": comm_stats.get("commandHits", 0),
        "cat10PairsRaw": len(cat10_pairs), "cat10PairsUnique": len(cat10_unique),
        "cat10Ecu": len(cat10_by_sys),
        "cat30EnterPairsUnique": len({(p["sysId"], p["tx"], p["rx"]) for p in cat30_enter_pairs}),
        "cat30EnterEcu": len(cat30_enter_by_sys),
        "bindPlanEcu": len(bind_ecus), "bindStaticPairEcu": static_pair_ecus,
        "bindStaticPairs": len(static_pairs), "ledgerEcu": len(ledger),
        "sessionEcu": session_count, "classification": dict(sorted(classification_counts.items())),
        "providers": len(provider_ledger),
        "providerVectors": sum(p["vectorCount"] for p in provider_ledger),
        "unverifiableProviders": len(manifest.get("unverifiable") or []),
    }
    invariants = {
        "routes721Owners110": len(routes) == 721 and len(owners) == 110,
        "comm805": len(raw_comm) == 805,
        "cat10Unique506": len(cat10_unique) == 506,
        "bind625": len(bind_ecus) == 625,
        "staticPairs457Across451": len(static_pairs) == 457 and static_pair_ecus == 451,
        "providers204Vectors1208": len(provider_ledger) == 204
            and summary["providerVectors"] == 1208,
        "allStaticPairsRawMatched": True,
    }
    if not all(invariants.values()):
        raise AssertionError(f"protocol/security invariant failed: {invariants}")

    document = {
        "schemaVersion": 1,
        "kind": "item4-protocol-security-evidence",
        "sourceArtifacts": {
            "PORSCHE_SYS_DATA.BIN": {"bytes": len(raw), "sha256": sha(raw)},
            "GAG_COMMAND.GAG.bin": {"bytes": len(gag_raw), "sha256": sha(gag_raw)},
            "libPORSCHE_ENTERSYSPASSWORD.so": {"bytes": len(so_raw), "sha256": sha(so_raw)},
        },
        "consumerArtifacts": {
            "data/sysdata-routing.json": sha(ROUTING_JSON.read_bytes()),
            "data/sysdata-comm.json": sha(COMM_JSON.read_bytes()),
            "data/bind-plan.json": sha(BIND_JSON.read_bytes()),
            "tools/seedkey-provider-manifest.json": sha(MANIFEST_JSON.read_bytes()),
            "tools/seedkey-so-oracle-vectors.json": sha(ORACLE_JSON.read_bytes()),
        },
        "manifestBindingDigest": manifest_digest,
        "summary": summary,
        "invariants": invariants,
        "routing": {
            "anchors": [{"owner": f"0x{o:04X}", "can": f"0x{c:03X}"}
                        for o, c in sorted(ROUTE_ANCHORS)],
            "records": [{"off": r["off"], "owner": f"0x{r['owner']:04X}",
                         "sigA": r["sigA"], "sigB": r["sigB"], "sel": r["sel"],
                         "ff": r["ff"], "can": f"0x{r['can']:03X}", "m": f"0x{r['m']:04X}"}
                        for r in routes],
        },
        "cat10Pairs": cat10_pairs,
        "cat30EnterPairs": cat30_enter_pairs,
        "bindStaticPairs": static_pairs,
        "ledger": ledger,
        "providers": provider_ledger,
        "unverifiable": manifest.get("unverifiable") or [],
    }
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(document, ensure_ascii=False, sort_keys=True, indent=2) + "\n", encoding="utf-8")
    print("ITEM4_PROTOCOL_LEDGER " + " ".join(f"{k}={v}" for k, v in summary.items()
                                               if not isinstance(v, dict)))
    print(f"ITEM4_PROTOCOL_LEDGER_WRITTEN {OUT.relative_to(ROOT)} sha256={sha(OUT.read_bytes())}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
