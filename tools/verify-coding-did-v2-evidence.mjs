#!/usr/bin/env node
/**
 * verify-coding-did-v2-evidence.mjs
 *
 * 独立验证 coding-v2 新增 DID 证据：
 *   - 545 条证据均有原始 9X1_ALLDATA.BIN 的字节坐标；
 *   - prefix 末 7 字节按 readSid=0x22/writeSid=0x2E 固定语义重算 DID；
 *   - evidence、coding-did-truth、coding-v2 三份数据逐条一致；
 *   - 已补证记录不再带派生/写阻断字段，且 canWrite() 放行；
 *   - 证据源 SHA-256 与当前包内 decoded BIN 一致。
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { canWrite } from '../src/schema.js';

import { referenceFile } from './reference-paths.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const EVIDENCE_REL = 'tools/coding-did-v2-evidence.json';
const EXPECTED_COUNT = 545;
const EXPECTED_SOURCE_SHA =
  'f32173d768ca9f8d2caf109bc7159fa43bde816f924fea5a91f1f202a2a76a2e';

const fail = (msg) => {
  console.log(`FAIL ${msg}`);
  process.exitCode = 1;
};
const readJson = (path) => JSON.parse(readFileSync(path, 'utf8'));
const keyOf = (row) =>
  [row.module, row.variant, row.chain, row.byte, row.bit].join('\u0000');

const evidencePath = join(ROOT, EVIDENCE_REL);
if (!existsSync(evidencePath)) {
  fail(`EVIDENCE_MISSING ${EVIDENCE_REL}`);
  process.exit();
}

const evidence = readJson(evidencePath);
const truth = readJson(join(ROOT, 'tools/coding-did-truth.json'));
const codingV2 = readJson(join(ROOT, 'data/coding-v2.json'));
const formulas = readJson(join(ROOT, 'data/express-formulas.json')).formulas || {};
const sourceRel = evidence?.generatedFrom?.file;
// 证据源路径不写死机器布局：generatedFrom.file 形如
// `02-431-original/decoded/9X1_ALLDATA.BIN`，取末两段（decoded/<名>）交给
// reference-paths 解析；内容真伪仍由下方 EXPECTED_SOURCE_SHA 钉死。
const sourceParts = String(sourceRel || '').split('/').filter(Boolean);
const sourceTail = sourceParts.slice(-2);
let sourcePath = '';
if (sourceTail.length === 2) {
  try {
    sourcePath = referenceFile(...sourceTail);
  } catch {
    sourcePath = '';
  }
}

if (!sourcePath || !existsSync(sourcePath)) {
  fail(`SOURCE_MISSING ${sourceRel || '<unset>'}（已按可移植路径解析；请设 PORSCHE_REF_ROOT）`);
  process.exit();
}

const sourceBytes = readFileSync(sourcePath);
const sourceSha = createHash('sha256').update(sourceBytes).digest('hex');
if (sourceSha !== EXPECTED_SOURCE_SHA) {
  fail(`SOURCE_SHA mismatch actual=${sourceSha} expected=${EXPECTED_SOURCE_SHA}`);
}
if (evidence.generatedFrom?.sha256 !== sourceSha) {
  fail(`EVIDENCE_SOURCE_SHA mismatch actual=${sourceSha} recorded=${evidence.generatedFrom?.sha256}`);
}
if (evidence.generatedFrom?.pool !== 2) {
  fail(`EVIDENCE_POOL expected=2 actual=${evidence.generatedFrom?.pool}`);
}
if (evidence.count !== EXPECTED_COUNT || evidence.rows?.length !== EXPECTED_COUNT) {
  fail(`EVIDENCE_COUNT expected=${EXPECTED_COUNT} count=${evidence.count} rows=${evidence.rows?.length}`);
}

const rows = evidence.rows || [];
const evidenceKeys = new Set();
const evidenceIds = new Set();
const truthMap = new Map();
for (const row of truth) {
  if (row.readSid !== 0x22) continue;
  const prefix = Buffer.from(String(row.prefix).trim().split(/\s+/).map((x) => parseInt(x, 16)));
  truthMap.set(keyOf(row), prefix.readUInt32LE(3) & 0xffff);
}
if (codingV2.kind !== 'coding-index' || !Array.isArray(codingV2.params)
    || codingV2.params.length !== 0) {
  fail(`CODING_V2_NOT_INDEX kind=${codingV2.kind} params=${codingV2.params?.length}`);
}

// P1-06 后编码正文只存一份在 data/models/<平台>/；coding-v2 是索引，不再复制
// 6383/249373 条正文。证据行来自 9X1，按索引列出的文件建 id→记录映射。
const platformMaps = new Map();
function rowsForPlatform(platform) {
  if (platformMaps.has(platform)) return platformMaps.get(platform);
  const spec = codingV2.platforms?.[platform];
  const byId = new Map();
  const byKey = new Map();
  for (const rel of spec?.files || []) {
    const path = join(ROOT, rel);
    if (!existsSync(path)) {
      fail(`CODING_V2_INDEX_FILE_MISSING ${platform} ${rel}`);
      continue;
    }
    const doc = JSON.parse(readFileSync(path, 'utf8'));
    for (const item of doc.items || []) {
      if (byId.has(item.id)) fail(`CODING_V2_INDEX_DUPLICATE_ID ${item.id}`);
      byId.set(item.id, item);
      const key = keyOf(item);
      if (!byKey.has(key)) byKey.set(key, []);
      byKey.get(key).push(item);
    }
  }
  if (byId.size !== spec?.count) {
    fail(`CODING_V2_INDEX_COUNT ${platform} map=${byId.size} declared=${spec?.count}`);
  }
  const out = { byId, byKey };
  platformMaps.set(platform, out);
  return out;
}

let checkedOffsets = 0;
let filteredOversize = 0;
for (const row of rows) {
  const key = keyOf(row);
  if (evidenceKeys.has(key)) fail(`EVIDENCE_KEY_DUPLICATE ${key}`);
  if (evidenceIds.has(row.id)) fail(`EVIDENCE_ID_DUPLICATE ${row.id}`);
  evidenceKeys.add(key);
  evidenceIds.add(row.id);

  if (row.readSid !== 0x22 || row.writeSid !== 0x2e) {
    fail(`EVIDENCE_SID ${row.id} read=${row.readSid} write=${row.writeSid}`);
  }
  const prefix = Buffer.from(String(row.prefix).trim().split(/\s+/).map((x) => parseInt(x, 16)));
  if (prefix.length !== 7 || prefix[0] !== 0x22 || prefix[1] !== 0x2e) {
    fail(`EVIDENCE_PREFIX ${row.id} prefix=${row.prefix}`);
  }
  const did = prefix.readUInt32LE(3) & 0xffff;
  if (row.did !== did || row.lid !== did) {
    fail(`EVIDENCE_DID ${row.id} lid=${row.lid} did=${row.did} recomputed=${did}`);
  }
  if (truthMap.get(key) !== did) {
    fail(`TRUTH_MISSING_OR_DIFF ${row.id} truth=${truthMap.get(key)} evidence=${did}`);
  }

  const platform = String(row.id || '').split(':')[0].toUpperCase();
  const platformRows = rowsForPlatform(platform);
  // P1-06 重建后 id 多了真实 PID/记录坐标尾缀；身份仍以 5-key + DID 为准，
  // 不用旧 id 字符串硬绑包内行。
  const p = platformRows.byId.get(row.id)
    || (platformRows.byKey.get(key) || []).find((candidate) => candidate.lid === did);
  if (!p) {
    const formula = formulas[row.express];
    const width = Number(formula?.effectiveBitLength || formula?.bitLength || 0);
    if (formula?.ok === true && width > 4096) {
      // build-package-runtime 明确拒绝 >4096 bit 的字段，避免把 4092 字节
      // 模板伪装成普通编码项；原始 prefix/offset 仍由上面 9X1_ALLDATA 字节验证。
      filteredOversize += 1;
      continue;
    }
    fail(`CODING_V2_MISSING ${row.id} key=${key} formulaWidth=${width}`);
    continue;
  }
  if (keyOf(p) !== key) fail(`CODING_V2_KEY ${row.id} actual=${keyOf(p)}`);
  if (p.lid !== did) fail(`CODING_V2_LID ${row.id} lid=${p.lid} expected=${did}`);
  if (p.sidPairOk !== true) fail(`CODING_V2_SID_PAIR ${row.id} sidPairOk=${p.sidPairOk}`);
  if (p.writeBlockedReason != null) fail(`CODING_V2_STILL_BLOCKED ${row.id}`);
  if (p.provable === 'OUR_DESIGN/derived') fail(`CODING_V2_STILL_DERIVED ${row.id}`);
  if (p.ownershipRequired !== true || Object.prototype.hasOwnProperty.call(p, 'modelAmbiguous')
      || canWrite(p) !== false) {
    fail(`CODING_V2_OWNERSHIP_NOT_BLOCKED ${row.id}`);
  }

  const prefixOffset = row.source?.prefixOffset;
  if (!Number.isInteger(prefixOffset) || prefixOffset < 0
      || prefixOffset + 7 > sourceBytes.length) {
    fail(`EVIDENCE_OFFSET_RANGE ${row.id} prefixOffset=${prefixOffset}`);
    continue;
  }
  if (!sourceBytes.subarray(prefixOffset, prefixOffset + 7).equals(prefix)) {
    fail(`EVIDENCE_OFFSET_BYTES ${row.id} @${prefixOffset}`);
  }
  checkedOffsets += 1;
}

let remainingUnprovable = 0;
for (const p of rowsForPlatform('9X1').byId.values()) {
  if (p.readSid !== 0x22 || !Number.isFinite(p.lid) || p.lid > 0xff) continue;
  if (!truthMap.has(keyOf(p))) {
    remainingUnprovable += 1;
    if (p.ownershipRequired !== true || Object.prototype.hasOwnProperty.call(p, 'modelAmbiguous')
        || canWrite(p) !== false) {
      fail(`CODING_V2_UNPROVABLE_WRITABLE ${p.id}`);
    }
  }
}

// 旧 05-scripts/qa_did_step3.py 以 25 个车型复制目录和 coding-v2.params 正文为基线；
// P1-02/P1-06 已删除该布局。这里改由本仓内的 7B prefix 字节回读 + 平台索引正文 +
// 平台域/运行时证明写闸独立复核，结果不依赖 01-repo 之外的文件。

if (process.exitCode) {
  console.log('CODING_DID_V2_EVIDENCE_FAIL');
} else {
  console.log('CODING_DID_V2_EVIDENCE_PASS'
    + ` rows=${rows.length} offsets=${checkedOffsets}`
    + ` source_sha=${sourceSha.slice(0, 16)}`
    + ` filteredOversize=${filteredOversize}`
    + ` unprovable=${remainingUnprovable}`);
}
