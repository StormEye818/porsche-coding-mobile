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
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { canWrite } from '../src/schema.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const WORKSPACE = fileURLToPath(new URL('../../', import.meta.url));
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
const sourceRel = evidence?.generatedFrom?.file;
const sourcePath = sourceRel ? join(WORKSPACE, sourceRel) : '';

if (!sourcePath || !existsSync(sourcePath)) {
  fail(`SOURCE_MISSING ${sourceRel || '<unset>'}`);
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
const params = new Map((codingV2.params || []).map((row) => [row.id, row]));

let checkedOffsets = 0;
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

  const p = params.get(row.id);
  if (!p) {
    fail(`CODING_V2_MISSING ${row.id}`);
    continue;
  }
  if (keyOf(p) !== key) fail(`CODING_V2_KEY ${row.id}`);
  if (p.lid !== did) fail(`CODING_V2_LID ${row.id} lid=${p.lid} expected=${did}`);
  if (p.sidPairOk !== true) fail(`CODING_V2_SID_PAIR ${row.id} sidPairOk=${p.sidPairOk}`);
  if (p.writeBlockedReason != null) fail(`CODING_V2_STILL_BLOCKED ${row.id}`);
  if (p.provable === 'OUR_DESIGN/derived') fail(`CODING_V2_STILL_DERIVED ${row.id}`);
  if (canWrite(p) !== true) fail(`CODING_V2_CAN_WRITE_FALSE ${row.id}`);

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
for (const p of codingV2.params || []) {
  if (p.readSid !== 0x22 || !Number.isFinite(p.lid) || p.lid > 0xff) continue;
  if (!truthMap.has(keyOf(p))) {
    remainingUnprovable += 1;
    fail(`CODING_V2_UNPROVABLE ${p.id}`);
  }
}

const qa = spawnSync('python3', ['05-scripts/qa_did_step3.py'], {
  cwd: WORKSPACE,
  encoding: 'utf8',
});
if (qa.status !== 0) {
  fail(`INDEPENDENT_QA_EXIT status=${qa.status} signal=${qa.signal}`);
}
if (!qa.stdout.includes('STEP3_VERDICT OK')) {
  const tail = qa.stdout.trim().split('\n').slice(-3).join(' | ');
  fail(`INDEPENDENT_QA_NOT_OK ${tail}`);
}

if (process.exitCode) {
  console.log('CODING_DID_V2_EVIDENCE_FAIL');
} else {
  console.log('CODING_DID_V2_EVIDENCE_PASS'
    + ` rows=${rows.length} offsets=${checkedOffsets}`
    + ` source_sha=${sourceSha.slice(0, 16)}`
    + ` unprovable=${remainingUnprovable}`);
}
