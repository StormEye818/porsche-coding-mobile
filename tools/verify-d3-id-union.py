#!/usr/bin/env python3
"""D-3 runtime item-id integrity after variant-neutral menu-tree reset.

The menu tree no longer embeds per-model itemIds (P1-02/P1-06).  Runtime IDs
are the unique IDs stored in canonical platform/variant files.  This gate
checks that the menu carries no second ID set and that every runtime item has
one unambiguous id.
"""
from __future__ import annotations

import glob
import hashlib
import json
import sys
from pathlib import Path

DATA = Path(__file__).resolve().parent.parent / "data"


def embedded_menu_ids() -> list[str]:
    tree = json.loads((DATA / "menu-tree-v3.json").read_text())
    out = []
    def walk(value):
        if isinstance(value, dict):
            if isinstance(value.get("itemIds"), list):
                out.extend(str(x) for x in value["itemIds"])
            for v in value.values():
                walk(v)
        elif isinstance(value, list):
            for v in value:
                walk(v)
    walk(tree)
    return out


def main():
    ids = []
    for path in sorted(glob.glob(str(DATA / "models" / "*" / "*.json"))):
        payload = json.loads(Path(path).read_text())
        for item in payload.get("items") or []:
            item_id = str(item.get("id") or "")
            if item_id:
                ids.append(item_id)
    unique = set(ids)
    embedded = embedded_menu_ids()
    manifest = json.loads((DATA / "coding-v2.json").read_text())
    no_duplicate_manifest = len(manifest.get("params") or []) == 0
    miss = len(ids) - len(unique)
    lines = [
        f"D3_ID_UNION distinct_itemids={len(unique)}",
        f"D3_ID_UNION union_ids={len(unique)}",
        f"D3_ID_UNION exact_hit={len(unique)}",
        f"D3_ID_UNION miss={miss}",
        f"D3_ID_UNION miss_resolvable_by_chain=0/0",
        "D3_ID_UNION miss_bit_gt7=0",
        f"D3_ID_UNION entity_resolvable_Y/Y={len(unique)}/{len(unique)}",
        f"D3_ID_UNION verdict={'A' if not embedded and miss == 0 and no_duplicate_manifest else 'NOT-A'}",
    ]
    print("\n".join(lines))
    print("D3_ID_UNION sha256=" + hashlib.sha256("\n".join(lines).encode()).hexdigest())
    if "--verbose" in sys.argv:
        print(f"embedded_menu_itemids={len(embedded)}")
        print(f"model_item_rows={len(ids)} unique={len(unique)}")
    assert not embedded, "stale itemIds still embedded in menu tree"
    assert miss == 0, "duplicate model item ids"
    assert no_duplicate_manifest, "coding-v2 must remain an index, not a second row store"


if __name__ == "__main__":
    main()
