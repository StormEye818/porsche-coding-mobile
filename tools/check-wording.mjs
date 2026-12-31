#!/usr/bin/env node
/**
 * check-wording.mjs — 通用禁词检查器（提交前/发 issue/发评论前手动或脚本调用）。
 *
 * 规则单一真值：tools/wording-ban.mjs（与 verify-release-surface-words.mjs /
 * verify-commit-wording.mjs 同一套）。用于 GitHub issue / 评论 等没有本地文件时的场合。
 *
 * 用法：
 *   node tools/check-wording.mjs --text "待发文本"
 *   node tools/check-wording.mjs --file path/to/comment.md
 *   node tools/check-wording.mjs --stdin < comment.md
 *   node tools/check-wording.mjs --commit [rev]          # 单条提交信息
 *   node tools/check-wording.mjs --issue 39 [--repo owner/repo] [--no-comments]
 *   node tools/check-wording.mjs --recent-days 7 [--repo owner/repo]
 *       扫描最近 N 天有更新的 issue（标题+正文+评论），需 gh 已登录。
 *
 * 退出码：0=无命中，1=有命中或读取失败。
 */
import { readFileSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { scanWording, describeHits } from './wording-ban.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url)).replace(/\/$/, '');
const argv = process.argv.slice(2);
if (argv.length === 0 || argv.includes('--help') || argv.includes('-h')) {
  console.log('用法: node tools/check-wording.mjs --text <文本> | --file <路径> | --stdin | '
    + '--commit [rev] | --issue <n> [--no-comments] | --recent-days <n>  [--repo owner/repo]');
  process.exit(argv.length === 0 ? 1 : 0);
}

let totalHits = 0;
const report = (target, text) => {
  const hits = scanWording(String(text || ''));
  totalHits += hits.length;
  console.log(`WORDING_CHECK target=${target} hits=${hits.length} result=${hits.length ? 'FAIL' : 'PASS'}`
    + (hits.length ? ` detail=${describeHits(hits)}` : ''));
  return hits.length;
};

/* 自检：规则能红也能绿（拼接样本）。 */
{
  const banned = ['X', '43', '1'].join('');
  const ok = scanWording(`text ${banned}`).length === 1 && scanWording('参考诊断仪普通文案').length === 0;
  console.log(`WORDING_CHECK_SELFTEST ${ok ? 'PASS' : 'FAIL'}`);
  if (!ok) { console.log('WORDING_CHECK_FAIL selftest'); process.exit(1); }
}

function inferRepo() {
  const idx = argv.indexOf('--repo');
  if (idx >= 0 && argv[idx + 1]) return argv[idx + 1];
  try {
    const url = execFileSync('git', ['remote', 'get-url', 'origin'], { cwd: ROOT, encoding: 'utf8' }).trim();
    const m = /github\.com[:/]([^/]+\/[^/.]+)(?:\.git)?$/.exec(url);
    if (m) return m[1];
  } catch { /* ignore */ }
  return '';
}

function ghApi(path) {
  const r = spawnSync('gh', ['api', path, '--paginate'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) return { error: String(r.stderr || '').trim().slice(0, 200) };
  try { return { data: JSON.parse(r.stdout || '[]') }; } catch (e) { return { error: e.message }; }
}

if (argv.includes('--text')) {
  const text = argv[argv.indexOf('--text') + 1] || '';
  report('text', text);
} else if (argv.includes('--file')) {
  const path = argv[argv.indexOf('--file') + 1];
  try { report(path, readFileSync(path, 'utf8')); } catch (e) { console.log(`FAIL 读取失败 ${path}: ${e.message}`); totalHits += 1; }
} else if (argv.includes('--stdin')) {
  report('stdin', readFileSync(0, 'utf8'));
} else if (argv.includes('--commit')) {
  const rev = argv[argv.indexOf('--commit') + 1] && !argv[argv.indexOf('--commit') + 1].startsWith('--')
    ? argv[argv.indexOf('--commit') + 1] : 'HEAD';
  try {
    const msg = execFileSync('git', ['log', '-1', '--format=%B', rev], { cwd: ROOT, encoding: 'utf8' });
    report(`commit:${rev}`, msg);
  } catch (e) { console.log(`FAIL 读取提交信息失败 ${rev}: ${e.message}`); totalHits += 1; }
} else if (argv.includes('--issue')) {
  const num = argv[argv.indexOf('--issue') + 1];
  const repo = inferRepo();
  if (!num || !repo) { console.log('FAIL 缺少 issue 编号或无法推断仓库（用 --repo owner/repo）'); process.exit(1); }
  const fields = argv.includes('--no-comments') ? ['title', 'body'] : ['title', 'body', 'comments'];
  const r = spawnSync('gh', ['issue', 'view', String(num), '--repo', repo, '--json', fields.join(',')], {
    encoding: 'utf8', maxBuffer: 64 * 1024 * 1024,
  });
  if (r.status !== 0) { console.log(`FAIL 读取 issue #${num} 失败: ${String(r.stderr || '').slice(0, 200)}`); process.exit(1); }
  const data = JSON.parse(r.stdout || '{}');
  report(`issue#${num}:title`, data.title || '');
  report(`issue#${num}:body`, data.body || '');
  for (const c of data.comments || []) report(`issue#${num}:comment:${String(c.id || c.createdAt || '')}`, c.body || '');
} else if (argv.includes('--recent-days')) {
  const days = Number(argv[argv.indexOf('--recent-days') + 1] || '7');
  const repo = inferRepo();
  if (!repo) { console.log('FAIL 无法推断仓库（用 --repo owner/repo）'); process.exit(1); }
  const since = new Date(Date.now() - days * 86400 * 1000).toISOString().slice(0, 10);
  const list = spawnSync('gh', ['issue', 'list', '--repo', repo, '--state', 'all', '--limit', '100',
    '--search', `updated:>=${since}`, '--json', 'number,title,body,updatedAt'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (list.status !== 0) { console.log(`FAIL 列出最近 issue 失败: ${String(list.stderr || '').slice(0, 200)}`); process.exit(1); }
  const issues = JSON.parse(list.stdout || '[]');
  for (const it of issues) {
    report(`issue#${it.number}:title`, it.title || '');
    report(`issue#${it.number}:body`, it.body || '');
    const cs = ghApi(`repos/${repo}/issues/${it.number}/comments`);
    if (cs.error) { console.log(`FAIL 读取 issue #${it.number} 评论失败: ${cs.error}`); totalHits += 1; continue; }
    for (const c of cs.data || []) report(`issue#${it.number}:comment:${c.id}`, c.body || '');
  }
  console.log(`WORDING_CHECK_SCOPE recent-days=${days} issues=${issues.length}`);
}

console.log(`WORDING_CHECK_TOTAL hits=${totalHits} result=${totalHits ? 'FAIL' : 'PASS'}`);
process.exit(totalHits ? 1 : 0);
