#!/usr/bin/env node
/**
 * verify-release-surface-words.mjs — 发布面禁词门禁（发版/发版构建共用）。
 *
 * 覆盖：
 *   1. 发布面源码/产物：index.html、www/*.js|html、android/app/src/main/assets/public/*.js|html、
 *      ios/App/App/public/*.js|html（data/ 目录不扫：车件参数名会误触发，2026-11-04 约定）；
 *   2. 通过 `--artifact <安装包或 zip>` 指定的发布工件（APK/zip 内 .js/.html/.htm 文本条目）。
 *      dist/ 下历史旧版本归档默认不扫（属历史快照，修复只能向前生效）。
 *
 * 规则单一真值在 tools/wording-ban.mjs；build-android.sh / install-device.sh 改为调用本门禁。
 * 机器行：`RELEASE_SURFACE_WORDS files=.. artifacts=.. hits=0` + `RELEASE_SURFACE_WORDS_PASS|FAIL`。
 * 退出码：0=干净，1=有命中/工件缺失/自检失败。
 */
import { existsSync, readFileSync, readdirSync, statSync, mkdtempSync, rmSync } from 'node:fs';
import { join, basename, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  WORDING_BAN_RULES, wordingRuleSources, scanWording, describeHits,
} from './wording-ban.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url)).replace(/\/$/, '');
const args = process.argv.slice(2);
const artifacts = [];
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--artifact' && args[i + 1]) { artifacts.push(args[++i]); }
  else if (args[i] === '--artifact') { console.error('FAIL --artifact 缺路径'); process.exit(1); }
}

const failures = [];
const fail = (msg) => { failures.push(msg); console.log(`FAIL ${msg}`); };

/* ─────────── 自检：证明规则能红也能绿，zip 工件扫描同样能红 ─────────── */
function selfTest() {
  // 拼接构造样本，避免把禁用词字面量写进源码。
  const banned = ['X', '43', '1'].join('');
  const sample = `普通中文文案 ok\n页面上出现了 ${banned} 字样\n`;
  const hits = scanWording(sample);
  const clean = scanWording('普通中文文案 ok\n参考诊断仪 · 全程只读\n');
  const rule = WORDING_BAN_RULES.find((r) => r.id === 'device-model-number');
  const ok = hits.length === 1 && hits[0].id === rule.id && hits[0].line === 2 && clean.length === 0;
  console.log(`RELEASE_SURFACE_WORDS_SELFTEST js=1 maskedClean=${clean.length === 0 ? 1 : 0} ${ok ? 'PASS' : 'FAIL'}`);
  return ok;
}

function scanZip(archiveAbs) {
  const py = `
import json, re, sys, zipfile
patterns = json.loads(sys.argv[1])
hits = []
with zipfile.ZipFile(sys.argv[2]) as zf:
    for name in zf.namelist():
        if not name.lower().endswith(('.js', '.html', '.htm')):
            continue
        try:
            text = zf.read(name).decode('utf-8', 'ignore')
        except Exception:
            continue
        for li, line in enumerate(text.split('\\n'), 1):
            for p in patterns:
                if re.search(p['source'], line):
                    m = re.search(p['source'], line)
                    hits.append({'entry': name, 'id': p['id'], 'line': li, 'match': m.group(0) if m else ''})
print(json.dumps(hits, ensure_ascii=False))
`;
  const r = spawnSync('python3', ['-c', py, JSON.stringify(wordingRuleSources()), archiveAbs], {
    encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: 120000,
  });
  if (r.status !== 0) {
    return { error: `zip 扫描失败 status=${r.status} ${String(r.stderr || '').slice(0, 200)}`, hits: [] };
  }
  try { return { error: null, hits: JSON.parse(r.stdout || '[]') }; } catch (e) {
    return { error: `zip 扫描输出解析失败 ${e.message}`, hits: [] };
  }
}

function zipSelfTest() {
  const dir = mkdtempSync(join(tmpdir(), 'release-words-selftest-'));
  try {
    const zip = join(dir, 'fixture.zip');
    const banned = ['X', '43', '1'].join('');
    const mk = spawnSync('python3', ['-c', `
import sys, zipfile
with zipfile.ZipFile(sys.argv[1], 'w') as zf:
    zf.writestr('a/app.bundle.js', '// ok\\nconst s = "${banned}";\\n')
    zf.writestr('a/data/big.json', '{"x":"${banned}"}')
`, zip], { encoding: 'utf8' });
    if (mk.status !== 0) return false;
    const res = scanZip(zip);
    return !res.error && res.hits.length === 1 && res.hits[0].entry === 'a/app.bundle.js';
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

if (!selfTest()) fail('WORDS_SELFTEST');
if (!zipSelfTest()) fail('ZIP_SELFTEST');

/* ─────────── 发布面文本文件 ─────────── */
function listSurface() {
  const dirs = [
    { dir: 'www', recursive: false },
    { dir: 'android/app/src/main/assets/public', recursive: false },
    { dir: 'ios/App/App/public', recursive: false },
  ];
  const files = [];
  if (existsSync(join(ROOT, 'index.html'))) files.push('index.html');
  for (const { dir, recursive } of dirs) {
    const abs = join(ROOT, dir);
    if (!existsSync(abs) || !statSync(abs).isDirectory()) continue;
    const walk = (d, rel) => {
      for (const name of readdirSync(d).sort()) {
        const p = join(d, name);
        const r = `${rel}/${name}`;
        if (statSync(p).isDirectory()) {
          if (recursive) walk(p, r);
          continue;
        }
        if (/\.(js|html|htm)$/i.test(name)) files.push(r);
      }
    };
    walk(abs, dir);
  }
  return files;
}

const surface = listSurface();
let scanned = 0;
for (const rel of surface) {
  const text = readFileSync(join(ROOT, rel), 'utf8');
  scanned += 1;
  const hits = scanWording(text);
  if (hits.length) fail(`${rel}: ${describeHits(hits)}`);
}

/* ─────────── 发布工件（APK / zip） ─────────── */
let artifactCount = 0;
for (const rel of artifacts) {
  const abs = resolve(rel);
  if (!existsSync(abs)) { fail(`工件不存在 ${rel}`); continue; }
  if (!/\.(apk|zip)$/i.test(abs)) { fail(`不支持的工件类型 ${basename(abs)}`); continue; }
  const res = scanZip(abs);
  if (res.error) { fail(`${rel}: ${res.error}`); continue; }
  artifactCount += 1;
  for (const h of res.hits) fail(`${basename(abs)}!${h.entry}:${h.line} ${h.id}:${h.match}`);
}

console.log(`RELEASE_SURFACE_WORDS files=${surface.length} scanned=${scanned}`
  + ` artifacts=${artifactCount} requestedArtifacts=${artifacts.length} hits=${failures.length}`);
if (failures.length) {
  console.log(`RELEASE_SURFACE_WORDS_FAIL failed=${failures.length}`);
  process.exit(1);
}
console.log('RELEASE_SURFACE_WORDS_PASS');
process.exit(0);
