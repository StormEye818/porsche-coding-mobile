#!/usr/bin/env node
/**
 * Full-chain gate for issue #24 (F-11): model/platform/module/variant relation
 * ownership, byte provenance, runtime DSN proof, and fail-closed write gate.
 */
import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';

import { Coder } from '../src/coder.js';
import {
  relationKey,
  runtimeVariantProofError,
  verifyRuntimeRelation,
} from '../src/ownership.js';
import { canWrite } from '../src/schema.js';
import { referenceFile } from './reference-paths.mjs';

const ROOT = resolve(new URL('..', import.meta.url).pathname);
const readJson = (rel) => JSON.parse(readFileSync(resolve(ROOT, rel), 'utf8'));
const sha256 = (value) => createHash('sha256').update(value).digest('hex');
const rel = (value) => JSON.stringify(value);
const hasOwnKey = (value, key) => {
  if (!value || typeof value !== 'object') return false;
  if (Object.prototype.hasOwnProperty.call(value, key)) return true;
  return Object.values(value).some((child) => hasOwnKey(child, key));
};

let checks = 0;
const ok = (name, condition, detail = '') => {
  checks += 1;
  if (!condition) {
    console.error(`FAIL ${name}${detail ? ` — ${detail}` : ''}`);
    console.error(`MODEL_VARIANT_RELATIONS_FAIL failed=${checks}`);
    process.exit(1);
  }
  console.log(`PASS ${name}${detail ? ` — ${detail}` : ''}`);
};

const relation = readJson('data/model-variant-relations.json');
const catalog = readJson('data/models-catalog.json');
const modelBindings = readJson('data/model-bindings.json');
const identRules = readJson('data/ident-rules.json');

const menuPath = referenceFile('porche-v24.58', 'V24.58', 'MENU.BIN');
const jobRawPath = referenceFile('porche-v24.58', 'V24.58', 'JOB.BIN');
const jobDecPath = referenceFile('decoded', 'JOB.BIN');
const dsnRawPath = referenceFile('porche-v24.58', 'V24.58', 'DSN.BIN');
const dsnDecPath = referenceFile('decoded', 'DSN.BIN');
const menu = readFileSync(menuPath);
const jobRaw = readFileSync(jobRawPath);
const jobDec = readFileSync(jobDecPath);
const dsnRaw = readFileSync(dsnRawPath);
const dsnDec = readFileSync(dsnDecPath);

ok('关系图 schema/kind', relation.schemaVersion === 1
  && relation.kind === 'model-variant-relations');
ok('四类原始 artifact 哈希与包内文件一致',
  relation.artifacts.menu.sha256 === sha256(menu)
  && relation.artifacts.job.rawSha256 === sha256(jobRaw)
  && relation.artifacts.job.decodedSha256 === sha256(jobDec)
  && relation.artifacts.dsn.rawSha256 === sha256(dsnRaw)
  && relation.artifacts.dsn.decodedSha256 === sha256(dsnDec)
  && relation.artifacts.menu.size === menu.length
  && relation.artifacts.job.rawSize === jobRaw.length
  && relation.artifacts.job.decodedSize === jobDec.length
  && relation.artifacts.dsn.rawSize === dsnRaw.length
  && relation.artifacts.dsn.decodedSize === dsnDec.length);
ok('关系图输入文件哈希一致',
  relation.artifacts.modelBindings.sha256
    === sha256(readFileSync(resolve(ROOT, 'data/model-bindings.json')))
  && relation.artifacts.identRules.sha256
    === sha256(readFileSync(resolve(ROOT, 'data/ident-rules.json'))));

const summary = relation.summary;
ok('关系图总账：25 车型/21 平台可证/4 未决/14 平台',
  summary.models === 25 && summary.platformVerifiedModels === 21
  && summary.unresolvedModels.length === 4 && summary.platforms === 14,
  `models=${summary.models} verified=${summary.platformVerifiedModels} unresolved=${summary.unresolvedModels.length}`);
ok('关系图总账：4363 变体/818723 编码/66197 身份',
  summary.variants === 4363 && summary.codingRecords === 818723
  && summary.identityRecords === 66197,
  `variants=${summary.variants} coding=${summary.codingRecords} identity=${summary.identityRecords}`);
ok('DSN 公式链接全部由身份规则 VM 支持', summary.dsn?.unsupportedFormulaLinks === 0,
  `records=${summary.dsn?.referencedRecords} links=${summary.dsn?.catalogLinks} unsupported=${summary.dsn?.unsupportedFormulaLinks}`);
ok('包内不存在被冒充的静态车型→变体唯一边',
  summary.directStaticModelVariantEdges === 0
  && Object.values(relation.models).every(
    (row) => row.variantOwnership.directStaticVariantEdges.length === 0,
  ));

// MENU.BIN: every verified model points at its own raw node, and the four
// 981/982 Cayman/Boxster labels share one systems selector instead of hiding
// model-specific variant edges.
for (const [model, row] of Object.entries(relation.models)) {
  const expected = modelBindings.models[model];
  ok(`${model} 平台归属与 model-bindings 一致`,
    row.platform === expected.platform
    && row.platformOwnership.status === (expected.status === 'verified' ? 'verified' : 'unresolved'));
  const node = row.menuSelection?.modelNode;
  ok(`${model} MENU 节点原始字节闭合`,
    node && node.offset + node.length <= menu.length
    && sha256(menu.subarray(node.offset, node.offset + node.length)) === node.sha256,
    node ? `@${node.offsetHex}+${node.length}` : 'missing');
  if (row.platform) {
    const selector = row.menuSelection.systemSelectors?.[0];
    ok(`${model} 系统选择节点原始字节闭合`,
      row.menuSelection.selectorCount === 1 && selector
      && selector.offset + selector.length <= menu.length
      && sha256(menu.subarray(selector.offset, selector.offset + selector.length))
        === selector.sha256,
      selector ? `@${selector.offsetHex}+${selector.length}, children=${selector.childCount}` : 'missing');
  }
}

for (const model of ['Cayman（981）', 'Cayman（982）', 'Boxster（981）', 'Boxster（982）']) {
  ok(`${model} 与同平台车身共用系统选择器而非静态变体边`,
    relation.models[model].platform === '9X1'
    && relation.models[model].menuSelection.systemSelectors[0].offset === 2738
    && relation.models[model].variantOwnership.sharedSystemSelectorModels.length === 4);
}

const unresolvedExpected = new Set(
  Object.entries(modelBindings.models)
    .filter(([, row]) => row.status !== 'verified').map(([name]) => name),
);
ok('4 个无平台车型继续失败关闭',
  new Set(summary.unresolvedModels).size === unresolvedExpected.size
  && summary.unresolvedModels.every((name) => unresolvedExpected.has(name)));

let variantFiles = 0;
let codingRows = 0;
let identityRows = 0;
let dsnLinks = 0;
let jobLinks = 0;
const seenKeys = new Set();
const dsnRefCache = new Map();
const relationFailures = [];
const failRelation = (condition, message) => {
  if (!condition) relationFailures.push(message);
};

for (const [platform, platformRow] of Object.entries(relation.platforms)) {
  const rawAllDataPath = referenceFile('porche-v24.58', 'V24.58', `${platform}_ALLDATA.BIN`);
  const decAllDataPath = referenceFile('decoded', `${platform}_ALLDATA.BIN`);
  const artifact = platformRow.artifact;
  ok(`${platform} ALLDATA 原始/解码哈希闭合`,
    artifact.member === `${platform}_ALLDATA.BIN`
    && artifact.decodedMember === `decoded/${platform}_ALLDATA.BIN`
    && sha256(readFileSync(rawAllDataPath)) === artifact.artifactSha256
    && sha256(readFileSync(decAllDataPath)) === artifact.decodedSha256
    && artifact.rawContainerHeaderBytes === 30);
  const decodedSize = statSync(decAllDataPath).size;
  for (const [moduleName, moduleRow] of Object.entries(platformRow.modules)) {
    failRelation(moduleRow.variantCount === Object.keys(moduleRow.variants).length,
      `${platform}/${moduleName} variantCount mismatch`);
    for (const [variantName, variantRow] of Object.entries(moduleRow.variants)) {
      variantFiles += 1;
      const key = relationKey(platform, moduleName, variantName);
      failRelation(!seenKeys.has(key), `${key} duplicate relationKey`);
      seenKeys.add(key);
      const path = resolve(ROOT, variantRow.file);
      const fileBytes = readFileSync(path);
      failRelation(sha256(fileBytes) === variantRow.sha256,
        `${variantRow.file} sha mismatch`);
      const payload = JSON.parse(fileBytes.toString('utf8'));
      failRelation(
        payload.schemaVersion === 5
        && payload.modelOwnership === 'platform-domain'
        && payload.ownershipRequired === true
        && !Object.prototype.hasOwnProperty.call(payload, 'modelAmbiguous')
        && payload.ownership?.relationKey === key
        && payload.ownership?.variantStatus === 'runtime-required',
        `${variantRow.file} ownership schema mismatch`);
      for (const record of [...(payload.items || []), ...(payload.identityRecords || [])]) {
        const origin = record.origin;
        failRelation(
          origin && origin.artifactSha256 === artifact.artifactSha256
          && origin.member === `${platform}_ALLDATA.BIN`
          && origin.rawOffset === origin.decodedOffset + 30
          && origin.decodedOffset >= 0 && origin.decodedOffset < decodedSize
          && origin.rawOffset + origin.rawLength <= artifact.rawContainerHeaderBytes
            + decodedSize,
          `${variantRow.file}:${record.id || '?'} origin mismatch`);
      }
      for (const record of payload.items || []) {
        failRelation(record.ownershipRequired === true
          && !Object.prototype.hasOwnProperty.call(record, 'modelAmbiguous'),
        `${variantRow.file}:${record.id || '?'} ownershipRequired/modelAmbiguous mismatch`);
      }
      const codeCount = (payload.items || []).length;
      const idCount = (payload.identityRecords || []).length;
      codingRows += codeCount;
      identityRows += idCount;
      failRelation(
        codeCount === variantRow.records.coding.count
        && idCount === variantRow.records.identity.count
        && variantRow.records.coding.complete
        && variantRow.records.identity.complete,
        `${variantRow.file} record count/coverage mismatch`);

      for (const link of variantRow.runtimeSelectors.dsn || []) {
        dsnLinks += 1;
        const ref = link.recordRef;
        const ptr = Number.parseInt(ref, 16);
        failRelation(
          link.decodedOffset === ptr && link.rawOffset === ptr + 30
          && link.rawOffset >= 30 && link.rawOffset < dsnRaw.length
          && link.decodedOffset < dsnDec.length,
          `${variantRow.file} DSN ${ref} coordinate mismatch`);
        const record = identRules.records?.[ref];
        if (!dsnRefCache.has(ref)) dsnRefCache.set(ref, record);
        const linked = (identRules.platforms?.[platform]?.[moduleName] || []).includes(ref);
        const named = (record?.variants || []).find((row) => row.name === variantName);
        failRelation(linked && named && rel(named.rules || []) === rel(link.rules || []),
          `${variantRow.file} DSN ${ref} does not link variant`);
      }
      for (const id of variantRow.runtimeSelectors.job || []) {
        jobLinks += 1;
        const job = relation.jobRecords?.[id];
        failRelation(!!job, `${variantRow.file} missing JOB ${id}`);
        failRelation(
          job?.dbuserId === platform && job?.module === moduleName
          && job?.variant === variantName,
          `${variantRow.file} JOB ${id} tuple mismatch`);
      }
    }
  }
}

ok('全部变体文件/记录原始坐标与运行态选择器闭合',
  relationFailures.length === 0,
  relationFailures.length ? `${relationFailures.length} 违例: ${relationFailures.slice(0, 3).join(' | ')}` : '0 违例');
ok('全量关系计数闭合',
  variantFiles === 4363 && seenKeys.size === 4363
  && codingRows === 818723 && identityRows === 66197,
  `files=${variantFiles} coding=${codingRows} identity=${identityRows}`);
ok('DSN/JOB 运行态选择器覆盖与总账一致',
  dsnLinks === summary.dsn.catalogLinks
  && jobLinks === summary.job.catalogLinks,
  `dsn=${dsnLinks} job=${jobLinks}`);

// Verify every JOB selector against decoded JOB bytes, not only identifier text.
const jobBytesText = jobDec.toString('latin1');
const jobFailures = [];
for (const [id, row] of Object.entries(relation.jobRecords || {})) {
  if (!(
    row.ecuOffset >= 0 && jobBytesText.slice(row.ecuOffset, row.ecuOffset + 4) === '<ECU'
  )) jobFailures.push(`${id} ECU offset`);
  if (row.partNumber) {
    if (!(
      row.partNumberOffset != null
      && jobBytesText.slice(row.partNumberOffset,
        row.partNumberOffset + row.partNumber.length) === row.partNumber
    )) jobFailures.push(`${id} PARTNUMBER offset`);
  }
  if (!(
    jobBytesText.slice(row.moduleRefOffset,
      row.moduleRefOffset + row.module.length) === row.module
    && jobBytesText.slice(row.variantRefOffset,
      row.variantRefOffset + row.variant.length) === row.variant
  )) jobFailures.push(`${id} module/variant ref offset`);
}
ok('JOB ECU/PARTNUMBER/模块/变体全量引用原始坐标闭合',
  jobFailures.length === 0,
  jobFailures.length ? `${jobFailures.length} 违例: ${jobFailures.slice(0, 3).join(' | ')}` : `${Object.keys(relation.jobRecords || {}).length} 条`);

ok('JOB 总账覆盖 981 DME/Boxster 变体切片',
  Object.values(relation.jobRecords || {}).some((row) =>
    row.dbuserId === '9X1' && row.module === 'DME_BDE_Continental'
    && row.variant === 'SDI9_1_981_3_4L_EU5' && row.partNumber)
  && Object.values(relation.jobRecords || {}).some((row) =>
    row.dbuserId === '9X1' && row.module === 'BV_ECM_UDS'
    && /^Boxster_B4T_/.test(row.variant) && row.partNumber));

// Runtime write proof: static data is never writable; a complete exact proof
// is, while every mismatch/removal is rejected.  Coder.writeRelease stays off.
const eps = readJson('data/models/9X1/Steering_Control_Unit__EPS_A2_3.json');
const staticItem = eps.items.find((row) => row.writeSid && row.codecSupported === true);
ok('静态 EPS 编码记录只读且无硬编码 modelAmbiguous',
  staticItem && staticItem.ownershipRequired === true
  && !Object.prototype.hasOwnProperty.call(staticItem, 'modelAmbiguous')
  && canWrite({ ...staticItem, ownership: eps.ownership }) === false);

const runtimeItem = {
  ...staticItem,
  ownership: eps.ownership,
  runtimeVariantVerified: true,
  runtimeVariantEvidence: {
    source: 'dsn-packaged',
    platform: '9X1',
    module: 'Steering_Control_Unit',
    variant: 'EPS_A2_3',
    recordRef: '0x21FC3',
    relationKey: eps.ownership.relationKey,
  },
};
ok('完整平台域 + 当前 DSN 证明可通过 canWrite',
  runtimeVariantProofError(runtimeItem) === null && canWrite(runtimeItem) === true);
ok('删除归属对象会被 ownershipRequired 拒绝',
  runtimeVariantProofError({ ...runtimeItem, ownership: undefined }) !== null
  && canWrite({ ...runtimeItem, ownership: undefined }) === false);
for (const [name, mutate] of [
  ['错平台', (x) => { x.ownership = { ...x.ownership, platform: '9X7' }; }],
  ['错模块证据', (x) => { x.runtimeVariantEvidence = { ...x.runtimeVariantEvidence, module: 'BCM_hinten' }; }],
  ['错变体证据', (x) => { x.runtimeVariantEvidence = { ...x.runtimeVariantEvidence, variant: 'EPS_A2_2' }; }],
  ['错关系键', (x) => { x.runtimeVariantEvidence = { ...x.runtimeVariantEvidence, relationKey: '[]' }; }],
  ['缺 recordRef', (x) => { x.runtimeVariantEvidence = { ...x.runtimeVariantEvidence, recordRef: '' }; }],
  ['非包内 DSN 来源', (x) => { x.runtimeVariantEvidence = { ...x.runtimeVariantEvidence, source: 'manual' }; }],
]) {
  const bad = structuredClone(runtimeItem);
  mutate(bad);
  ok(`反例：${name} 拒写`,
    runtimeVariantProofError(bad) !== null && canWrite(bad) === false);
}

ok('关系图校验拒绝错 recordRef/缺记录/错车型平台',
  verifyRuntimeRelation({
    relations: relation, model: 'Cayman（981）', platform: '9X1',
    module: 'Steering_Control_Unit', variant: 'EPS_A2_3', dsnRecordRef: '0x21FC3',
  }).ok
  && !verifyRuntimeRelation({
    relations: relation, model: 'Cayman（981）', platform: '9X1',
    module: 'Steering_Control_Unit', variant: 'EPS_A2_3', dsnRecordRef: '0x0',
  }).ok
  && !verifyRuntimeRelation({
    relations: relation, model: 'Cayman（981）', platform: '9X7',
    module: 'Steering_Control_Unit', variant: 'EPS_A2_3', dsnRecordRef: '0x21FC3',
  }).ok);

ok('catalog 不再存在统一 modelAmbiguous 布尔字段',
  !hasOwnKey(catalog, 'modelAmbiguous'));
const appSource = readFileSync(resolve(ROOT, 'src/app.js'), 'utf8');
const generatorSource = readFileSync(
  resolve(ROOT, 'tools/build-package-runtime.py'), 'utf8',
);
const modelGenerator = generatorSource.slice(
  generatorSource.indexOf('def write_platform_models'),
  generatorSource.indexOf('def expand_dstream_name'),
) + generatorSource.slice(
  generatorSource.indexOf('def build_catalog'),
  generatorSource.indexOf('def main'),
);
ok('运行时真正消费关系图并带精确 DSN 证明',
  appSource.includes("fetch('data/model-variant-relations.json')")
  && appSource.includes('verifyRuntimeRelation({')
  && appSource.includes("source: 'dsn-packaged'")
  && !appSource.includes('modelAmbiguous: false'));
ok('生成器不再硬编码 modelAmbiguous 字段',
  modelGenerator.length > 1000 && !modelGenerator.includes('"modelAmbiguous":'));
ok('真实写发布闸仍默认关闭',
  new Coder(null).writeRelease === false);

console.log(`MODEL_VARIANT_RELATIONS_PASS count=${checks}`);
