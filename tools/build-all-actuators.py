#!/usr/bin/env python3
"""Build the actuator catalog for every unique ALL_ACTINFO platform block.

The 9X1 catalog remains at data/actuator.json for compatibility.  Other blocks
are written to data/actuator/<block>.json, with a small index in
data/actuator/index.json.  Duplicate header entries that point to the same
block offset are built once.
"""
from __future__ import annotations

import hashlib
import importlib.util
import json
import os
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
TOOLS = ROOT / "tools"
sys.path.insert(0, str(TOOLS))

from reference_paths import reference_file  # noqa: E402

spec = importlib.util.spec_from_file_location("build_actuators", TOOLS / "build-actuators.py")
ba = importlib.util.module_from_spec(spec)
spec.loader.exec_module(ba)

OUT_DIR = ROOT / "data" / "actuator"
INDEX = OUT_DIR / "index.json"


def sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def main() -> None:
    blob_path = reference_file("decoded", "ALL_ACTINFO.BIN")
    blocks, _ = ba.parse_index(blob_path.read_bytes())
    unique = {}
    for block in blocks:
        unique.setdefault(block["ptr"], block["name"])
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    platforms = {}
    for ptr, name in sorted(unique.items()):
        out = ROOT / "data" / "actuator.json" if name == "9x1" else OUT_DIR / f"{name.lower()}.json"
        env = os.environ.copy()
        env["ACTUATOR_BLOCK"] = name
        env["ACTUATOR_OUT"] = str(out)
        subprocess.run([sys.executable, str(TOOLS / "build-actuators.py")], check=True, env=env)
        doc = json.loads(out.read_text(encoding="utf-8"))
        platforms[name.upper()] = {
            "block": name,
            "blockOffset": ptr,
            "file": out.relative_to(ROOT).as_posix(),
            "count": doc.get("count", len(doc.get("items") or [])),
            "sha256": sha256(out),
        }
    INDEX.write_text(json.dumps({
        "schemaVersion": 1,
        "kind": "actuator-index",
        "source": "ALL_ACTINFO.BIN unique platform blocks",
        "platforms": platforms,
    }, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    print(f"actuator-index: {len(platforms)} unique blocks "
          + ", ".join(f"{k}={v['count']}" for k, v in platforms.items()))


if __name__ == "__main__":
    main()
