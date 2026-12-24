#!/usr/bin/env node
/** Issue #35：DTC 原始码、故障类型与 UDS 状态语义映射。 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  parseDtcPayload, buildDtcSemanticIndex, resolveDtcSemantics, decodeUdsDtcStatus,
} from '../src/dtc.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const readJson = (rel) => JSON.parse(readFileSync(join(ROOT, rel), 'utf8'));
const readText = (rel) => readFileSync(join(ROOT, rel), 'utf8');

let passed = 0;
function ok(name, condition, detail = '') {
  assert.ok(condition, `${name}${detail ? ` — ${detail}` : ''}`);
  passed += 1;
  console.log(`  ok   ${name}${detail ? ` — ${detail}` : ''}`);
}

const catalogue = readJson('data/dtc.json');
const descriptors = readJson('data/dtc-descriptors.json');
const index = buildDtcSemanticIndex(catalogue);

ok('目录 schemaVersion 3 保留 50,870 条 TCODE 原文',
  catalogue.schemaVersion === 3 && catalogue.count === 50_870 && catalogue.codes.length === 50_870);
ok('包内精确原始码映射与故障类型表已生成',
  catalogue.semantics?.stats?.rawCodesResolved === 156
    && catalogue.semantics?.stats?.failureTypes === 48
    && catalogue.semantics?.preferredRaw?.C12002?.textId === '0x80000177'
    && catalogue.semantics?.preferredRaw?.C12085?.textId === '0x800001B2',
  JSON.stringify(catalogue.semantics?.stats));

const eps = descriptors.bySysId['0x0e45'].byVariant.EPS_A2_3;
const wire = [0x59, 0x02, 0xff, 0xc1, 0x20, 0x02, 0x28, 0xc1, 0x20, 0x85, 0x28];
const parsed = parseDtcPayload(wire.slice(3), eps, 'uds');
ok('实车 EPS UDS 记录按 format 2 拆成两条 3B DTC + status',
  parsed.decoded && parsed.dtcs.length === 2
    && parsed.dtcs[0].code === 'U012002' && parsed.dtcs[0].rawCodeHex === 'C12002'
    && parsed.dtcs[0].failureType === 0x02 && parsed.dtcs[0].status === 0x28
    && parsed.dtcs[1].code === 'U012085' && parsed.dtcs[1].rawCodeHex === 'C12085'
    && parsed.dtcs[1].failureType === 0x85 && parsed.dtcs[1].status === 0x28,
  JSON.stringify(parsed.dtcs));

const first = resolveDtcSemantics(parsed.dtcs[0], index, 'uds');
ok('C12002 使用精确文本 ID，取到“与发动机控制单元通信”',
  first.descriptionStatus === 'resolved'
    && first.descriptionSource === 'package-raw-code-map'
    && first.textId === '0x80000177'
    && first.description === '与发动机控制单元通信', JSON.stringify(first));
ok('故障类型 0x02 命中通用表“超出极限值”',
  first.failureTypeStatus === 'resolved' && first.failureTypeDescription === '超出极限值');

const second = resolveDtcSemantics(parsed.dtcs[1], index, 'uds');
ok('C12085 使用精确文本 ID，取到“检查 PSM 控制单元故障记忆内容”',
  second.descriptionStatus === 'resolved' && second.textId === '0x800001B2'
    && second.description === '检查 PSM 控制单元故障记忆内容', JSON.stringify(second));
ok('故障类型 0x85 未在通用表命中时保留未知且不丢完整描述',
  second.failureTypeStatus === 'not-in-catalogue'
    && second.failureTypeDescription === ''
    && second.descriptionStatus === 'resolved');

const status = decodeUdsDtcStatus(0x28);
ok('状态 0x28 解为 confirmedDTC + testFailedSinceLastClear',
  status.valid && status.bits.map((x) => x.key).join(',') === 'confirmedDTC,testFailedSinceLastClear'
    && status.bits.map((x) => x.label).join('、') === '已确认的 DTC、最后一次清除后测试失败',
  JSON.stringify(status));
ok('状态位解码只声明 UDS，KWP 不套用 UDS 位义',
  resolveDtcSemantics({ ...parsed.dtcs[0] }, index, 'kwp').status === null);

ok('重复原始码没有被 preferred 精确映射时 fail-closed 为 ambiguous',
  !index.preferredRaw['000001'] && index.exact.get('000001')?.length === 17
    && resolveDtcSemantics({ rawCodeHex: '000001', code: 'raw', status: 0 }, index, 'uds').descriptionStatus
      === 'ambiguous-catalogue-entry');
ok('目录无原始码时不伪造描述',
  resolveDtcSemantics({ rawCodeHex: 'FFFFF0', code: 'raw', status: 0 }, index, 'uds').descriptionStatus
    === 'no-catalogue-entry');

let uniqueCode = null;
let uniqueDesc = null;
for (const [code, rows] of index.exact) {
  if (/^[0-9A-F]{6}$/.test(code) && rows.length === 1 && !index.preferredRaw[code]) {
    uniqueCode = code; uniqueDesc = rows[0].desc; break;
  }
}
ok('无重复的同码条目可按全表唯一精确条目解析',
  Boolean(uniqueCode && uniqueDesc)
    && resolveDtcSemantics({ rawCodeHex: uniqueCode, code: 'raw', status: 0 }, index, 'uds').descriptionStatus
      === 'resolved', uniqueCode || '');

const app = readText('src/app.js');
ok('UI 已切到语义索引并保留原始码/故障类型/状态详情',
  app.includes('buildDtcSemanticIndex(dj)')
    && app.includes('resolveDtcSemantics(d, semanticIndex, parsed.protocol)')
    && app.includes('原始码 ${escD(sem.rawCodeHex')
    && app.includes('故障类型 0x')
    && app.includes('sem.status.bits.map')
    && !app.includes('__dtcTable'), 'app.js');

console.log(`\n===== Issue #35 DTC semantics: ${passed} passed / 0 failed =====`);
console.log('ISSUE35_DTC_SEMANTICS_PASS');
