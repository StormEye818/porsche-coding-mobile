#!/usr/bin/env node
/**
 * verify-realcar-redaction.mjs — 实车证据入库脱敏门禁（ADR-0005）。
 *
 * 规则（docs/adr/0005-realcar-evidence-redaction-and-replay.md）：
 *   - 进入 Git 的实车文本证据必须按 sidecar（<name>.redaction.json）声明脱敏；
 *   - VIN 17 字节只替换下标 3..12：文本同步替换为 `*`，CAN 帧同步替换为 0x2A；
 *   - sidecar 声明的 redactedSha256 必须等于当前文件 sha256，originalSha256 必须不同；
 *   - 入库实车文件不得残留未掩码的 VIN 文本形态（WP0 + 14 位大写字母数字）或
 *     未掩码的 CAN 十六进制 VIN 形态；
 *   - 合成 VIN 只能出现在显式白名单（SYNTHETIC_VIN_ALLOWLIST）并逐字核对为合成值。
 *
 * 输出机器行：README 里的结果行 + `REALCAR_REDACTION ...` + PASS/FAIL。
 * 退出码：0=通过，1=任一不合规（git 不可用、sidecar 不符、残留未脱敏、白名单漂移）。
 */
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url)).replace(/\/$/, '');
const ADR_RULE = 'VIN_MID10_ASCII_STAR_V1';
const VIN_INDICES = [3, 4, 5, 6, 7, 8, 9, 10, 11, 12];

/**
 * 合成 VIN 白名单：不是实车捕获、不关联真实车辆，且必须逐字等于 syntheticVin。
 * 新增条目必须带 reason 并在此处显式登记。
 */
const SYNTHETIC_VIN_ALLOWLIST = {
  'docs/realcar/2026-11-20-991-IC-sim-v080.txt': {
    syntheticVin: 'WP0ZZZ991GS123456',
    reason: '模拟模式固定合成 VIN，不关联真实车辆（2026-11-20 991 模拟日志）',
  },
};

const VIN_TEXT_RE = /WP0[A-Z0-9]{14}/g;

/** 把 17 个字节格式化成 spaced 十六进制串。 */
function hexSpaced(bytes) {
  return bytes.map((b) => b.toString(16).padStart(2, '0')).join(' ');
}

/** 抽出一行/文本里所有 17 字节 VIN 形态（spaced 或紧凑十六进制），返回 {raw, bytes}。 */
function extractHexVins(text) {
  const hits = [];
  // spaced：57 50 30 后跟 14 个字节
  const spaced = /(?:^|[^0-9A-Fa-f])(57\s+50\s+30(?:\s+[0-9A-Fa-f]{2}){14})(?=[^0-9A-Fa-f]|$)/g;
  for (const m of text.matchAll(spaced)) {
    const bytes = m[1].trim().split(/\s+/).map((h) => Number.parseInt(h, 16));
    if (bytes.length === 17) hits.push({ raw: m[1].trim(), bytes });
  }
  // 紧凑：575030 后跟 28 位十六进制
  const compact = /(?:^|[^0-9A-Fa-f])(575030[0-9A-Fa-f]{28})(?![0-9A-Fa-f])/g;
  for (const m of text.matchAll(compact)) {
    const bytes = [];
    for (let i = 0; i < 34; i += 2) bytes.push(Number.parseInt(m[1].slice(i, i + 2), 16));
    hits.push({ raw: m[1], bytes });
  }
  return hits;
}

/** 判定一个 17 字节 VIN 是否已按规则掩码（下标 3..12 全为 0x2A）。 */
function hexVinMasked(bytes) {
  return VIN_INDICES.every((i) => bytes[i] === 0x2a);
}

/** 判定 17 字节 VIN 是否等于给定合成 VIN 的字节序列。 */
function bytesEqual(a, b) {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

/** 统计文本中的未掩码 VIN 文本命中（返回 [start,end] 片段，不返回整串以免回显）。 */
function textVinHits(text) {
  return [...text.matchAll(VIN_TEXT_RE)].map((m) => ({
    raw: m[0],
    preview: `${m[0].slice(0, 3)}…${m[0].slice(-4)}`,
  }));
}

/* ───────────────────────── 内存自检：证明扫描能红也能绿 ───────────────────────── */
function selfTest() {
  const synthetic = 'WP0AAA000AA000001'; // 17 位合成样本（非真实车辆）
  const maskedText = `WP0${'*'.repeat(10)}${synthetic.slice(-4)}`;
  const bytes = [...synthetic].map((c) => c.charCodeAt(0));
  const maskedBytes = bytes.map((b, i) => (VIN_INDICES.includes(i) ? 0x2a : b));
  const textOk = textVinHits(`VIN = ${synthetic} …`).length === 1
    && textVinHits(`VIN = ${maskedText} …`).length === 0;
  const hexSpacedHit = extractHexVins(`1A90 → 5a 90 ${hexSpaced(bytes)}`).some((h) => !hexVinMasked(h.bytes));
  const hexSpacedMasked = extractHexVins(`1A90 → 5a 90 ${hexSpaced(maskedBytes)}`).some((h) => !hexVinMasked(h.bytes));
  const hexCompactHit = extractHexVins(`1a90→${hexSpaced(bytes).replaceAll(' ', '')}`).some((h) => !hexVinMasked(h.bytes));
  const hexCompactMasked = extractHexVins(`1a90→${hexSpaced(maskedBytes).replaceAll(' ', '')}`).some((h) => !hexVinMasked(h.bytes));
  const ok = textOk && hexSpacedHit && !hexSpacedMasked && hexCompactHit && !hexCompactMasked;
  console.log(`REALCAR_REDACTION_SELFTEST text=1 hexSpaced=1 hexCompact=1 maskedClean=${ok ? 1 : 0} ${ok ? 'PASS' : 'FAIL'}`);
  return ok;
}

const failures = [];
const fail = (msg) => { failures.push(msg); console.log(`FAIL ${msg}`); };

if (!selfTest()) fail('REDACTION_SELFTEST');

/* ───────────────────────── 收集入库实车文件 ───────────────────────── */
let tracked = [];
try {
  tracked = execFileSync('git', ['ls-files', '-z', '--', 'docs/realcar'], {
    cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024,
  }).split('\0').filter(Boolean).sort();
} catch (err) {
  fail(`GIT_UNAVAILABLE ${err.message}`);
}
if (tracked.length === 0) fail('NO_TRACKED_REALCAR_FILES');

const texts = tracked.filter((f) => f.endsWith('.txt'));
const mds = tracked.filter((f) => f.endsWith('.md'));
const sidecars = tracked.filter((f) => f.endsWith('.redaction.json'));

const sidecarOk = new Map();
for (const rel of texts) {
  const abs = join(ROOT, rel);
  const buf = readFileSync(abs);
  const actualSha = createHash('sha256').update(buf).digest('hex');
  const text = buf.toString('utf8');
  const sidecarRel = rel.replace(/\.txt$/, '.redaction.json');
  const sidecarAbs = join(ROOT, sidecarRel);
  const allow = SYNTHETIC_VIN_ALLOWLIST[rel];

  const textHits = textVinHits(text);
  const hexHits = extractHexVins(text).filter((h) => !hexVinMasked(h.bytes));
  const allowBytes = allow ? [...allow.syntheticVin].map((c) => c.charCodeAt(0)) : null;

  if (existsSync(sidecarAbs)) {
    let sc = null;
    try { sc = JSON.parse(readFileSync(sidecarAbs, 'utf8')); } catch (err) { fail(`${rel}: sidecar 解析失败 ${err.message}`); }
    if (sc) {
      const problems = [];
      if (sc.redacted !== true) problems.push('redacted!=true');
      if (sc.ruleId !== ADR_RULE) problems.push(`ruleId=${JSON.stringify(sc.ruleId)}`);
      if (sc.targetFile !== rel) problems.push(`targetFile=${JSON.stringify(sc.targetFile)}`);
      const idx = sc.replacement?.vinByteIndices;
      if (!Array.isArray(idx) || JSON.stringify(idx) !== JSON.stringify(VIN_INDICES)) problems.push('vinByteIndices!=3..12');
      if (!/^[0-9a-f]{64}$/.test(String(sc.originalSha256 || ''))) problems.push('originalSha256 invalid');
      if (!/^[0-9a-f]{64}$/.test(String(sc.redactedSha256 || ''))) problems.push('redactedSha256 invalid');
      // originalSha256==redactedSha256 仅允许「捕获本身没有 VIN 形态」的无操作脱敏；
      // 文件里出现掩码/未掩码 VIN 形态却声称脱敏前后一致 ⇒ sidecar 与文件不自洽。
      if (sc.originalSha256 === sc.redactedSha256 && (textHits.length || hexHits.length
        || /WP0[A-Z0-9*]{14}/.test(text))) {
        problems.push('originalSha256==redactedSha256 但文件含 VIN 形态（sidecar 与文件不自洽）');
      }
      if (sc.redactedSha256 !== actualSha) {
        problems.push(`sha256 mismatch actual=${actualSha.slice(0, 12)} declared=${String(sc.redactedSha256 || '').slice(0, 12)}`);
      }
      if (textHits.length) problems.push(`unmasked VIN text ×${textHits.length} (${textHits.map((h) => h.preview).join(',')})`);
      for (const h of hexHits) {
        if (!allow || !allowBytes || !bytesEqual(h.bytes, allowBytes)) {
          problems.push(`unmasked VIN hex ×${h.bytes.length ? 1 : 0} preview=${h.raw.slice(0, 11)}…${h.raw.slice(-2)}`);
        }
      }
      if (problems.length) fail(`${rel}: ${problems.join('; ')}`);
      else sidecarOk.set(rel, sc.ruleId);
    }
  } else if (allow) {
    // 白名单文件：必须逐字等于声明的合成 VIN，且不得出现其它 VIN 形态。
    const otherText = textHits.filter((h) => h.raw !== allow.syntheticVin);
    const otherHex = hexHits.filter((h) => !allowBytes || !bytesEqual(h.bytes, allowBytes));
    if (otherText.length) fail(`${rel}: allowlist 之外的 VIN 文本 ×${otherText.length}`);
    if (otherHex.length) fail(`${rel}: allowlist 之外的 VIN hex ×${otherHex.length}`);
    if (!allow.reason) fail(`${rel}: SYNTHETIC_VIN_ALLOWLIST 缺 reason`);
  } else {
    // 无 sidecar 的历史证据：只要文件不含未掩码 VIN 形态即视为安全（从未出现 VIN 或已手工掩码）。
    if (textHits.length) fail(`${rel}: 未掩码 VIN 文本 ×${textHits.length} 且无 sidecar（${sidecarRel}）`);
    if (hexHits.length) fail(`${rel}: 未掩码 VIN hex ×${hexHits.length} 且无 sidecar（${sidecarRel}）`);
  }
}

// 无 sidecar 的实车 md 也不得残留未掩码文本 VIN 形态。
for (const rel of mds) {
  const text = readFileSync(join(ROOT, rel), 'utf8');
  const hits = textVinHits(text);
  if (hits.length) fail(`${rel}: 未掩码 VIN 文本 ×${hits.length} (${hits.map((h) => h.preview).join(',')})`);
}

// sidecar 必须指向已入库的 txt，且不得有孤儿 sidecar。
for (const scRel of sidecars) {
  let sc = null;
  try { sc = JSON.parse(readFileSync(join(ROOT, scRel), 'utf8')); } catch { fail(`${scRel}: 解析失败`); continue; }
  const target = String(sc.targetFile || '');
  if (!tracked.includes(target)) fail(`${scRel}: targetFile 未入库 ${JSON.stringify(target)}`);
}

// 白名单条目必须仍然对应已入库文件，防止名单漂移。
for (const rel of Object.keys(SYNTHETIC_VIN_ALLOWLIST)) {
  if (!tracked.includes(rel)) fail(`allowlist 条目已不在入库文件：${rel}`);
}

const total = texts.length;
const okCount = sidecarOk.size;
console.log(`REALCAR_REDACTION tracked=${tracked.length} txt=${total} md=${mds.length}`
  + ` sidecars=${sidecars.length} verified=${okCount} syntheticAllow=${Object.keys(SYNTHETIC_VIN_ALLOWLIST).length}`);
if (failures.length) {
  console.log(`REALCAR_REDACTION_FAIL failed=${failures.length}`);
  process.exit(1);
}
console.log('REALCAR_REDACTION_PASS');
process.exit(0);
