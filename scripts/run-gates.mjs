#!/usr/bin/env node
/**
 * run-gates.mjs — 门禁统一执行器（替代单行 `&&` 串行链）。
 *
 * 设计目标（2026-12-31 QA 机制评审行动 3）：
 *   - 步骤表唯一真值：scripts/gate-steps.json（步骤=登记表，顺序在表里）；
 *   - 失败不中断：逐条执行并继续收集，末尾汇总 pass/fail/skipped/耗时与未通过清单；
 *   - 每个步骤打机器行：`GATE <index> <status> exit=<code> duration_ms=<ms> id=<id>`；
 *   - Python 门禁环境：运行前把仓库 `.venv/bin` 预置到 PATH，等效原 `PATH="$PWD/.venv/bin:$PATH"`；
 *   - 参考包两档验收：步骤可标 `requires:"e0"`；无参考包且非严格档→显式 SKIP，
 *     严格档（ALIGN431_REQUIRE_LOCAL_ASSETS=1）→ FAIL。
 *
 * 用法：
 *   node scripts/run-gates.mjs                  # 跑全部步骤
 *   node scripts/run-gates.mjs --list           # 只列步骤表
 *   node scripts/run-gates.mjs --only <substr>  # 只跑 id 含 substr 的步骤（调试用）
 *
 * 退出码：0=全部 PASS（或允许的 SKIP）；1=任一 FAIL/启动错误/被信号中止。
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveReferenceRoot } from '../tools/reference-paths.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url)).replace(/\/$/, '');
const STEPS_FILE = join(ROOT, 'scripts', 'gate-steps.json');
const STRICT = /^(1|true|yes)$/i.test(String(process.env.ALIGN431_REQUIRE_LOCAL_ASSETS || ''));

const argv = process.argv.slice(2);
const stepsDoc = JSON.parse(readFileSync(STEPS_FILE, 'utf8'));
const allSteps = Array.isArray(stepsDoc.steps) ? stepsDoc.steps : [];

if (argv.includes('--help') || argv.includes('-h')) {
  console.log('用法: node scripts/run-gates.mjs [--list] [--only <substr>]');
  process.exit(0);
}
if (argv.includes('--list')) {
  allSteps.forEach((s, i) => {
    console.log(`GATE_STEP ${String(i + 1).padStart(3, '0')} ${s.id}${s.requires ? ` requires=${s.requires}` : ''} :: ${s.cmd}`);
  });
  process.exit(0);
}
let steps = allSteps;
let onlyNeedle = null;
if (argv.includes('--only')) {
  const at = argv.indexOf('--only');
  const needle = String(argv[at + 1] || '');
  if (!needle || needle.startsWith('--')) {
    console.log('FAIL --only 缺少步骤 id 子串（不退化为跑全部步骤）');
    process.exit(1);
  }
  onlyNeedle = needle;
  steps = allSteps.filter((s) => s.id.includes(needle));
  if (steps.length === 0) { console.log(`FAIL --only ${needle} 未匹配任何步骤`); process.exit(1); }
}
const scope = onlyNeedle === null ? 'full' : 'subset';

// 参考包两档检测：E0_FULL = 参考根存在且 decoded/ALL_ACTINFO.BIN 可读；否则 E0_ABSENT。
const refRoot = resolveReferenceRoot();
const e0Present = Boolean(refRoot) && existsSync(join(refRoot, 'decoded', 'ALL_ACTINFO.BIN'));
const acceptanceMode = e0Present ? 'E0_FULL' : 'E0_ABSENT';

const venvBin = join(ROOT, '.venv', 'bin');
const basePath = process.env.PATH || '';
const env = {
  ...process.env,
  PATH: existsSync(venvBin) ? `${venvBin}${delimiter}${basePath}` : basePath,
};

console.log(`GATES_START steps=${steps.length} total_declared=${allSteps.length} scope=${scope}`
  + ` only=${onlyNeedle === null ? '-' : onlyNeedle}`
  + ` acceptance_mode=${acceptanceMode} strict=${STRICT ? 1 : 0}`
  + ` byte_checks=${e0Present ? 'enabled' : 'not_verified'} steps_file=scripts/gate-steps.json`);
if (scope !== 'full') {
  console.log(`GATES_SCOPE subset：仅执行 ${steps.length}/${allSteps.length} 步，输出不得当作全链验收结论`);
}

const started = Date.now();
const results = [];
for (let i = 0; i < steps.length; i++) {
  const step = steps[i];
  const tag = `[gate ${i + 1}/${steps.length}]`;
  if (step.requires === 'e0' && !e0Present) {
    const status = STRICT ? 'FAIL' : 'SKIP';
    const extra = STRICT ? 'reason=requires-e0-absent-strict' : 'reason=no-e0-package';
    console.log(`${tag} ${status} exit=- duration_ms=0 id=${step.id} ${extra}`);
    results.push({ id: step.id, status, ms: 0, exit: null });
    continue;
  }
  const t0 = Date.now();
  const r = spawnSync(step.cmd, { cwd: ROOT, shell: true, env, stdio: 'inherit' });
  const ms = Date.now() - t0;
  let status;
  let exit;
  if (r.error) { status = 'FAIL'; exit = -1; }
  else if (r.status === null) { status = 'FAIL'; exit = -2; } // 被信号中止不得当作通过
  else { exit = r.status; status = r.status === 0 ? 'PASS' : 'FAIL'; }
  console.log(`${tag} ${status} exit=${exit} duration_ms=${ms} id=${step.id}`
    + (r.signal ? ` signal=${r.signal}` : ''));
  results.push({ id: step.id, status, ms, exit });
}

const totalMs = Date.now() - started;
const failed = results.filter((r) => r.status === 'FAIL');
const skipped = results.filter((r) => r.status === 'SKIP');
const passed = results.filter((r) => r.status === 'PASS');
console.log(`GATES_SUMMARY total=${results.length} total_declared=${allSteps.length} scope=${scope}`
  + ` only=${onlyNeedle === null ? '-' : onlyNeedle}`
  + ` passed=${passed.length} failed=${failed.length}`
  + ` skipped=${skipped.length} duration_ms=${totalMs} acceptance_mode=${acceptanceMode} strict=${STRICT ? 1 : 0}`
  + ` byte_checks=${e0Present ? 'enabled' : 'not_verified'}`);
if (failed.length) console.log(`GATES_FAILED ${failed.map((r) => r.id).join(',')}`);
if (skipped.length) console.log(`GATES_SKIPPED ${skipped.map((r) => r.id).join(',')}`);
console.log(`GATES_RESULT ${failed.length ? 'FAIL' : 'PASS'}`);
process.exit(failed.length ? 1 : 0);
