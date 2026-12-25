#!/usr/bin/env node
/** Issue #35：按 descriptor 上下文解析 DTC 描述、故障类型与协议状态。 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  parseDtcPayload, buildDtcSemanticIndex, resolveDtcSemantics,
  decodeUdsDtcStatus, decodeKwpDtcStatus,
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
const stats = catalogue.semantics.stats;

ok('目录 schemaVersion 4 保留 50,870 条 TCODE 原文',
  catalogue.schemaVersion === 4 && catalogue.count === 50_870 && catalogue.codes.length === 50_870);
ok('生成器导出全部 descriptor 可达的上下文映射',
  stats.contexts === 151 && stats.blocks === 120 && stats.entries === 50_320
    && stats.routeEntries === 39_224 && stats.unresolvedContexts === 0 && stats.conflicts === 0
    && stats.unresolvedEntryTextIds === 0,
  JSON.stringify(stats));
ok('同一原始码可路由到不同文本，不做全局 preferred 覆盖',
  index.routes.get('0B:01') === '196B' && index.routes.get('0E:53') === '2F89B'
    && index.blocks.get('196B').entries.get('C12002').textId === '0x80000177'
    && index.blocks.get('2F89B').entries.get('C12002').textId === '0x80000BE4');

const eps = descriptors.bySysId['0x0e45'].byVariant.EPS_A2_3;
const wire = [0x59, 0x02, 0xff, 0xc1, 0x20, 0x02, 0x28, 0xc1, 0x20, 0x85, 0x28];
const parsed = parseDtcPayload(wire.slice(3), eps, 'uds');
ok('EPS UDS format 2 保留两条原始 3 字节码、故障类型和状态',
  parsed.decoded && parsed.dtcs.length === 2
    && parsed.dtcs[0].code === 'U012002' && parsed.dtcs[0].rawCodeHex === 'C12002'
    && parsed.dtcs[0].failureType === 0x02 && parsed.dtcs[0].status === 0x28
    && parsed.dtcs[1].code === 'U012085' && parsed.dtcs[1].rawCodeHex === 'C12085'
    && parsed.dtcs[1].failureType === 0x85 && parsed.dtcs[1].status === 0x28,
  JSON.stringify(parsed.dtcs));

const epsContext = { sysId: '0x0e45', variant: 'EPS_A2_3', descriptor: eps };
const first = resolveDtcSemantics(parsed.dtcs[0], index, 'uds', epsContext);
ok('EPS descriptor 0x53 精确映射 C12002 到 0x80000BE4',
  first.descriptionStatus === 'resolved' && first.descriptionSource === 'package-context-map'
    && first.textId === '0x80000BE4' && first.description === '与发动机控制单元无通信'
    && first.semanticContext.routeKey === '0E:53' && first.semanticContext.blockId === '2F89B',
  JSON.stringify(first));
ok('同码在其他上下文仍可得到另一个精确文本',
  resolveDtcSemantics(parsed.dtcs[0], index, 'uds', {
    sysId: '0x0b01', descriptor: { rawHeaderHex: '04 00 00 00 01 FF 02 03' },
  }).description === '与发动机控制单元通信');
ok('故障类型 0x02 命中通用表“超出极限值”',
  first.failureTypeStatus === 'resolved' && first.failureTypeDescription === '超出极限值');

const second = resolveDtcSemantics(parsed.dtcs[1], index, 'uds', epsContext);
ok('C12085 由 EPS 上下文映射到 0x800001B2',
  second.descriptionStatus === 'resolved' && second.textId === '0x800001B2'
    && second.description === '检查 PSM 控制单元故障记忆内容', JSON.stringify(second));
ok('故障类型 0x85 未在通用表命中时保留未知且不丢完整描述',
  second.failureTypeStatus === 'not-in-catalogue'
    && second.failureTypeDescription === '' && second.descriptionStatus === 'resolved');

const status = decodeUdsDtcStatus(0x28);
ok('UDS 状态 0x28 解为 confirmedDTC + testFailedSinceLastClear',
  status.valid && status.mappingKnown && status.mapping === 'uds-standard-bits'
    && status.bits.map((x) => x.key).join(',') === 'confirmedDTC,testFailedSinceLastClear'
    && status.bits.map((x) => x.label).join('、') === '已确认的 DTC、最后一次清除后测试失败'
    && status.bits.map((x) => x.textId).join(',') === '0xF0004185,0xF0004187'
    && status.bits.every((x) => x.labelSource === 'package-text-cn'));
ok('状态文案来自 TEXT_CN 的精确文本 ID',
  catalogue.semantics.statusTexts.confirmedDTC.textId === '0xF0004185'
    && catalogue.semantics.statusTexts.confirmedDTC.text === '已确认的 DTC'
    && catalogue.semantics.statusTexts.testFailedSinceLastClear.textId === '0xF0004187'
    && catalogue.semantics.statusTexts.testFailedSinceLastClear.text === '最后一次清除后测试失败'
    && catalogue.semantics.statusTexts.pendingDTC.text === '未决诊断故障码');
const kwpStatus = decodeKwpDtcStatus(0x28);
ok('KWP 状态 0x28 使用独立的 KWP 标准位映射',
  kwpStatus.valid && kwpStatus.mappingKnown && kwpStatus.mapping === 'kwp-standard-bits'
    && kwpStatus.bits.map((x) => x.key).join(',') === 'confirmedDTC,testFailedSinceLastClear');
ok('未知协议状态保持 unknown-status-mapping',
  resolveDtcSemantics(parsed.dtcs[0], index, 'mystery', epsContext).status.reason
    === 'unknown-status-mapping');

// format 1 的 2 字节标识以低 16 位存储在映射行中；不能按字符串长度截断。
const format1 = descriptors.bySysId['0x0f55'].byVariant.Unprogrammiertes_Zusatzheizung_SG;
const parsed1 = parseDtcPayload([0x00, 0x01, 0x20], format1, 'uds');
const sem1 = resolveDtcSemantics(parsed1.dtcs[0], index, 'uds', {
  sysId: '0x0f55', variant: 'Unprogrammiertes_Zusatzheizung_SG', descriptor: format1,
});
ok('format 1 的 2 字节码按变体映射为 P0001 与精确中文描述',
  parsed1.decoded && parsed1.dtcs[0].code === 'P0001' && parsed1.dtcs[0].rawCodeHex === '0001'
    && sem1.descriptionStatus === 'resolved' && sem1.textId === '0x80003246'
    && sem1.description === '基本设置缺失或错误', JSON.stringify(sem1));

// A leading zero is part of a 3-byte identifier.  Inferring width from the
// numeric value used to turn 00 80 04 into the format-1 key 8004.
const compass = descriptors.bySysId['0x0b49'].byVariant.Kompass_A2;
const parsedLeadingZero = parseDtcPayload([0x00, 0x80, 0x04, 0x28], compass, 'uds');
const leadingZero = resolveDtcSemantics(parsedLeadingZero.dtcs[0], index, 'uds', {
  sysId: '0x0b49', variant: 'Kompass_A2', descriptor: compass,
});
ok('format 2 首字节 00 保留在映射键中，008004 精确解析为“旋转环，故障”',
  parsedLeadingZero.decoded && parsedLeadingZero.dtcs[0].rawCodeHex === '008004'
    && leadingZero.descriptionStatus === 'resolved'
    && leadingZero.textId === '0x80000C87'
    && leadingZero.description === '旋转环，故障'
    && index.blocks.get('11733').entries.has('008004')
    && index.blocks.get('11733').entries.get('008004').textId === '0x80000C87',
  JSON.stringify(leadingZero));
ok('映射同时保留 format 2 的六位键与可表示的 format 1 四位别名',
  index.blocks.get('57423').entries.has('0001')
    && index.blocks.get('57423').entries.has('000001')
    && [...index.blocks.values()].every((block) => [...block.entries.keys()].every((key) =>
      block.recordType === 3 ? [4, 6].includes(key.length) : key.length === 4))
    && stats.twoByteIdentifiers === 19_733
    && stats.threeByteIdentifiers === 30_587,
  JSON.stringify(stats));

ok('无当前 sysId/descriptor 时不跨模块猜描述',
  resolveDtcSemantics(parsed.dtcs[0], index, 'uds').descriptionStatus === 'no-module-mapping');
ok('有映射块但原始码不在块中时返回 no-catalogue-entry',
  resolveDtcSemantics({ ...parsed.dtcs[0], rawCodeHex: 'FFFFF0' }, index, 'uds', epsContext)
    .descriptionStatus === 'no-catalogue-entry');
const emptyIndex = {
  routes: new Map([['0E:53', 'test']]),
  blocks: new Map([['test', { entries: new Map([['C12002', { textId: '0x00000001' }]]) }]]),
  byId: new Map([[1, { id: '0x00000001', desc: '' }]]),
  failureTypes: {},
};
ok('映射命中空文本时单独返回 empty-description',
  resolveDtcSemantics(parsed.dtcs[0], emptyIndex, 'uds', epsContext).descriptionStatus
    === 'empty-description');

const app = readText('src/app.js');
ok('界面把当前 sysId、变体和 descriptor 传入语义解析',
  app.includes('resolveDtcSemantics(d, semanticIndex, parsed.protocol, {')
    && app.includes('sysId: sidD') && app.includes('descriptor,') && !app.includes('__dtcTable'));
ok('界面分别显示原始码、文本 ID、故障类型和协议状态',
  app.includes('原始码 ${escD(sem.rawCodeHex')
    && app.includes('文本 ID ${escD(sem.textId)}')
    && app.includes('故障类型 0x')
    && app.includes('状态映射未知，不套用其它协议位义'));

console.log(`\n===== Issue #35 DTC semantics: ${passed} passed / 0 failed =====`);
console.log('ISSUE35_DTC_SEMANTICS_PASS');
