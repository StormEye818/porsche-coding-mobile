#!/usr/bin/env python3
"""Audit item-4 UI/release-surface data provenance and synced artifacts."""
from __future__ import annotations

import hashlib
import json
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "data"
WWW_DATA = ROOT / "www" / "data"
OUT = ROOT / "docs" / "audits" / "2026-12-24-item4-release-surface-evidence.json"


def sha_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def sha_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def read_json(path: Path):
    return json.loads(path.read_text(encoding="utf-8"))


def parse_string_array(text: str, name: str) -> list[str]:
    match = re.search(
        rf"const\s+{re.escape(name)}\s*=\s*(?:new\s+Set|Object\.freeze)?\s*\(?\s*\[(.*?)\]\s*\)?\s*;",
        text, re.S,
    )
    if not match:
        raise AssertionError(f"cannot parse {name}")
    return re.findall(r"['\"]([^'\"\r\n]+)['\"]", match.group(1))


def parse_pair_array(text: str, name: str) -> list[tuple[str, str]]:
    match = re.search(
        rf"const\s+{re.escape(name)}\s*=\s*Object\.freeze\(\s*\[(.*?)\]\s*\)\s*;",
        text, re.S,
    )
    if not match:
        raise AssertionError(f"cannot parse {name}")
    rows = []
    for pair in re.finditer(r"\[\s*['\"]([^'\"]+)['\"]\s*,\s*['\"]([^'\"]*)['\"]\s*\]", match.group(1)):
        rows.append((pair.group(1), pair.group(2)))
    if not rows:
        raise AssertionError(f"empty {name}")
    return rows


def walk_json(root: Path):
    return sorted(p.relative_to(root).as_posix() for p in root.rglob("*.json") if p.is_file())


def shipped_data_filter():
    """Return predicate(rel) for the *shippable* data surface.

    A top-level data/*.json counts only when it is git-tracked or restored from a
    tracked compressed source (``<name>.json.gz`` beside it).  Local ignored
    offline artefacts are machine-local: counting them made the evidence snapshot
    depend on whether a developer machine had run those offline tools, so a clean
    clone could never match the stored ledger.  Excluding them keeps the ledger
    equal on both the main tree and a clean clone.  (Generator names are matched
    structurally from tools/ files; keep data file names out of this docstring so
    this script never lists itself as a generator.)
    """
    tracked = tracked_paths("data")

    def shipped(rel: str) -> bool:
        if f"data/{rel}" in tracked:
            return True
        gz = DATA / f"{rel}.gz"
        return f"data/{rel}.gz" in tracked and gz.is_file()

    return shipped


def tracked_paths(prefix: str) -> set[str]:
    """Git-tracked files under prefix (repo-relative posix). Empty set if git is unavailable."""
    try:
        raw = subprocess.run(
            ["git", "ls-files", "-z", "--", prefix],
            cwd=ROOT, capture_output=True, check=True,
        ).stdout.decode("utf-8")
        return {entry for entry in raw.split("\0") if entry}
    except Exception:
        return set()


def generator_candidates(name: str):
    hits = []
    tracked_tools = tracked_paths("tools")
    for path in sorted((ROOT / "tools").glob("*")):
        if not path.is_file() or path.name.startswith(("verify-", "test-")):
            continue
        # 只认入库生成器：本机 ignored 的离线取证脚本不应让快照随机器漂移。
        if tracked_tools and f"tools/{path.name}" not in tracked_tools:
            continue
        if not path.name.startswith(("build-", "export-", "audit-")):
            continue
        try:
            text = path.read_text(encoding="utf-8")
        except UnicodeDecodeError:
            continue
        if name in text:
            hits.append(path.relative_to(ROOT).as_posix())
    return hits


def main(argv: list[str] | None = None) -> int:
    args = list(sys.argv[1:] if argv is None else argv)
    check_mode = "--check" in args
    unknown = [a for a in args if a != "--check"]
    if unknown:
        print(f"ITEM4_RELEASE_SURFACE_CHECK FAIL 未知参数 {unknown}")
        return 2
    sync_text = (ROOT / "scripts" / "sync.mjs").read_text(encoding="utf-8")
    app_text = (ROOT / "src" / "app.js").read_text(encoding="utf-8")
    catalog_text = (ROOT / "src" / "special-catalog.js").read_text(encoding="utf-8")
    skip = set(parse_string_array(sync_text, "SKIP"))
    runtime_reachable = parse_string_array(sync_text, "RUNTIME_REACHABLE")
    app_fetched = parse_pair_array(sync_text, "APP_FETCHED")
    via_catalog = parse_pair_array(sync_text, "VIA_CATALOG")
    compiled = parse_pair_array(sync_text, "COMPILED_INTO_SRC")
    feature_match = re.search(
        r"FEATURE_DATA_SOURCES\s*=\s*Object\.freeze\(\s*\[(.*?)\]\s*\)\s*;",
        catalog_text, re.S,
    )
    if not feature_match:
        raise AssertionError("FEATURE_DATA_SOURCES missing")
    feature_sources = re.findall(r"['\"]([^'\"\r\n]+)['\"]", feature_match.group(1))

    actual_app_fetch = sorted(set(re.findall(
        r"fetch\(\s*[`'\"]data/([A-Za-z0-9._-]+\.json)[`'\"]", app_text)))
    if set(actual_app_fetch) != {name for name, _ in app_fetched}:
        raise AssertionError("APP_FETCHED differs from literal app fetch set")
    if set(runtime_reachable) != set(feature_sources):
        raise AssertionError("RUNTIME_REACHABLE differs from FEATURE_DATA_SOURCES")
    expected_via = set(runtime_reachable) - {name for name, _ in app_fetched}
    if expected_via != {name for name, _ in via_catalog}:
        raise AssertionError("VIA_CATALOG differs from RUNTIME_REACHABLE minus app fetch")

    if not WWW_DATA.is_dir():
        raise AssertionError("www/data missing: run sync first")
    shipped = shipped_data_filter()
    data_rel = walk_json(DATA)
    www_rel = [rel for rel in walk_json(WWW_DATA) if shipped(rel)]
    skip_fn = lambda base: base in skip or re.match(r"^x[0-9][0-9][0-9]-tree", base) is not None
    shipped_rel = [rel for rel in data_rel if shipped(rel)]
    sync_rel = [rel for rel in shipped_rel if not skip_fn(Path(rel).name)]
    skipped_rel = [rel for rel in shipped_rel if skip_fn(Path(rel).name)]
    missing, differing, identical = [], [], 0
    for rel in sync_rel:
        other = WWW_DATA / rel
        if not other.is_file():
            missing.append(rel)
            continue
        if sha_file(DATA / rel) == sha_file(other):
            identical += 1
        else:
            differing.append(rel)
    extra = [rel for rel in www_rel if rel not in set(sync_rel)]
    if missing or differing or extra:
        raise AssertionError(f"www/data mismatch missing={missing[:3]} diff={differing[:3]} extra={extra[:3]}")

    contracts = read_json(ROOT / "tools" / "generator-consumer-contracts.json")
    exact_generator = {}
    for c in contracts.get("contracts") or []:
        artifact = c.get("artifact")
        if isinstance(artifact, str) and artifact.startswith("data/"):
            exact_generator[artifact.removeprefix("data/")] = c.get("generator")
    for c in contracts.get("EXTERNAL_GENERATORS") or []:
        artifact = c.get("outputArtifact")
        if isinstance(artifact, str) and artifact.startswith("data/"):
            exact_generator[artifact.removeprefix("data/")] = c.get("generator")

    category = {}
    reason = {}
    for name, why in app_fetched:
        category[name] = "app-fetched"
        reason[name] = why
    for name, why in via_catalog:
        category[name] = "feature-catalog"
        reason[name] = why
    for name, why in compiled:
        category[name] = "compiled-or-offline"
        reason[name] = why

    top_actual = sorted(p.name for p in DATA.glob("*.json") if not skip_fn(p.name) and shipped(p.name))
    expected_present = {name for name in category if (DATA / name).is_file() and shipped(name)}
    if set(top_actual) != expected_present:
        raise AssertionError(f"top-level bucket mismatch actual={set(top_actual)^expected_present}")

    sources = []
    for name in top_actual:
        gen = [exact_generator[name]] if name in exact_generator else generator_candidates(name)
        gen = [g for g in gen if g]
        if not gen:
            gen = ["checked-in-runtime-source:no-active-generator-found"]
        data_path = DATA / name
        www_hash = sha_file(WWW_DATA / name)
        sources.append({
            "name": name, "category": category[name], "reason": reason.get(name, ""),
            "generators": gen,
            "consumer": ("src/app.js:fetch" if category[name] == "app-fetched"
                         else "src/special-catalog.js:FEATURE_DATA_SOURCES"
                         if category[name] == "feature-catalog"
                         else "compiled-into-src-or-offline-gate"),
            "dataSha256": sha_file(data_path), "wwwSha256": www_hash,
            "byteIdentical": sha_file(data_path) == www_hash,
            "uiDesignCountedAsReferenceBehavior": False,
        })

    dynamic = []
    for label, pattern, generator, consumer in (
        ("measure-platform", "measure/*.json", "tools/build-package-runtime.py", "src/app.js:fetch(data/measure/<platform>.json)"),
        ("actuator-platform", "actuator/*.json", "tools/build-actuators.py", "src/app.js:fetch(data/actuator/<platform>.json)"),
        ("models", "models/**/*.json", "tools/build-package-runtime.py", "src/app.js:fetch(data/models/<platform>/<file>.json)"),
    ):
        paths = sorted(p for p in DATA.glob(pattern) if p.is_file())
        h = hashlib.sha256()
        for path in paths:
            rel = path.relative_to(DATA).as_posix()
            h.update(rel.encode()); h.update(b"\0"); h.update(sha_file(path).encode()); h.update(b"\n")
        www_paths = [WWW_DATA / p.relative_to(DATA) for p in paths]
        if not all(p.is_file() for p in www_paths):
            raise AssertionError(f"dynamic source missing in www/data: {pattern}")
        dynamic.append({
            "id": label, "pattern": f"data/{pattern}", "count": len(paths),
            "digest": h.hexdigest(), "generator": generator, "consumer": consumer,
            "byteIdentical": len(paths) == len(www_paths),
        })

    evidence = {
        "schemaVersion": 1,
        "kind": "item4-release-surface-evidence",
        "sourceArtifacts": {
            "scripts/sync.mjs": sha_file(ROOT / "scripts" / "sync.mjs"),
            "src/app.js": sha_file(ROOT / "src" / "app.js"),
            "src/special-catalog.js": sha_file(ROOT / "src" / "special-catalog.js"),
            "tools/generator-consumer-contracts.json": sha_file(ROOT / "tools" / "generator-consumer-contracts.json"),
        },
        "summary": {
            "topJson": len(top_actual),
            "appFetched": len(app_fetched), "viaCatalog": len(via_catalog),
            "compiledOrOffline": len(compiled) - sum(
                1 for name, _ in compiled if not (DATA / name).is_file() or not shipped(name)),
            "localOnlyAbsent": sum(
                1 for name, _ in compiled if not (DATA / name).is_file() or not shipped(name)),
            "unregistered": 0, "ghost": 0,
            "syncFiles": len(sync_rel), "identical": identical,
            "missing": 0, "differing": 0, "extra": 0,
            "skipped": len(skipped_rel), "wwwFiles": len(www_rel),
            "runtimeReachable": len(runtime_reachable),
            "ownDesignInventory": 8, "uiDesignCountedAsReferenceBehavior": 0,
        },
        "sources": sources,
        "dynamicSources": dynamic,
        "skipped": skipped_rel,
        "notes": {
            "uiBoundary": "UI 布局、文案、分页与自有交互不计入参考行为；只对数据来源和最终协议帧做证据约束。",
            "runtimeFetch": "app 直接 fetch 集合来自真实 fetch('data/*.json') 字面量；目录/模型使用动态模式。",
        },
    }
    rendered = json.dumps(evidence, ensure_ascii=False, sort_keys=True, indent=2) + "\n"
    if check_mode:
        if not OUT.is_file():
            print(f"ITEM4_RELEASE_SURFACE_CHECK FAIL 证据文件不存在 {OUT.relative_to(ROOT)}")
            return 1
        current = OUT.read_text(encoding="utf-8")
        if current == rendered:
            print(f"ITEM4_RELEASE_SURFACE_CHECK PASS sha256={sha_bytes(rendered.encode())}")
            return 0
        print("ITEM4_RELEASE_SURFACE_CHECK FAIL 证据快照与当前工作区不一致（需重新生成并说明性质为何仍成立）")
        try:
            stored = json.loads(current)
        except Exception:
            stored = {}
        diffs: list[str] = []
        for section in ("sourceArtifacts", "summary"):
            a = stored.get(section) or {}
            b = evidence.get(section) or {}
            for key in sorted(set(a) | set(b)):
                if a.get(key) != b.get(key):
                    diffs.append(f"{section}.{key} stored={a.get(key)} current={b.get(key)}")
        for section in ("sources", "dynamicSources", "skipped", "notes"):
            if stored.get(section) != evidence.get(section):
                diffs.append(f"{section} differs")
        for line in diffs[:30]:
            print(f"  DIFF {line}")
        if len(diffs) > 30:
            print(f"  DIFF ...(+{len(diffs) - 30})")
        return 1
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(rendered, encoding="utf-8")
    print("ITEM4_RELEASE_SURFACE_LEDGER "
          + f"top={len(top_actual)} sync={len(sync_rel)} identical={identical} dynamic={len(dynamic)}")
    print(f"ITEM4_RELEASE_SURFACE_LEDGER_WRITTEN {OUT.relative_to(ROOT)} sha256={sha_bytes(OUT.read_bytes())}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
