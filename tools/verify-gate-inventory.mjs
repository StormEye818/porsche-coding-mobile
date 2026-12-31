#!/usr/bin/env node
/**
 * verify-gate-inventory.mjs — 门禁清单登记门禁。
 *
 * 规则（2026-12-31 QA 机制评审行动 3）：
 *   1. tools/ 下每个 `verify-*` 脚本（.mjs/.js/.py）必须在门禁登记表
 *      scripts/gate-steps.json 或 package.json scripts 或其它门禁/契约文件里被引用；
 *      不允许“写了 verify-* 但没人跑”的孤儿门禁。
 *   2. scripts/gate-steps.json 中每条 `node tools/...` / `python3 tools/...` 步骤的
 *      脚本文件必须存在；每个 step.id 必须唯一。
 *   3. 步骤表不能为空，且至少包含 sync 与 audit:align431。
 *
 * 机器行：`GATE_INVENTORY verifyScripts=<n> bound=<n> unbound=0 steps=<n>`
 *        + `GATE_INVENTORY_PASS|FAIL`
 * 退出码：0=通过，1=任一项不满足。
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url)).replace(/\/$/, '');
const failures = [];
const fail = (msg) => { failures.push(msg); console.log(`FAIL ${msg}`); };

const stepsDoc = JSON.parse(readFileSync(join(ROOT, 'scripts', 'gate-steps.json'), 'utf8'));
const steps = Array.isArray(stepsDoc.steps) ? stepsDoc.steps : [];

/* ─────────── 1. 步骤表自检 ─────────── */
const ids = new Set();
const cmds = [];
for (const s of steps) {
  if (!s || typeof s.id !== 'string' || !s.id) { fail(`step 缺 id: ${JSON.stringify(s)}`); continue; }
  if (ids.has(s.id)) fail(`step id 重复: ${s.id}`);
  ids.add(s.id);
  if (typeof s.cmd !== 'string' || !s.cmd) { fail(`step ${s.id} 缺 cmd`); continue; }
  cmds.push(s.cmd);
  const m = /^(?:node|python3)\s+(tools\/[^\s]+)/.exec(s.cmd);
  if (m) {
    if (!existsSync(join(ROOT, m[1]))) fail(`step ${s.id} 指向的脚本不存在: ${m[1]}`);
  }
}
if (steps.length === 0) fail('步骤表为空');
if (!cmds.some((c) => c.includes('npm run sync'))) fail('步骤表缺少 npm run sync');
if (!cmds.some((c) => c.includes('audit:align431'))) fail('步骤表缺少 audit:align431');

/* ─────────── 2. 组装引用池 ─────────── */
const poolFiles = ['package.json', 'scripts/gate-steps.json'];
for (const dir of ['scripts', 'tools']) {
  for (const name of readdirSync(join(ROOT, dir))) {
    if (dir === 'tools' && /^verify-/.test(name)) continue; // verify-* 自身不算引用
    if (!/\.(mjs|js|json|py|sh)$/.test(name)) continue;
    poolFiles.push(`${dir}/${name}`);
  }
}
const pool = poolFiles
  .filter((rel) => existsSync(join(ROOT, rel)))
  .map((rel) => ({ rel, text: readFileSync(join(ROOT, rel), 'utf8') }));

const verifyFiles = readdirSync(join(ROOT, 'tools'))
  .filter((n) => /^verify-.*\.(mjs|js|py)$/.test(n))
  .sort();

const unbound = [];
for (const name of verifyFiles) {
  const bound = pool.some(({ rel, text }) => {
    // 只把「文件名以独立标识出现」当作引用，避免子串误命中
    const esc = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(`(^|[^A-Za-z0-9._-])${esc}([^A-Za-z0-9._-]|$)`);
    return re.test(text);
  }) || cmds.some((c) => c.includes(`tools/${name}`));
  if (!bound) unbound.push(name);
}
for (const name of unbound) fail(`UNBOUND_GATE 孤儿门禁未被任何登记表/门禁引用: tools/${name}`);

const bound = verifyFiles.length - unbound.length;
console.log(`GATE_INVENTORY verifyScripts=${verifyFiles.length} bound=${bound} unbound=${unbound.length}`
  + ` steps=${steps.length} poolFiles=${pool.length}`);
if (failures.length) {
  console.log(`GATE_INVENTORY_FAIL failed=${failures.length}`);
  process.exit(1);
}
console.log('GATE_INVENTORY_PASS');
process.exit(0);
