#!/usr/bin/env node
/**
 * verify-commit-wording.mjs — 提交信息禁词门禁。
 *
 * 校验范围：
 *   - HEAD 提交的完整提交信息（subject + body）；
 *   - 若存在上游分支，则同时校验 `@{upstream}..HEAD` 的未推送提交；
 *   - 可用 `--rev <rev>` 指定单个提交，或 `COMMIT_WORDING_RANGE=<range>` 指定范围。
 *
 * 规则单一真值：tools/wording-ban.mjs。命中只打印规则 id + 行号 + 命中片段。
 * 机器行：`COMMIT_WORDING checked=<n> hits=<n>` + `COMMIT_WORDING_PASS|FAIL`。
 * 退出码：0=干净，1=命中/自检失败/git 不可用。
 */
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { scanWording, describeHits } from './wording-ban.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url)).replace(/\/$/, '');
const args = process.argv.slice(2);
let explicitRev = null;
let explicitRange = process.env.COMMIT_WORDING_RANGE || null;
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--rev' && args[i + 1]) explicitRev = args[++i];
  else if (args[i] === '--range' && args[i + 1]) explicitRange = args[++i];
}

const failures = [];
const fail = (msg) => { failures.push(msg); console.log(`FAIL ${msg}`); };

/* 自检：规则能红也能绿（样本拼接构造）。 */
{
  const banned = ['X', '43', '1'].join('');
  const hit = scanWording(`chore: ${banned} 相关改动`);
  const clean = scanWording('fix(app): close issue 39 reconnect stale module context');
  const ok = hit.length === 1 && clean.length === 0;
  console.log(`COMMIT_WORDING_SELFTEST hit=1 clean=1 ${ok ? 'PASS' : 'FAIL'}`);
  if (!ok) fail('COMMIT_WORDING_SELFTEST');
}

function git(argv) {
  return execFileSync('git', argv, { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).trim();
}

let commits = [];
let scope = 'head';
if (explicitRev) {
  commits = [git(['rev-parse', explicitRev])];
  scope = `rev:${explicitRev}`;
} else if (explicitRange) {
  commits = git(['rev-list', explicitRange]).split('\n').filter(Boolean);
  scope = `range:${explicitRange}`;
} else {
  try {
    const head = git(['rev-parse', 'HEAD']);
    commits = [head];
    try {
      const up = git(['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{upstream}']);
      if (up) {
        const ahead = git(['rev-list', `${up}..HEAD`]).split('\n').filter(Boolean);
        commits = [...new Set([...ahead, head])];
        scope = `head+unpushed(${up})`;
      }
    } catch { /* 无上游：只查 HEAD */ }
  } catch (err) {
    fail(`GIT_UNAVAILABLE ${String(err.message || err).slice(0, 160)}`);
  }
}

let checked = 0;
for (const sha of commits) {
  if (!sha) continue;
  let msg = '';
  try { msg = execFileSync('git', ['log', '-1', '--format=%B', sha], { cwd: ROOT, encoding: 'utf8' }); } catch (err) {
    fail(`${sha.slice(0, 8)}: 读取提交信息失败 ${err.message}`); continue;
  }
  checked += 1;
  const hits = scanWording(msg);
  if (hits.length) fail(`${sha.slice(0, 8)}: ${describeHits(hits)}`);
}

console.log(`COMMIT_WORDING checked=${checked} hits=${failures.length} scope=${scope}`);
if (failures.length) {
  console.log(`COMMIT_WORDING_FAIL failed=${failures.length}`);
  process.exit(1);
}
console.log('COMMIT_WORDING_PASS');
process.exit(0);
