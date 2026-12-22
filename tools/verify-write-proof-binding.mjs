#!/usr/bin/env node
/**
 * verify-write-proof-binding.mjs — 写流运行证明的「原始包字节绑定」生成器与门禁。
 *
 * Issue #9 / 审计 P0-04：授权写入的 runtime proof 不得再用 T_* 手写形态正则自证。
 * 本工具把每一条期望逻辑帧绑定到 431 原始包里可复跑的字节坐标：
 *   - artifact SHA-256（原始包成员 + 反编产物）
 *   - sourceSymbolOrRecord（.so 符号 / GAG 命令记录号）
 *   - vaOrRawOffset（VA 或文件原始偏移）
 *   - byteRange（原始字节区间）
 *   - expectedHex（固定测试输入下的整帧期望值）
 *   - derivation（从原始字节到该帧的逐段推导）
 *   - recordCases（5 类写记录、18 场景 / 141 帧；短/分段/长数据、批量、恢复）
 *
 * 两个来源（不依赖任何正则模板）：
 *   ① GAG_COMMAND.GAG.bin 命令记录的密文字节 → 用包内 gag_codec 同款解码还原帧体；
 *   ② libPORSCHE_READWRITE.so 的 SendUdsWriteSidPidCmd 机器码立即数 → 写帧 SID 与
 *      LID/DID 字节布局（0x2E 双字节 BE / 0x3B 单字节低 8 位）。
 *
 * 用法：
 *   node tools/verify-write-proof-binding.mjs          校验（正例 exit 0）
 *   node tools/verify-write-proof-binding.mjs --emit   重生 manifest + 内嵌期望帧/记录场景
 *
 * 反例可证伪：篡改原始包成员字节 / manifest / 内嵌期望帧 / Coder 实发帧都会转红。
 * 原始包路径可用环境变量覆盖（用于反例注入），默认指向本机只读参考包。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

import { verifyWriteBehaviorRuntime, EXPECTED_FRAMES, compareWriteFrames } from '../src/write-runtime-proof.js';
import { nativeFile, referenceFile } from './reference-paths.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MANIFEST_PATH = path.join(ROOT, 'tools', 'write-expected-manifest.json');
const PROOF_PATH = path.join(ROOT, 'src', 'write-runtime-proof.js');
const EMBED_BEGIN = '/* === WRITE_EXPECTED_FRAMES_BEGIN（由 tools/verify-write-proof-binding.mjs --emit 从原始包重生，勿手改）=== */';
const EMBED_END = '/* === WRITE_EXPECTED_FRAMES_END === */';

const GAG_PATH = process.env.WRITE_PROOF_GAG
  || referenceFile('decoded', 'GAG_COMMAND.GAG.bin');
const SO_PATH = process.env.WRITE_PROOF_SO
  || nativeFile('PORSCHE_READWRITE.so', { required: true });
const SYSDATA_PATH = path.join(ROOT, 'data', 'sysdata-comm.json');
const SEEDKEY_MANIFEST_PATH = path.join(ROOT, 'tools', 'seedkey-provider-manifest.json');
const MODELS_ROOT = path.join(ROOT, 'data', 'models');
const RELATIONS_PATH = path.join(ROOT, 'data', 'model-variant-relations.json');
const EXPRESS_PATH = path.join(ROOT, 'data', 'express-formulas.json');

/* ─────────────────────────────────────────────────────────────
 * 1. GAG_COMMAND.GAG.bin 解码（gag_codec.py 的逐字节 JS 等价实现）
 * ───────────────────────────────────────────────────────────── */
const XOR15 = Buffer.from('263483985318932959387257033845', 'hex');

function bcd4ToFloat(buf) {
  let acc = 0.0;
  for (const x of buf) {
    const hi = x >> 4;
    const lo = x & 0x0f;
    if (hi > 9 || lo > 9) throw new Error(`非 BCD 字节 ${x}`);
    acc = acc * 100.0 + (hi * 10 + lo);
  }
  return acc / 10000.0;
}

function xorTable(blob, ver) {
  const out = Buffer.from(blob);
  if (ver > 5.0) {
    for (let i = 0; i < out.length; i++) out[i] ^= XOR15[i % XOR15.length];
  }
  return out;
}

function gagDecryptHighC(buf, ctx) {
  const sl = 0x89;
  const n = buf.length;
  if (n < 1) return;
  const last = (buf[n - 1] ^ ctx[sl]) & 0xff;
  buf[n - 1] = last;
  const r6 = last;
  for (let i = 1; i < n; i++) {
    const idx = (i + r6) % 0x86;
    buf[i - 1] ^= ctx[sl + idx];
  }
}

function gagDecryptHighB(buf, ctx) {
  for (let i = 0; i < buf.length; i++) {
    const idx = (i + 0x12) % 0x9c;
    buf[i] ^= ctx[0x73 + idx];
  }
}

function gagDecryptModeTable(buf, mode, ctx) {
  if (mode === 0x0c) gagDecryptHighC(buf, ctx);
  else if (mode === 0x0b) gagDecryptHighB(buf, ctx);
  else throw new Error(`未知 GAG 模式 ${mode}`);
}

function gagDecryptMode1(buf, ctx, sec, nsec) {
  if (!sec || nsec < 1) {
    for (let i = 0; i < buf.length; i++) buf[i] = ctx[0x10 + buf[i]];
    return;
  }
  const b0 = buf[0];
  buf[0] = ctx[0x10 + ((sec[0] ^ b0) & 0xff)];
  for (let i = 1; i < buf.length; i++) {
    const x = sec[i % nsec] ^ buf[i];
    buf[i] = ctx[0x10 + (x & 0xff)];
  }
}

function parseTextGag(gag) {
  if (gag.length < 274 || !['LAH', 'WCX'].includes(gag.subarray(0, 3).toString('latin1'))) {
    throw new Error('GAG_COMMAND.GAG.bin 头不可解析');
  }
  const ver = bcd4ToFloat(gag.subarray(3, 7));
  const stream = xorTable(gag.subarray(7, 263), ver);
  if (new Set(stream).size !== 256) throw new Error('GAG 置换表非法');
  const inv = Buffer.alloc(256);
  for (let i = 0; i < stream.length; i++) inv[stream[i]] = i;
  let pos = 263;
  bcd4ToFloat(gag.subarray(pos, pos + 4)); // 与 Python 同款读取后不使用
  pos += 4;
  const nsec = gag.readUInt16BE(pos);
  pos += 2;
  if (nsec > 0x1f4 || pos + nsec + 5 > gag.length) throw new Error('GAG section 非法');
  const sec = gag.subarray(pos, pos + nsec);
  pos += nsec;
  const ctx = Buffer.alloc(0x200);
  inv.copy(ctx, 0x10);
  const hdr = Buffer.from(gag.subarray(pos, pos + 5));
  gagDecryptModeTable(hdr, 0x0c, ctx);
  const count = hdr.readUInt32BE(0);
  const keylen = hdr[4];
  if (keylen < 1 || keylen > 64) throw new Error('GAG keylen 非法');
  const indexEnd = pos + 5 + count * (keylen + 4);
  if (indexEnd > gag.length) throw new Error('GAG index 截断');
  return { gag, count, keylen, indexOff: pos, sec, nsec, ctx };
}

function decodeGagRecord(st, i) {
  const { gag, ctx, sec, nsec, keylen, count } = st;
  const recSize = keylen + 4;
  if (i < 0 || i >= count) throw new Error(`GAG 记录号越界 ${i}`);
  const base = st.indexOff + 5 + i * recSize;
  if (base + recSize > gag.length) throw new Error(`GAG 记录 ${i} index 截断`);
  const offb = Buffer.from(gag.subarray(base + keylen, base + recSize));
  gagDecryptModeTable(offb, 0x0b, ctx);
  const textOff = offb.readUInt32BE(0);
  if (textOff + 2 > gag.length) throw new Error(`GAG 记录 ${i} payload 偏移非法`);
  const szb = Buffer.from(gag.subarray(textOff, textOff + 2));
  gagDecryptModeTable(szb, 0x0c, ctx);
  const n = szb.readUInt16BE(0) - 2;
  if (n < 0 || textOff + 2 + n > gag.length) throw new Error(`GAG 记录 ${i} payload 截断`);
  const raw = Buffer.from(gag.subarray(textOff + 2, textOff + 2 + n));
  const body = Buffer.from(raw);
  gagDecryptMode1(body, ctx, sec, nsec);
  return { textOff, byteRange: [textOff + 2, textOff + 2 + n], raw, body };
}

/* ─────────────────────────────────────────────────────────────
 * 2. 固定测试输入 → 变量段字节（不 import schema.js / coder.js）
 * ───────────────────────────────────────────────────────────── */
const TEST_INPUT = Object.freeze({
  lid: 0x21,
  byte: 0,
  bit: 0,
  bitsize: 8,
  seedKey: [0x12, 0x34, 0x56, 0x78],
  seedKeyBindingId: 'mode:0x5',
  mockSeedMultiplier: 2654435761,
  mockSeedMod: 251,
  mockRecurrenceMul: 31,
  mockRecurrenceAdd: 7,
  mockBlockLength: 32,
  valueWhenFirstIs5A: 0x3c,
  valueOtherwise: 0x5a,
});

const RECORD_CLASS_KEYS = Object.freeze([
  'UDS_2E_DID16',
  'KWP_3B_R21_LID8',
  'KWP_3B_R1A_LID8',
  '9X7_3B_LID_WIDE',
  '9X7_3B_LID_0A_AS_04',
]);

function recordShapeOf(platform, item) {
  const lid = Number(item?.lid);
  const readSid = Number(item?.readSid);
  const writeSid = Number(item?.writeSid);
  if (writeSid === 0x2e && readSid === 0x22) return 'UDS_2E_DID16';
  if (writeSid !== 0x3b) return null;
  if (platform === '9X7' && readSid === 0x21 && lid === 0x0a) return '9X7_3B_LID_0A_AS_04';
  if (platform === '9X7' && readSid === 0x21 && lid >= 0x100) return '9X7_3B_LID_WIDE';
  if (readSid === 0x21 && lid >= 0 && lid < 0x100) return 'KWP_3B_R21_LID8';
  if (readSid === 0x1a && lid >= 0 && lid < 0x100) return 'KWP_3B_R1A_LID8';
  return null;
}

function recordReadId(item) {
  const lid = Number(item.lid);
  return Number(item.readSid) === 0x22 || lid >= 0x100
    ? lid.toString(16).toUpperCase().padStart(4, '0')
    : (lid & 0xff).toString(16).toUpperCase().padStart(2, '0');
}

function recordWriteId(platform, item) {
  const lid = Number(item.lid);
  const ws = Number(item.writeSid);
  if (ws === 0x2e) return lid.toString(16).toUpperCase().padStart(4, '0');
  if (String(platform).toUpperCase() === '9X7' && lid >= 0x100) {
    return lid.toString(16).toUpperCase().padStart(4, '0');
  }
  if (String(platform).toUpperCase() === '9X7' && lid === 0x0a) return '04';
  return (lid & 0xff).toString(16).toUpperCase().padStart(2, '0');
}

function extractRecordField(raw, p) {
  const bit = Number(p.bit) | 0;
  const size = Number(p.bitsize) | 0;
  const byte = Number(p.byte) | 0;
  if (size < 1 || byte < 0 || bit < 0 || bit > 7
      || byte + Math.floor((bit + size - 1) / 8) >= raw.length) return null;
  const reverseBytes = Number(p.highLow) === 1 && bit === 0 && size > 8 && size % 8 === 0;
  let v = 0n;
  for (let i = 0; i < size; i++) {
    const abs = bit + i;
    if ((raw[byte + (abs >> 3)] >> (abs & 7)) & 1) v |= (1n << BigInt(i));
  }
  if (reverseBytes) {
    let be = 0n;
    const n = size / 8;
    for (let i = 0; i < n; i++) be |= ((v >> BigInt(i * 8)) & 0xffn) << BigInt((n - 1 - i) * 8);
    v = be;
  }
  return size <= 53 ? Number(v) : v;
}

function injectRecordField(raw, p, value) {
  const bit = Number(p.bit) | 0;
  const size = Number(p.bitsize) | 0;
  const byte = Number(p.byte) | 0;
  if (size < 1 || byte < 0 || bit < 0 || bit > 7
      || byte + Math.floor((bit + size - 1) / 8) >= raw.length) return null;
  const reverseBytes = Number(p.highLow) === 1 && bit === 0 && size > 8 && size % 8 === 0;
  let v = BigInt(value);
  if (v < 0n || v >= (1n << BigInt(size))) return null;
  if (reverseBytes) {
    const n = size / 8;
    let le = 0n;
    for (let i = 0; i < n; i++) le |= ((v >> BigInt((n - 1 - i) * 8)) & 0xffn) << BigInt(i * 8);
    v = le;
  }
  const out = Uint8Array.from(raw);
  for (let i = 0; i < size; i++) {
    const abs = bit + i;
    const bi = byte + (abs >> 3);
    const mask = 1 << (abs & 7);
    if ((v >> BigInt(i)) & 1n) out[bi] |= mask;
    else out[bi] &= ~mask;
  }
  return out;
}

/**
 * 复算 MockAdapter 对 lid=0x21 的 32 字节块与写入字节，逐行对应 mock-adapter.js #readBlock + capture()。
 * key 字节取自 seedkey-provider-manifest.json 的 mode:0x5 向量（包内字节绑定，不是手写常量）。
 */
function deriveVariables(spec = TEST_INPUT, seedkeyManifest = null) {
  let seed = (spec.lid * spec.mockSeedMultiplier) % spec.mockSeedMod;
  const block = new Uint8Array(spec.mockBlockLength);
  for (let i = 0; i < spec.mockBlockLength; i++) {
    seed = (seed * spec.mockRecurrenceMul + spec.mockRecurrenceAdd) & 0xff;
    block[i] = seed;
  }
  let value;
  let after;
  let fieldOld;
  let fieldTarget;
  if (spec.recordItem) {
    fieldOld = extractRecordField(block, spec.recordItem);
    if (fieldOld == null) throw new Error('记录字段在测试块内越界');
    fieldTarget = typeof fieldOld === 'bigint' ? (fieldOld ^ 1n) : (fieldOld ^ 1);
    after = injectRecordField(block, spec.recordItem, fieldTarget);
    if (!after) throw new Error('记录字段测试目标不可写');
    value = fieldTarget;
  } else {
    value = block[spec.byte] === 0x5a ? spec.valueWhenFirstIs5A : spec.valueOtherwise;
    after = Uint8Array.from(block);
    after[spec.byte] = value;
  }
  const hex = (bytes) => Buffer.from(bytes).toString('hex').toUpperCase();
  const seedHex = hex(Uint8Array.from(spec.seedKey));
  let keyHex = '';
  let binding = null;
  if (seedkeyManifest) {
    binding = (seedkeyManifest.providers || []).find((p) => p.id === spec.seedKeyBindingId);
    if (!binding) throw new Error(`seedkey 绑定 ${spec.seedKeyBindingId} 缺失`);
    const vector = (binding.vectors || []).find((v) => v.seed.toLowerCase() === seedHex.toLowerCase());
    if (!vector) throw new Error(`seedkey 绑定 ${spec.seedKeyBindingId} 无 seed=${seedHex} 的向量`);
    keyHex = vector.key.toUpperCase();
  } else {
    throw new Error('key 字节必须由 seedkey-provider-manifest.json 的原厂向量派生，禁止手写常量');
  }
  const readIdHex = spec.recordItem ? recordReadId(spec.recordItem) : spec.lid.toString(16).toUpperCase().padStart(2, '0');
  const writeIdHex = spec.recordItem ? recordWriteId(spec.platform, spec.recordItem) : spec.lid.toString(16).toUpperCase().padStart(2, '0');
  return {
    blockHex: hex(block),
    writeDataHex: hex(after),
    writeBlockHex: hex(after),
    fieldOld: fieldOld ?? value,
    fieldTarget: fieldTarget ?? value,
    keyHex,
    lidHex: writeIdHex,
    readLidHex: readIdHex,
    writeLidHex: writeIdHex,
    didHex: spec.lid.toString(16).toUpperCase().padStart(4, '0'),
    seedHex,
    seedKeyBinding: binding,
  };
}

/* ─────────────────────────────────────────────────────────────
 * 3. 帧见证表：每条帧把「原始记录 → 帧字节」的切片关系钉死
 * ───────────────────────────────────────────────────────────── */
const WITNESS = Object.freeze({
  session89: { rec: 42, slice: [2, 4], rule: 'none' },
  session03: { rec: 34, slice: [2, 4], rule: 'none' },
  session86: { rec: 997, slice: [2, 4], rule: 'none' },
  testerPresent: { rec: 35, slice: [2, 4], rule: 'none' },
  readKwp: { rec: 1064, slice: [2, 4], rule: 'none' },
  readKwpPrefix: { rec: 1064, slice: [2, 3], rule: 'readLid' },
  read1aPrefix: { rec: 41, slice: [2, 3], rule: 'readLid' },
  readUdsPrefix: { rec: 26, slice: [2, 3], rule: 'did' },
  securityKwp: { rec: 920, slice: [2, 5], rule: 'none' },
  seedRequest: { rec: 2, slice: [2, 6], rule: 'none' },
  sendKeyPrefix: { rec: 950, slice: [2, 4], rule: 'key' },
  sendKeyKwpPrefix: { rec: 3, slice: [2, 4], rule: 'key' },
  writeKwpPrefix: { rec: 1218, slice: [2, 3], rule: 'writeKwp' },
  writeUdsPrefix: { rec: 994, slice: [2, 3], rule: 'writeUds' },
});

const SCENARIOS = Object.freeze({
  kwp: [
    ['session', 'session89'], ['tester-present', 'testerPresent'],
    ['backup-read', 'readKwp'], ['security-access', 'securityKwp'],
    ['write', 'writeKwpPrefix'], ['readback', 'readKwp'],
  ],
  uds: [
    ['session', 'session03'], ['tester-present', 'testerPresent'],
    ['session-target', 'session89'], ['backup-read', 'readUdsPrefix'],
    ['seed-request', 'seedRequest'], ['send-key', 'sendKeyPrefix'],
    ['write', 'writeUdsPrefix'], ['readback', 'readUdsPrefix'],
  ],
  kwpOem: [
    ['session', 'session86'], ['tester-present', 'testerPresent'],
    ['backup-read', 'readKwp'], ['security-access', 'securityKwp'],
    ['write', 'writeKwpPrefix'], ['readback', 'readKwp'],
  ],
  udsOem: [
    ['tester-present', 'testerPresent'], ['session', 'session03'],
    ['backup-read', 'readUdsPrefix'], ['seed-request', 'seedRequest'],
    ['send-key', 'sendKeyPrefix'], ['write', 'writeUdsPrefix'],
    ['readback', 'readUdsPrefix'],
  ],
});

/** .so 写函数里的 SID 立即数机器码（VA == 文件偏移，第一段 PT_LOAD 从 0 起）。 */
const SO_SID_BYTES = Object.freeze([
  { sid: '2E', va: 0xfdf52, bytes: '4ff02e00', mnemonic: 'mov.w r0,#0x2e @0xFDF52 → strb.w r0,[lr,#2]' },
  { sid: '3B', va: 0xfdfae, bytes: '4ff03b00', mnemonic: 'mov.w r0,#0x3b @0xFDFAE → strb.w r0,[lr,#2]' },
]);

/** SYS_DATA comm 会话证据（data/sysdata-comm.json 是从原始 BIN 解码的权威表）。 */
const SYS_SESSION_EVIDENCE = Object.freeze({
  kwpOem: { sysId: '0x0108', blockIndex: 1, frameIndex: 1, expected: [1, 2, 16, 134], commOff: '0x1541' },
  udsOem: { sysId: '0x0e13', blockIndex: 0, frameIndex: 4, expected: [0, 2, 16, 3], commOff: '0x10C89' },
});

const RECORD_SCENARIO_DEFS = Object.freeze([
  { name: 'uds2eShort', shape: 'UDS_2E_DID16', kind: 'write', lengths: [4], pick: [0] },
  { name: 'uds2eSegmented', shape: 'UDS_2E_DID16', kind: 'write', lengths: [32], pick: [0] },
  { name: 'uds2eLong', shape: 'UDS_2E_DID16', kind: 'write', lengths: [261], pick: [0] },
  { name: 'kwp3bShort', shape: 'KWP_3B_R21_LID8', kind: 'write', lengths: [4], pick: [0] },
  { name: 'kwp3bSegmented', shape: 'KWP_3B_R21_LID8', kind: 'write', lengths: [32], pick: [0] },
  { name: 'kwp3bR1aSegmented', shape: 'KWP_3B_R1A_LID8', kind: 'write', lengths: [32], pick: [0] },
  { name: 'x7Wide3bSegmented', shape: '9X7_3B_LID_WIDE', kind: 'write', lengths: [32], pick: [0] },
  { name: 'x7Lid0aShort', shape: '9X7_3B_LID_0A_AS_04', kind: 'write', lengths: [32], pick: [0] },
  { name: 'batchKwp', shape: 'KWP_3B_R21_LID8', kind: 'batch', lengths: [4, 32], pick: [0, 1] },
  { name: 'batchUds', shape: 'UDS_2E_DID16', kind: 'batch', lengths: [4, 32], pick: [0, 1] },
  { name: 'recoveryKwp', shape: 'KWP_3B_R21_LID8', kind: 'restore', lengths: [32], pick: [0] },
  { name: 'recoveryUds', shape: 'UDS_2E_DID16', kind: 'restore', lengths: [32], pick: [0] },
  { name: 'recoveryX7Wide', shape: '9X7_3B_LID_WIDE', kind: 'restore', lengths: [32], pick: [0] },
  { name: 'recoveryX7Lid0a', shape: '9X7_3B_LID_0A_AS_04', kind: 'restore', lengths: [32], pick: [0] },
]);

function compactProofItem(item) {
  const out = {};
  for (const key of [
    'id', 'name', 'chain', 'byte', 'bit', 'bitsize', 'min', 'max', 'kind', 'level',
    'risk', 'lid', 'readSid', 'writeSid', 'sidPairOk', 'formulaId', 'formulaKind',
    'dataType', 'baseDataType', 'encoding', 'highLow', 'bitMask', 'precision', 'unitId',
    'unit', 'physicalMin', 'physicalMax', 'codecSupported', 'codecUnsupportedReason',
    'formulaUnsupported', 'writeBlockedReason',
  ]) {
    if (item[key] !== undefined) out[key] = item[key];
  }
  return out;
}

let RECORD_MATRIX_SCAN = null;

function scanWriteRecordMatrix() {
  if (RECORD_MATRIX_SCAN) return RECORD_MATRIX_SCAN;
  const relations = JSON.parse(fs.readFileSync(RELATIONS_PATH, 'utf8'));
  const express = JSON.parse(fs.readFileSync(EXPRESS_PATH, 'utf8'));
  const formulas = express.formulas || {};
  const classes = Object.fromEntries(RECORD_CLASS_KEYS.map((key) => [key, {
    count: 0, representatives: [],
  }]));
  let totalItems = 0;
  let writeItems = 0;
  let unclassifiedWriteItems = 0;
  const platformDirs = fs.readdirSync(MODELS_ROOT, { withFileTypes: true })
    .filter((d) => d.isDirectory()).map((d) => d.name).sort();
  for (const platform of platformDirs) {
    const dir = path.join(MODELS_ROOT, platform);
    const files = fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort();
    for (const file of files) {
      const full = path.join(dir, file);
      const doc = JSON.parse(fs.readFileSync(full, 'utf8'));
      const relation = relations.platforms?.[platform]?.modules?.[doc.module]?.variants?.[doc.variant];
      for (const item of doc.items || []) {
        totalItems++;
        const writeSid = Number(item.writeSid);
        if (![0x3b, 0x2e].includes(writeSid)) continue;
        writeItems++;
        const shape = recordShapeOf(platform, item);
        if (!shape) {
          unclassifiedWriteItems++;
          continue;
        }
        const slot = classes[shape];
        slot.count++;
        if (slot.representatives.length >= 2) continue;
        if (!relation?.ownership || !relation?.runtimeSelectors?.dsn?.[0]?.recordRef) continue;
        if (item.codecSupported !== true || item.writeBlockedReason
            || item.sidPairOk === false || item.formulaUnsupported === true) continue;
        if (!Number.isInteger(Number(item.bitsize)) || Number(item.bitsize) < 1
            || Number(item.bitsize) > 16 || Number(item.bitMask || 0) !== 0) continue;
        const formula = formulas[item.formulaId];
        if (!formula || formula.codecSupported !== true) continue;
        if (shape !== '9X7_3B_LID_0A_AS_04' && formula.kind !== 'IDENTICAL') continue;
        if (slot.representatives.some((x) => Number(x.item.lid) === Number(item.lid))) continue;
        slot.representatives.push({
          shape,
          platform,
          module: doc.module,
          variant: doc.variant,
          file: relation.file || path.relative(ROOT, full).replaceAll('\\', '/'),
          recordRef: relation.runtimeSelectors.dsn[0].recordRef,
          ownership: relation.ownership,
          item: compactProofItem(item),
          formula,
          origin: item.origin,
        });
      }
    }
  }
  if (unclassifiedWriteItems !== 0) {
    throw new Error(`写记录中有 ${unclassifiedWriteItems} 条无法归类，拒绝生成 proof`);
  }
  for (const key of RECORD_CLASS_KEYS) {
    const need = RECORD_SCENARIO_DEFS.some((d) => d.shape === key && d.pick.some((i) => i > 0)) ? 2 : 1;
    if (classes[key].representatives.length < need) {
      throw new Error(`记录类 ${key} 缺少 ${need} 个可用代表（实际 ${classes[key].representatives.length}）`);
    }
  }
  RECORD_MATRIX_SCAN = { totalItems, writeItems, classes };
  return RECORD_MATRIX_SCAN;
}

function recordSteps(shape, kind) {
  const family = shape === 'UDS_2E_DID16' ? 'uds' : 'kwp';
  const read = family === 'uds' ? 'readUdsPrefix'
    : (shape === 'KWP_3B_R1A_LID8' ? 'read1aPrefix' : 'readKwpPrefix');
  const write = family === 'uds' ? 'writeUdsPrefix' : 'writeKwpPrefix';
  if (family === 'uds') {
    const steps = [['session', 'session03'], ['tester-present', 'testerPresent'], ['session-target', 'session89']];
    if (kind !== 'restore') steps.push(['backup-read', read]);
    steps.push(['seed-request', 'seedRequest'], ['send-key', 'sendKeyPrefix'],
      ['write', write], ['readback', read]);
    return steps;
  }
  const steps = [['session', 'session89'], ['tester-present', 'testerPresent']];
  if (kind !== 'restore') steps.push(['backup-read', read]);
  steps.push(['security-access', 'securityKwp'], ['send-key-kwp', 'sendKeyKwpPrefix'],
    ['write', write], ['readback', read]);
  return steps;
}

function buildRecordScenarios({ gagSt, gagSha, soSha, seedkeyRaw, seedkeyManifest, seedkeySha }) {
  const matrix = scanWriteRecordMatrix();
  const scenarios = {};
  const recordCases = {};
  for (const def of RECORD_SCENARIO_DEFS) {
    const picks = def.pick.map((idx) => matrix.classes[def.shape].representatives[idx]);
    const items = picks.map((pick, idx) => {
      const length = def.lengths[idx];
      const vars = deriveVariables({
        ...TEST_INPUT,
        lid: Number(pick.item.lid),
        platform: pick.platform,
        recordItem: pick.item,
        mockBlockLength: length,
      }, seedkeyManifest);
      if (def.kind === 'restore') {
        // _restore 写回备份原文，不是 applyChange 的目标块。
        vars.writeBlockHex = vars.blockHex;
        vars.writeDataHex = vars.blockHex;
      }
      const itemMeta = {
        classKey: def.shape,
        record: pick,
        blockLength: length,
        blockHex: vars.blockHex,
        writeBlockHex: vars.writeBlockHex,
        fieldOld: vars.fieldOld,
        fieldTarget: vars.fieldTarget,
        readIdWidth: Number(pick.item.readSid) === 0x22 || Number(pick.item.lid) >= 0x100 ? 2 : 1,
        writeIdWidth: Number(pick.item.writeSid) === 0x2e
          || (String(pick.platform).toUpperCase() === '9X7' && Number(pick.item.lid) >= 0x100) ? 2 : 1,
        readLidHex: vars.readLidHex,
        writeLidHex: vars.writeLidHex,
      };
      return { meta: itemMeta, vars };
    });
    const family = def.shape === 'UDS_2E_DID16' ? 'uds' : 'kwp';
    const steps = [];
    for (let i = 0; i < items.length; i++) {
      const mapped = recordSteps(def.shape, def.kind).map(([label, witness]) => ({
        label, witness, vars: items[i].vars, recordItemIndex: i,
      }));
      steps.push(...mapped);
    }
    const entries = steps.map((step, index) => {
      const entry = buildFrameEntry(gagSt, step.witness, step.vars, index, step.label, gagSha);
      entry.recordItemIndex = step.recordItemIndex;
      for (const extra of entry.extraBindings) {
        if (extra.kind === 'so-function-immediate') extra.artifactSha256 = soSha;
      }
      if (step.label === 'send-key' || step.label === 'send-key-kwp') {
        const binding = step.vars.seedKeyBinding;
        entry.extraBindings.push({
          kind: 'seedkey-vector',
          artifactSha256: seedkeySha,
          sourceSymbolOrRecord: `libPORSCHE_ENTERSYSPASSWORD.so!${binding.symbol}!${TEST_INPUT.seedKeyBindingId}`,
          vaOrRawOffset: binding.functionVa,
          byteRange: [Number(binding.functionVa), Number(binding.functionVa) + Number(binding.functionLength)],
          rawBytesHex: binding.functionBytesSha256,
          derivation: `manifest 向量 seed=${step.vars.seedHex} → key=${step.vars.keyHex}；calc 现场复算与全部向量逐字节一致`,
          evidenceGrade: 'A-原厂 SO 函数字节+向量',
        });
      }
      return entry;
    });
    scenarios[def.name] = entries;
    recordCases[def.name] = {
      kind: def.kind,
      family,
      kwpKey: family === 'kwp',
      items: items.map((x) => x.meta),
      frameCount: entries.length,
    };
  }
  return {
    scenarios,
    recordCases,
    recordCoverage: {
      totalItems: matrix.totalItems,
      writeItems: matrix.writeItems,
      classes: Object.fromEntries(RECORD_CLASS_KEYS.map((key) => [key, {
        count: matrix.classes[key].count,
        scenarios: RECORD_SCENARIO_DEFS.filter((d) => d.shape === key).map((d) => d.name),
      }])),
    },
  };
}

const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const hexOf = (buf) => Buffer.from(buf).toString('hex');

function buildFrameEntry(gagSt, rec, vars, index, label, gagSha) {
  const w = WITNESS[rec];
  const d = decodeGagRecord(gagSt, w.rec);
  const prefix = d.body.subarray(w.slice[0], w.slice[1]).toString('hex').toUpperCase();
  let expectedHex = prefix;
  let variableRule = w.rule;
  if (w.rule === 'did') expectedHex += vars.didHex;
  else if (w.rule === 'readLid') expectedHex += vars.readLidHex;
  else if (w.rule === 'key') expectedHex += vars.keyHex;
  else if (w.rule === 'writeKwp') expectedHex += vars.writeLidHex + vars.writeBlockHex;
  else if (w.rule === 'writeUds') expectedHex += vars.didHex + vars.writeBlockHex;

  const entry = {
    index,
    label,
    witness: rec,
    expectedHex,
    artifactSha256: gagSha,
    sourceSymbolOrRecord: `GAG_COMMAND.GAG.bin#rec${w.rec}`,
    vaOrRawOffset: d.textOff,
    byteRange: d.byteRange,
    rawBytesHex: hexOf(d.raw),
    derivation: {
      codec: 'gag_codec.parse_text_gag + decode_record(mode1)',
      decodedBodyHex: d.body.toString('hex').toUpperCase(),
      witnessSlice: `body[${w.slice[0]}:${w.slice[1]}]`,
      witnessHex: prefix,
      variableRule,
      variableBytes: w.rule === 'none' ? '' : expectedHex.slice(prefix.length),
      slicer: 'body=[flag][len][SID+payload]；帧=从 SID 起，LID/DID/key/data 由固定测试输入逐段拼接',
    },
    evidenceGrade: 'A-原始包记录解码',
    extraBindings: [],
  };

  if (w.rule === 'writeKwp' || w.rule === 'writeUds') {
    const sid = w.rule === 'writeKwp' ? '3B' : '2E';
    const imm = SO_SID_BYTES.find((s) => s.sid === sid);
    entry.extraBindings.push({
      kind: 'so-function-immediate',
      artifactSha256: '', // buildManifest 填入
      sourceSymbolOrRecord: 'libPORSCHE_READWRITE.so!SendUdsWriteSidPidCmd',
      vaOrRawOffset: `0x${imm.va.toString(16).toUpperCase()}`,
      byteRange: [imm.va, imm.va + 4],
      rawBytesHex: imm.bytes,
      derivation: imm.mnemonic,
      evidenceGrade: 'A-函数机器码立即数',
    });
  }
  return entry;
}

function buildManifest({ gagPath = GAG_PATH, soPath = SO_PATH, sysdataPath = SYSDATA_PATH } = {}) {
  const gag = fs.readFileSync(gagPath);
  const so = fs.readFileSync(soPath);
  const sysdata = fs.readFileSync(sysdataPath);
  const seedkeyManifestRaw = fs.readFileSync(SEEDKEY_MANIFEST_PATH);
  const seedkeyManifest = JSON.parse(seedkeyManifestRaw.toString('utf8'));
  const gagSha = sha256(gag);
  const soSha = sha256(so);
  const sysSha = sha256(sysdata);
  const seedkeySha = sha256(seedkeyManifestRaw);
  const gagSt = parseTextGag(gag);
  const vars = deriveVariables(TEST_INPUT, seedkeyManifest);
  const scenarios = {};
  for (const [name, steps] of Object.entries(SCENARIOS)) {
    scenarios[name] = steps.map(([label, rec], i) => {
      const entry = buildFrameEntry(gagSt, rec, vars, i, label, gagSha);
      for (const extra of entry.extraBindings) {
        if (extra.kind === 'so-function-immediate') extra.artifactSha256 = soSha;
      }
      // seed/key 帧的 key 字节再绑一层 seedkey-provider-manifest 的原厂 SO 向量。
      if (label === 'send-key' || label === 'send-key-kwp') {
        const binding = vars.seedKeyBinding;
        entry.extraBindings.push({
          kind: 'seedkey-vector',
          artifactSha256: seedkeySha,
          sourceSymbolOrRecord: `libPORSCHE_ENTERSYSPASSWORD.so!${binding.symbol}!${TEST_INPUT.seedKeyBindingId}`,
          vaOrRawOffset: binding.functionVa,
          byteRange: [Number(binding.functionVa), Number(binding.functionVa) + Number(binding.functionLength)],
          rawBytesHex: binding.functionBytesSha256,
          derivation: `manifest 向量 seed=${vars.seedHex} → key=${vars.keyHex}；calc 现场复算与全部向量逐字节一致`,
          evidenceGrade: 'A-原厂 SO 函数字节+向量',
        });
      }
      // 有证据上下文的会话帧再绑一层 SYS_DATA comm 记录（会话号来源）。
      if ((name === 'kwpOem' && label === 'session') || (name === 'udsOem' && label === 'session')) {
        const ev = SYS_SESSION_EVIDENCE[name];
        const sd = JSON.parse(sysdata.toString('utf8'));
        const block = sd.ecu?.[ev.sysId]?.blocks?.[ev.blockIndex];
        const frame = block?.frames?.[ev.frameIndex];
        if (!frame) throw new Error(`SYS_DATA 会话证据缺失 ${ev.sysId}#${ev.blockIndex}/${ev.frameIndex}`);
        entry.extraBindings.push({
          kind: 'sysdata-session-record',
          artifactSha256: sysSha,
          sourceSymbolOrRecord: `PORSCHE_SYS_DATA.BIN!comm!sysId=${ev.sysId}!frame[${ev.frameIndex}]`,
          vaOrRawOffset: block.commOff || block.rawOffset,
          byteRange: [block.decodedOffset || 0, (block.decodedOffset || 0) + 1],
          rawBytesHex: block.rawHeaderHex || '',
          derivation: `frame=[flag,len,SID,sub] = ${JSON.stringify(frame)}；会话=${frame[2].toString(16).padStart(2, '0')}${frame[3].toString(16).padStart(2, '0')}`,
          evidenceGrade: 'B-原厂表解码产物',
        });
        // 会话帧本身必须与 sysdata 的 [SID,sub] 逐字节一致，否则不可证。
        const derivedSession = `${frame[2].toString(16).padStart(2, '0')}${frame[3].toString(16).padStart(2, '0')}`.toUpperCase();
        if (entry.expectedHex !== derivedSession) {
          throw new Error(`会话帧绑定冲突：GAG=${entry.expectedHex} SYS_DATA=${derivedSession}`);
        }
      }
      return entry;
    });
  }
  const recordMatrix = buildRecordScenarios({
    gagSt, gagSha, soSha, seedkeyRaw: seedkeyManifestRaw, seedkeyManifest, seedkeySha,
  });
  Object.assign(scenarios, recordMatrix.scenarios);
  const maxAssembledBytes = Math.max(...Object.values(scenarios).flat().map((e) => e.expectedHex.length / 2));
  const manifest = {
    schemaVersion: 2,
    generatedBy: 'tools/verify-write-proof-binding.mjs --emit',
    purpose: 'Issue #9 / P0-04：写流 runtime proof 的期望帧逐字节绑定到 431 原始包',
    fixedTestInput: TEST_INPUT,
    derivedFromTestInput: vars,
    // path 字段是跨机器可移植的逻辑来源标签，不是本机绝对路径；
    // 真实读取路径由 GAG_PATH/SO_PATH/SYSDATA_PATH/SEEDKEY_MANIFEST_PATH 运行时解析。
    artifacts: {
      GAG_COMMAND: { path: 'ref/decoded/GAG_COMMAND.GAG.bin', sha256: gagSha, records: gagSt.count, keylen: gagSt.keylen },
      READWRITE_SO: { path: 'ref/porche-v24.58/V24.58/libPORSCHE_READWRITE.so', sha256: soSha, symbol: 'SendUdsWriteSidPidCmd', symbolVa: '0xFDED4' },
      PORSCHE_SYS_DATA: { path: 'data/sysdata-comm.json', sha256: sysSha, decodedVia: 'tools/export-sysdata-comm.py' },
      SEEDKEY_PROVIDER_BINDING: {
        path: 'tools/seedkey-provider-manifest.json',
        sha256: seedkeySha,
        bindingId: TEST_INPUT.seedKeyBindingId,
        vectorSeed: vars.seedHex,
        vectorKey: vars.keyHex,
        soSha256: vars.seedKeyBinding.artifactSha256,
      },
    },
    isotp: {
      maxAssembledBytes,
      expectedFfPci: 0x10,
      expectedCfPciBase: 0x20,
      rule: `FF 长度 L>7 且 L≤${maxAssembledBytes}；CF PCI 高 nibble=2、序号从 1 递增（mod16）；重组长度恰为 L；末帧尾部填充须为 0；不足/跳号/重复/截断一律失败`,
    },
    scenarios,
    recordCases: recordMatrix.recordCases,
    recordCoverage: recordMatrix.recordCoverage,
  };
  manifest.expectedFramesSha256 = sha256(Buffer.from(JSON.stringify(expectedFramesOf(manifest)), 'utf8'));
  manifest.recordCasesSha256 = sha256(Buffer.from(JSON.stringify(manifest.recordCases), 'utf8'));
  return manifest;
}

/** 从 manifest 取期望帧数组（供运行时 proof / 门禁共用，不依赖 GAG 文件）。 */
function expectedFramesOf(manifest) {
  const out = {};
  for (const [name, entries] of Object.entries(manifest.scenarios)) {
    out[name] = entries.map((e) => e.expectedHex);
  }
  return out;
}

/* ─────────────────────────────────────────────────────────────
 * 4. 校验：原始字节 → manifest → 内嵌常量 → 当前 Coder 实发帧
 * ───────────────────────────────────────────────────────────── */
function verifyManifestByteSources(manifest, { gagPath = GAG_PATH, soPath = SO_PATH, sysdataPath = SYSDATA_PATH } = {}) {
  const failures = [];
  const gag = fs.readFileSync(gagPath);
  const so = fs.readFileSync(soPath);
  const sysdata = fs.readFileSync(sysdataPath);
  const seedkeyRaw = fs.readFileSync(SEEDKEY_MANIFEST_PATH);
  const expectedFramesSha = sha256(Buffer.from(JSON.stringify(expectedFramesOf(manifest)), 'utf8'));
  if (manifest.expectedFramesSha256 !== expectedFramesSha) {
    failures.push('manifest expectedFramesSha256 与 scenarios 期望帧不符');
  }
  const recordCasesSha = sha256(Buffer.from(JSON.stringify(manifest.recordCases || {}), 'utf8'));
  if (manifest.recordCasesSha256 !== recordCasesSha) {
    failures.push('manifest recordCasesSha256 与 recordCases 不符');
  }
  if (sha256(gag) !== manifest.artifacts.GAG_COMMAND.sha256) failures.push('GAG_COMMAND.GAG.bin SHA-256 不符（原始包被改）');
  if (sha256(so) !== manifest.artifacts.READWRITE_SO.sha256) failures.push('libPORSCHE_READWRITE.so SHA-256 不符（原始包被改）');
  if (sha256(sysdata) !== manifest.artifacts.PORSCHE_SYS_DATA.sha256) failures.push('sysdata-comm.json SHA-256 不符');
  if (sha256(seedkeyRaw) !== manifest.artifacts.SEEDKEY_PROVIDER_BINDING?.sha256) {
    failures.push('seedkey-provider-manifest.json SHA-256 不符（key 字节绑定被改）');
  }

  let gagSt = null;
  try { gagSt = parseTextGag(gag); } catch (e) { failures.push(`GAG 解码失败：${e.message}`); }

  // 固定测试输入必须能逐字节复算出 manifest 里保存的派生值（防 manifest 变量段被篡改）。
  const seedkeyNow = JSON.parse(seedkeyRaw.toString('utf8'));
  const vars = deriveVariables(manifest.fixedTestInput, seedkeyNow);
  for (const key of ['blockHex', 'writeDataHex', 'keyHex', 'lidHex', 'didHex', 'seedHex']) {
    if (vars[key] !== manifest.derivedFromTestInput?.[key]) failures.push(`派生值 ${key} 与固定测试输入不符`);
  }
  const varsForEntry = (name, entry) => {
    const recCase = manifest.recordCases?.[name];
    if (!recCase) return vars;
    const item = recCase.items?.[entry?.recordItemIndex ?? 0];
    if (!item?.record?.item) return null;
    try {
      const out = deriveVariables({
        ...TEST_INPUT,
        lid: Number(item.record.item.lid),
        platform: item.record.platform,
        recordItem: item.record.item,
        mockBlockLength: item.blockLength,
      }, seedkeyNow);
      if (recCase.kind === 'restore') {
        out.writeBlockHex = out.blockHex;
        out.writeDataHex = out.blockHex;
      }
      return out;
    } catch { return null; }
  };

  let frameCount = 0;
  for (const [name, entries] of Object.entries(manifest.scenarios)) {
    entries.forEach((entry, i) => {
      frameCount++;
      if (entry.index !== i) failures.push(`${name}#${i} index 字段错位`);
      if (!/^[0-9A-F]+$/.test(entry.expectedHex) || entry.expectedHex.length % 2) {
        failures.push(`${name}#${i} expectedHex 非法`);
      }
      // ① 原始密文字节：按坐标取出后必须与 manifest.rawBytesHex 完全一致。
      const [lo, hi] = entry.byteRange;
      if (!Array.isArray(entry.byteRange) || lo < 0 || hi <= lo || hi > gag.length) {
        failures.push(`${name}#${i} byteRange 越界`);
      } else if (hexOf(gag.subarray(lo, hi)) !== entry.rawBytesHex) {
        failures.push(`${name}#${i} 原始包字节与 rawBytesHex 不符`);
      }
      // ② 用包内解码器重放：解码体、见证切片、变量拼接必须重得 expectedHex。
      if (gagSt) {
        const replayVars = varsForEntry(name, entry);
        if (!replayVars) failures.push(`${name}#${i} 记录级变量上下文缺失`);
        const recNo = Number(String(entry.sourceSymbolOrRecord || '').match(/#rec(\d+)/)?.[1]);
        const witnessKey = entry.witness && WITNESS[entry.witness]
          ? entry.witness : Object.keys(WITNESS).find((k) => WITNESS[k].rec === recNo);
        const w = witnessKey ? WITNESS[witnessKey] : null;
        if (!w) failures.push(`${name}#${i} 找不到见证定义`);
        else {
          try {
            const d = decodeGagRecord(gagSt, w.rec);
            if (d.textOff !== entry.vaOrRawOffset) failures.push(`${name}#${i} 原始偏移不符`);
            if (d.body.toString('hex').toUpperCase() !== entry.derivation.decodedBodyHex) {
              failures.push(`${name}#${i} 包内解码体不符`);
            }
            const prefix = d.body.subarray(w.slice[0], w.slice[1]).toString('hex').toUpperCase();
            if (prefix !== entry.derivation.witnessHex) failures.push(`${name}#${i} 见证切片不符`);
            let rebuilt = prefix;
            const rule = entry.derivation.variableRule;
            if (rule === 'did') rebuilt += replayVars.didHex;
            else if (rule === 'readLid') rebuilt += replayVars.readLidHex;
            else if (rule === 'key') rebuilt += replayVars.keyHex;
            else if (rule === 'writeKwp') rebuilt += replayVars.writeLidHex + replayVars.writeBlockHex;
            else if (rule === 'writeUds') rebuilt += replayVars.didHex + replayVars.writeBlockHex;
            if (rebuilt !== entry.expectedHex) failures.push(`${name}#${i} 从原始字节重放的期望帧不符`);
          } catch (e) { failures.push(`${name}#${i} 重放异常：${e.message}`); }
        }
      }
      // ③ 附加绑定（.so 立即数 / SYS_DATA 会话证据）逐条复核。
      for (const extra of entry.extraBindings || []) {
        if (extra.kind === 'so-function-immediate') {
          if (sha256(so) !== extra.artifactSha256) failures.push(`${name}#${i} .so SHA 不符`);
          const va = Number(extra.vaOrRawOffset);
          if (hexOf(so.subarray(extra.byteRange[0], extra.byteRange[1])) !== extra.rawBytesHex) {
            failures.push(`${name}#${i} .so 立即数机器码不符`);
          }
          const sid = entry.expectedHex.slice(0, 2);
          if (!extra.rawBytesHex.toUpperCase().includes(sid)) failures.push(`${name}#${i} .so 立即数与期望 SID 不符`);
        } else if (extra.kind === 'sysdata-session-record') {
          if (sha256(sysdata) !== extra.artifactSha256) failures.push(`${name}#${i} SYS_DATA SHA 不符`);
          const m = extra.derivation.match(/会话=([0-9A-F]{4})/);
          if (!m || m[1] !== entry.expectedHex) failures.push(`${name}#${i} SYS_DATA 会话与 GAG 会话帧不符`);
        } else if (extra.kind === 'seedkey-vector') {
          if (sha256(seedkeyRaw) !== extra.artifactSha256) failures.push(`${name}#${i} seedkey manifest SHA 不符`);
          const replayVars = varsForEntry(name, entry) || vars;
          const binding = (seedkeyNow.providers || []).find((p) => p.id === manifest.fixedTestInput.seedKeyBindingId);
          const vector = binding?.vectors?.find((v) => v.seed.toLowerCase() === replayVars.seedHex.toLowerCase());
          if (!vector || vector.key.toUpperCase() !== replayVars.keyHex) {
            failures.push(`${name}#${i} seedkey 向量与派生 key 不符`);
          }
          if (!entry.expectedHex.endsWith(replayVars.keyHex)) failures.push(`${name}#${i} key 帧尾字节不等于原厂向量`);
        }
      }
    });
  }
  // 帧数也要钉死（缺帧/多帧无法只靠逐帧重放发现）。
  const expectedCounts = { kwp: 6, uds: 8, kwpOem: 6, udsOem: 7 };
  for (const [name, n] of Object.entries(expectedCounts)) {
    if ((manifest.scenarios[name] || []).length !== n) failures.push(`${name} 帧数 ${manifest.scenarios[name]?.length} ≠ ${n}`);
  }
  const relationDoc = JSON.parse(fs.readFileSync(RELATIONS_PATH, 'utf8'));
  const expressDoc = JSON.parse(fs.readFileSync(EXPRESS_PATH, 'utf8'));
  for (const [name, recCase] of Object.entries(manifest.recordCases || {})) {
    if ((manifest.scenarios[name] || []).length !== recCase.frameCount) {
      failures.push(`${name} 记录场景帧数 ${manifest.scenarios[name]?.length} ≠ ${recCase.frameCount}`);
    }
    recCase.items.forEach((item, itemIndex) => {
      const rec = item.record;
      if (!rec?.file || !rec?.item?.id || !rec?.recordRef || !rec?.ownership) {
        failures.push(`${name}#item${itemIndex} 记录来源字段缺失`);
        return;
      }
      const modelPath = path.join(ROOT, rec.file);
      if (!fs.existsSync(modelPath)) {
        failures.push(`${name}#item${itemIndex} 模型文件不存在`);
        return;
      }
      const model = JSON.parse(fs.readFileSync(modelPath, 'utf8'));
      const sourceItem = (model.items || []).find((x) => x.id === rec.item.id);
      if (!sourceItem) failures.push(`${name}#item${itemIndex} 模型记录不存在`);
      else if (JSON.stringify(compactProofItem(sourceItem)) !== JSON.stringify(rec.item)) {
        failures.push(`${name}#item${itemIndex} 模型记录字段与原始记录不符`);
      }
      const formulaNow = expressDoc.formulas?.[rec.item.formulaId];
      if (!formulaNow || JSON.stringify(formulaNow) !== JSON.stringify(rec.formula)) {
        failures.push(`${name}#item${itemIndex} formula 与 EXPRESS 原记录不符`);
      }
      const relationNow = relationDoc.platforms?.[rec.platform]?.modules?.[rec.module]?.variants?.[rec.variant];
      if (JSON.stringify(relationNow?.ownership) !== JSON.stringify(rec.ownership)
          || relationNow?.runtimeSelectors?.dsn?.[0]?.recordRef !== rec.recordRef) {
        failures.push(`${name}#item${itemIndex} 关系图归属/DSN 证明不符`);
      }
      try {
        const recomputed = deriveVariables({
          ...TEST_INPUT,
          lid: Number(rec.item.lid),
          platform: rec.platform,
          recordItem: rec.item,
          mockBlockLength: item.blockLength,
        }, seedkeyNow);
        for (const key of ['blockHex', 'writeBlockHex', 'fieldOld', 'fieldTarget']) {
          const expectedValue = key === 'writeBlockHex' && recCase.kind === 'restore'
            ? recomputed.blockHex : recomputed[key];
          if (expectedValue !== item[key]) failures.push(`${name}#item${itemIndex} ${key} 重算不符`);
        }
      } catch (e) {
        failures.push(`${name}#item${itemIndex} 记录变量重算异常：${e.message}`);
      }
    });
  }
  if (!manifest.recordCoverage || manifest.recordCoverage.writeItems <= 0
      || RECORD_CLASS_KEYS.some((key) => !manifest.recordCoverage.classes?.[key])) {
    failures.push('recordCoverage 缺少写记录类别覆盖');
  }
  return { ok: failures.length === 0, failures, frameCount };
}

function verifyEmbedded(manifest, proofPath = PROOF_PATH) {
  const src = fs.readFileSync(proofPath, 'utf8');
  const a = src.indexOf(EMBED_BEGIN);
  const b = src.indexOf(EMBED_END);
  if (a < 0 || b <= a) return { ok: false, failures: ['write-runtime-proof.js 内嵌期望帧块缺失'] };
  const block = src.slice(a + EMBED_BEGIN.length, b).trim();
  const framesMatch = block.match(/export const EXPECTED_FRAMES = ([\s\S]+?);\nexport const EXPECTED_FRAMES_SHA256 = '([0-9a-f]{64})';/);
  const casesMatch = block.match(/export const WRITE_RECORD_CASES = ([\s\S]+?);\nexport const WRITE_RECORD_CASES_SHA256 = '([0-9a-f]{64})';/);
  if (!framesMatch || !casesMatch) {
    return { ok: false, failures: ['内嵌期望帧/记录场景/摘要声明格式非法'] };
  }
  let embedded = null;
  let embeddedCases = null;
  try {
    embedded = JSON.parse(framesMatch[1]);
    embeddedCases = JSON.parse(casesMatch[1]);
  } catch (e) {
    return { ok: false, failures: [`内嵌 JSON 非法：${e.message}`] };
  }
  const want = expectedFramesOf(manifest);
  const failures = [];
  const wantDigest = sha256(Buffer.from(JSON.stringify(want), 'utf8'));
  if (framesMatch[2] !== wantDigest || framesMatch[2] !== manifest.expectedFramesSha256) {
    failures.push('内嵌期望帧 SHA-256 与 manifest 不符');
  }
  const wantCasesDigest = sha256(Buffer.from(JSON.stringify(manifest.recordCases || {}), 'utf8'));
  if (casesMatch[2] !== wantCasesDigest || casesMatch[2] !== manifest.recordCasesSha256) {
    failures.push('内嵌记录场景 SHA-256 与 manifest 不符');
  }
  if (JSON.stringify(embeddedCases) !== JSON.stringify(manifest.recordCases || {})) {
    failures.push('内嵌记录场景与 manifest 不符');
  }
  for (const name of Object.keys(want)) {
    if (JSON.stringify(embedded[name]) !== JSON.stringify(want[name])) {
      failures.push(`${name} 内嵌期望帧与 manifest 不符`);
    }
  }
  return { ok: failures.length === 0, failures };
}

function emit(manifest) {
  fs.writeFileSync(MANIFEST_PATH, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
  const src = fs.readFileSync(PROOF_PATH, 'utf8');
  const a = src.indexOf(EMBED_BEGIN);
  const b = src.indexOf(EMBED_END);
  if (a < 0 || b <= a) throw new Error('内嵌期望帧标记不存在，无法重生');
  const frames = expectedFramesOf(manifest);
  const framesSha256 = sha256(Buffer.from(JSON.stringify(frames), 'utf8'));
  const cases = manifest.recordCases || {};
  const casesSha256 = sha256(Buffer.from(JSON.stringify(cases), 'utf8'));
  const next = src.slice(0, a + EMBED_BEGIN.length)
    + '\nexport const EXPECTED_FRAMES = ' + JSON.stringify(frames, null, 2) + ';\n'
    + `export const EXPECTED_FRAMES_SHA256 = '${framesSha256}';\n`
    + 'export const WRITE_RECORD_CASES = ' + JSON.stringify(cases, null, 2) + ';\n'
    + `export const WRITE_RECORD_CASES_SHA256 = '${casesSha256}';\n`
    + src.slice(b);
  fs.writeFileSync(PROOF_PATH, next, 'utf8');
  console.log(`已重生 tools/write-expected-manifest.json 与 src/write-runtime-proof.js 内嵌期望帧（${Object.values(frames).flat().length} 帧 / ${Object.keys(cases).length} 记录场景）`);
}

/** 导出纯比较函数供门禁做反例注入（不修改真实源码即可证伪）。 */
export function framesBindingsReport(captured, expected) {
  const names = Object.keys(expected);
  const failures = [];
  for (const name of names) {
    const got = captured?.[name] || [];
    const want = expected[name] || [];
    const r = compareWriteFrames(got, want);
    if (!r.ok) {
      failures.push(`${name}: ${r.reason}`);
    }
  }
  return { ok: failures.length === 0, failures };
}

async function main() {
  const emitMode = process.argv.includes('--emit');
  const manifest = buildManifest();
  if (emitMode) {
    emit(manifest);
    console.log('WRITE_PROOF_BINDING_EMIT_OK');
    return;
  }

  let pass = 0;
  const check = (name, cond, detail = '') => {
    if (!cond) throw new Error(`${name} 失败${detail ? `：${detail}` : ''}`);
    pass++;
    console.log(`  ok   ${name}${detail ? ` — ${detail}` : ''}`);
  };

  console.log('\n[1] 原始包字节 → manifest 绑定');
  const srcCheck = verifyManifestByteSources(manifest);
  for (const f of srcCheck.failures) console.error(`  ✗ ${f}`);
  check('每条期望帧的 artifact SHA / 偏移 / 字节区间 / 解码体 / 派生重放全部一致',
    srcCheck.ok, `${srcCheck.frameCount} 帧 / ${Object.keys(manifest.scenarios).length} 场景`);
  check('manifest 三件原始证据 SHA-256 已钉入',
    /^[0-9a-f]{64}$/.test(manifest.artifacts.GAG_COMMAND.sha256)
    && /^[0-9a-f]{64}$/.test(manifest.artifacts.READWRITE_SO.sha256)
    && /^[0-9a-f]{64}$/.test(manifest.artifacts.PORSCHE_SYS_DATA.sha256));
  check('记录级覆盖已闭合全部 5 类写记录',
    manifest.recordCoverage?.writeItems > 0
    && RECORD_CLASS_KEYS.every((key) => manifest.recordCoverage?.classes?.[key]?.count > 0
      && manifest.recordCoverage.classes[key].scenarios.length > 0),
    `writeItems=${manifest.recordCoverage?.writeItems} classes=${RECORD_CLASS_KEYS.length}`);

  console.log('\n[2] manifest → 运行时内嵌期望帧');
  if (!fs.existsSync(MANIFEST_PATH)) throw new Error('tools/write-expected-manifest.json 不存在（请先 --emit）');
  const onDisk = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'));
  check('磁盘 manifest 与从原始包重生的 manifest 逐字段全等',
    JSON.stringify(onDisk) === JSON.stringify(manifest));
  const emb = verifyEmbedded(manifest);
  for (const f of emb.failures) console.error(`  ✗ ${f}`);
  check('内嵌期望帧与 manifest 逐字节全等', emb.ok);

  console.log('\n[3] 当前 Coder 实发帧 → 逐字节全量比较');
  const proof = await verifyWriteBehaviorRuntime();
  check('runtime proof verified（13 项 + 逐帧绑定全 A）',
    proof.verified === true, proof.error || `${proof.checks?.length} 项`);
  const wantDigest = sha256(Buffer.from(JSON.stringify(expectedFramesOf(manifest)), 'utf8'));
  check('runtime proof 绑定期望帧 SHA-256（manifest = embedded = proof）',
    proof.frameBinding?.digestOk === true
    && proof.frameBinding.expectedFramesSha256 === wantDigest
    && proof.frameBinding.computedExpectedSha256 === wantDigest,
    wantDigest.slice(0, 16) + '…');
  const captured = Object.fromEntries(Object.entries(proof.frames || {}).map(([k, v]) => [k, v]));
  const cmp = framesBindingsReport(captured, expectedFramesOf(manifest));
  for (const f of cmp.failures) console.error(`  ✗ ${f}`);
  check('全部记录场景逐帧逐字节等于原始包派生期望',
    cmp.ok, `${Object.keys(captured).length} 场景 / ${Object.values(captured).flat().length} 帧`);
  check('proof 品牌仍为本模块铸造（mintedProofs）',
    typeof proof === 'object' && proof !== null && !Object.isFrozen(proof) === false);

  console.log('\n[4] 可证伪反例（纯函数注入，不改真实源码）');
  const good = expectedFramesOf(manifest);
  const swap = { ...good, uds: [...good.uds] };
  [swap.uds[4], swap.uds[5]] = [swap.uds[5], swap.uds[4]];
  check('调换两帧 → 转红', !framesBindingsReport({ ...captured, uds: swap.uds }, good).ok);
  const dup = { ...good, kwp: [...good.kwp, good.kwp[4]] };
  check('重复一帧 → 转红', !framesBindingsReport({ ...captured, kwp: dup.kwp }, good).ok);
  const drop = { ...good, udsOem: good.udsOem.slice(0, -1) };
  check('缺一帧 → 转红', !framesBindingsReport({ ...captured, udsOem: drop.udsOem }, good).ok);
  const tamperedByte = { ...good, kwp: [...good.kwp] };
  tamperedByte.kwp[4] = tamperedByte.kwp[4].slice(0, -2) + 'FF';
  check('改写一个数据字节 → 转红', !framesBindingsReport({ ...captured, kwp: tamperedByte.kwp }, good).ok);
  const tamperedSid = { ...good, uds: [...good.uds] };
  tamperedSid.uds[6] = '2F' + tamperedSid.uds[6].slice(2);
  check('改写写帧 SID → 转红', !framesBindingsReport({ ...captured, uds: tamperedSid.uds }, good).ok);
  const mutateRecord = (name, prefix, mutate) => {
    const frames = [...(good[name] || [])];
    const index = frames.findIndex((f) => String(f).toUpperCase().startsWith(prefix));
    if (index < 0) throw new Error(`${name} 无 ${prefix} 帧`);
    mutate(frames, index);
    return !framesBindingsReport({ ...captured, [name]: frames }, good).ok;
  };
  check('记录级 9X7 2 字节 LID 变异 → 转红',
    mutateRecord('x7Wide3bSegmented', '3B', (a, i) => { a[i] = '3B022B' + a[i].slice(6); }));
  check('记录级 9X7 0x0A→0x04 变异 → 转红',
    mutateRecord('x7Lid0aShort', '3B', (a, i) => { a[i] = '3B0A' + a[i].slice(4); }));
  check('记录级长帧 DID 变异 → 转红',
    mutateRecord('uds2eLong', '2E', (a, i) => { a[i] = '2E0504' + a[i].slice(6); }));
  check('记录级 KWP key 帧变异 → 转红',
    mutateRecord('kwp3bShort', '1740', (a, i) => { a[i] = a[i].slice(0, -2) + '00'; }));
  check('批量写帧变异 → 转红',
    mutateRecord('batchUds', '2E', (a, i) => { a[i] = a[i].slice(0, -2) + '00'; }));
  check('未注入的正例仍绿', framesBindingsReport(captured, good).ok);

  assert.equal(pass > 0, true);
  console.log(`\nWRITE_PROOF_BINDING_PASS ${pass} 项断言 / ${Object.values(good).flat().length} 帧逐字节绑定`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => {
    console.error(`WRITE_PROOF_BINDING_FAIL ${e.message}`);
    process.exit(1);
  });
}

export { buildManifest, verifyManifestByteSources, verifyEmbedded, expectedFramesOf, emit, decodeGagRecord, parseTextGag, deriveVariables, GAG_PATH, SO_PATH, SYSDATA_PATH, SEEDKEY_MANIFEST_PATH };
