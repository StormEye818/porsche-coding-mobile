#!/usr/bin/env node
/**
 * Portable handoff evidence lookup gate.
 *
 * Proves that:
 *   1. tracked tool source contains no historical home/Xcode absolute paths;
 *   2. Python and Node resolve the same reference root in this package;
 *   3. both ALL_ACTINFO.BIN copies retain their recorded size and SHA-256;
 *   4. generated module metadata exposes only a portable source label.
 */
import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync,
  realpathSync,
} from 'node:fs';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';

const ROOT = fileURLToPath(new URL('..', import.meta.url)).replace(/\/$/, '');
const STRICT = /^(1|true|yes)$/i.test(String(process.env.ALIGN431_REQUIRE_LOCAL_ASSETS || ''));
const failures = [];
const skippedChecks = [];
let pass = 0;

function check(name, condition, detail = '') {
  if (condition) {
    pass += 1;
    console.log(`PASS ${name}${detail ? ` ${detail}` : ''}`);
  } else {
    failures.push(`${name}${detail ? `: ${detail}` : ''}`);
    console.log(`FAIL ${name}${detail ? ` ${detail}` : ''}`);
  }
}

/**
 * 依赖参考包字节的检查：参考包缺席时非严格档记 SKIP（可见、计入 skipped），
 * 严格档（ALIGN431_REQUIRE_LOCAL_ASSETS=1）仍判 FAIL。
 */
function e0Check(name, conditionFn, detail = '') {
  if (hasE0) { check(name, conditionFn(), detail); return; }
  if (STRICT) {
    check(name, false, `严格档要求参考包存在：${detail}`);
    return;
  }
  skippedChecks.push(name);
  console.log(`SKIP ${name} — 参考包缺席（E0_ABSENT），非严格档跳过；严格档将判 FAIL`);
}

function* toolSources(directory = join(ROOT, 'tools')) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) yield* toolSources(path);
    else if (['.py', '.mjs', '.js'].includes(extname(entry.name))) yield path;
  }
}
const forbidden = /\/Users\/[^/\s'"`)]+\/(?:porsche-mapper|porsche-coder)|\/Applications\/Xcode\.app\/[^\s'"`)]*/g;
const offenders = [];
for (const path of toolSources()) {
  const rel = path.slice(ROOT.length + 1);
  const text = readFileSync(path, 'utf8');
  for (const match of text.matchAll(forbidden)) offenders.push(`${rel}:${match[0]}`);
}
check('TOOL_PATHS_PORTABLE', offenders.length === 0, offenders.slice(0, 12).join(', '));

const jsProbe = spawnSync(process.execPath, ['--input-type=module', '-e', `
  import { REFERENCE_ROOT } from ${JSON.stringify(new URL('./reference-paths.mjs', import.meta.url).href)};
  process.stdout.write(REFERENCE_ROOT || '');
`], { cwd: ROOT, encoding: 'utf8' });
const pyProbe = spawnSync('python3', ['-c', `
import sys
sys.path.insert(0, 'tools')
from reference_paths import REF_ROOT
print(REF_ROOT or '', end='')
`], { cwd: ROOT, encoding: 'utf8' });
const alignProbe = spawnSync(process.execPath, ['--input-type=module', '-e', `
  import { E0_ROOT } from ${JSON.stringify(new URL('./align431-eval.mjs', import.meta.url).href)};
  process.stdout.write(E0_ROOT || '');
`], { cwd: ROOT, encoding: 'utf8' });
const jsRoot = jsProbe.stdout.trim();
const pyRoot = pyProbe.stdout.trim();
check('RESOLVER_JS_EXIT', jsProbe.status === 0, jsProbe.stderr.trim());
check('RESOLVER_PY_EXIT', pyProbe.status === 0, pyProbe.stderr.trim());
const hasE0 = Boolean(jsRoot);
// 无参考包档：align431-eval 的 resolveE0Root 在候选都不存在时返回一个不存在的占位路径，
// 占位路径不算「解析到参考包」。只比较「实际存在的根」，缺席档要求两边都为空口径。
const alignRaw = alignProbe.stdout.trim();
const alignResolved = alignRaw && existsSync(alignRaw) ? alignRaw : '';
check('RESOLVER_JS_PY_AGREE', jsRoot === pyRoot && (hasE0 || jsRoot === ''), `js=${jsRoot || '(absent)'} py=${pyRoot || '(absent)'}`);
check('RESOLVER_ALIGN431_JS_AGREE', jsRoot === alignResolved,
  `js=${jsRoot || '(absent)'} align=${alignResolved || '(absent)'} align_raw=${alignRaw || '(absent)'}`);
if (hasE0) {
  check('RESOLVER_SELECTS_HANDOFF_REFERENCE', existsSync(join(jsRoot, 'decoded'))
    && existsSync(join(jsRoot, 'analysis')), jsRoot);
} else {
  e0Check('RESOLVER_SELECTS_HANDOFF_REFERENCE', () => true, '参考包根缺席');
}

const temporaryPackage = mkdtempSync(join(tmpdir(), 'porsche-handoff-paths-'));
try {
  const temporaryRepo = join(temporaryPackage, '01-repo');
  const temporaryRef = join(temporaryPackage, '02-431-original');
  mkdirSync(join(temporaryRepo, 'tools'), { recursive: true });
  mkdirSync(join(temporaryRef, 'decoded'), { recursive: true });
  mkdirSync(join(temporaryRef, 'analysis'), { recursive: true });
  copyFileSync(join(ROOT, 'tools', 'reference-paths.mjs'), join(temporaryRepo, 'tools', 'reference-paths.mjs'));
  copyFileSync(join(ROOT, 'tools', 'reference_paths.py'), join(temporaryRepo, 'tools', 'reference_paths.py'));
  // Relocation probes must resolve the synthetic sibling package. Inheriting a
  // caller-provided PORSCHE_REF_ROOT/E0_ROOT would mask that layout check.
  const relocatedEnv = { ...process.env };
  delete relocatedEnv.PORSCHE_REF_ROOT;
  delete relocatedEnv.E0_ROOT;
  const relocatedJs = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import { REFERENCE_ROOT } from ${JSON.stringify(new URL('./reference-paths.mjs', `file://${join(temporaryRepo, 'tools', 'placeholder')}`).href)};
    process.stdout.write(REFERENCE_ROOT || '');
  `], { cwd: temporaryRepo, encoding: 'utf8', env: relocatedEnv });
  const relocatedPy = spawnSync('python3', ['-c', `
import sys
sys.path.insert(0, 'tools')
from reference_paths import REF_ROOT
print(REF_ROOT or '', end='')
`], { cwd: temporaryRepo, encoding: 'utf8', env: relocatedEnv });
  const expected = realpathSync(temporaryRef);
  check('RELOCATED_PACKAGE_JS', relocatedJs.status === 0 && relocatedJs.stdout.trim() === expected,
    relocatedJs.stderr.trim() || relocatedJs.stdout.trim());
  check('RELOCATED_PACKAGE_PY', relocatedPy.status === 0 && relocatedPy.stdout.trim() === expected,
    relocatedPy.stderr.trim() || relocatedPy.stdout.trim());
} finally {
  rmSync(temporaryPackage, { recursive: true, force: true });
}

const sha256 = (path) => createHash('sha256').update(readFileSync(path)).digest('hex');
const actinfoCases = [
  ['decoded', 'aa856e336d3e4de358156808fa5976200f44979fc084d68f8df32a5f8779f30c', 10166472],
  [join('porche-v24.58', 'V24.58'), 'dfaf1f34fdc245a08e0f27387df380a128eb3be97ca03d1d8a47bddaa2ef5b78', 10166502],
];
for (const [dir, expectedSha, expectedSize] of actinfoCases) {
  const file = join(jsRoot, dir, 'ALL_ACTINFO.BIN');
  const actualSha = hasE0 && existsSync(file) ? sha256(file) : '';
  const actualSize = hasE0 && existsSync(file) ? readFileSync(file).length : -1;
  e0Check(`ALL_ACTINFO_${dir.replaceAll('/', '_')}_PRESENT`, () => actualSize === expectedSize,
    `size=${actualSize} expected=${expectedSize}`);
  e0Check(`ALL_ACTINFO_${dir.replaceAll('/', '_')}_SHA256`, () => actualSha === expectedSha, actualSha);
}

const moduleMeta = JSON.parse(readFileSync(join(ROOT, 'data', 'actinfo-modules.json'), 'utf8'));
check('ACTINFO_METADATA_PORTABLE',
  moduleMeta?.source?.bin === 'ref/decoded/ALL_ACTINFO.BIN'
  && moduleMeta?.source?.dstream === 'ref/analysis',
  JSON.stringify(moduleMeta?.source || {}));

const mode = hasE0 ? 'E0_FULL' : 'E0_ABSENT';
if (failures.length) {
  console.error(`REFERENCE_PATH_GATE_FAIL failed=${failures.length} skipped=${skippedChecks.length} mode=${mode} strict=${STRICT ? 1 : 0}`);
  process.exit(1);
}
console.log(`REFERENCE_PATH_GATE_PASS count=${pass} skipped=${skippedChecks.length} mode=${mode} strict=${STRICT ? 1 : 0} root=${jsRoot}`);
