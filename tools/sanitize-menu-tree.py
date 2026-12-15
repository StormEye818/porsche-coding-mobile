#!/usr/bin/env python3
"""Make menu-tree-v3 variant-neutral so stale model copies cannot leak.

P1-02/P1-06: coding items depend on the vehicle-selected variant.  The old
tree embedded thousands of item IDs generated from per-model copies, including
IDs from variants that are not proven to belong to the current vehicle.  The
runtime already resolves items from the selected platform/variant file in
data/models; keeping those stale IDs only creates a second, contradictory
source of truth.

This generator removes embedded itemIds and records the resolution rule.  It
does not touch package menu text, system/module membership, or source counts.
"""
from __future__ import annotations

import json
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
PATH = ROOT / "data" / "menu-tree-v3.json"


def strip_node(node: dict) -> int:
    removed = 0
    if isinstance(node.get("itemIds"), list):
        removed += len(node["itemIds"])
        node["itemIds"] = []
        node.pop("itemIdsSource", None)
    return removed


def walk(value, counts: list[int]) -> None:
    if isinstance(value, dict):
        counts[0] += strip_node(value)
        for child in value.values():
            walk(child, counts)
    elif isinstance(value, list):
        for child in value:
            walk(child, counts)


def main() -> None:
    doc = json.loads(PATH.read_text(encoding="utf-8"))
    counts = [0]
    walk(doc, counts)
    doc.pop("itemIdsBackfill", None)
    doc["runtimeItemPolicy"] = {
        "itemIdsEmbedded": False,
        "resolution": (
            "After ECU identity selects a platform/variant, load items from "
            "data/models/<platform>/<module>__<variant>.json; no model copied "
            "coding IDs are stored in the menu tree."
        ),
        "removedStaleItemIds": counts[0],
    }
    PATH.write_text(
        json.dumps(doc, ensure_ascii=False, separators=(",", ":")) + "\n",
        encoding="utf-8",
    )
    print(f"removed {counts[0]} stale menu itemIds; menu tree is variant-neutral")


if __name__ == "__main__":
    main()
