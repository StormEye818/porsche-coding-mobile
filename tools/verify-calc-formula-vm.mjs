#!/usr/bin/env node
/**
 * Issue #26 / F-09 gate: CALC expression VM, SYSP special formulas,
 * package SO replay vectors, record-local isolation, and 981/982 regression.
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { evaluateCalcFormula } from '../src/calc-formula-vm.js';
import { decodeSelectorValue, evaluateIdentityRules } from '../src/identity-rules.js';
import { resolveReferenceRoot } from './reference-paths.mjs';

const ROOT = resolve(new URL('..', import.meta.url).pathname);
const readJson = (rel) => JSON.parse(readFileSync(join(ROOT, rel), 'utf8'));
const readBytes = (rel) => readFileSync(join(ROOT, rel));
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

const rules = readJson('data/ident-rules.json');
const stats = readJson('tools/ident-rules-stats.json');
const vectors = readJson('tools/calc-formula-so-vectors.json');

let passed = 0;
let failed = 0;
function ok(name, condition, detail = '') {
  if (condition) {
    passed += 1;
    console.log(`PASS ${name}${detail ? ` — ${detail}` : ''}`);
    return true;
  }
  failed += 1;
  console.log(`FAIL ${name}${detail ? ` — ${detail}` : ''}`);
  return false;
}

const vmFor = (id) => rules.formulas[id]?.vm;
const evalBytes = (id, bytes, options = {}) => evaluateCalcFormula(vmFor(id), Uint8Array.from(bytes), options);

/* ── 1. Generated coverage ledger ──────────────────────────────────────── */
ok('DSN 107 个被引用公式全部具备可执行 IR',
  stats.referencedFormulaCount === 107
    && stats.formulaStatus?.identical === 69
    && stats.formulaStatus?.textTable === 4
    && stats.formulaStatus?.calcExpression === 9
    && stats.formulaStatus?.calcSpecial === 24
    && stats.formulaStatus?.calcEmpty === 1
    && stats.formulaStatus?.missingOrUnsupported === 0,
  JSON.stringify(stats.formulaStatus));
ok('789/789 平台模块条目无公式缺口',
  stats.formulaCoverage?.moduleEntries === 789
    && stats.formulaCoverage?.affectedModuleEntries === 0
    && stats.formulaCoverage?.supportedModuleEntries === 789,
  JSON.stringify(stats.formulaCoverage));
ok('107 个公式均标记 identityRuleSupported=true；值编解码能力未被误报',
  Object.values(rules.formulas).length === 107
    && Object.values(rules.formulas).every((f) => f.ok === true && f.identityRuleSupported === true)
    && Object.values(rules.formulas).filter((f) => f.codecSupported === true).length === 73
    && Object.values(rules.formulas).filter((f) => f.codecSupported === false).length === 34);
ok('唯一活体依赖是 8F000002 的 03022123 命令',
  stats.formulaRuntimeDependencies?.length === 1
    && stats.formulaRuntimeDependencies[0].formula === '0x8F000002'
    && stats.formulaRuntimeDependencies[0].id === '03022123',
  JSON.stringify(stats.formulaRuntimeDependencies));
ok('schemaVersion 升为 4 且来源坐标保留',
  rules.schemaVersion === 4
    && /^[0-9a-f]{64}$/.test(rules.sourceSha256)
    && rules.formulas['0x0000000B'].origin?.rawOffset === 25663279
    && rules.formulas['0x0000000B'].origin?.rawLength === 22);
ok('COMPUCODE/SPECALC 未进入 DSN 引用集',
  stats.formulaStatus?.compuCode == null
    && stats.formulaStatus?.specalc == null
    && Object.values(rules.formulas).every((f) => f.kind !== 'COMPUCODE' && f.kind !== 'SPECALC'));

/* ── 2. SO replay vectors → JavaScript VM ──────────────────────────────── */
const expressionVectors = vectors.expressions || [];
ok('表达式 SO 回放向量覆盖 DSN 9 类和 if/switch/位算式',
  expressionVectors.length === 30
    && new Set(expressionVectors.map((v) => v.formulaId)).size === 14
    && expressionVectors.filter((v) => /\bif\s*\(/.test(v.sourceText)).length >= 2
    && expressionVectors.filter((v) => /\bswitch\s*\(/.test(v.sourceText)).length >= 4
    && expressionVectors.every((v) => v.compiled?.ok === true),
  `vectors=${expressionVectors.length}`);
let expressionMismatch = 0;
for (const vector of expressionVectors) {
  const stored = rules.formulas[vector.formulaId];
  const vm = stored?.vm || vector.compiled?.vm;
  const result = evaluateCalcFormula(vm, Uint8Array.from(Buffer.from(vector.dataHex, 'hex')), {
    byteOffset: vector.byteOffset,
  });
  if (!result.ok || result.value !== vector.output) {
    expressionMismatch += 1;
    console.log(`  mismatch ${vector.formulaId} ${vector.dataHex} oracle=${JSON.stringify(vector.output)} vm=${JSON.stringify(result.value || result.reason)}`);
  }
}
ok('表达式公式与 libPORSCHE_CALC.so 逐向量一致', expressionMismatch === 0,
  `mismatch=${expressionMismatch}/${expressionVectors.length}`);
ok('生成数据中的 9 个表达式 AST 与生成器编译结果一致',
  expressionVectors
    .filter((v) => rules.formulas[v.formulaId]?.kind === 'CALC_EXPRESSION')
    .every((v) => JSON.stringify(rules.formulas[v.formulaId].vm) === JSON.stringify(v.compiled.vm)));
const shortExpression = evalBytes('0x0000000E', [0x9F, 0x0A], { byteOffset: 1 });
ok('表达式短响应按 0x200 清零缓冲补零',
  shortExpression.ok && shortExpression.value === '0a00',
  JSON.stringify(shortExpression));

const special7f = vectors.sysp7f || [];
ok('SYSP 7F 跳转表 28 个分支全部有 SO 回放向量',
  special7f.length === 32 && new Set(special7f.map((v) => v.formulaId)).size === 28,
  `vectors=${special7f.length} ids=${new Set(special7f.map((v) => v.formulaId)).size}`);
let sysp7fMismatch = 0;
for (const vector of special7f) {
  const vm = rules.formulas[vector.formulaId]?.vm || vector.vm;
  const result = evaluateCalcFormula(vm, Uint8Array.from(Buffer.from(vector.dataHex, 'hex')), {
    byteOffset: vector.byteOffset,
  });
  if (!result.ok || result.value !== vector.output) {
    sysp7fMismatch += 1;
    console.log(`  mismatch ${vector.formulaId} oracle=${JSON.stringify(vector.output)} vm=${JSON.stringify(result.value || result.reason)}`);
  }
}
ok('7F 特殊分派与 libPORSCHE_SYSP.so 逐向量一致', sysp7fMismatch === 0,
  `mismatch=${sysp7fMismatch}/${special7f.length}`);

const specialA87 = vectors.sysp1a87 || [];
let a87Mismatch = 0;
for (const vector of specialA87) {
  const result = evalBytes(vector.formulaId, Buffer.from(vector.dataHex, 'hex'), { byteOffset: 0 });
  if (!result.ok || result.value !== vector.output) {
    a87Mismatch += 1;
    console.log(`  mismatch ${vector.formulaId} ${vector.dataHex} oracle=${JSON.stringify(vector.output)} vm=${JSON.stringify(result.value || result.reason)}`);
  }
}
ok('8F000001 的 1A87 提取与 libPORSCHE_SYSP.so 逐向量一致',
  specialA87.length === 6 && a87Mismatch === 0,
  `mismatch=${a87Mismatch}/${specialA87.length}`);

/* ── 3. 0xFF MD5 branch and 0xFF raw branch ────────────────────────────── */
const suffix = Buffer.from(vectors.md5.suffixHex, 'hex');
let md5Mismatch = 0;
for (const vector of vectors.md5.vectors) {
  const input = Buffer.from(vector.inputHex, 'hex');
  const body = Buffer.concat([Buffer.from([0xF1, 0x9E]), input]);
  const result = evaluateCalcFormula(vmFor('0xFF010001'), body, { byteOffset: 2 });
  const expected = createHash('md5').update(Buffer.concat([input, suffix])).digest('hex').toUpperCase();
  if (!result.ok || result.value !== expected || result.value !== vector.output) md5Mismatch += 1;
}
ok('FF010001 逐字节复算 MD5(响应片段 + 包内 8 字节后缀)',
  md5Mismatch === 0 && suffix.length === 8,
  `vectors=${vectors.md5.vectors.length} mismatch=${md5Mismatch}`);
const md5StopNul = evaluateCalcFormula(
  vmFor('0xFF010001'), Uint8Array.from([0xF1, 0x9E, 0x41, 0x00, 0x42]), { byteOffset: 2 },
);
const md5StopFf = evaluateCalcFormula(
  vmFor('0xFF010001'), Uint8Array.from([0xF1, 0x9E, 0x41, 0xFF, 0x42]), { byteOffset: 2 },
);
ok('FF010001 在 NUL/0xFF 处结束响应片段',
  md5StopNul.ok && md5StopFf.ok
    && md5StopNul.value === createHash('md5').update(Buffer.concat([Buffer.from('A'), suffix])).digest('hex').toUpperCase()
    && md5StopFf.value === md5StopNul.value,
  JSON.stringify({ nul: md5StopNul.value, ff: md5StopFf.value }));

const raw3 = evaluateCalcFormula(vmFor('0xFF010002'), Uint8Array.from([0xF1, 0xA2, 0x30, 0x30, 0x33]), { byteOffset: 2 });
const raw3Short = evaluateCalcFormula(vmFor('0xFF010002'), Uint8Array.from([0xF1, 0xA2, 0x30]), { byteOffset: 2 });
ok('FF010002 精确复制三个响应字节，短响应按 0x200 清零缓冲补零',
  raw3.ok && raw3.value === '003' && raw3Short.ok && raw3Short.value === '0',
  JSON.stringify({ ok: raw3, short: raw3Short }));

const empty = evaluateCalcFormula(vmFor('0x70000001'), Uint8Array.from([1, 2, 3]), { byteOffset: 0 });
ok('空 EXPRESS 脚本按 SYSP LoadScript 空输出收敛',
  empty.ok === true && empty.value === '');

/* ── 4. 8F000002 live-command dependency and replay hook ─────────────── */
const dep = vmFor('0x8F000002');
const hsaPayload = Array.from({ length: 21 }, () => 0);
hsaPayload[19] = 8;
const noHsaPayload = Array.from({ length: 21 }, () => 0);
const missingCommand = evaluateCalcFormula(dep, Uint8Array.from(hsaPayload), { byteOffset: 19 });
const hsaSpecial = evaluateCalcFormula(dep, Uint8Array.from(hsaPayload), {
  byteOffset: 19,
  runtimeCommands: { '03022123': { status: 1, body: [0, 0, 0, 0x18] } },
});
const hsaPlain = evaluateCalcFormula(dep, Uint8Array.from(hsaPayload), {
  byteOffset: 19,
  runtimeCommands: { '03022123': { status: 1, body: [0, 0, 0, 0x00] } },
});
const noHsaSpecial = evaluateCalcFormula(dep, Uint8Array.from(noHsaPayload), {
  byteOffset: 19,
  runtimeCommands: { '03022123': [0, 0, 0, 0x18] },
});
ok('8F000002 无 03022123 回执时只报 record 级依赖',
  !missingCommand.ok && missingCommand.isolate === true
    && missingCommand.reason === 'formula-runtime-command-unavailable'
    && missingCommand.details?.command === '03022123',
  JSON.stringify(missingCommand));
ok('8F000002 由 bit3 与回执 byte[3]==0x18 组合四个变体值',
  hsaSpecial.ok && hsaSpecial.value === 'HSA*Sondermodell'
    && hsaPlain.ok && hsaPlain.value === 'HSA*kein Sondermodell'
    && noHsaSpecial.ok && noHsaSpecial.value === 'kein HSA*Sondermodell');

/* ── 5. Negative mutations and bounds ─────────────────────────────────── */
const negExpression = evalBytes('0x0000000B', [0x00, 0x50, 0x32, 0x30, 0x31], { byteOffset: 1 });
const negHex = evalBytes('0x0000000D', [0x00, 0x0A], { byteOffset: 1 });
const negBit = evalBytes('0x00002037', [0x00], { byteOffset: 0 });
ok('表达式负变异：ASCII/HEX/bit 选择分别改变输出',
  negExpression.ok && negExpression.value === 'P201'
    && negHex.ok && negHex.value === '0a'
    && negBit.ok && negBit.value === '0',
  JSON.stringify({ ascii: negExpression.value, hex: negHex.value, bit: negBit.value }));

const neg7f = evalBytes('0x7F00001C', [0x00, 0x11, 0x23], { byteOffset: 1 });
const negA87 = evalBytes('0x8F000001', [0x87, 0x06, 0x50, 0x30, 0x31, 0x30, 0x31], { byteOffset: 0 });
const negMd5 = evaluateCalcFormula(vmFor('0xFF010001'), Uint8Array.from([0xF1, 0x9E, 0x41, 0x42, 0x44]), { byteOffset: 2 });
ok('特殊公式负变异：7F/1A87/MD5 均转红或改变输出',
  neg7f.ok && neg7f.value === '1123'
    && negA87.ok && negA87.value === '0101'
    && negMd5.ok && negMd5.value !== createHash('md5').update(Buffer.concat([Buffer.from('ABC'), suffix])).digest('hex').toUpperCase());

const oob = evaluateCalcFormula(vmFor('0x7F000003'), new Uint8Array(513), { byteOffset: 1 });
ok('输入越界失败关闭且只隔离该 record',
  !oob.ok && oob.isolate === true && oob.reason === 'field-out-of-response');

/* ── 6. Single formula failure must not disable sibling records ────────── */
const tiny = {
  schemaVersion: 4,
  formulas: {
    '0x00000048': { ...rules.formulas['0x00000048'] },
  },
  records: {
    '0x1': {
      selectors: [{
        sid: 0x22, did: 0xF1A2, request: '22F1A2', byteOffset: 2,
        bitOffset: 0, formula: '0xDEADBEEF', formulaId: 0xDEADBEEF,
      }],
      variants: [{ name: 'BAD', rules: ['ABCD'] }],
    },
    '0x2': {
      selectors: [{
        sid: 0x22, did: 0xF1A2, request: '22F1A2', byteOffset: 2,
        bitOffset: 0, formula: '0x00000048', formulaId: 0x48,
      }],
      variants: [{ name: 'GOOD', rules: ['65'] }],
    },
  },
  platforms: { '9X1': { ModA: ['0x1', '0x2'] } },
  moduleTables: { '9X1': { moduleOrder: ['ModA'], moduleRows: [] } },
};
const isolated = evaluateIdentityRules({
  rules: tiny,
  platform: '9X1',
  modules: ['ModA'],
  responses: { '22F1A2': [0x62, 0xF1, 0xA2, 0x41] },
});
ok('坏公式只跳过对应 record，后续 record 仍可首命中',
  isolated.status === 'matched' && isolated.variant === 'GOOD'
    && isolated.formulaComplete === false
    && isolated.skippedRecords?.length === 1
    && isolated.skippedRecords[0].recordRef === '0x1'
    && isolated.skippedRecords[0].reason === 'formula-missing',
  JSON.stringify(isolated));

const onlyBad = {
  ...tiny,
  platforms: { '9X1': { ModA: ['0x1'] } },
};
const onlyBadOutcome = evaluateIdentityRules({
  rules: onlyBad,
  platform: '9X1',
  modules: ['ModA'],
  responses: { '22F1A2': [0x62, 0xF1, 0xA2, 0x41] },
});
ok('单 record 公式缺失返回 unresolved/formula-unavailable 而非整平台 metadata-error',
  onlyBadOutcome.status === 'unresolved'
    && onlyBadOutcome.reason === 'formula-unavailable'
    && onlyBadOutcome.skippedRecords?.length === 1,
  JSON.stringify(onlyBadOutcome));

/* ── 7. Real E1/PSM 8F000002 record with explicit auxiliary input ──────── */
const psm = rules.records['0x37F5E'];
const psm87 = Array.from({ length: 21 }, () => 0);
psm87[0] = 0x87;
psm87.splice(3, 4, 0x30, 0x32, 0x30, 0x31); // extractor -> 0201
psm87[19] = 8; // HSA
const psm9b = Array.from({ length: 21 }, () => 0);
psm9b[0] = 0x9B;
psm9b[19] = 0x9B; // value is consumed at buffer[19]
const psmResponses = {
  '1A87': [0x5A, ...psm87],
  '1A9B': [0x5A, ...psm9b],
};
const psmFormula2 = rules.formulas[psm.selectors[1].formula];
const psmNeedCommand = decodeSelectorValue(
  psm.selectors[1], psmResponses['1A9B'], psmFormula2,
);
const psmWithCommand = evaluateIdentityRules({
  rules,
  platform: 'E1',
  modules: ['E1_psm'],
  responses: psmResponses,
  runtimeCommands: { '03022123': { status: 1, body: [0, 0, 0, 0x18] } },
});
ok('真实 0x37F5E：无回执只缺该 record，有回执可闭合 HSA*Sondermodell',
  !psmNeedCommand.ok && psmNeedCommand.isolate === true
    && psmNeedCommand.reason === 'formula-runtime-command-unavailable'
    && psmWithCommand.status === 'matched'
    && psmWithCommand.variant === 'E1_psm_0201'
    && psmWithCommand.formulaComplete === true,
  JSON.stringify({ need: psmNeedCommand.reason, with: psmWithCommand.status, variant: psmWithCommand.variant }));

const psmNoCommand = evaluateIdentityRules({
  rules,
  platform: 'E1',
  modules: ['E1_psm'],
  responses: psmResponses,
});
ok('真实 0x37F5E：缺活体回执时保持 unresolved/formula-unavailable',
  psmNoCommand.status === 'unresolved'
    && psmNoCommand.reason === 'formula-unavailable'
    && psmNoCommand.skippedRecords?.[0]?.recordRef === '0x37F5E',
  JSON.stringify({
    status: psmNoCommand.status,
    reason: psmNoCommand.reason,
    skippedRecords: psmNoCommand.skippedRecords?.length,
    skippedRules: psmNoCommand.skippedRules?.length,
  }));

const psmPrefix87 = Array.from({ length: 21 }, () => 0);
psmPrefix87[0] = 0x87;
psmPrefix87.splice(3, 4, 0x30, 0x31, 0x30, 0x31); // extractor -> 0101
psmPrefix87[19] = 8;
const psmPrefix = evaluateIdentityRules({
  rules,
  platform: 'E1',
  modules: ['E1_psm'],
  responses: {
    '1A87': [0x5A, ...psmPrefix87],
    '1A9B': [0x5A, ...psm9b],
  },
});
ok('真实 0x37F5E：第二条 selector 缺回执时仍可按单字段前缀规则命中',
  psmPrefix.status === 'matched'
    && psmPrefix.variant === 'E1_psm_0101'
    && psmPrefix.rule === '0101'
    && psmPrefix.formulaComplete === false
    && psmPrefix.skippedRecords?.some((row) => row.selectorIndex === 1),
  JSON.stringify({ status: psmPrefix.status, variant: psmPrefix.variant, rule: psmPrefix.rule }));

/* ── 8. Existing 981/982 Cayman DSN paths unchanged ────────────────────── */
const ascii = (text) => Buffer.from(text, 'latin1');
const udsBody = (did, text) => [0x62, (did >> 8) & 0xff, did & 0xff, ...ascii(text)];
const eps = evaluateIdentityRules({
  rules,
  platform: '9X1',
  modules: ['Steering_Control_Unit', 'Hinterachslenkung'],
  responses: {
    '22F19E': udsBody(0xF19E, '_EPS_'),
    '22F1A2': udsBody(0xF1A2, '000005'),
    '22F1DF': [0x62, 0xF1, 0xDF, 0x40],
  },
});
const pasm = evaluateIdentityRules({
  rules,
  platform: '9X1',
  modules: ['PASM_PADM'],
  responses: {
    '22F19E': udsBody(0xF19E, 'PASM\0'),
    '22F1A2': udsBody(0xF1A2, '000003'),
    '22F1DF': [0x62, 0xF1, 0xDF, 0x40],
  },
});
const dme = evaluateIdentityRules({
  rules,
  platform: '9X1',
  modules: ['BV_ECM_UDS', 'BV_EnginContrModul1UDS', 'DME_BDE_Continental', 'MED17_1_11'],
  responses: { '1A9F': [0x5A, 0x9F, 0x50, 0x32, 0x30, 0x30] },
});
const bcm = evaluateIdentityRules({
  rules,
  platform: '9X1',
  modules: ['BCM_vorne', 'BCM_hinten'],
  responses: { '22F1A2': udsBody(0xF1A2, '050018') },
});
ok('981/982 Cayman 当前 DSN 身份路径零回归',
  eps.status === 'matched' && eps.variant === 'EPS_A2_3'
    && pasm.status === 'matched' && pasm.variant === 'PASM_9x1_a2_1'
    && dme.status === 'matched' && dme.variant === 'SDI9_1_981_3_4L_EU5'
    && bcm.status === 'matched' && bcm.variant === 'BCM_hinten_9x1_GT4',
  JSON.stringify({ eps: eps.variant, pasm: pasm.variant, dme: dme.variant, bcm: bcm.variant }));

/* ── 9. Package bytes and SO artifact hashes ───────────────────────────── */
const refRoot = resolveReferenceRoot();
if (refRoot) {
  const native = (name) => join(refRoot, 'porche-v24.58', 'V24.58', name);
  const calc = readFileSync(native(vectors.artifacts.calc.path));
  const sysp = readFileSync(native(vectors.artifacts.sysp.path));
  const rw = readFileSync(native(vectors.artifacts.readwrite.path));
  const comm = readFileSync(native(vectors.artifacts.comm.path));
  ok('四个 431 SO 原始哈希与本轮向量来源一致',
    sha256(calc) === vectors.artifacts.calc.sha256
      && sha256(sysp) === vectors.artifacts.sysp.sha256
      && sha256(rw) === vectors.artifacts.readwrite.sha256
      && sha256(comm) === vectors.artifacts.comm.sha256);
  const suffixOffset = Number.parseInt(vectors.md5.suffixOffset, 16);
  const commandOffset = Number.parseInt(vectors.runtimeCommand.commandOffset, 16);
  ok('READWRITE MD5 后缀与 SYSP 03022123 命令字均来自包内字节',
    rw.subarray(suffixOffset, suffixOffset + 8).toString('hex') === vectors.md5.suffixHex
      && sysp.subarray(commandOffset, commandOffset + 4).toString('hex') === vectors.runtimeCommand.commandHex
      && comm.subarray(0x13240, 0x13244).toString('hex') === '2de9f043');
} else {
  ok('431 SO 参考根缺席时跳过原始文件复算', true, 'checked-in replay vectors still executed');
}

console.log(`\n===== Issue #26 CALC formula VM: ${passed} passed / ${failed} failed =====`);
if (failed) process.exit(1);
