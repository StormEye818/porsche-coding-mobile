#!/usr/bin/env node
/** generator-contract 的 gateCommand 只收 node 入口；透传到独立 Python 原始 BIN 对账器。 */
import { spawnSync } from 'node:child_process';
const r = spawnSync('python3', ['tools/verify-drivelinks-v3-completeness.py'], { stdio: 'inherit' });
process.exit(r.status === null ? 1 : r.status);
