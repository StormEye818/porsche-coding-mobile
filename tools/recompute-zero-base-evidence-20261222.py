#!/usr/bin/env python3
"""Rebuild the 2026-12-22 zero-base full-chain audit evidence.

The script reads only the checked-out repository and the sibling
``02-431-original`` package.  It emits deterministic JSON with artifact hashes,
raw byte coordinates, source anchors, and independently recomputed counts.
"""
from __future__ import annotations

import hashlib
import importlib.util
import json
import struct
import sys
from collections import Counter, defaultdict
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
HANDOFF = ROOT.parent
REF = HANDOFF / "02-431-original"
V2458 = REF / "porche-v24.58" / "V24.58"
DECODED = REF / "decoded"
OUT = ROOT / "docs" / "audits" / "2026-12-22-fullchain-zero-base-evidence.json"

sys.path.insert(0, str(ROOT / "tools"))


def sha256(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def load_json(path: Path):
    return json.loads(path.read_text(encoding="utf-8"))


def artifact(path: Path) -> dict:
    return {
        "path": path.relative_to(HANDOFF).as_posix(),
        "sha256": sha256(path),
        "size": path.stat().st_size,
    }


def source_ref(rel: str, needle: str) -> dict:
    path = ROOT / rel
    lines = path.read_text(encoding="utf-8").splitlines()
    for index, line in enumerate(lines, 1):
        if needle in line:
            return {
                "path": rel,
                "sha256": sha256(path),
                "line": index,
                "text": line.strip(),
            }
    raise RuntimeError(f"source anchor not found: {rel}: {needle!r}")


def byte_slice(path: Path, offset: int, length: int, meaning: str) -> dict:
    blob = path.read_bytes()
    raw = blob[offset:offset + length]
    if len(raw) != length:
        raise RuntimeError(f"slice out of range: {path} {offset:#x}+{length}")
    return {
        "path": path.relative_to(HANDOFF).as_posix(),
        "sha256": sha256(path),
        "offset": f"0x{offset:X}",
        "length": length,
        "hex": raw.hex(" "),
        "meaning": meaning,
    }


def sysdata_decoded_slice(offset: int, length: int, meaning: str) -> dict:
    row = byte_slice(DECODED / "PORSCHE_SYS_DATA.BIN", offset, length, meaning)
    row["rawContainer"] = "porche-v24.58/V24.58/PORSCHE_SYS_DATA.BIN"
    row["rawContainerOffset"] = f"0x{offset + 30:X}"
    row["rawContainerSha256"] = sha256(V2458 / "PORSCHE_SYS_DATA.BIN")
    return row


def load_module(name: str, rel: str):
    spec = importlib.util.spec_from_file_location(name, ROOT / rel)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def gag_record(cid: int) -> dict:
    sys.path.insert(0, str(REF))
    import gag_codec

    path = DECODED / "GAG_COMMAND.GAG.bin"
    blob = path.read_bytes()
    st = gag_codec.parse_text_gag(blob)
    keylen = st["keylen"]
    rec_size = keylen + 4
    base = st["index_off"] + 5
    needle = bytearray(struct.pack(">I", cid))
    gag_codec.encrypt_number_strict(needle, st["ctx"])
    lo, hi = 0, st["count"] - 1
    while lo <= hi:
        mid = (lo + hi) // 2
        key = st["gag"][base + mid * rec_size:base + mid * rec_size + keylen]
        if needle < key:
            hi = mid - 1
        elif needle > key:
            lo = mid + 1
        else:
            offb = bytearray(st["gag"][base + mid * rec_size + keylen:base + (mid + 1) * rec_size])
            gag_codec.gag_decrypt_modetable(offb, 0xB, st["ctx"])
            payload_offset = int.from_bytes(offb, "big")
            _, body = gag_codec.decode_record(st, mid)
            return {
                "artifact": artifact(path),
                "containerMember": "PORSCHE_CN.GGP@0x24E974F len 0xC2DB",
                "commandId": f"0x{cid:08X}",
                "recordIndex": mid,
                "indexOffset": f"0x{base + mid * rec_size:X}",
                "payloadOffset": f"0x{payload_offset:X}",
                "bodyHex": body.hex(" "),
            }
    raise RuntimeError(f"GAG command missing: {cid:#x}")


def main() -> None:
    builder = load_module("audit_build_package_runtime", "tools/build-package-runtime.py")

    artifacts = {
        key: artifact(path)
        for key, path in {
            "GGP": V2458 / "PORSCHE_CN.GGP",
            "SYS_DATA_raw": V2458 / "PORSCHE_SYS_DATA.BIN",
            "SYS_DATA_decoded": DECODED / "PORSCHE_SYS_DATA.BIN",
            "DSN": DECODED / "DSN.BIN",
            "DRIVELINKS": V2458 / "PORSCHE_DRIVELINKS.BIN",
            "MENU": V2458 / "MENU.BIN",
            "ALL_ACTINFO_raw": V2458 / "ALL_ACTINFO.BIN",
            "ALL_ACTINFO_decoded": DECODED / "ALL_ACTINFO.BIN",
            "LINK": V2458 / "libPORSCHE_LINK.so",
            "COMM": V2458 / "libPORSCHE_COMM.so",
            "READWRITE": V2458 / "libPORSCHE_READWRITE.so",
            "COMM_ABSTRACT": V2458 / "libCOMM_ABSTRACT_LAYER.so",
            "DTCF": V2458 / "libPORSCHE_DTCF.so",
            "SPECF": V2458 / "libPORSCHE_SPECF.so",
            "CALC": V2458 / "libPORSCHE_CALC.so",
            "PROGRAMMING": V2458 / "libPORSCHE_PROGRAMMING.so",
            "ENTERSYSPASSWORD": V2458 / "libPORSCHE_ENTERSYSPASSWORD.so",
            "GAG_COMMAND": DECODED / "GAG_COMMAND.GAG.bin",
            "MODEL_RELATIONS": ROOT / "data" / "model-variant-relations.json",
            "MODEL_BINDINGS": ROOT / "data" / "model-bindings.json",
        }.items()
    }

    raw_evidence = {
        "link_binding_command": byte_slice(
            V2458 / "libPORSCHE_LINK.so", 0x18FAA, 24,
            "movw sb,#0x359; movt sb,#0x10; movs r2,#2; blx; uxth; cmp r0,#1"),
        "link_n0_branch": byte_slice(
            V2458 / "libPORSCHE_LINK.so", 0x18F62, 4,
            "cbz skips only the 0xff001409 probe loop; execution continues to 0x18faa binding"),
        "link_probe_loop": byte_slice(
            V2458 / "libPORSCHE_LINK.so", 0x18F80, 12,
            "loop sends 0xff001409 with one-frame argument"),
        "sysdata_0101_comm": sysdata_decoded_slice(
            0x1318, 32, "cat=2 comm record for sysId 0x0101; cmds 0x1 and 0x5"),
        "gag_0101_81": gag_record(0x00000001),
        "gag_0101_1a9a": gag_record(0x00000005),
        "sysdata_0b08": sysdata_decoded_slice(
            0x706D, 32, "cat=0x10: A=0xE280 -> tx 0x714; C=0xEFC0 -> rx 0x77E; sysId 0x0b08"),
        "sysdata_0b23": sysdata_decoded_slice(
            0x7DA8, 32, "cat=0x10: A=0xE1A0 -> tx 0x70D; C=0xEEE0 -> rx 0x777; sysId 0x0b23"),
        "sysdata_0e23": sysdata_decoded_slice(
            0x1191B, 32, "cat=0x10: A=0xE1A0 -> tx 0x70D; C=0xEEE0 -> rx 0x777; cmds include 0x001003A7"),
        "sysdata_0f4d": sysdata_decoded_slice(
            0x35EBC, 48, "cat=0x10: A=0xE9C0 -> tx 0x74E; C=0xF700 -> rx 0x7B8; sysId 0x0f4d"),
        "sysdata_u1_0a06": sysdata_decoded_slice(
            0x148BB, 16, "routing owner 0x0A06 (decimal 2566), CAN 0x612, selector 1"),
        "dsn_eps_rule": byte_slice(
            DECODED / "DSN.BIN", 0x21FC3, 32,
            "9X1 Steering_Control_Unit identity record"),
        "dsn_eps_valueset": byte_slice(
            DECODED / "DSN.BIN", 0x22177, 24,
            "value set count=1, rule '_EPS_#000005#nein'"),
        "readwrite_9x7_lid_rules": byte_slice(
            V2458 / "libPORSCHE_READWRITE.so", 0x10856C, 0x90,
            "0x3B lid>=0x100 two-byte; lid==0x0A rewrites to 0x04; 0x2E two-byte"),
        "specf_session_stream": byte_slice(
            V2458 / "libPORSCHE_SPECF.so", 0x3DFBB3, 32,
            "01 02 10 40 followed by 31 01/03/02 template stream"),
        "specf_session_alt": byte_slice(
            V2458 / "libPORSCHE_SPECF.so", 0x3DFA1A, 20,
            "10 03 and 10 4F session templates"),
        "specf_tip_function": byte_slice(
            V2458 / "libPORSCHE_SPECF.so", 0x47F14, 32,
            "P9x1_TIP_Oil_Filling exported function bytes"),
        "programming_entry": byte_slice(
            V2458 / "libPORSCHE_PROGRAMMING.so", 0x1DBE8, 32,
            "PorscheProgrammingFunc exported entry; package also contains 11 *_FLASHCMDS.BIN flash datasets"),
        "programming_pre_templates": byte_slice(
            V2458 / "libPORSCHE_PROGRAMMING.so", 0x61B5F, 40,
            "six raw query arrays passed to PorscheSendCommandByIDEX by PreProgramming"),
        "programming_flash_templates": byte_slice(
            V2458 / "libPORSCHE_PROGRAMMING.so", 0x667C8, 14,
            "flash header template; start low byte and 24-bit compressed size patched by EraseAndFlashBlock"),
        "programming_security_header": byte_slice(
            V2458 / "libPORSCHE_PROGRAMMING.so", 0x61C72, 6,
            "security header 01 18 31 01 02 02; followed by 20-byte FW-SIGNATURE value"),
        "programming_flashcmds_header": byte_slice(
            V2458 / "9X1_FLASHCMDS.BIN", 0, 16,
            "LSCWHL v1 member count=116, data start=10225; 88-byte entries then independent zlib streams"),
        "dtcf_command_ids": byte_slice(
            V2458 / "libPORSCHE_DTCF.so", 0x15B20, 12,
            "PorscheReadDtc loads 0xff001407 for a callback/progress call; it is not a 18/19 wire request"),
        "dtcf_second_command": byte_slice(
            V2458 / "libPORSCHE_DTCF.so", 0x15B68, 16,
            "PorscheReadDtc loads 0xff000619 as a second callback/progress path, not a DTC request frame"),
        "dtc_read_uds_gag": gag_record(0x00300370),
        "dtc_read_kwp_gag": gag_record(0xFF7F0006),
        "dtc_clear_gag": gag_record(0x0000050F),
        "dtcf_descriptor_dispatch": byte_slice(
            V2458 / "libPORSCHE_DTCF.so", 0x15B50, 16,
            "reads [r8+0x6866], bounds to 0xB and table-branches"),
        "calc_ascii": byte_slice(
            V2458 / "libPORSCHE_CALC.so", 0xA2938, 16,
            "FormelASCIIgetValue exported implementation"),
        "calc_so_vectors": {
            "path": "tools/calc-formula-so-vectors.json",
            "sha256": sha256(ROOT / "tools" / "calc-formula-so-vectors.json"),
            "meaning": "Unicorn replay vectors for ResultCalcFromScript, GetSpeDsnCalcInfo, GetSpeDsn1A87CalcInfo, and the 0xFF01 MD5/raw3 branches",
        },
        "all_actinfo_index": byte_slice(
            DECODED / "ALL_ACTINFO.BIN", 0, 0xAD,
            "complete 14-entry platform block index (E2/G1/CAJUN/9x1/etc.); table ends at 0xAD"),
        "comm_timeout_5000": byte_slice(
            V2458 / "libCOMM_ABSTRACT_LAYER.so", 0x3B20E, 4,
            "movw r0,#0x1388 = 5000 ms"),
        "comm_timeout_8000": byte_slice(
            V2458 / "libCOMM_ABSTRACT_LAYER.so", 0x3A97E, 4,
            "mov.w r0,#0x1f40 = 8000 ms"),
        "comm_timeout_16000": byte_slice(
            V2458 / "libCOMM_ABSTRACT_LAYER.so", 0x3AE5E, 4,
            "mov.w r0,#0x3e80 = 16000 ms"),
    }

    source_refs = {
        "binding_probe_observed_only": source_ref("src/live-map.js", "observeProbeCandidate"),
        "binding_requires_native_report": source_ref("src/live-map.js", "|| (report.source != null && report.source !== 'native')) {"),
        "binding_n0_roundtrip": source_ref("src/app.js", "ELM 补做只读请求键 roundtrip 确认"),
        "restore_platform_persisted": source_ref("src/coder.js", "platform: p.platform || null"),
        "restore_uses_write_lid_bytes": source_ref("src/coder.js", "writeLidBytes(bk.lid, bk.writeSid, bk.platform)"),
        "actuator_measured_gate": source_ref("tools/build-actuators.py", "measured_ok = bool("),
        "actuator_runtime_modules": source_ref("tools/build-actuators.py", "row['runtimeModules'] = runtime_modules_for("),
        "actuator_platform_loader": source_ref("src/app.js", "loadActuatorDocForPlatform"),
        "actuator_context_filter": source_ref("src/actuator-context.js", "export function filterActuatorsForContext"),
        "seedkey_so_oracle": source_ref("tools/build-seedkey-provider-manifest.mjs", "seedkey-so-oracle-vectors.json"),
        "seedkey_oracle_exec": source_ref("tools/seedkey-so-oracle.py", "o = LibOracle()"),
        "calc_formula_vm": source_ref("tools/calc_formula_vm.py", "def compile_expression"),
        "calc_formula_runtime_dependency": source_ref("tools/calc_formula_vm.py", '"runtimeDependency": {'),
        "identity_formula_isolation": source_ref("src/identity-rules.js", "selectorFailure = { kind: 'formula'"),
        "write_proof_digest": source_ref("src/write-runtime-proof.js", "EXPECTED_FRAMES_SHA256"),
        "write_proof_adr": source_ref("docs/adr/0020-package-bound-runtime-write-proof.md", "包绑定写流运行证明"),
        "dtc_format12_decode": source_ref("src/dtc.js", "const codeBytes = fmt === 1 && entryLen === 3 ? 2 : fmt === 2 && entryLen === 4 ? 3 : 0;"),
        "dtc_request_evidence": source_ref("src/coder.js", "selectDtcReadRequest"),
        "dtc_request_table": source_ref("src/dtc-request.js", "familyDefaults"),
        "measure_all_platforms": source_ref("tools/build-package-runtime.py", "MEASURE_DIR = DATA / \"measure\""),
        "measure_compound_expand": source_ref("tools/build-package-runtime.py", "def expand_dstream_name"),
        "measure_platform_loader": source_ref("src/app.js", "loadMeasureDocForPlatform"),
        "measure_variant_filter": source_ref("src/measure-page.js", "export function filterMeasuresForContext"),
        "special_sequences_zero": source_ref("data/function-sequences.json", '"executable": 0'),
        "special_map_zero": source_ref("data/special-function-map.json", '"mapped": 0'),
        "service_session_evidence_wins": source_ref("src/coder.js", "Coder.prototype.sessionForService"),
        "service_full_oem_sequence": source_ref("src/coder.js", "if (useOemSequence) return this._enterByOemFrames(sess, opts);"),
        "routine2_reachable": source_ref("src/app.js", "const kind = sessionKindForFrame(raw);"),
        "runtime_variant_proof_gate": source_ref("src/schema.js", "if (runtimeVariantProofError(p)) return false;"),
        "runtime_relation_verify": source_ref("src/app.js", "verifyRuntimeRelation({"),
        "runtime_dsn_variant_copy": source_ref("src/app.js", "runtimeVariantVerified: true"),
        "autosearch_platform_target": source_ref("src/app.js", "dmeTargetForPlatform(platform)"),
        "autosearch_broadcast_first": source_ref("src/app.js", "const obd = await coder.readVinByObd()"),
        "kwp81_sendable": source_ref("src/oem-enter-frames.js", "0x2F, 0x2A, 0x81]);"),
        "kwp81_mock_positive": source_ref("src/mock-adapter.js", "KWP StartCommunication"),
        "registry_no_unresolved": source_ref("tools/verify-align431-evidence-registry.mjs", "NO_UNRESOLVED_ENTRIES"),
        "registry_quarantine_audit": source_ref("tools/audit-align431.mjs", "quarantinedByRegistry"),
        "programming_disabled_ui": source_ref("src/app.js", "真实执行未发布"),
        "programming_ir_generator": source_ref("tools/build-programming-ir.py", "def parse_lscwhl"),
        "programming_ir_state_machine": source_ref("src/programming-ir.js", "export async function runProgrammingStateMachine"),
        "programming_ir_gate": source_ref("tools/verify-programming-ir.mjs", "编程 IR / 状态机门禁"),
        "binding_adapter_confirm": source_ref("src/live-map.js", "export function confirmAdapterRequestKey"),
        "binding_adapter_app": source_ref("src/app.js", "confidence: 'adapter-bound', bindingConfirmed: true"),
        "binding_forced_roundtrip": source_ref("src/app.js", "!simActive && addr?.bindingConfirmed !== true"),
        "binding_source_gate": source_ref("src/app.js", "source === BINDING_SOURCE_NATIVE || source === BINDING_SOURCE_ADAPTER"),
        "binding_gate": source_ref("tools/verify-request-key-binding.mjs", "请求键绑定资格门禁"),
        "binding_key_spaces": source_ref("src/live-map.js", "export const REQUEST_KEY_PACKAGE_FLAGS = Object.freeze"),
        "binding_realcar_doc": source_ref("docs/realcar/2026-12-23-981-f01-binding-accept.md", "#29 / F-01 实车只读验收"),
        "binding_realcar_log": source_ref("docs/realcar/2026-12-23-981-f01-binding-accept.txt", "221409 → [7E8] 7F2212"),
        "write_domain_constant": source_ref("src/coder.js", "export const WRITE_DOMAIN = Object.freeze"),
        "write_domain_gate": source_ref("src/coder.js", "assertWriteRelease(operation = 'write', sid = null, domain = null)"),
        "write_domain_sid_map": source_ref("src/coder.js", "[0x34, WRITE_DOMAIN.PROGRAMMING]"),
        "write_domain_special_app": source_ref("src/app.js", "coder.assertWriteRelease('功能序列', null, WRITE_DOMAIN.SPECIAL)"),
        "write_domain_gate_test": source_ref("tools/verify-write-domain-gates.mjs", "写发布分域门禁"),
        "write_domain_adr": source_ref("docs/adr/0019-write-release-domains.md", "三个独立开关"),
    }

    rows = load_json(ROOT / "tools/align431-rows.json")
    all_rows = rows["baselineRows"] + rows["addedRows"]
    registry = load_json(ROOT / "data/align431-evidence-registry.json")

    catalog = load_json(ROOT / "data/models-catalog.json")["models"]
    model_variants = sum(
        len(mod.get("variants", []))
        for model in catalog.values() for mod in model.get("modules", [])
    )
    model_catalog_total = sum(model.get("total", 0) for model in catalog.values())

    coding_items = coding_ownership_required = coding_legacy_ambiguous = identity_records = 0
    for path in (ROOT / "data/models").glob("*/*.json"):
        doc = load_json(path)
        items = doc.get("items") or []
        coding_items += len(items)
        coding_ownership_required += sum(
            1 for item in items if item.get("ownershipRequired") is True
        )
        coding_legacy_ambiguous += sum(
            1 for item in items if item.get("modelAmbiguous") is True
        )
        identity_records += len(doc.get("identityRecords") or [])

    model_relations = load_json(ROOT / "data/model-variant-relations.json")
    relation_summary = model_relations.get("summary") or {}

    measure_doc = load_json(ROOT / "data/measure.json")
    measures = measure_doc["params"]
    measure_index = load_json(ROOT / "data/measure/index.json")
    measure_conflicts = defaultdict(set)
    measure_names = defaultdict(list)
    for item in measures:
        measure_conflicts[(item.get("platform"), item.get("module"), item.get("name"))].add(
            (
                item.get("variant"), item.get("pid"), item.get("readSid"),
                item.get("formulaId"), item.get("byte"), item.get("bit"),
                item.get("bitsize"), item.get("unitId"),
            )
        )
        measure_names[(item.get("platform"), item.get("module"), item.get("name"))].append(item)

    measure_recompute = {}
    for platform in sorted(p.name.removesuffix("_ALLDATA.BIN") for p in DECODED.glob("*_ALLDATA.BIN")):
        blob = (DECODED / f"{platform}_ALLDATA.BIN").read_bytes()
        parsed = builder.parse_measure_rows(platform, blob, "0" * 64, "0" * 64)
        supported = next((row for row in parsed if row.get("codecSupported")), None)
        measure_recompute[platform] = {
            "parsedRows": len(parsed),
            "codecSupportedRows": sum(1 for row in parsed if row.get("codecSupported")),
            "firstSupported": None if supported is None else {
                "module": supported.get("module"),
                "variant": supported.get("variant"),
                "name": supported.get("name"),
                "origin": supported.get("origin"),
            },
        }

    actuator = load_json(ROOT / "data/actuator.json")
    actuator_items = actuator["items"]
    act_index = load_json(ROOT / "data/actuator/index.json")
    actuator_drivable = [
        item for item in actuator_items
        if item.get("form") == "2f" and item.get("did") and item.get("driveDisabled") is not True
    ]

    function_sequences = load_json(ROOT / "data/function-sequences.json")
    special_map = load_json(ROOT / "data/special-function-map.json")
    special_functions = load_json(ROOT / "data/special-functions.json")

    identity = load_json(ROOT / "data/ident-rules.json")
    identity_formulas = identity["formulas"]
    identity_affected = []
    for platform, modules in identity["platforms"].items():
        for module, refs in modules.items():
            bad = []
            for ref in refs:
                record = identity["records"].get(ref) or {}
                for selector in record.get("selectors", []):
                    formula = identity_formulas.get(selector.get("formula")) or {}
                    supported = formula.get("identityRuleSupported", formula.get("codecSupported"))
                    if formula.get("ok") is not True or supported is not True:
                        bad.append({
                            "formula": selector.get("formula"),
                            "reason": formula.get("codecUnsupportedReason") or formula.get("reason") or "missing-formula",
                        })
            if bad:
                identity_affected.append({
                    "platform": platform,
                    "module": module,
                    "badFormulaCount": len(bad),
                    "sample": bad[:3],
                })

    seed_manifest = load_json(ROOT / "tools/seedkey-provider-manifest.json")
    seed_oracle = load_json(ROOT / "tools/seedkey-so-oracle-vectors.json")
    seed_vectors = [vector for provider in seed_manifest["providers"] for vector in provider["vectors"]]
    write_manifest = load_json(ROOT / "tools/write-expected-manifest.json")
    programming_ir = load_json(ROOT / "data/programming-ir.json")
    calc_vectors = load_json(ROOT / "tools/calc-formula-so-vectors.json")
    oem_stats = load_json(ROOT / "data/sysdata-comm.json")["stats"]
    models_sysids = load_json(ROOT / "data/all-model-sysids.json")["platforms"]
    auto_dme_sysids = {}
    for platform, entry in models_sysids.items():
        modules = entry.get("modules") or {}
        hit = next((name for name in modules if "DME" in name.upper() or "ECM" in name.upper()), None)
        if hit:
            auto_dme_sysids[platform] = {
                "module": hit,
                "sysId": modules[hit].get("sysId"),
            }

    evidence = {
        "schemaVersion": 1,
        "kind": "fullchain-zero-base-audit-evidence",
        "baseline": {
            "auditDate": "2026-12-22",
            "repoHead": "442a178e4fbacbc879756662830c896bc653768b",
            "branch": "develop",
        },
        "artifacts": artifacts,
        "rawBytes": raw_evidence,
        "sourceRefs": source_refs,
        "metrics": {
            "alignMatrix": {
                "rows": len(all_rows),
                "aRows": sum(1 for row in all_rows if row.get("verdict") == "A"),
                "registryEntries": len(registry["entries"]),
                "registryUnresolved": sum(1 for entry in registry["entries"] if entry.get("status") != "verified"),
                "gatePolicy": "registry gate fails when unresolved>0; audit marks associated rows quarantined",
            },
            "models": {
                "models": len(catalog),
                "modelCatalogVariants": model_variants,
                "modelCatalogCumulativeItems": model_catalog_total,
                "diskVariantFiles": len(list((ROOT / "data/models").glob("*/*.json"))),
                "diskCodingItems": coding_items,
                "diskCodingItemsOwnershipRequired": coding_ownership_required,
                "diskCodingItemsLegacyAmbiguous": coding_legacy_ambiguous,
                "diskIdentityRecords": identity_records,
                "relationModels": relation_summary.get("models"),
                "relationPlatformVerifiedModels": relation_summary.get("platformVerifiedModels"),
                "relationUnresolvedModels": relation_summary.get("unresolvedModels"),
                "relationVariants": relation_summary.get("variants"),
                "relationDsnLinkedVariants": relation_summary.get("dsnLinkedVariants"),
                "relationJobLinkedVariants": relation_summary.get("jobLinkedVariants"),
                "relationDirectStaticModelVariantEdges": relation_summary.get("directStaticModelVariantEdges"),
            },
            "measure": {
                "totalCount": sum(row["count"] for row in measure_index["platforms"].values()),
                "platforms": {p: row["count"] for p, row in measure_index["platforms"].items()},
                "codecSupported": sum(row["codecSupported"] for row in measure_index["platforms"].values()),
                "compoundExpanded": sum(row["compoundExpanded"] for row in measure_index["platforms"].values()),
                "compoundUnsupported": sum(1 for item in measures if item.get("codecUnsupportedReason") == "compound-subindex-record"),
                "legacy9x1Count": len(measures),
                "uiNameKeys": len(measure_conflicts),
                "conflictingSemanticKeys": sum(1 for value in measure_conflicts.values() if len({v[1:] for v in value}) > 1),
                "recomputedFromPackage": measure_recompute,
                "bcmHinten": {
                    "rows": len(measure_names.get(("9X1", "BCM_hinten", "x"), [])) if False else sum(1 for item in measures if item.get("module") == "BCM_hinten"),
                    "uniqueNames": len({item.get("name") for item in measures if item.get("module") == "BCM_hinten"}),
                    "uniquePids": len({item.get("pid") for item in measures if item.get("module") == "BCM_hinten"}),
                    "variants": len({item.get("variant") for item in measures if item.get("module") == "BCM_hinten"}),
                },
            },
            "actuator": {
                "count": len(actuator_items),
                "form": dict(Counter(item.get("form") for item in actuator_items)),
                "driveDisabled": sum(1 for item in actuator_items if item.get("driveDisabled") is True),
                "drivable2f": len(actuator_drivable),
                "drivable2fDefaultState": sum(1 for item in actuator_drivable if item.get("stateSrc") == "default"),
                "drivable2fMeasuredState": sum(1 for item in actuator_drivable if item.get("stateSrc") == "measured"),
                "itemsWithTopLevelPlatform": sum(1 for item in actuator_items if item.get("platform") is not None),
                "platformBlockIndex": act_index["platforms"],
            },
            "special": {
                "functionSymbols": function_sequences.get("count"),
                "executable": function_sequences.get("executable"),
                "menuFunctions": special_map.get("count"),
                "mapped": special_map.get("mapped"),
                "menuStatus": dict(Counter(item.get("status") for item in special_map.get("maps", []))),
                "routineIdVerifiedFalse": sum(1 for item in special_functions.get("functions", []) if item.get("routineIdVerified") is False),
            },
            "identity": {
                "platformModuleEntries": sum(len(modules) for modules in identity["platforms"].values()),
                "affectedModuleEntries": len(identity_affected),
                "affectedByPlatform": dict(Counter(row["platform"] for row in identity_affected)),
                "affectedSample": identity_affected[:25],
                "referencedFormulas": len(identity_formulas),
                "formulaStatus": dict(Counter(
                    formula.get("kind") or "missing" for formula in identity_formulas.values()
                )),
                "runtimeDependencies": [
                    {"formula": key, **formula["runtimeDependency"]}
                    for key, formula in sorted(identity_formulas.items())
                    if formula.get("runtimeDependency")
                ],
                "soOracleVectors": {
                    "expressions": len(calc_vectors.get("expressions") or []),
                    "sysp7f": len(calc_vectors.get("sysp7f") or []),
                    "sysp1a87": len(calc_vectors.get("sysp1a87") or []),
                    "md5": len((calc_vectors.get("md5") or {}).get("vectors") or []),
                },
                "gate": "tools/verify-calc-formula-vm.mjs",
            },
            "seedkey": {
                "providers": len(seed_manifest["providers"]),
                "unverifiable": len(seed_manifest["unverifiable"]),
                "seedWidthDeclarations": dict(Counter(",".join(map(str, p["seedWidths"])) for p in seed_manifest["providers"])),
                "vectorSeedLengths": dict(Counter(len(v["seed"]) // 2 for v in seed_vectors)),
                "oracleProviders": len(seed_oracle.get("providers") or {}),
                "oracleVectors": sum(len(row.get("vectors") or []) for row in (seed_oracle.get("providers") or {}).values()),
                "oracleKind": "unicorn-so-replay + unicorn-so-replay-security-model-state",
            },
            "writeProof": {
                "scenarioCount": len(write_manifest.get("scenarios") or {}),
                "frameCount": sum(len(v or []) for v in (write_manifest.get("scenarios") or {}).values()),
                "recordCaseCount": len(write_manifest.get("recordCases") or {}),
                "writeItems": (write_manifest.get("recordCoverage") or {}).get("writeItems"),
                "recordClasses": sorted((write_manifest.get("recordCoverage") or {}).get("classes") or {}),
                "fixedLid": write_manifest.get("fixedTestInput", {}).get("lid"),
            },
            "oemSessionStats": oem_stats,
            "programmingFlashDatasets": len(list(V2458.glob("*_FLASHCMDS.BIN"))),
            "programmingIR": {
                "artifacts": len(programming_ir["artifacts"]),
                "members": programming_ir["summary"]["members"],
                "parsed": programming_ir["summary"]["parsed"],
                "quarantined": programming_ir["summary"]["quarantined"],
                "rules": programming_ir["summary"]["rules"],
                "actions": programming_ir["summary"]["actions"],
                "diagServices": programming_ir["summary"]["diagServices"],
                "soExports": len(programming_ir["programmingSo"]["exports"]),
                "templates": len(programming_ir["programmingSo"]["templates"]),
                "realExecutionEnabled": programming_ir["programmingSo"]["stateMachine"]["ourDesign"]["realExecutionEnabled"],
            },
            "autoSearchDmeSysIds": auto_dme_sysids,
            "modelVariantOwnership": {
                "allCodingItemsRequireOwnership": coding_items == coding_ownership_required,
                "legacyModelAmbiguousItems": coding_legacy_ambiguous,
                "directStaticModelVariantEdges": relation_summary.get("directStaticModelVariantEdges"),
                "runtimeDsnProofRequired": True,
            },
            "writeReleaseDomains": {
                "switches": {"writeRelease": "coding", "specialWriteRelease": "special", "programmingWriteRelease": "programming"},
                "defaults": {"coding": False, "special": False, "programming": False},
                "crossDomainRejects": ["2e-as-special", "31-as-coding", "34-as-special"],
                "securityAccessRequiresExplicitDomain": ["0x17", "0x27"],
                "specialEntryBeforeFirstFrame": True,
                "mockOfflineOnly": True,
            },
        },
        "findings": [
            {
                "id": "F-01", "severity": "P0", "topic": "address-binding", "status": "fixed-realcar-readonly-accepted",
                "summary": "Native 0x100359 uxth==1 remains a distinct proof. ELM/serial establishes a separately named OUR_DESIGN adapter-request-key-roundtrip only when the request key comes from a package truth/commCat10 row, ATSH/ATCRA acknowledge, 221409 is observed, and the real frameId equals rx. n==0/table/measured cannot bypass it; probe-only observed records never claim native binding. The 2026-12-23 981 Cayman read-only run accepted DME measured 0x7E0/0x7E8 and BCM_hinten 0x70D/0x777, exposed and fixed the package request-key normalization gaps, and now canonicalizes all 1709 declared runtime keys across 0x0030/0xFF60/0xFF00/0x0010 plus explicit low16-padded 0x0000 forms while 238 null-key rows remain fail-closed. The gate reports 25/25 and business-log write requests are zero. Coder.writeRelease remains false.",
                "rawEvidence": ["link_n0_branch", "link_probe_loop", "link_binding_command"],
                "sourceEvidence": ["binding_adapter_confirm", "binding_adapter_app", "binding_forced_roundtrip", "binding_source_gate", "binding_gate", "binding_key_spaces", "binding_realcar_doc", "binding_realcar_log"],
            },
            {
                "id": "F-02", "severity": "P0", "topic": "restore-9x7-lid", "status": "fixed",
                "summary": "Backups persist platform; restore and readback use writeLidBytes(), including 9X7 0x0A->0x04 and LID>=0x100 two-byte encoding.",
                "rawEvidence": ["readwrite_9x7_lid_rules"],
                "sourceEvidence": ["restore_platform_persisted", "restore_uses_write_lid_bytes"],
            },
            {
                "id": "F-03", "severity": "P0", "topic": "actuator-invented-state", "status": "fixed",
                "summary": "Default FF000000 drive states are disabled; catalog is generated for all 8 unique ALL_ACTINFO blocks and runtime projects only current platform/module/variant.",
                "rawEvidence": ["all_actinfo_index"],
                "sourceEvidence": ["actuator_measured_gate", "actuator_runtime_modules", "actuator_platform_loader", "actuator_context_filter"],
            },
            {
                "id": "F-04", "severity": "P0", "topic": "seedkey-proof-chain", "status": "fixed",
                "summary": "204 providers / 1208 vectors are replayed from SO machine code in Unicorn and cross-checked against JS. All 57 DRIVELINKS-used modes and 3 unique mode 0x1D per-ECU states are bound; mode 0x2c/0x36 XOR-const-post formula mismatches were corrected. Only proven 4-byte seeds are declared; legacy algo A/9x7GW, algo B/9x7GW, unsupported widths and mode 0x00 remain fail-closed.",
                "rawEvidence": [],
                "sourceEvidence": ["seedkey_so_oracle", "seedkey_oracle_exec"],
            },
            {
                "id": "F-05", "severity": "P0", "topic": "write-proof-coverage", "status": "fixed",
                "summary": "Runtime proof covers 18 scenarios / 141 frames and all 5 write-record shapes across 818674 writable items: UDS 2E DID16, KWP 3B LID8 (read 21/1A), 9X7 3B wide LID and 9X7 3B 0x0A->0x04, with short/segmented/long data, batch and restore transactions. Independent .so copy mutation and record-level mutations turn binding red; Coder.writeRelease remains false.",
                "sourceEvidence": ["write_proof_digest", "write_proof_adr"],
            },
            {
                "id": "F-06", "severity": "P1", "topic": "dtc-chain", "status": "partial",
                "summary": "Format 1/2 descriptor layouts now decode; request selection uses GAG observed frames plus exact SYS_DATA frames. DTCF 0xff001407/0xff000619 are callbacks, not wire requests. Exact per-sysId clear records are absent, so fallback remains evidence-labeled.",
                "rawEvidence": ["dtcf_command_ids", "dtcf_second_command", "dtcf_descriptor_dispatch", "dtc_read_uds_gag", "dtc_read_kwp_gag", "dtc_clear_gag"],
                "sourceEvidence": ["dtc_format12_decode", "dtc_request_evidence", "dtc_request_table"],
            },
            {
                "id": "F-07", "severity": "P1", "topic": "measurement-chain", "status": "fixed",
                "summary": "Measurement IR covers all 14 platforms, expands DSTREAM SubIndexNum composites, and projects UI rows to the confirmed/selected variant.",
                "sourceEvidence": ["measure_all_platforms", "measure_compound_expand", "measure_platform_loader", "measure_variant_filter"],
            },
            {
                "id": "F-08", "severity": "P1", "topic": "special-functions", "status": "open",
                "summary": "All 1595 symbols and 67 menus remain quarantined/non-executable while package contains callable SPECF functions and templates. The #25 release-domain gate is fixed: coding/special/programming switches default false and cannot authorize each other, 17/27 require an explicit domain, and special entry points fail before the first diagnostic frame. F-08 control-flow closure remains open.",
                "domainGate": "fixed",
                "rawEvidence": ["specf_tip_function", "specf_session_stream"],
                "sourceEvidence": ["special_sequences_zero", "special_map_zero", "arch_special_687_claim", "write_domain_constant", "write_domain_gate", "write_domain_sid_map", "write_domain_special_app", "write_domain_gate_test", "write_domain_adr"],
            },
            {
                "id": "F-09", "severity": "P1", "topic": "identity-formulas", "status": "fixed",
                "summary": "All 107 DSN-referenced formulas compile to a bounded CALC/SYSP VM; 789/789 platform-module entries have formula support, SO replay vectors pass, and unsupported formulas isolate a record or selector instead of aborting the platform. 0x8F000002 retains an explicit runtime-command input (03022123).",
                "rawEvidence": ["calc_ascii", "calc_so_vectors"],
                "sourceEvidence": ["calc_formula_vm", "identity_formula_isolation", "calc_formula_runtime_dependency"],
            },
            {
                "id": "F-10", "severity": "P1", "topic": "service-session-dispatch", "status": "fixed",
                "summary": "Per-sysId SYS_DATA evidence wins for all service kinds; ordinary service entry runs full OEM sequence; function sequences with explicit 10xx are replayed verbatim and 10 4F maps to routine2.",
                "rawEvidence": ["specf_session_stream", "specf_session_alt"],
                "sourceEvidence": ["service_session_evidence_wins", "service_full_oem_sequence", "routine2_reachable"],
            },
            {
                "id": "F-11", "severity": "P1", "topic": "model-ownership-write-gate", "status": "fixed",
                "summary": "MENU+SYSP proves model-platform; ALLDATA proves platform-module-variant-record; DSN/JOB provide runtime selectors. Static records use explicit platform-domain ownership and remain fail-closed until the current ECU DSN proof matches the relation graph.",
                "rawEvidence": ["dsn_eps_rule", "dsn_eps_valueset"],
                "sourceEvidence": ["runtime_variant_proof_gate", "runtime_relation_verify", "runtime_dsn_variant_copy"],
            },
            {
                "id": "F-12", "severity": "P1", "topic": "autosearch-sysid", "status": "fixed",
                "summary": "Auto-search first reads broadcast VIN, derives platform, then selects package-proven platform DME sysId and comm cat=0x10 CAN pair; unknown/absent platform evidence fails closed.",
                "sourceEvidence": ["autosearch_platform_target", "autosearch_broadcast_first"],
            },
            {
                "id": "F-13", "severity": "P1", "topic": "kwp-81-dropped", "status": "fixed",
                "summary": "0x81 KWP StartCommunication is explicitly sendable and validated against positive response C1 before 1A identification.",
                "rawEvidence": ["sysdata_0101_comm", "gag_0101_81", "gag_0101_1a9a"],
                "sourceEvidence": ["kwp81_sendable", "kwp81_mock_positive"],
            },
            {
                "id": "F-14", "severity": "P1", "topic": "gate-false-green", "status": "fixed",
                "summary": "All 14 unresolved registry entries were resolved to package coordinates; registry gate now fails on any unresolved entry and audit quarantines associated rows.",
                "sourceEvidence": ["registry_no_unresolved", "registry_quarantine_audit"],
            },
            {
                "id": "F-15", "severity": "P1", "topic": "programming-chain", "status": "fixed-offline-only",
                "summary": "All 11 LSCWHL FLASHCMDS artifacts (1526 members, 3089 rules, 1409 actions, 28378 diag services) and 5 programming SO exports are byte-bound in the IR. An offline-replay Pre->Erase/Flash->Post state machine passes positive, cleanup and negative vectors. Four malformed XML members are quarantined at line 775 column 50; real ECU programming remains disabled.",
                "rawEvidence": ["programming_entry", "programming_pre_templates", "programming_flash_templates", "programming_security_header", "programming_flashcmds_header"],
                "sourceEvidence": ["programming_disabled_ui", "programming_ir_generator", "programming_ir_state_machine", "programming_ir_gate"],
            },
        ],
    }

    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(evidence, ensure_ascii=False, indent=1, sort_keys=True) + "\n", encoding="utf-8")
    print(f"wrote {OUT.relative_to(ROOT)}")
    print(json.dumps(evidence["metrics"], ensure_ascii=False, indent=1)[:1200])


if __name__ == "__main__":
    main()
