#!/usr/bin/env node
/**
 * 确保仓库自带的 Python venv 可用（含 capstone/unicorn）。
 *
 * 交接包会在不同机器间同步，.venv 内的 python 软链是创建机器的绝对路径，
 * 换机后可能失效。本脚本只做三件事，全部路径相对仓库根解析，无硬编码：
 *   1. 探测 .venv 的 python 能否 import capstone + unicorn → 能则直接通过；
 *   2. 失效则重建：优先 uv venv，退回 python3 -m venv；
 *   3. 安装依赖并复验，仍失败则退出码 1。
 *
 * 用法：node scripts/ensure-python-venv.mjs
 * npm test 链首会自动调用；也可单独运行。
 */
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(dirname(dirname(import.meta.url)));
const IS_WIN = process.platform === 'win32';
const VENV_DIR = join(ROOT, '.venv');
const VENV_PY = IS_WIN ? join(VENV_DIR, 'Scripts', 'python.exe') : join(VENV_DIR, 'bin', 'python3');
// 版本口径：以仓库根 pyproject.toml 为单一事实来源（capstone>=5.0,<6、
// unicorn>=2.1,<3、requires-python>=3.12）；有 uv 时走 uv sync（生成 uv.lock
// 锁定精确版本）。REQS 仅为无 uv 时的 pip 回退镜像，改动依赖时两处同步。
const REQS = ['capstone>=5.0,<6', 'unicorn>=2.1,<3'];
const PROBE_SNIPPET = 'import capstone, unicorn';

let fail = (msg) => {
  console.error(`ENSURE_PYTHON_VENV_FAIL ${msg}`);
  process.exit(1);
};
let run = (cmd, args) => {
  const r = spawnSync(cmd, args, { cwd: ROOT, encoding: 'utf8' });
  return { ok: r.status === 0, out: (r.stdout || '') + (r.stderr || '') };
};
let probeVenv = () =>
  existsSync(VENV_PY) && run(VENV_PY, ['-c', PROBE_SNIPPET]).ok;

if (probeVenv()) {
  console.log('ENSURE_PYTHON_VENV_OK 已就绪（无需重建）');
  process.exit(0);
}

console.log('ENSURE_PYTHON_VENV_REBUILD .venv 缺失或失效，开始重建');

// 创建：优先 uv（与原创建方式一致，速度快），退回 python3 -m venv。
let created = false;
if (run('uv', ['--version']).ok) {
  created = run('uv', ['venv', '--clear', VENV_DIR]).ok;
  if (!created) console.log('  uv venv 失败，回退 python3 -m venv');
}
if (!created) {
  const base = IS_WIN ? 'python' : 'python3';
  if (!run(base, ['--version']).ok) fail('未找到可用的 python3（且无 uv），无法创建 venv');
  created = run(base, ['-m', 'venv', VENV_DIR]).ok;
}
if (!created) fail('venv 创建失败');

// 安装依赖：有 uv 时优先 uv sync（读 pyproject.toml，生成 uv.lock）；
// 无 uv 时回退 venv 内 pip（必要时先 ensurepip）。
let installed = false;
if (run('uv', ['--version']).ok) {
  installed = run('uv', ['sync']).ok;
  if (!installed) console.log('  uv sync 失败，回退 pip 安装');
}
if (!installed) {
  run(VENV_PY, ['-m', 'ensurepip', '--upgrade']);
  installed = run(VENV_PY, ['-m', 'pip', 'install', ...REQS]).ok;
}
if (!installed) fail('依赖安装失败（capstone/unicorn）');

if (!probeVenv()) fail('重建后仍无法 import capstone/unicorn');
console.log('ENSURE_PYTHON_VENV_REBUILT 重建完成并通过复验');
