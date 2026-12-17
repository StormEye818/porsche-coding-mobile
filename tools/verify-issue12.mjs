#!/usr/bin/env node
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Coder, CodingError, NRC, NRC_REASON, nrcReason } from '../src/coder.js';
import { Elm327, Elm327Error } from '../src/elm327.js';
import { createConsoleLogcatSink, formatStructuredLog } from '../src/log-sink.js';
import {
  READ_SOURCE_CODING,
  READ_SOURCE_IDENTITY,
  buildReadPlan,
  cancelledReadOutcome,
  createReadBlockFailureEvent,
  formatReadBlockFailureEvent,
  okReadOutcome,
  readFailureOutcome,
  summarizeReadAttempt,
} from '../src/read-diagnostics.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const readJson = (rel) => JSON.parse(readFileSync(join(ROOT, rel), 'utf8'));
let passed = 0;

function ok(name, fn) {
  assert.equal(typeof fn, 'function', 'test body');
  fn();
  passed += 1;
  console.log(`  ok   ${name}`);
}

async function okAsync(name, fn) {
  assert.equal(typeof fn, 'function', 'test body');
  await fn();
  passed += 1;
  console.log(`  ok   ${name}`);
}

function modelRecords(model) {
  return {
    blocks: model.readBlocks || [],
    codingRecords: (model.items || []).filter((row) => row.lid != null && row.readSid != null)
      .map((row) => ({ sid: row.readSid, did: row.lid, name: row.name })),
    identityRecords: (model.identityRecords || []).filter((row) => row.readSid != null)
      .map((row) => ({ sid: row.readSid, did: row.did ?? row.lid, name: row.name })),
  };
}

ok('#12 NRC 0x22 中性化、稳定分类且只显示一次', () => {
  assert.equal(NRC[0x22], '条件不满足，具体条件未由 ECU 说明');
  assert.equal(nrcReason(0x22), 'condition_not_met');
  assert.equal(NRC_REASON[0x72], 'general_programming_failure');
  const error = new CodingError('服务 0x22 被拒', 0x22);
  assert.equal(error.message, '服务 0x22 被拒（NRC 0x22 条件不满足，具体条件未由 ECU 说明）');
  assert.equal((error.message.match(/NRC 0x22/g) || []).length, 1);
  assert.equal(error.failureKind, 'ecu_nrc');
  assert.equal(error.reason, 'condition_not_met');
  const already = new CodingError('服务 0x22 被拒（NRC 0x22）', 0x22);
  assert.equal((already.message.match(/NRC 0x22/g) || []).length, 1);
});

ok('#12 读错误区分 ECU 拒绝、无应答、超时、协议和未知异常', () => {
  assert.equal(readFailureOutcome(new CodingError('服务被拒', 0x22)).outcome, 'rejected');
  const pending = new CodingError('服务 0x22 仍在处理', 0x78);
  assert.equal(pending.failureKind, 'timeout');
  assert.equal(readFailureOutcome(pending).outcome, 'timeout');
  const noResponse = readFailureOutcome(new CodingError('无应答', undefined, { failureKind: 'no_response' }));
  assert.equal(noResponse.outcome, 'no_response');
  assert.equal(noResponse.nrc, null);
  const timeout = readFailureOutcome(new CodingError('挂起超时', 0x78, { failureKind: 'timeout' }));
  assert.equal(timeout.outcome, 'timeout');
  assert.equal(timeout.nrc, null);
  assert.equal(readFailureOutcome(new CodingError('截断', undefined, { failureKind: 'protocol_error' })).outcome, 'protocol_error');
  assert.equal(readFailureOutcome(new CodingError('标识符超宽', undefined, { failureKind: 'local_validation' })).outcome, 'local_validation');
  assert.equal(readFailureOutcome(new Error('未知')).outcome, 'unknown_error');
});

await okAsync('#12 真实适配器超时（无提示符/半包）走 timeout 分类', async () => {
  const silentPort = {
    on() {},
    async write() {},
  };
  const noPrompt = new Elm327(silentPort, { timeoutMs: 1 });
  let noPromptError = null;
  try {
    await noPrompt.cmd('22F190', 1, { noDelay: true });
  } catch (error) {
    noPromptError = error;
  }
  assert.ok(noPromptError instanceof Elm327Error);
  assert.equal(noPromptError.code, 'NO_DATA');
  assert.equal(noPromptError.failureKind, 'timeout');
  assert.equal(readFailureOutcome(noPromptError).outcome, 'timeout');

  const partialPort = {
    on() {},
    async write() {},
  };
  const partial = new Elm327(partialPort, { timeoutMs: 1 });
  partial._feed(new TextEncoder().encode('7E8 03 62 F1'));
  let partialError = null;
  try {
    await partial.cmd('22F190', 1, { noDelay: true });
  } catch (error) {
    partialError = error;
  }
  assert.ok(partialError instanceof Elm327Error);
  assert.equal(partialError.code, 'TIMEOUT_PARTIAL');
  assert.equal(partialError.failureKind, 'timeout');
  assert.equal(readFailureOutcome(partialError).outcome, 'timeout');
});

await okAsync('#12 回帧 ID 错配和空请求在真实调用边界保持稳定分类', async () => {
  const wrongIdCoder = new Coder({
    async cmd() { return '7E8 03 62 F1 90'; },
  }, { tx: 0x700, rx: 0x710, verbose: false });
  let wrongIdError = null;
  try {
    await wrongIdCoder.uds('22F190', 100);
  } catch (error) {
    wrongIdError = error;
  }
  assert.ok(wrongIdError instanceof CodingError);
  assert.equal(wrongIdError.failureKind, 'protocol_error');
  assert.equal(readFailureOutcome(wrongIdError).outcome, 'protocol_error');

  const emptyCoder = new Coder({
    async cmd() { return ''; },
  }, { tx: 0x700, rx: 0x710, verbose: false });
  let emptyRequestError = null;
  try {
    await emptyCoder.uds('');
  } catch (error) {
    emptyRequestError = error;
  }
  assert.ok(emptyRequestError instanceof CodingError);
  assert.equal(emptyRequestError.failureKind, 'local_validation');
  assert.equal(readFailureOutcome(emptyRequestError).outcome, 'local_validation');
});

ok('#12 真实模块的 readBlocks 来源与记录一致，共享块保留两个来源', () => {
  const bcm = readJson('data/models/9X1/BCM_hinten__BCM_hinten_G1_GT4.json');
  const bcmPlan = buildReadPlan(modelRecords(bcm));
  assert.equal(bcmPlan.issues.length, 0);
  assert.equal(bcmPlan.sharedBlocks, 0);
  assert.equal(bcmPlan.unplannedBySource[READ_SOURCE_CODING], 0);
  assert.equal(bcmPlan.unplannedBySource[READ_SOURCE_IDENTITY], 0);

  const shared = readJson('data/models/9X7/9x7_tiptrnc_997__9x7_tiptrnc_997_BaseSys.json');
  const sharedPlan = buildReadPlan(modelRecords(shared));
  assert.equal(sharedPlan.issues.length, 0);
  assert.equal(sharedPlan.sharedBlocks, 1);
  const target = sharedPlan.targets.find((row) => row.sid === 0x1a && row.did === 0x96);
  assert.ok(target);
  assert.deepEqual(target.sources, [READ_SOURCE_CODING, READ_SOURCE_IDENTITY]);
  assert.deepEqual(target.sourceRecordCounts, { codingItem: 1, identityRecord: 1 });
});

ok('#12 旧数据保持编码项读取集合，不临时增加身份记录请求', () => {
  const plan = buildReadPlan({
    blocks: [],
    codingRecords: [
      { sid: 0x22, did: 0x100, name: '编码 A' },
      { sid: 0x22, did: 0x101, name: '编码 B' },
    ],
    identityRecords: [
      { sid: 0x22, did: 0x100, name: '共享身份 A' },
      { sid: 0x22, did: 0x200, name: '旧数据未读取身份 C' },
    ],
  });
  assert.equal(plan.legacy, true);
  assert.deepEqual(plan.targets.map((row) => row.did), [0x100, 0x101]);
  assert.deepEqual(plan.targets[0].sources, [READ_SOURCE_CODING, READ_SOURCE_IDENTITY]);
  assert.equal(plan.unplannedBySource[READ_SOURCE_IDENTITY], 1);
  assert.equal(plan.targets.some((row) => row.did === 0x200), false);
});

ok('#12 清单来源矛盾被报告且不静默丢掉任何来源', () => {
  const plan = buildReadPlan({
    blocks: [{ readSid: 0x22, did: 0x100, sources: ['codingItem'], recordCount: 1 }],
    codingRecords: [],
    identityRecords: [{ sid: 0x22, did: 0x100, name: '实为身份记录' }],
  });
  assert.ok(plan.issues.some((issue) => issue.code === 'source_mismatch'));
  assert.deepEqual(plan.targets[0].sources, [READ_SOURCE_CODING, READ_SOURCE_IDENTITY]);
});

ok('#12 实车构成按来源与 NRC 分组，不混算身份记录', () => {
  const blocks = [];
  const codingRecords = [];
  const identityRecords = [];
  const results = [];
  for (let index = 0; index < 29; index++) {
    const did = 0x400 + index;
    blocks.push({ readSid: 0x22, did, sources: [READ_SOURCE_CODING], recordCount: 1 });
    codingRecords.push({ sid: 0x22, did, name: `编码块 ${index}` });
    results.push(index < 23 ? okReadOutcome()
      : readFailureOutcome(new CodingError('服务 0x22 被拒', 0x22)));
  }
  for (let index = 0; index < 36; index++) {
    const did = 0x600 + index;
    blocks.push({ readSid: 0x22, did, sources: [READ_SOURCE_IDENTITY], recordCount: 1 });
    identityRecords.push({ sid: 0x22, did, name: `身份记录 ${index}` });
    results.push(index < 13 ? okReadOutcome()
      : readFailureOutcome(new CodingError(
        '服务 0x22 被拒',
        index < 33 ? 0x22 : 0x72,
      )));
  }
  const plan = buildReadPlan({ blocks, codingRecords, identityRecords });
  const summary = summarizeReadAttempt({ module: 'BCM_hinten_9x1_GT4', plan, results });
  assert.equal(summary.uniqueBlocks, 65);
  assert.deepEqual(summary.counts, { succeeded: 36, failed: 29, cancelled: 0, notRun: 0 });
  assert.equal(summary.sources[READ_SOURCE_CODING].succeededBlocks, 23);
  assert.equal(summary.sources[READ_SOURCE_CODING].failedBlocks, 6);
  assert.deepEqual(summary.sources[READ_SOURCE_CODING].nrcCounts, { '0x22': 6 });
  assert.equal(summary.sources[READ_SOURCE_IDENTITY].succeededBlocks, 13);
  assert.equal(summary.sources[READ_SOURCE_IDENTITY].failedBlocks, 23);
  assert.deepEqual(summary.sources[READ_SOURCE_IDENTITY].nrcCounts, { '0x22': 20, '0x72': 3 });
  assert.equal(summary.moduleTransportFailed, false);

  const event = createReadBlockFailureEvent('BCM_hinten_9x1_GT4', plan.targets[23], results[23]);
  assert.equal(event.schemaVersion, 1);
  assert.equal(event.outcome, 'rejected');
  assert.equal(event.nrc, 0x22);
  assert.deepEqual(event.sources, [READ_SOURCE_CODING]);
  const line = formatReadBlockFailureEvent(event);
  assert.match(line, /编码块 0x0417/);
  assert.equal((line.match(/NRC 0x22/g) || []).length, 1);
  assert.doesNotMatch(line, /点火|车速|电压/);
});

ok('#12 记录解码失败不会把读块成功写成记录全部成功', () => {
  const plan = buildReadPlan({
    blocks: [{ readSid: 0x22, did: 0x100, sources: ['codingItem'], recordCount: 2 }],
    codingRecords: [
      { sid: 0x22, did: 0x100, name: '记录 A' },
      { sid: 0x22, did: 0x100, name: '记录 B' },
    ],
  });
  const summary = summarizeReadAttempt({
    module: 'BCM',
    plan,
    results: [okReadOutcome()],
    decodeFailures: [{ source: READ_SOURCE_CODING, name: '记录 B' }],
  });
  assert.equal(summary.counts.succeeded, 1);
  assert.equal(summary.sources[READ_SOURCE_CODING].decodeFailedRecords, 1);
  assert.equal(summary.sources[READ_SOURCE_CODING].unavailableRecords, 1);
  assert.equal(summary.complete, false);
  assert.equal(summary.canEnterModule, true);
});

ok('#12 取消不进入模块，已成功部分只保留在结果中', () => {
  const plan = buildReadPlan({
    blocks: [
      { readSid: 0x22, did: 0x100, sources: ['codingItem'] },
      { readSid: 0x22, did: 0x101, sources: ['codingItem'] },
    ],
    codingRecords: [],
  });
  const summary = summarizeReadAttempt({
    module: 'BCM',
    plan,
    results: [okReadOutcome(), cancelledReadOutcome()],
  });
  assert.equal(summary.counts.succeeded, 1);
  assert.equal(summary.counts.cancelled, 1);
  assert.equal(summary.canEnterModule, false);
  assert.equal(summary.complete, false);
  assert.equal(summary.moduleTransportFailed, false);
});

ok('#12 模块级传输失败只接受完整、零成功、至少两个传输失败读块', () => {
  const makePlan = (count) => buildReadPlan({
    blocks: Array.from({ length: count }, (_, index) => ({ readSid: 0x22, did: 0x100 + index, sources: ['codingItem'] })),
    codingRecords: [],
  });
  const noResponse = readFailureOutcome(new CodingError('无应答', undefined, { failureKind: 'no_response' }));
  const timeout = readFailureOutcome(new CodingError('超时', 0x78, { failureKind: 'timeout' }));
  const rejected = readFailureOutcome(new CodingError('拒绝', 0x22));
  const unknown = readFailureOutcome(new Error('未知'));

  const yes = summarizeReadAttempt({ module: 'BCM', plan: makePlan(2), results: [noResponse, timeout] });
  assert.equal(yes.moduleTransportFailed, true);
  assert.equal(yes.advice, 'check_connection_address_module_session');
  assert.equal(summarizeReadAttempt({ module: 'BCM', plan: makePlan(1), results: [noResponse] }).moduleTransportFailed, false);
  assert.equal(summarizeReadAttempt({ module: 'BCM', plan: makePlan(2), results: [okReadOutcome(), noResponse] }).moduleTransportFailed, false);
  assert.equal(summarizeReadAttempt({ module: 'BCM', plan: makePlan(2), results: [rejected, noResponse] }).moduleTransportFailed, false);
  assert.equal(summarizeReadAttempt({ module: 'BCM', plan: makePlan(2), results: [unknown, noResponse] }).moduleTransportFailed, false);
  assert.equal(summarizeReadAttempt({
    module: 'BCM',
    plan: makePlan(2),
    results: [cancelledReadOutcome(), noResponse],
  }).moduleTransportFailed, false);
});

ok('#12 结构化事件和 Debug Logcat 是单行可解析 JSON', () => {
  const event = {
    schemaVersion: 1,
    event: 'read_block.failed',
    module: 'BCM_hinten_9x1_GT4',
    sid: 0x22,
    did: 0x4a5,
    sources: ['codingItem'],
    outcome: 'rejected',
    nrc: 0x22,
    reason: 'condition_not_met',
  };
  const line = formatStructuredLog({
    level: 'err',
    model: 'Cayman_981_',
    traceId: 'ab12cd34',
    event,
  });
  assert.equal(line.includes('\n'), false);
  const parsed = JSON.parse(line);
  assert.equal(parsed.schemaVersion, 1);
  assert.equal(parsed.event, 'read_block.failed');
  assert.equal(parsed.level, 'ERROR');
  assert.equal(parsed.model, 'Cayman_981_');
  assert.equal(parsed.traceId, 'ab12cd34');
  assert.equal(parsed.nrc, 0x22);

  const calls = [];
  const sink = createConsoleLogcatSink({
    isEnabled: () => true,
    output: { log() {}, warn() {}, error: (text) => calls.push(text) },
    getContext: () => ({ model: 'Cayman_981_', module: 'none', traceId: 'ab12cd34' }),
  });
  assert.equal(sink.emitEvent('err', event), true);
  assert.equal(JSON.parse(calls[0]).event, 'read_block.failed');
  const disabled = createConsoleLogcatSink({ isEnabled: () => false });
  assert.equal(disabled.emitEvent('err', event), false);
});

console.log(`\nissue #12: ${passed} checks passed`);
