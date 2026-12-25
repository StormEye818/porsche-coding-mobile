#!/usr/bin/env node
/** Issue #6：真实 981 变体上的失败、缓存、重试、恢复与 NRC 展示边界。 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Coder, CodingError } from '../src/coder.js';
import {
  attestBackupRead, backupRestoreRejection, selectRestorableBackups,
} from '../src/coding-backup-integrity.js';
import { applyCodingFieldValues, readCodingBlocks } from '../src/coding-read-session.js';
import {
  READ_SOURCE_CODING, READ_SOURCE_IDENTITY,
  buildReadPlan, codingComponentLabel, createReadBlockFailureEvent,
  formatNrcGuidanceLines, formatReadBlockFailureEvent, identityComponentLabel,
  readFailureOutcome, summarizeReadAttempt,
} from '../src/read-diagnostics.js';
import { buildCodingControl, collectRuleBatchChanges, renderCodingControl } from '../src/rule-batch-edit.js';
import { extractField } from '../src/schema.js';
import { validateCodingInput } from '../src/coding-value.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const EXPRESS_FORMULAS = JSON.parse(readFileSync(join(ROOT, 'data/express-formulas.json'), 'utf8')).formulas;
function attachFormula(p) {
  const formulaDef = EXPRESS_FORMULAS[p.formulaId] || null;
  if (formulaDef?.kind === 'TEXTTABLE' && !p.enum) {
    p.enum = Object.fromEntries((formulaDef.maps || [])
      .filter((row) => row?.label != null)
      .map((row) => [String(row.lower), String(row.label)]));
  }
  return { ...p, formulaDef, enum: p.enum || null };
}
const model = (name) => {
  const data = JSON.parse(readFileSync(join(ROOT, 'data/models/9X1', name), 'utf8'));
  data.items = (data.items || []).map(attachFormula);
  return data;
};
const app = readFileSync(join(ROOT, 'src/app.js'), 'utf8');
let passed = 0;
const ok = (name, condition, detail = '') => {
  assert.ok(condition, `${name}${detail ? ` — ${detail}` : ''}`);
  passed += 1;
  console.log(`  ok   ${name}${detail ? ` — ${detail}` : ''}`);
};

const keyOf = (sid, did) => `${Number(sid).toString(16)}:${Number(did).toString(16)}`;

function createHarness(variant) {
  const state = {
    blocks: new Map(),
    failures: new Map(),
    attempts: [],
    plan: new Map(),
    forbiddenCalls: { session: 0, security: 0, write: 0 },
  };
  const codingRefs = (items) => items.map((p) => ({
    sid: p.readSid, did: p.lid, name: p.name, component: codingComponentLabel(p),
  })).filter((row) => row.sid != null && row.did != null);
  async function run(items, { retryMissing = false } = {}) {
    const refs = codingRefs(items);
    const keys = new Set(refs.map((row) => keyOf(row.sid, row.did)));
    const blocks = variant.readBlocks.filter((raw) => keys.has(keyOf(raw.readSid ?? raw.sid, raw.did ?? raw.lid)));
    const plan = buildReadPlan({
      blocks,
      codingRecords: refs,
      identityRecords: [],
      scopeSources: [READ_SOURCE_CODING],
    });
    const read = await readCodingBlocks({
      targets: plan.targets,
      retryMissing,
      readBlock: async (did, sid) => {
        state.attempts.push(keyOf(sid, did));
        const behavior = state.plan.get(did);
        if (behavior) throw new CodingError('服务 0x22 被拒', behavior);
        const maxByte = Math.max(0, ...items.map((p) => Number(p.byte || 0)
          + Math.ceil(Number(p.bitsize || 0) / 8)));
        return new Array(maxByte + 1).fill(0);
      },
      getBlock: (target) => state.blocks.get(keyOf(target.sid, target.did)),
      setBlock: (target, bytes) => state.blocks.set(keyOf(target.sid, target.did), bytes),
      getFailure: (target) => state.failures.get(keyOf(target.sid, target.did)),
      setFailure: (target, outcome) => state.failures.set(keyOf(target.sid, target.did), outcome),
      clearFailure: (target) => state.failures.delete(keyOf(target.sid, target.did)),
    });
    applyCodingFieldValues(items, {
      blockFor: (p) => state.blocks.get(keyOf(p.readSid, p.lid)),
      extract: extractField,
    });
    const summary = summarizeReadAttempt({ module: variant.variant, plan, results: read.results });
    return { ...read, plan, summary };
  }
  return { state, run };
}

const hinten = model('BCM_hinten__BCM_hinten_9x1_VR12.json');
const vorne = model('BCM_vorne__BCM_vorne_9x1_Basis_VR12.json');
const hintenRejected = hinten.items.filter((p) => [0x0623, 0x0635].includes(p.lid));
const vorneRejected = vorne.items.filter((p) => p.lid === 0x060A);

for (const [label, variant, items, expectedDidCount] of [
  ['BCM_hinten VR12', hinten, hintenRejected, 2],
  ['BCM_vorne Basis VR12', vorne, vorneRejected, 1],
]) {
  const h = createHarness(variant);
  for (const did of new Set(items.map((p) => p.lid))) h.state.plan.set(did, 0x22);
  const first = await h.run(items);
  const controls = items.map((p) => buildCodingControl(p));
  const html = controls.map((control) => renderCodingControl(control)).join('\n');
  const injected = collectRuleBatchChanges(items.map((p, index) => ({
    p, value: controlInput(controls[index]), touched: true,
  })));
  ok(`${label}：真实 NRC22 失败组全部保持未读并关闭批量写入`,
    first.summary.sources[READ_SOURCE_CODING].nrcCounts['0x22'] === expectedDidCount
      && controls.every((control) => control.unread && control.disabled)
      && !html.includes('selected>否')
      && injected.changes.length === 0 && injected.rejected.length === items.length,
    JSON.stringify({ dids: [...new Set(items.map((p) => p.lid.toString(16)))], unread: controls.length }));
  const attempts = h.state.attempts.length;
  const reopened = await h.run(items);
  ok(`${label}：重开复用失败缓存且零发帧`,
    h.state.attempts.length === attempts && reopened.pendingCount === 0
      && reopened.summary.sources[READ_SOURCE_CODING].nrcCounts['0x22'] === expectedDidCount,
    `attempts=${attempts} cached=${reopened.results.length}`);
}

{
  const items = vorne.items.filter((p) => p.lid === 0x0550);
  const h = createHarness(vorne);
  h.state.plan.set(0x0550, 0x33);
  const first = await h.run(items);
  ok('BCM_vorne 0550：NRC33 失败字段未读，摘要保留原始 NRC',
    items.every((p) => p.currentValue === undefined)
      && first.summary.sources[READ_SOURCE_CODING].nrcCounts['0x33'] === 1
      && h.state.attempts.length === 1,
    JSON.stringify(first.summary.sources[READ_SOURCE_CODING].nrcCounts));
  const attempts = h.state.attempts.length;
  await h.run(items);
  ok('BCM_vorne 0550：再次打开不自动重试',
    h.state.attempts.length === attempts && h.state.failures.size === 1);
  const failedRetry = await h.run(items, { retryMissing: true });
  ok('BCM_vorne 0550：显式重试仍失败时保持未读并保留 NRC33',
    h.state.attempts.length === attempts + 1 && failedRetry.attemptedCount === 1
      && items.every((p) => p.currentValue === undefined)
      && failedRetry.summary.sources[READ_SOURCE_CODING].nrcCounts['0x33'] === 1);
  h.state.plan.delete(0x0550);
  const recovered = await h.run(items, { retryMissing: true });
  const controls = items.map((p) => buildCodingControl(p));
  const collected = collectRuleBatchChanges([{ p: items[0], value: '1', touched: true }]);
  ok('BCM_vorne 0550：重试成功后字段恢复，输入通过解码并越过未读拦截',
    recovered.attemptedCount === 1 && h.state.attempts.length === attempts + 2
      && controls.every((control) => control.unread === false)
      && validateCodingInput(items[0], '1').ok === true
      && !collected.rejected.some((line) => line.includes('当前值未读取/不可用'))
      && h.state.forbiddenCalls.session === 0 && h.state.forbiddenCalls.security === 0
      && h.state.forbiddenCalls.write === 0,
    JSON.stringify({ value: items[0].currentValue, remainingGate: collected.rejected }));
  h.state.blocks.clear();
  h.state.failures.clear();
  h.state.plan.set(0x0550, 0x33);
  const laterFailure = await h.run(items);
  ok('BCM_vorne 0550：先成功后失败会清除旧值并重新禁止写入',
    laterFailure.summary.counts.failed === 1
      && items.every((p) => p.currentValue === undefined)
      && collectRuleBatchChanges([{ p: items[0], value: '1', touched: true }]).changes.length === 0);
}

{
  const failedRecord = hinten.identityRecords.find((row) => (row.did ?? row.lid) === 0x0651);
  const refs = [{
    sid: failedRecord.readSid, did: failedRecord.did ?? failedRecord.lid,
    name: failedRecord.name, component: identityComponentLabel(failedRecord),
  }];
  const plan = buildReadPlan({
    blocks: hinten.readBlocks.filter((raw) => Number(raw.did ?? raw.lid) === 0x0651),
    codingRecords: [], identityRecords: refs, scopeSources: [READ_SOURCE_IDENTITY],
  });
  const outcome = readFailureOutcome(new CodingError('服务 0x22 被拒', 0x72));
  const summary = summarizeReadAttempt({ module: hinten.variant, plan, results: [outcome] });
  ok('BCM_hinten 真实 0651 的 NRC72 保留为失败而未推断装备状态',
    summary.sources[READ_SOURCE_IDENTITY].nrcCounts['0x72'] === 1
      && formatNrcGuidanceLines(summary.sources[READ_SOURCE_IDENTITY].nrcCounts)[0]
        === 'NRC 0x72 × 1：通用编程失败/未读取；不能据此判定装备未装');
}

{
  const expected = new Map([
    [0x22, 'ECU 条件不满足，未读取：装备未装/条件限制无法仅凭 NRC 区分'],
    [0x33, '受安全访问保护或条件拒绝：只读路径不自动解锁'],
    [0x72, '通用编程失败/未读取：不能据此判定装备未装'],
  ]);
  for (const [nrc, text] of expected) {
    const outcome = readFailureOutcome(new CodingError('服务 0x22 被拒', nrc));
    const event = createReadBlockFailureEvent('fixture', {
      sid: 0x22, did: 0x060a, sources: [READ_SOURCE_CODING], names: [], components: [],
      sourceRecordCounts: { [READ_SOURCE_CODING]: 1 }, recordCount: 1,
    }, outcome);
    ok(`NRC ${nrc.toString(16).toUpperCase()} 的统一展示口径`,
      formatReadBlockFailureEvent(event).includes(text));
  }
  const timeout = readFailureOutcome({ failureKind: 'timeout', message: '超时' });
  const truncated = readFailureOutcome({ failureKind: 'truncated', message: '截断' });
  ok('超时与截断不归为装备未装或 ECU 条件不满足',
    timeout.outcome === 'timeout' && truncated.outcome === 'protocol_error'
      && !formatNrcGuidanceLines({}).length);
}

{
  const validShape = {
    raw: '00000000', lid: 0x0550, readSid: 0x22, writeSid: 0x2e,
    tx: 0x70d, rx: 0x777, model: 'Boxster_981_', sysLabel: 'BCM_vorne', platform: '9X1',
  };
  const injected = { ...validShape };
  const selection = selectRestorableBackups([injected], {
    tx: 0x70d, rx: 0x777, model: 'Boxster_981_', sysLabel: 'BCM_vorne',
  });
  ok('页面/内存注入的合法形状备份无成功读取凭据，恢复页零入选',
    selection.restorable.length === 0 && selection.rejected.length === 1
      && selection.rejected[0].reason.includes('成功读取凭据'),
    selection.rejected[0]?.reason);

  const trusted = attestBackupRead({ ...validShape });
  const copied = { ...trusted };
  trusted.raw = '00000001';
  ok('成功读取凭据不可复制，且原备份被改写后失效',
    backupRestoreRejection(copied, { tx: 0x70d, rx: 0x777 }).includes('成功读取凭据')
      && backupRestoreRejection(trusted, { tx: 0x70d, rx: 0x777 }).includes('被修改'));

  const calls = [];
  const coder = Object.create(Coder.prototype);
  coder.tx = 0x70d;
  coder.rx = 0x777;
  coder.writeRelease = true;
  coder._say = () => {};
  coder.address = async () => { calls.push('address'); };
  coder.enterSession = async () => { calls.push('session'); };
  coder.securityAccessEx = async () => { calls.push('security'); };
  coder.uds = async () => { calls.push('write'); };
  coder.readBlock = async () => { calls.push('read'); return []; };
  let refused = '';
  try { await coder._restore(injected); } catch (error) { refused = error.message; }
  ok('注入备份进入真实恢复入口也在会话和安全访问前拒绝',
    refused.includes('成功读取凭据') && calls.length === 0, refused);

  const readFn = app.slice(app.indexOf('async function readBlocksForItems'), app.indexOf('/** 退出模块'));
  ok('编码读取与显式重试只调用读块，不自动请求会话、安全访问或写入',
    readFn.includes('readCodingBlocks({') && readFn.includes('coder.readBlock(did, sid)')
      && !readFn.includes('securityAccess') && !readFn.includes('coder.uds(')
      && !readFn.includes('applyChange(') && app.includes('selectRestorableBackups(all,'));
}

console.log(`\n===== Issue #6 lifecycle and NRC boundaries: ${passed} passed / 0 failed =====`);
console.log('ISSUE6_LIFECYCLE_PASS');

function controlInput(control) {
  if (control.kind === 'select') return control.options.find((option) => option.value !== '')?.value || '1';
  return '1';
}
