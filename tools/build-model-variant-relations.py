#!/usr/bin/env python3
"""Build the byte-traceable model/platform/module/variant relation graph.

The 431 package keeps three different ownership scopes:

* ``MENU.BIN`` + ``libPORSCHE_SYSP.so`` bind a model label to a platform;
* ``*_ALLDATA.BIN`` binds a platform to modules, variants and records;
* ``DSN.BIN`` and the decoded ``JOB.BIN`` session database select a variant at
  runtime from the ECU identity / part number.

No package structure contains a unique static ``model -> variant`` edge.  This
generator records that boundary explicitly and links every platform variant to
its ALLDATA coordinates plus the exact DSN/JOB runtime selectors.  It does not
invent a default model/variant relation when one is absent.

Usage:
  python3 tools/build-model-variant-relations.py
  python3 tools/build-model-variant-relations.py --check
"""
from __future__ import annotations

import argparse
import hashlib
import json
import re
import struct
import sys
from collections import defaultdict
from pathlib import Path

from package_ir import text_by_id
from reference_paths import reference_file

ROOT = Path(__file__).resolve().parents[1]
DATA = ROOT / "data"
CATALOG = DATA / "models-catalog.json"
BINDINGS = DATA / "model-bindings.json"
IDENT_RULES = DATA / "ident-rules.json"
OUT = DATA / "model-variant-relations.json"

DBUSER_RE = re.compile(r'<DBUSER\s+Value="([^"]*)"\s*>')
ECU_RE = re.compile(r'<ECU\b([^>]*)>')
ATTR_PART_RE = re.compile(r'\bPARTNUMBER="([^"]*)"')
VALUE_RE = re.compile(r'<VALUE\s+Value="([^"]*)"\s*/>')
ECU_REF_RE = re.compile(r'<ECU-REF\s+Value="([^"]*)"\s*/>')


def sha256(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as src:
        for chunk in iter(lambda: src.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def sha256_bytes(blob: bytes) -> str:
    return hashlib.sha256(blob).hexdigest()


def relation_key(platform: str, module: str, variant: str) -> str:
    return json.dumps([platform, module, variant], ensure_ascii=False,
                      separators=(",", ":"))


def model_key(model: str) -> str:
    return json.dumps([model], ensure_ascii=False, separators=(",", ":"))


def jsonable_offset(value, length: int) -> dict:
    return {
        "decodedOffset": value,
        "decodedOffsetHex": f"0x{value:X}",
        "rawOffset": value + 30,
        "rawOffsetHex": f"0x{value + 30:X}",
        "length": length,
    }


def parse_menu_node(blob: bytes, offset: int) -> dict | None:
    if offset < 0 or offset + 0x23 > len(blob):
        return None
    total = struct.unpack_from("<H", blob, offset)[0]
    count = blob[offset + 0x22]
    if total < 0x23 or offset + total > len(blob) or total != 0x23 + 4 * count:
        return None
    text_id = struct.unpack_from("<I", blob, offset + 6)[0]
    children = [
        struct.unpack_from("<I", blob, offset + 0x23 + 4 * index)[0]
        for index in range(count)
    ]
    raw = blob[offset:offset + total]
    tx = text_by_id(text_id)
    return {
        "offset": offset,
        "offsetHex": f"0x{offset:X}",
        "length": total,
        "sha256": sha256_bytes(raw),
        "textId": text_id,
        "textIdHex": f"0x{text_id:08X}",
        "text": tx.get("text") if tx else None,
        "ecu": blob[offset + 0x20],
        "family": blob[offset + 0x21],
        "childCount": count,
        "children": children,
    }


def menu_selection(menu: bytes, binding: dict) -> dict:
    node = parse_menu_node(menu, int(binding["menuNode"]["offset"]))
    if not node:
        return {"parsed": False, "reason": "model-node-invalid"}
    selectors = []
    for child in node["children"]:
        parsed = parse_menu_node(menu, child)
        if parsed and parsed.get("text") == "系统选择":
            selectors.append(parsed)
    return {
        "parsed": True,
        "modelNode": node,
        "systemSelectors": selectors,
        "selectorCount": len(selectors),
    }


def parse_job_sections(raw: bytes) -> list[dict]:
    text = raw.decode("latin1")
    starts = list(DBUSER_RE.finditer(text))
    sections = []
    for index, match in enumerate(starts):
        start = match.start()
        end = starts[index + 1].start() if index + 1 < len(starts) else len(text)
        body = text[start:end]
        sections.append({
            "dbuserId": match.group(1),
            "index": index,
            "offset": start,
            "offsetHex": f"0x{start:X}",
            "length": end - start,
            "sha256": sha256_bytes(body.encode("latin1")),
        })
    return sections


def parse_job_ecus(raw: bytes, sections: list[dict]) -> list[dict]:
    text = raw.decode("latin1")
    rows = []
    for section in sections:
        start = section["offset"]
        end = start + section["length"]
        body = text[start:end]
        for match in ECU_RE.finditer(body):
            attrs = match.group(1)
            attrs_start = start + match.start(1)
            open_start = start + match.start()
            close = body.find("</ECU>", match.end())
            if close < 0:
                continue
            ecu_body = body[match.end():close]
            part_match = ATTR_PART_RE.search(attrs)
            part_number = part_match.group(1) if part_match else ""
            part_offset = (attrs_start + part_match.start(1)) if part_match else None
            refs_match_start = match.end()
            refs = []
            for ref in ECU_REF_RE.finditer(ecu_body):
                refs.append({
                    "value": ref.group(1),
                    "offset": start + refs_match_start + ref.start(1),
                    "offsetHex": f"0x{start + refs_match_start + ref.start(1):X}",
                })
            hw_block = re.search(r"<HWPartNo>(.*?)</HWPartNo>", ecu_body, re.S)
            hw_val = VALUE_RE.search(hw_block.group(1)) if hw_block else None
            ver_block = re.search(r"<HWVersion>(.*?)</HWVersion>", ecu_body, re.S)
            ver_val = VALUE_RE.search(ver_block.group(1)) if ver_block else None
            rows.append({
                "dbuserId": section["dbuserId"],
                "sectionOffset": start,
                "ecuOffset": open_start,
                "ecuOffsetHex": f"0x{open_start:X}",
                "partNumber": part_number,
                "partNumberOffset": part_offset,
                "partNumberOffsetHex": (
                    f"0x{part_offset:X}" if part_offset is not None else None
                ),
                "hwPartNo": hw_val.group(1) if hw_val else "",
                "hwVersion": ver_val.group(1) if ver_val else "",
                "refs": refs,
            })
    return rows


def collect_dsn_links(rules: dict, known: set[tuple[str, str, str]]) -> tuple[dict, dict]:
    ref_scopes: dict[str, list[tuple[str, str]]] = defaultdict(list)
    for platform, modules in (rules.get("platforms") or {}).items():
        key_platform = str(platform).upper()
        for module, refs in (modules or {}).items():
            for ref in refs or []:
                ref_scopes[str(ref)].append((key_platform, module))

    formulas = rules.get("formulas") or {}
    links: dict[tuple[str, str, str], list[dict]] = defaultdict(list)
    stats = {
        "referencedRecords": 0,
        "catalogLinks": 0,
        "unlinkedVariantNames": 0,
        "unsupportedFormulaLinks": 0,
    }
    used_records = set()
    for ref, record in (rules.get("records") or {}).items():
        scopes = ref_scopes.get(str(ref), [])
        if not scopes:
            continue
        selectors = record.get("selectors") or []
        selector_rows = []
        unsupported = []
        for selector in selectors:
            formula_ref = selector.get("formula")
            formula = formulas.get(str(formula_ref)) if formula_ref is not None else None
            supported = bool(
                formula
                and formula.get("ok") is not False
                and formula.get("identityRuleSupported", formula.get("codecSupported")) is True
            )
            selector_rows.append({
                "sid": selector.get("sid"),
                "did": selector.get("did"),
                "request": selector.get("request"),
                "byteOffset": selector.get("byteOffset"),
                "bitOffset": selector.get("bitOffset"),
                "formula": formula_ref,
                "formulaSupported": supported,
            })
            if not supported:
                unsupported.append(formula_ref)
        for variant in record.get("variants") or []:
            variant_name = variant.get("name")
            for platform, module in scopes:
                relation = (platform, module, variant_name)
                if relation not in known:
                    stats["unlinkedVariantNames"] += 1
                    continue
                ptr = int(str(ref), 16)
                links[relation].append({
                    "recordRef": str(ref),
                    "decodedOffset": ptr,
                    "decodedOffsetHex": f"0x{ptr:X}",
                    "rawOffset": ptr + 30,
                    "rawOffsetHex": f"0x{ptr + 30:X}",
                    "rules": list(variant.get("rules") or []),
                    "selectors": selector_rows,
                    "formulaUnsupported": unsupported,
                })
                stats["catalogLinks"] += 1
                if unsupported:
                    stats["unsupportedFormulaLinks"] += 1
                used_records.add(str(ref))
    stats["referencedRecords"] = len(used_records)
    return links, stats


def collect_job_links(job_ecus: list[dict], platforms: set[str],
                      known: set[tuple[str, str, str]]) -> tuple[dict, dict, dict]:
    links: dict[tuple[str, str, str], list[str]] = defaultdict(list)
    records = {}
    stats = {
        "decodedEcuRecords": len(job_ecus),
        "matchedEcuRecords": 0,
        "catalogLinks": 0,
        "unmappedSections": [],
    }
    seen_sections = set()
    for ecu in job_ecus:
        dbuser = ecu["dbuserId"]
        seen_sections.add(dbuser)
        if dbuser not in platforms:
            continue
        refs = ecu.get("refs") or []
        if len(refs) < 2:
            continue
        module = refs[0]["value"]
        for variant_ref in refs[1:]:
            variant = variant_ref["value"]
            relation = (dbuser, module, variant)
            if relation not in known:
                continue
            record_id = (
                f"JOB@{ecu['ecuOffsetHex']}/"
                f"{variant_ref['offsetHex']}"
            )
            records[record_id] = {
                "id": record_id,
                "dbuserId": dbuser,
                "sectionOffset": ecu["sectionOffset"],
                "ecuOffset": ecu["ecuOffset"],
                "ecuOffsetHex": ecu["ecuOffsetHex"],
                "partNumber": ecu.get("partNumber") or "",
                "partNumberOffset": ecu.get("partNumberOffset"),
                "partNumberOffsetHex": ecu.get("partNumberOffsetHex"),
                "hwPartNo": ecu.get("hwPartNo") or "",
                "hwVersion": ecu.get("hwVersion") or "",
                "module": module,
                "moduleRefOffset": refs[0]["offset"],
                "moduleRefOffsetHex": refs[0]["offsetHex"],
                "variant": variant,
                "variantRefOffset": variant_ref["offset"],
                "variantRefOffsetHex": variant_ref["offsetHex"],
            }
            if record_id not in links[relation]:
                links[relation].append(record_id)
                stats["catalogLinks"] += 1
    stats["matchedEcuRecords"] = len(records)
    stats["unmappedSections"] = sorted(seen_sections - platforms)
    return links, records, stats


def origin_coverage(records: list[dict], artifact_sha: str, member: str,
                    decoded_size: int) -> tuple[dict, list[str]]:
    raw_offsets = []
    decoded_offsets = []
    errors = []
    for index, record in enumerate(records):
        origin = record.get("origin")
        if not isinstance(origin, dict):
            errors.append(f"record[{index}] missing origin")
            continue
        raw_offset = origin.get("rawOffset")
        decoded_offset = origin.get("decodedOffset")
        raw_length = origin.get("rawLength")
        if origin.get("artifactSha256") != artifact_sha:
            errors.append(f"record[{index}] artifact sha mismatch")
        if origin.get("member") != member:
            errors.append(f"record[{index}] member mismatch")
        if not isinstance(raw_offset, int) or not isinstance(decoded_offset, int):
            errors.append(f"record[{index}] offset type")
            continue
        if raw_offset != decoded_offset + 30:
            errors.append(f"record[{index}] raw/decoded offset mismatch")
        if decoded_offset < 0 or decoded_offset >= decoded_size:
            errors.append(f"record[{index}] decoded offset out of range")
        if not isinstance(raw_length, int) or raw_length <= 0:
            errors.append(f"record[{index}] invalid length")
        elif decoded_offset + raw_length > decoded_size:
            errors.append(f"record[{index}] record out of range")
        raw_offsets.append(raw_offset)
        decoded_offsets.append(decoded_offset)
    return {
        "count": len(records),
        "withOrigin": len(raw_offsets),
        "missing": len(records) - len(raw_offsets),
        "complete": len(errors) == 0,
        "rawOffsetMin": min(raw_offsets) if raw_offsets else None,
        "rawOffsetMax": max(raw_offsets) if raw_offsets else None,
        "decodedOffsetMin": min(decoded_offsets) if decoded_offsets else None,
        "decodedOffsetMax": max(decoded_offsets) if decoded_offsets else None,
    }, errors


def build_document() -> tuple[dict, list[str]]:
    errors: list[str] = []
    catalog = json.loads(CATALOG.read_text(encoding="utf-8"))
    bindings = json.loads(BINDINGS.read_text(encoding="utf-8"))
    rules = json.loads(IDENT_RULES.read_text(encoding="utf-8"))
    menu_path = Path(reference_file("porche-v24.58", "V24.58", "MENU.BIN"))
    job_raw_path = Path(reference_file("porche-v24.58", "V24.58", "JOB.BIN"))
    job_dec_path = Path(reference_file("decoded", "JOB.BIN"))
    dsn_raw_path = Path(reference_file("porche-v24.58", "V24.58", "DSN.BIN"))
    dsn_dec_path = Path(reference_file("decoded", "DSN.BIN"))
    menu = menu_path.read_bytes()
    job_raw = job_raw_path.read_bytes()
    job_dec = job_dec_path.read_bytes()
    dsn_raw = dsn_raw_path.read_bytes()
    dsn_dec = dsn_dec_path.read_bytes()

    # One canonical platform catalogue; every model sharing a platform must
    # expose exactly the same platform-owned module/variant set.
    platform_modules: dict[str, dict[str, dict]] = {}
    platform_reference_model: dict[str, str] = {}
    for model_name, row in (catalog.get("models") or {}).items():
        platform = row.get("platform")
        if not row.get("modules"):
            continue
        sig = {
            (module.get("module"), variant.get("name"), variant.get("url"))
            for module in row.get("modules", [])
            for variant in module.get("variants", [])
        }
        if platform not in platform_modules:
            platform_modules[platform] = {
                module["module"]: module for module in row.get("modules", [])
            }
            platform_reference_model[platform] = model_name
        else:
            existing = {
                (module.get("module"), variant.get("name"), variant.get("url"))
                for module in platform_modules[platform].values()
                for variant in module.get("variants", [])
            }
            if sig != existing:
                errors.append(f"{model_name}: platform {platform} variant set differs")

    known = {
        (platform, module_name, variant["name"])
        for platform, modules in platform_modules.items()
        for module_name, module in modules.items()
        for variant in module.get("variants", [])
    }
    dsn_links, dsn_stats = collect_dsn_links(rules, known)
    job_sections = parse_job_sections(job_dec)
    job_ecus = parse_job_ecus(job_dec, job_sections)
    job_links, job_records, job_stats = collect_job_links(
        job_ecus, set(platform_modules), known,
    )

    decoded_dir = Path(reference_file("decoded", "DSN.BIN")).parent
    platforms_out: dict[str, dict] = {}
    coding_total = 0
    identity_total = 0
    variant_total = 0
    module_total = 0
    dsn_linked_variants = 0
    job_linked_variants = 0

    for platform, modules in sorted(platform_modules.items()):
        platform_models = sorted(
            model for model, row in (catalog.get("models") or {}).items()
            if row.get("platform") == platform and row.get("status") == "verified"
        )
        artifact = None
        modules_out = {}
        decoded_path = decoded_dir / f"{platform}_ALLDATA.BIN"
        decoded_size = decoded_path.stat().st_size
        for module_name, module in sorted(modules.items()):
            variants_out = {}
            for variant in sorted(module.get("variants", []), key=lambda x: x["name"]):
                url = variant["url"]
                file_path = ROOT / url
                raw_file = file_path.read_bytes()
                payload = json.loads(raw_file)
                file_sha = sha256_bytes(raw_file)
                if file_sha != variant.get("payloadSha256"):
                    errors.append(f"{url}: payload sha mismatch")
                if payload.get("schemaVersion") != 5:
                    errors.append(f"{url}: schemaVersion != 5")
                ownership = payload.get("ownership") or {}
                expected_key = relation_key(platform, module_name, variant["name"])
                if ownership.get("relationKey") != expected_key:
                    errors.append(f"{url}: ownership relationKey mismatch")
                if payload.get("ownershipRequired") is not True:
                    errors.append(f"{url}: ownershipRequired is not true")
                provenance = payload.get("provenance") or {}
                if artifact is None:
                    artifact = {
                        "member": provenance.get("member"),
                        "decodedMember": f"decoded/{platform}_ALLDATA.BIN",
                        "artifactSha256": provenance.get("artifactSha256"),
                        "decodedSha256": provenance.get("decodedSha256"),
                        "rawContainerHeaderBytes": provenance.get("rawContainerHeaderBytes"),
                        "decode": provenance.get("decode"),
                        "containerVerified": provenance.get("containerVerified"),
                        "deviceIdArtifactSha256": provenance.get("deviceIdArtifactSha256"),
                        "keyRodataOffset": provenance.get("keyRodataOffset"),
                        "keyRodataLength": provenance.get("keyRodataLength"),
                    }
                art_sha = artifact["artifactSha256"]
                coding = payload.get("items") or []
                identity = payload.get("identityRecords") or []
                coding_cov, coding_errors = origin_coverage(
                    coding, art_sha, f"{platform}_ALLDATA.BIN", decoded_size,
                )
                identity_cov, identity_errors = origin_coverage(
                    identity, art_sha, f"{platform}_ALLDATA.BIN", decoded_size,
                )
                errors.extend(f"{url}: {message}" for message in coding_errors[:3])
                errors.extend(f"{url}: {message}" for message in identity_errors[:3])
                if len(coding) != variant.get("count"):
                    errors.append(f"{url}: coding count mismatch")
                if len(identity) != variant.get("identityCount"):
                    errors.append(f"{url}: identity count mismatch")
                for record in coding:
                    if record.get("ownershipRequired") is not True:
                        errors.append(f"{url}: coding record lacks ownershipRequired")
                        break
                relation = (platform, module_name, variant["name"])
                dsn_refs = dsn_links.get(relation, [])
                job_refs = job_links.get(relation, [])
                if dsn_refs:
                    dsn_linked_variants += 1
                if job_refs:
                    job_linked_variants += 1
                variants_out[variant["name"]] = {
                    "relationKey": expected_key,
                    "file": url,
                    "sha256": file_sha,
                    "schemaVersion": payload.get("schemaVersion"),
                    "ownership": ownership,
                    "provenance": provenance,
                    "records": {
                        "coding": coding_cov,
                        "identity": identity_cov,
                        "codingOriginPath": f"{url}#items[].origin",
                        "identityOriginPath": f"{url}#identityRecords[].origin",
                    },
                    "runtimeSelectors": {
                        "dsn": dsn_refs,
                        "job": job_refs,
                    },
                }
                coding_total += len(coding)
                identity_total += len(identity)
                variant_total += 1
            modules_out[module_name] = {
                "platform": platform,
                "module": module_name,
                "variantCount": len(variants_out),
                "variants": variants_out,
            }
            module_total += 1
        platforms_out[platform] = {
            "artifact": artifact,
            "models": platform_models,
            "moduleCount": len(modules_out),
            "variantCount": sum(row["variantCount"] for row in modules_out.values()),
            "modules": modules_out,
        }

    models_out = {}
    selector_groups = defaultdict(list)
    for model_name, binding in bindings.get("models", {}).items():
        selection = menu_selection(menu, binding)
        selectors = selection.get("systemSelectors") or []
        selector_offset = selectors[0]["offset"] if len(selectors) == 1 else None
        if selector_offset is not None:
            selector_groups[(binding.get("platform"), selector_offset)].append(model_name)
        models_out[model_name] = {
            "platform": binding.get("platform"),
            "platformOwnership": {
                "status": "verified" if binding.get("status") == "verified" else "unresolved",
                "reason": binding.get("reason"),
                "evidence": binding.get("evidence") or [],
            },
            "menuSelection": selection,
            "variantOwnership": {
                "status": (
                    "platform-candidate-set-runtime-selected"
                    if binding.get("platform") else "blocked-platform-ownership"
                ),
                "reasonCode": (
                    "package-relations-are-platform-and-runtime-scoped"
                    if binding.get("platform") else "model-platform-unverified"
                ),
                "directStaticVariantEdges": [],
            },
        }
    for model_name, row in models_out.items():
        platform = row["platform"]
        selectors = row["menuSelection"].get("systemSelectors") or []
        if len(selectors) == 1:
            peers = selector_groups[(platform, selectors[0]["offset"])]
            row["variantOwnership"]["sharedSystemSelectorModels"] = sorted(peers)
            row["variantOwnership"]["platformVariantCandidates"] = (
                platforms_out.get(platform, {}).get("variantCount", 0)
            )

    unresolved_models = sorted(
        name for name, row in models_out.items()
        if row["platformOwnership"]["status"] != "verified"
    )
    verified_models = len(models_out) - len(unresolved_models)
    document = {
        "schemaVersion": 1,
        "kind": "model-variant-relations",
        "source": (
            "MENU.BIN + libPORSCHE_SYSP model/platform bindings + *_ALLDATA.BIN "
            "module/variant/record tables + DSN.BIN identity rules + decoded JOB.BIN selectors"
        ),
        "artifacts": {
            "modelBindings": {
                "file": "data/model-bindings.json",
                "sha256": sha256(BINDINGS),
                "size": BINDINGS.stat().st_size,
            },
            "identRules": {
                "file": "data/ident-rules.json",
                "sha256": sha256(IDENT_RULES),
                "size": IDENT_RULES.stat().st_size,
            },
            "menu": {
                "member": "MENU.BIN",
                "sha256": sha256_bytes(menu),
                "size": len(menu),
                "coordinateSpace": "raw",
            },
            "job": {
                "member": "JOB.BIN",
                "rawSha256": sha256_bytes(job_raw),
                "rawSize": len(job_raw),
                "decodedSha256": sha256_bytes(job_dec),
                "decodedSize": len(job_dec),
                "decodedMember": "decoded/JOB.BIN",
                "decode": "AES-128-CBC package container; coordinates are decoded offsets",
                "coordinateSpace": "decoded",
            },
            "dsn": {
                "member": "DSN.BIN",
                "rawSha256": sha256_bytes(dsn_raw),
                "rawSize": len(dsn_raw),
                "decodedSha256": sha256_bytes(dsn_dec),
                "decodedSize": len(dsn_dec),
                "rawContainerHeaderBytes": 30,
                "coordinateSpace": "decoded+30",
            },
        },
        "semantics": {
            "modelPlatform": "verified only by exact SYSP model key + MENU node + platform string",
            "platformModuleVariant": "owned by one platform ALLDATA artifact",
            "modelVariant": "not encoded as a unique static edge; selected at runtime by exact DSN identity or JOB part number",
            "record": "belongs to exactly one platform/module/variant and retains per-row raw/decoded origin",
            "writeEligibility": "verified model platform + platform variant record + exact runtime variant proof; Coder.writeRelease remains false",
        },
        "summary": {
            "models": len(models_out),
            "platformVerifiedModels": verified_models,
            "unresolvedModels": unresolved_models,
            "platforms": len(platforms_out),
            "modules": module_total,
            "variants": variant_total,
            "codingRecords": coding_total,
            "identityRecords": identity_total,
            "directStaticModelVariantEdges": 0,
            "dsnLinkedVariants": dsn_linked_variants,
            "jobLinkedVariants": job_linked_variants,
            "dsn": dsn_stats,
            "job": job_stats,
        },
        "models": models_out,
        "platforms": platforms_out,
        "jobRecords": job_records,
        "recompute": [
            "python3 tools/export-model-bindings.py",
            "python3 tools/build-ident-rules.py",
            "NODE_OPTIONS='' python3 tools/build-package-runtime.py",
            "python3 tools/build-model-variant-relations.py",
            "node tools/verify-model-variant-relations.mjs",
        ],
    }
    return document, errors


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args()
    document, errors = build_document()
    if errors:
        print(f"relation validation failed: {len(errors)} errors", file=sys.stderr)
        for message in errors[:20]:
            print(f"  - {message}", file=sys.stderr)
        raise SystemExit(1)
    text = json.dumps(document, ensure_ascii=False, separators=(",", ":")) + "\n"
    if args.check:
        if not OUT.exists() or OUT.read_text(encoding="utf-8") != text:
            raise SystemExit(f"{OUT.relative_to(ROOT)} is stale; rerun this generator")
        print(f"{OUT.relative_to(ROOT)} is current")
        return
    OUT.write_text(text, encoding="utf-8")
    summary = document["summary"]
    print(
        f"wrote {OUT.relative_to(ROOT)}: models={summary['models']} "
        f"(verified={summary['platformVerifiedModels']}, "
        f"unresolved={len(summary['unresolvedModels'])}) "
        f"variants={summary['variants']} coding={summary['codingRecords']} "
        f"identity={summary['identityRecords']} dsn={summary['dsnLinkedVariants']} "
        f"job={summary['jobLinkedVariants']}"
    )


if __name__ == "__main__":
    main()
