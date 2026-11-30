import { existsSync } from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const handoffRoot = path.resolve(repoRoot, "..");
const decompRoot = path.join(handoffRoot, "03-decompiled");
const rawDir = path.join(
  handoffRoot,
  "02-431-original",
  "porche-v24.58",
  "V24.58",
);

if (!existsSync(path.join(decompRoot, "tools", "verify_03.py"))) {
  if (process.env.PC_REQUIRE_03_DECOMPILED === "1") {
    console.error("03_DECOMPILED_REQUIRED_BUT_MISSING");
    process.exit(1);
  }
  console.log("03_DECOMPILED_SKIP sibling handoff package is not present");
  process.exit(0);
}

const result = spawnSync(
  "python3",
  [
    path.join(decompRoot, "tools", "verify_03.py"),
    "--root",
    decompRoot,
    "--raw-dir",
    rawDir,
    "--mode",
    "all",
  ],
  { stdio: "inherit" },
);

if (result.error) {
  console.error(`03_DECOMPILED_EXEC_ERROR ${result.error.message}`);
  process.exit(1);
}
process.exit(result.status ?? 1);
