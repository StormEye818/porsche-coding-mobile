#!/usr/bin/env node
/**
 * Issue #13 identity-rule regression gate.
 *
 * Locks the strict DSN record/value-set layouts, literal TEXTTABLE mappings,
 * module-scoped rule evaluation, fail-closed ambiguity/metadata handling, and
 * the real 981 EPS response vectors.
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  compareExpectedPrefix,
  decodeSelectorValue,
  evaluateIdentityRules,
  ruleMatches,
  splitRuleFields,
} from '../src/identity-rules.js';
import { identityAdjudicate } from '../src/probe.js';
import { pickFamilyByEvidence } from '../src/variant.js';
import { decodeRawValue, encodePhysicalValue } from '../src/value-codec.js';
import { resolveReferenceRoot } from './reference-paths.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const readJson = (rel) => JSON.parse(readFileSync(join(ROOT, rel), 'utf8'));
const readText = (rel) => readFileSync(join(ROOT, rel), 'utf8');
const RULES = readJson('data/ident-rules.json');
const STATS = readJson('tools/ident-rules-stats.json');
const LEGACY = readJson('data/ident-registry.json');
const APP_SRC = readText('src/app.js');
const SYNC_SRC = readText('scripts/sync.mjs');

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

const ascii = (s) => [...String(s)].map((ch) => ch.charCodeAt(0) & 0xff);
const udsBody = (did, text) => [
  0x62, (did >> 8) & 0xff, did & 0xff, ...ascii(text),
];
const frame = (rx, body) => `${rx.toString(16).toUpperCase()} `
  + `${body.length.toString(16).toUpperCase().padStart(2, '0')} `
  + body.map((b) => b.toString(16).toUpperCase().padStart(2, '0')).join(' ');

/* ── 1. Data statistics and strict layouts ──────────────────────────────── */
ok('统计-模块表引用行=995', STATS.moduleTableReferences === 995, String(STATS.moduleTableReferences));
ok('统计-唯一物理记录=789', STATS.uniqueRecords === 789, String(STATS.uniqueRecords));
ok('统计-严格解析成功=781', STATS.recordsParsed === 781, String(STATS.recordsParsed));
ok('统计-严格解析失败=8', STATS.recordsUnparsed === 8, String(STATS.recordsUnparsed));
ok('统计-重复引用=206', STATS.duplicateReferences === 206, String(STATS.duplicateReferences));
ok('统计-值集错误=0', STATS.valueSetErrorCount === 0, String(STATS.valueSetErrorCount));
ok('统计-变体=3758', STATS.variantsParsed === 3758, String(STATS.variantsParsed));
ok('统计-最大规则数=202（无 64 上限）', STATS.maxRulesPerVariant === 202,
  String(STATS.maxRulesPerVariant));

ok('统计-含#影响面=622/204/14',
  STATS.hashRules?.records === 622
    && STATS.hashRules?.modules === 204
    && STATS.hashRules?.platformFamilies?.length === 14,
  JSON.stringify(STATS.hashRules && {
    records: STATS.hashRules.records,
    modules: STATS.hashRules.modules,
    platforms: STATS.hashRules.platformFamilies?.length,
  }));
ok('统计-含#nein/#ja影响面=115/42/6',
  STATS.jaNeinRules?.records === 115
    && STATS.jaNeinRules?.modules === 42
    && STATS.jaNeinRules?.platformFamilies?.length === 6,
  JSON.stringify(STATS.jaNeinRules && {
    records: STATS.jaNeinRules.records,
    modules: STATS.jaNeinRules.modules,
    platforms: STATS.jaNeinRules.platformFamilies?.length,
  }));

ok('统计-selector SID 分布',
  STATS.selectorSidDistribution?.['0x1A'] === 164
    && STATS.selectorSidDistribution?.['0x10'] === 1
    && STATS.selectorSidDistribution?.['0x21'] === 7
    && STATS.selectorSidDistribution?.['0x2101'] === 2
    && STATS.selectorSidDistribution?.['0x22'] === 1390,
  JSON.stringify(STATS.selectorSidDistribution));

const unparsedRefs = new Set((STATS.unparsed || []).map((r) => r.recordRef));
const expectedBadRefs = [
  '0x27F60', '0x27F61', '0x27F62', '0x27F63', '0x27F64', '0x27F65', '0x27F66',
  '0xF19E0022',
];
ok('统计-8 个严格失败指针逐项列出',
  expectedBadRefs.every((ref) => unparsedRefs.has(ref)) && unparsedRefs.size === expectedBadRefs.length,
  [...unparsedRefs].join(', '));

ok('统计-107 个公式及分类',
  STATS.referencedFormulaCount === 107
    && STATS.formulaStatus?.identical === 69
    && STATS.formulaStatus?.textTable === 4
    && STATS.formulaStatus?.missingOrUnsupported === 34,
  JSON.stringify({ count: STATS.referencedFormulaCount, status: STATS.formulaStatus }));

/* ── 1b. DSN physical module order and provenance ───────────────────────── */
ok('统计-平台数与模块表物理行数',
  STATS.platforms === 14 && STATS.moduleTableRows === 995,
  JSON.stringify({ platforms: STATS.platforms, rows: STATS.moduleTableRows }));
ok('generated sourceSha256 与 stats 同源',
  /^[0-9a-f]{64}$/.test(String(RULES.sourceSha256 || ''))
    && RULES.sourceSha256 === STATS.sourceSha256,
  JSON.stringify({ rules: RULES.sourceSha256, stats: STATS.sourceSha256 }));

const refRoot = resolveReferenceRoot();
const dsnReferenceCheck = (root, fileExists = existsSync) => {
  if (!root) return { status: 'skip', reason: 'reference-root-unavailable' };
  const dsnPath = join(root, 'decoded', 'DSN.BIN');
  return fileExists(dsnPath)
    ? { status: 'verify', dsnPath }
    : { status: 'skip', reason: 'DSN.BIN-unavailable' };
};
const referenceCheck = dsnReferenceCheck(refRoot);
ok('DSN 原始参考核对在参考包缺席时可 SKIP、存在时进入核对',
  dsnReferenceCheck(null).status === 'skip'
    && dsnReferenceCheck('/reference', () => true).status === 'verify',
  JSON.stringify({ absent: dsnReferenceCheck(null), present: dsnReferenceCheck('/reference', () => true) }));
if (referenceCheck.status === 'verify') {
  const dsnPath = referenceCheck.dsnPath;
  const dsn = readFileSync(dsnPath);
  const dsnSha = createHash('sha256').update(dsn).digest('hex');
  ok('sourceSha256 等于 DSN.BIN 原始字节 SHA-256', RULES.sourceSha256 === dsnSha, dsnSha);

  const parseModuleRows = (buf, off) => {
    const rows = [];
    let pos = off + 2;
    while (pos + 9 <= buf.length) {
      const nameLen = buf.readUInt16LE(pos + 1);
      if (nameLen < 2 || pos + 3 + nameLen + 6 > buf.length) break;
      const raw = buf.subarray(pos + 3, pos + 3 + nameLen);
      if (raw[raw.length - 1] !== 0
          || Array.from(raw.subarray(0, -1)).some((byte) => byte < 32 || byte >= 127)) break;
      const name = raw.subarray(0, -1).toString('latin1');
      rows.push({
        name,
        rowOffset: pos,
        recPtr: `0x${buf.readUInt32LE(pos + 3 + nameLen).toString(16).toUpperCase()}`,
      });
      pos += 3 + nameLen + 6;
    }
    return rows;
  };
  const physicalTables = new Map();
  let pos = 1;
  for (let index = 0; index < 22; index += 1) {
    const nameLen = dsn.readUInt16LE(pos + 1);
    const platform = dsn.subarray(pos + 3, pos + 3 + nameLen - 1)
      .toString('latin1').toUpperCase();
    const payloadOff = dsn.readUInt32LE(pos + 3 + nameLen);
    pos += 3 + nameLen + 4;
    if (!payloadOff) continue;
    const rows = physicalTables.get(platform) || [];
    rows.push(...parseModuleRows(dsn, payloadOff));
    physicalTables.set(platform, rows);
  }

  const orderBad = [];
  const moduleKeyBad = [];
  for (const [platform, rows] of physicalTables) {
    const meta = RULES.moduleTables?.[platform];
    if (JSON.stringify(meta?.moduleOrder || []) !== JSON.stringify(rows.map((row) => row.name))
        || JSON.stringify(meta?.moduleRows || []) !== JSON.stringify(rows)) {
      orderBad.push(platform);
    }
    const uniqueOrder = [...new Set(rows.map((row) => row.name))];
    if (JSON.stringify(Object.keys(RULES.platforms?.[platform] || {}))
        !== JSON.stringify(uniqueOrder)) {
      moduleKeyBad.push(platform);
    }
  }
  ok('每个平台 moduleOrder/moduleRows 与 DSN 物理表逐行一致',
    orderBad.length === 0, orderBad.join(','));
  ok('platforms[platform] 模块键按 DSN 首次物理顺序（非字母排序）',
    moduleKeyBad.length === 0, moduleKeyBad.join(','));
} else {
  console.log(`  skip DSN.BIN 原始文件物理顺序核对（${referenceCheck.reason}）`);
}

/* ── 2. Literal TEXTTABLE mappings are parsed generically ───────────────── */
const fNein = RULES.formulas?.['0xA0000001'];
const fJa = RULES.formulas?.['0xF000678E'];
const fMixed = RULES.formulas?.['0xA0000003'];
ok('公式-A0000001 字面映射 nein/ja 可解析',
  fNein?.ok === true && fNein?.kind === 'TEXTTABLE'
    && JSON.stringify((fNein.maps || []).map((m) => m.label)) === '["nein","ja"]'
    && String(fNein.sourceText).includes('->nein'),
  JSON.stringify(fNein && {
    ok: fNein.ok, kind: fNein.kind, labels: (fNein.maps || []).map((m) => m.label),
  }));
ok('公式-F000678E 保持相反映射顺序',
  fJa?.ok === true
    && JSON.stringify((fJa.maps || []).map((m) => m.label)) === '["ja","nein"]',
  JSON.stringify(fJa && (fJa.maps || []).map((m) => m.label)));
ok('公式-同时保留 maps 与 ic 互补映射',
  fMixed?.ok === true
    && fMixed?.kind === 'TEXTTABLE'
    && fMixed.maps?.length === 1
    && fMixed.ic?.length === 2
    && fMixed.ic.every((m) => m.label === 'EU4'),
  JSON.stringify(fMixed && { maps: fMixed.maps, ic: fMixed.ic }));

const texttableFormula = (extra = {}) => ({
  ok: true,
  kind: 'TEXTTABLE',
  codecSupported: true,
  baseDataType: 'A_UINT32',
  dataType: 'A_UINT32',
  bitLength: 8,
  effectiveBitLength: 8,
  bitMask: 0,
  highLow: 1,
  maps: [],
  ic: [],
  ...extra,
});
const texttableDesc = (formula) => ({ byte: 0, bit: 0, formulaDef: formula });

const icOnlyFormula = texttableFormula({
  ic: [
    { lower: 0, upper: 0, label: 'nein' },
    { lower: 1, upper: 1, label: 'ja' },
  ],
});
const icOnlyDecoded = decodeRawValue(0, texttableDesc(icOnlyFormula));
const icOnlyEncoded = encodePhysicalValue('nein', texttableDesc(icOnlyFormula));
ok('仅 ic 的 TEXTTABLE 可解码与编码',
  icOnlyDecoded.ok === true && icOnlyDecoded.value === 'nein'
    && icOnlyEncoded.ok === true && icOnlyEncoded.rawValue === 0,
  JSON.stringify({ decode: icOnlyDecoded, encode: icOnlyEncoded }));

const agreeingFormula = texttableFormula({
  maps: [{ lower: 0, upper: 0, label: 'EU3' }],
  ic: [{ lower: 0, upper: 0, label: 'EU3' }],
});
const agreeingDecoded = decodeRawValue(0, texttableDesc(agreeingFormula));
ok('maps 与 ic 同码同标签时允许消费',
  agreeingDecoded.ok === true && agreeingDecoded.value === 'EU3',
  JSON.stringify(agreeingDecoded));

const conflictingFormula = texttableFormula({
  maps: [{ lower: 0, upper: 0, label: 'EU3' }],
  ic: [{ lower: 0, upper: 0, label: 'EU4' }],
});
const conflictingDecoded = decodeRawValue(0, texttableDesc(conflictingFormula));
const conflictingEncoded = encodePhysicalValue('EU3', texttableDesc(conflictingFormula));
ok('maps 与 ic 同码异标签时解码拒绝',
  conflictingDecoded.ok === false && conflictingDecoded.reason === 'texttable-map-conflict',
  JSON.stringify(conflictingDecoded));
ok('maps 与 ic 同码异标签时编码拒绝',
  conflictingEncoded.ok === false && conflictingEncoded.reason === 'texttable-map-conflict',
  JSON.stringify(conflictingEncoded));

/* ── 3. Strict # / CmpVeInfo semantics ─────────────────────────────────── */
ok('# 拆分保留前导/尾随/连续空段',
  JSON.stringify(splitRuleFields('#900000')) === '["","900000"]'
    && JSON.stringify(splitRuleFields('43#Anhaenger    #')) === '["43","Anhaenger    ",""]'
    && JSON.stringify(splitRuleFields('##ja#ja')) === '["","","ja","ja"]'
    && JSON.stringify(splitRuleFields('A##B')) === '["A","","B"]');
ok('空规则不产生可匹配期望', splitRuleFields('').length === 0 && ruleMatches('', []) === false);
ok('CmpVeInfo 拒绝空期望与过长期望',
  compareExpectedPrefix([], ['x']) === false
    && compareExpectedPrefix(['a', 'b'], ['a']) === false);
ok('CmpVeInfo 只比较前缀且大小写敏感',
  compareExpectedPrefix(['_EPS_', '000006'], ['_EPS_', '000006', 'ja']) === true
    && compareExpectedPrefix(['_EPS_'], ['_eps_']) === false);
ok('# 空字段取同序 selector 值',
  ruleMatches('#900000', ['ignored', '900000']) === true
    && ruleMatches('#900000', ['ignored', '900001']) === false
    && ruleMatches('##ja#ja', ['x', 'y', 'ja', 'ja']) === true
    && ruleMatches('##ja#ja', ['x', 'y', 'nein', 'ja']) === false
    && ruleMatches('43#Anhaenger    #', ['43', 'Anhaenger    ', 'anything']) === true);

/* ── 4. Real 981 EPS evaluation ─────────────────────────────────────────── */
const EPS_SCOPE = ['Steering_Control_Unit', 'Hinterachslenkung'];
const epsResponses = (version, doneByte = 0x40) => ({
  '22F19E': udsBody(0xF19E, '_EPS_'),
  '22F1A2': udsBody(0xF1A2, version),
  '22F1DF': [0x62, 0xF1, 0xDF, doneByte],
});
const evaluateEps = (responses, modules = EPS_SCOPE) => evaluateIdentityRules({
  rules: RULES,
  platform: '9X1',
  modules,
  responses,
});

const MODULE_FAMILY = readJson('data/module-family.json');
const epsMatch = evaluateEps(epsResponses('000005', 0x40));
ok('981 EPS 实车三帧唯一命中 Steering_Control_Unit/EPS_A2_3',
  epsMatch.status === 'matched'
    && epsMatch.module === 'Steering_Control_Unit'
    && epsMatch.variant === 'EPS_A2_3',
  JSON.stringify({ status: epsMatch.status, module: epsMatch.module, variant: epsMatch.variant }));

const epsJa = evaluateEps(epsResponses('000005', 0x44));
ok('bit2=1 → ja 时不命中 EPS 规则',
  epsJa.status !== 'matched' && !/^EPS_/.test(String(epsJa.variant || '')),
  JSON.stringify({ status: epsJa.status, reason: epsJa.reason, variant: epsJa.variant }));

const epsA24 = evaluateEps(epsResponses('000006', 0x44));
ok('两字段前缀规则 _EPS_#000006 命中 EPS_A2_4（忽略第三段）',
  epsA24.status === 'matched' && epsA24.variant === 'EPS_A2_4',
  JSON.stringify({ status: epsA24.status, reason: epsA24.reason, variant: epsA24.variant }));

const epsA22 = evaluateEps(epsResponses('000004', 0x40));
ok('_EPS_#000004#nein 命中 EPS_A2_2',
  epsA22.status === 'matched' && epsA22.variant === 'EPS_A2_2',
  JSON.stringify({ status: epsA22.status, reason: epsA22.reason, variant: epsA22.variant }));

const epsMissing = evaluateEps({
  '22F19E': udsBody(0xF19E, '_EPS_'),
  '22F1A2': udsBody(0xF1A2, '000005'),
});
ok('缺少 selector 正响应时保持未决，不猜变体',
  epsMissing.status === 'unresolved' && epsMissing.reason === 'missing-response'
    && !String(epsMissing.variant || '').startsWith('EPS_'),
  JSON.stringify({ status: epsMissing.status, reason: epsMissing.reason }));

const epsNoPrefix = evaluateIdentityRules({
  rules: RULES,
  platform: '9X1',
  modules: ['Steering_Control_Unit'],
  responses: { '22F1A2': udsBody(0xF1A2, '000005') },
});
ok('仅 000005 不足以命中 EPS', epsNoPrefix.status !== 'matched');

const epsWrongScope = evaluateEps(epsResponses('000005', 0x40), ['BCM_hinten']);
ok('000005 仅在目标模块作用域内裁决，不串到 BCM',
  epsWrongScope.status !== 'matched' || !/^EPS_/.test(String(epsWrongScope.variant || '')),
  JSON.stringify({ status: epsWrongScope.status, variant: epsWrongScope.variant }));

const dmeScope = [
  'BV_ECM_UDS', 'BV_EnginContrModul1UDS', 'DME_BDE_Continental', 'MED17_1_11',
];
const dmeRules = evaluateIdentityRules({
  rules: RULES,
  platform: '9X1',
  modules: dmeScope,
  responses: { '1A9F': [0x5A, 0x9F, 0x50, 0x32, 0x30, 0x30] },
  observedFamily: 'kwp',
  moduleFamily: MODULE_FAMILY,
});
ok('981 DME 在线 KWP 后只评估 KWP 兼容候选，不被 UDS 候选缺失响应阻断',
  dmeRules.status === 'not-applicable' && dmeRules.hasHashRules === false
    && !dmeRules.missingResponses?.length,
  JSON.stringify({ status: dmeRules.status, reason: dmeRules.reason }));

const pasmOutcome = evaluateIdentityRules({
  rules: RULES,
  platform: '9X1',
  modules: ['PASM_PADM'],
  responses: {
    '22F19E': udsBody(0xF19E, 'PASM\0'),
    '22F1A2': udsBody(0xF1A2, '000003'),
    '22F1DF': [0x62, 0xF1, 0xDF, 0x40],
  },
});
ok('981 PASM 实车变长身份串 PASM 可按 MinMax/ZERO 规则命中',
  pasmOutcome.status === 'matched'
    && pasmOutcome.module === 'PASM_PADM'
    && pasmOutcome.variant === 'PASM_9x1_a2_1',
  JSON.stringify({
    status: pasmOutcome.status,
    reason: pasmOutcome.reason,
    module: pasmOutcome.module,
    variant: pasmOutcome.variant,
  }));

/* ── 5. Metadata errors, ambiguity, zero match ─────────────────────────── */
const baseFormula = {
  ok: true,
  kind: 'IDENTICAL',
  codecSupported: true,
  baseDataType: 'A_ASCIISTRING',
  dataType: 'A_UNICODE2STRING',
  encoding: 'ISO-8859-2',
  bitLength: 32,
  effectiveBitLength: 32,
  bitMask: 0,
  highLow: 1,
  maps: [],
  ic: [],
};
const baseSelector = {
  sid: 0x22,
  did: 0xF1A2,
  request: '22F1A2',
  name: 'DSN',
  byteOffset: 2,
  bitOffset: 0,
  formula: '0x1',
  formulaId: 1,
};
const tinyRules = ({
  variants = [
    { name: 'V1', rules: ['#ABCD'] },
    { name: 'V2', rules: ['#ABCD'] },
  ],
  selectors = [baseSelector, baseSelector],
  formulas = { '0x1': baseFormula },
  recordExtra = {},
} = {}) => ({
  schemaVersion: 2,
  kind: 'ident-rules',
  formulas,
  records: {
    '0x1': {
      leadingPadding: 0,
      selectors,
      variants,
      ...recordExtra,
    },
  },
  platforms: { '9X1': { TestModule: ['0x1'] } },
});
const tinyResponses = { '22F1A2': udsBody(0xF1A2, 'ABCD') };

const ambiguous = evaluateIdentityRules({
  rules: tinyRules(),
  platform: '9X1',
  modules: ['TestModule'],
  responses: tinyResponses,
});
ok('多规则命中多个变体 → unresolved/ambiguous',
  ambiguous.status === 'unresolved' && ambiguous.reason === 'ambiguous',
  JSON.stringify({ status: ambiguous.status, reason: ambiguous.reason }));

const zero = evaluateIdentityRules({
  rules: tinyRules({
    variants: [
      { name: 'V1', rules: ['#WXYZ'] },
      { name: 'V2', rules: ['#YZAB'] },
    ],
  }),
  platform: '9X1',
  modules: ['TestModule'],
  responses: tinyResponses,
});
ok('零规则命中 → unresolved/no-match',
  zero.status === 'unresolved' && zero.reason === 'no-match',
  JSON.stringify({ status: zero.status, reason: zero.reason }));

const sameVariantMultiRule = evaluateIdentityRules({
  rules: tinyRules({
    variants: [
      { name: 'V1', rules: ['#ABCD', '#ABCD'] },
      { name: 'V2', rules: ['#WXYZ'] },
    ],
  }),
  platform: '9X1',
  modules: ['TestModule'],
  responses: tinyResponses,
});
ok('同一变体多条规则同时命中仍只算一个结果',
  sameVariantMultiRule.status === 'matched' && sameVariantMultiRule.variant === 'V1',
  JSON.stringify({ status: sameVariantMultiRule.status, variant: sameVariantMultiRule.variant }));

const missingFormula = evaluateIdentityRules({
  rules: tinyRules({ formulas: {} }),
  platform: '9X1',
  modules: ['TestModule'],
  responses: tinyResponses,
});
ok('含#规则的 formula 缺失 → metadata-error',
  missingFormula.status === 'metadata-error',
  JSON.stringify({ status: missingFormula.status, reason: missingFormula.reason }));

const unsupportedSid = evaluateIdentityRules({
  rules: tinyRules({ selectors: [{ ...baseSelector, sid: 0x2101, request: null }] }),
  platform: '9X1',
  modules: ['TestModule'],
  responses: tinyResponses,
});
ok('含#规则出现不支持的 selector SID → metadata-error',
  unsupportedSid.status === 'metadata-error',
  JSON.stringify({ status: unsupportedSid.status, reason: unsupportedSid.reason }));

const missingRules = evaluateIdentityRules({
  rules: tinyRules({ variants: [{ name: 'V1' }, { name: 'V2', rules: ['#ABCD'] }] }),
  platform: '9X1',
  modules: ['TestModule'],
  responses: tinyResponses,
});
ok('含#记录的变体值集规则缺失 → metadata-error',
  missingRules.status === 'metadata-error',
  JSON.stringify({ status: missingRules.status, reason: missingRules.reason }));

const decoded = decodeSelectorValue(baseSelector, tinyResponses['22F1A2'], baseFormula);
ok('selector 解码直接复用公式，返回精确字符串',
  decoded.ok === true && decoded.value === 'ABCD',
  JSON.stringify(decoded));

/* ── 6. Probe keeps positive bodies and never picks cands[0] ───────────── */
const epsReplay = {
  '22F19E': frame(0x77C, udsBody(0xF19E, '_EPS_')),
  '22F1A2': frame(0x77C, udsBody(0xF1A2, '000005')),
  '22F1DF': frame(0x77C, [0x62, 0xF1, 0xDF, 0x40]),
};
const idvEps = await identityAdjudicate(
  async (hex) => epsReplay[String(hex).toUpperCase()] || '',
  { tx: 0x712, rx: 0x77C },
  'uds',
  { keys: EPS_SCOPE },
  { frames: ['22F19E', '22F1A2', '22F1DF'], moduleIdent: null, identToVariant: LEGACY.identToVariant },
);
ok('probe 保留 22F1DF 正响应体（即使正文只有 @）',
  JSON.stringify(idvEps.positiveBodiesByCmd?.['22F1DF']) === JSON.stringify([0x62, 0xF1, 0xDF, 0x40]),
  JSON.stringify(idvEps.positiveBodiesByCmd));

const bcmRaw = frame(0x77C, udsBody(0xF1A2, '050018'));
const idvAmbiguous = await identityAdjudicate(
  async (hex) => (hex === '22F1A2' ? bcmRaw : ''),
  { tx: 0x70D, rx: 0x77C },
  'uds',
  { keys: ['BCM_hinten', 'BCM_vorne'] },
  { frames: ['22F1A2'], moduleIdent: LEGACY.moduleIdent, identToVariant: LEGACY.identToVariant },
);
ok('050018 落两个目标模块时不取 cands[0]',
  idvAmbiguous.verdict !== 'match' && !idvAmbiguous.dsn && !idvAmbiguous.variant,
  JSON.stringify({ verdict: idvAmbiguous.verdict, dsn: idvAmbiguous.dsn }));

const idvUnique = await identityAdjudicate(
  async (hex) => (hex === '22F1A2' ? bcmRaw : ''),
  { tx: 0x70D, rx: 0x77C },
  'uds',
  { keys: ['BCM_hinten'] },
  { frames: ['22F1A2'], moduleIdent: LEGACY.moduleIdent, identToVariant: LEGACY.identToVariant },
);
ok('050018 在唯一目标模块内仍命中旧简单识别串路径',
  idvUnique.verdict === 'match'
    && idvUnique.matchedModule === 'BCM_hinten'
    && idvUnique.variant === 'BCM_hinten_9x1_GT4',
  JSON.stringify({ verdict: idvUnique.verdict, module: idvUnique.matchedModule, variant: idvUnique.variant }));

/* ── 7. Family selection never falls back to first candidate ───────────── */
const bcmEntries = [
  { mod: 'BCM_hinten', mi: { variants: [{ name: 'BCM_hinten_9x1_GT4' }] } },
  { mod: 'BCM_vorne', mi: { variants: [{ name: 'BCM_vorne_9x1_Basis_GT4' }] } },
];
const scopedAmbiguous = pickFamilyByEvidence(bcmEntries, {
  identTokens: ['050018'],
  registry: LEGACY,
});
ok('pickFamilyByEvidence 多候选命中时保持未决，不取首项',
  !scopedAmbiguous.mod && !scopedAmbiguous.variant,
  JSON.stringify(scopedAmbiguous));

const scopedUnique = pickFamilyByEvidence(bcmEntries, {
  identTokens: ['050018'],
  registry: {
    identToVariant: {
      '050018': [{ module: 'BCM_vorne', variant: 'BCM_vorne_9x1_Basis_GT4' }],
    },
  },
});
ok('pickFamilyByEvidence 在当前候选范围内唯一时采用',
  scopedUnique.mod === 'BCM_vorne' && scopedUnique.variant === 'BCM_vorne_9x1_Basis_GT4',
  JSON.stringify(scopedUnique));

const singleCandidate = pickFamilyByEvidence([bcmEntries[0]], { registry: { identToVariant: {} } });
ok('pickFamilyByEvidence 只有一个候选模块时可直接采用',
  singleCandidate.mod === 'BCM_hinten',
  JSON.stringify(singleCandidate));

/* ── 8. Runtime wiring and sync bucket ─────────────────────────────────── */
ok('app fetch data/ident-rules.json',
  /fetch\(\s*['"]data\/ident-rules\.json['"]\s*\)/.test(APP_SRC));
ok('app 调用模块作用域身份规则裁决',
  /evaluateIdentityRules\s*\(/.test(APP_SRC));
ok('app 把在线协议族与模块记录统计传入身份规则作用域',
  /observedFamily:\s*enterFamily/.test(APP_SRC)
    && /moduleFamily/.test(APP_SRC));
ok('app 已移除无证据 entries[0] 兜底',
  !/active\s*=\s*recognized\[0\]\s*\|\|\s*entries\[0\]\s*\|\|\s*null/.test(APP_SRC));
ok('sync 将 ident-rules.json 登记为 app 直接 fetch 数据',
  /\[\s*['"]ident-rules\.json['"]\s*,/.test(SYNC_SRC));

console.log(`\n===== Issue #13 identity rules: ${passed} passed / ${failed} failed =====`);
console.log(failed ? `ISSUE13_RULES_FAIL failed=${failed}` : `ISSUE13_RULES_PASS count=${passed}`);
process.exit(failed ? 1 : 0);
