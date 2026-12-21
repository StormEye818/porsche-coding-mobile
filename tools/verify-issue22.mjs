#!/usr/bin/env node
/**
 * Issue #22：按 431 核心时序拆分编码/身份读取，不在进入模块时预读 coding blocks。
 *
 * - 进入模块不读取 codingReadBlocks。
 * - 进入具体编码分组时只读该组需要的唯一编码块。
 * - 首次打开身份/版本页时才读 identityReadBlocks（36 个唯一块）。
 * - 共享块复用同一缓存；已缓存目标不重复发帧。
 * - 编码块与身份/版本块的进度、失败与范围按来源分开。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  READ_SOURCE_CODING,
  READ_SOURCE_IDENTITY,
  buildReadPlan,
  codingComponentLabel,
  formatRejectedComponentLines,
  identityComponentLabel,
  okReadOutcome,
  pendingReadTargets,
  splitReadBlocksBySource,
  summarizeReadAttempt,
} from '../src/read-diagnostics.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const readJson = (rel) => JSON.parse(readFileSync(join(ROOT, rel), 'utf8'));
const app = readFileSync(join(ROOT, 'src/app.js'), 'utf8');

let passed = 0;
function ok(name, condition, detail = '') {
  assert.ok(condition, `${name}${detail ? ` — ${detail}` : ''}`);
  passed += 1;
  console.log(`  ok   ${name}${detail ? ` — ${detail}` : ''}`);
}

function modelRefs(model) {
  return {
    blocks: model.readBlocks || [],
    codingRecords: (model.items || []).filter((row) => row.lid != null && row.readSid != null)
      .map((row) => ({
        sid: row.readSid,
        did: row.lid,
        name: row.name,
        component: codingComponentLabel(row),
      })),
    identityRecords: (model.identityRecords || []).filter((row) => row.readSid != null)
      .map((row) => ({
        sid: row.readSid,
        did: row.did ?? row.lid,
        name: row.name,
        component: identityComponentLabel(row),
      })),
  };
}

const bcm = readJson('data/models/9X1/BCM_hinten__BCM_hinten_9x1_GT4.json');
const bcmRefs = modelRefs(bcm);
const bcmSplit = splitReadBlocksBySource(bcmRefs);

ok('BCM_hinten_9x1_GT4 并集 65 块拆为编码 29 / 身份版本 36',
  bcmRefs.blocks.length === 65
    && bcmSplit.codingReadBlocks.length === 29
    && bcmSplit.identityReadBlocks.length === 36,
  `union=${bcmRefs.blocks.length} coding=${bcmSplit.codingReadBlocks.length} identity=${bcmSplit.identityReadBlocks.length}`);

{
  const codingPlan = buildReadPlan({
    ...bcmRefs,
    blocks: bcmSplit.codingReadBlocks,
    scopeSources: [READ_SOURCE_CODING],
  });
  const codingSummary = summarizeReadAttempt({
    module: 'BCM_hinten_9x1_GT4',
    plan: codingPlan,
    results: codingPlan.targets.map(() => okReadOutcome()),
  });
  ok('全模块编码分组累计最多 29 个编码唯一块',
    codingPlan.targets.length === 29
      && codingSummary.uniqueBlocks === 29
      && codingSummary.counts.succeeded === 29
      && codingSummary.complete === true,
    JSON.stringify({ targets: codingPlan.targets.length, counts: codingSummary.counts }));
  ok('编码读取摘要保留身份/版本未读取状态，不与身份块失败混算',
    codingSummary.sources[READ_SOURCE_CODING].status === 'complete'
      && codingSummary.sources[READ_SOURCE_IDENTITY].status === 'not_read'
      && codingSummary.sources[READ_SOURCE_IDENTITY].totalBlocks === 0
      && JSON.stringify(codingSummary.scopeSources) === JSON.stringify([READ_SOURCE_CODING]),
    JSON.stringify({ coding: codingSummary.sources[READ_SOURCE_CODING].status,
      identity: codingSummary.sources[READ_SOURCE_IDENTITY].status }));

  const identityPlan = buildReadPlan({
    ...bcmRefs,
    blocks: bcmSplit.identityReadBlocks,
    scopeSources: [READ_SOURCE_IDENTITY],
  });
  const identitySummary = summarizeReadAttempt({
    module: 'BCM_hinten_9x1_GT4',
    plan: identityPlan,
    results: identityPlan.targets.map(() => okReadOutcome()),
  });
  ok('首次打开身份/版本页只读 36 个身份唯一块',
    identityPlan.targets.length === 36
      && identitySummary.uniqueBlocks === 36
      && identitySummary.counts.succeeded === 36
      && identitySummary.complete === true,
    JSON.stringify({ targets: identityPlan.targets.length, counts: identitySummary.counts }));
  ok('身份/版本摘要不混算编码块',
    identitySummary.sources[READ_SOURCE_IDENTITY].status === 'complete'
      && identitySummary.sources[READ_SOURCE_CODING].status === 'not_read'
      && identitySummary.sources[READ_SOURCE_CODING].totalBlocks === 0,
    JSON.stringify({ identity: identitySummary.sources[READ_SOURCE_IDENTITY].status,
      coding: identitySummary.sources[READ_SOURCE_CODING].status }));
}

{
  const failedNrc = new Map([
    [0x0645, 0x22], [0x0651, 0x72], [0x0652, 0x22], [0x0653, 0x22],
    [0x0665, 0x22], [0x0675, 0x22], [0x0681, 0x72], [0x0682, 0x22],
    [0x0683, 0x22], [0x0695, 0x22], [0x06D5, 0x22], [0x06E1, 0x72],
    [0x06E2, 0x22], [0x06E3, 0x22], [0x06F5, 0x22], [0x0705, 0x22],
    [0x3644, 0x22], [0x365F, 0x22], [0x3674, 0x22], [0x368F, 0x22],
    [0x36D4, 0x22], [0x36EF, 0x22], [0x371F, 0x22],
  ]);
  const plan = buildReadPlan({
    ...bcmRefs,
    blocks: bcmSplit.identityReadBlocks,
    scopeSources: [READ_SOURCE_IDENTITY],
  });
  const results = plan.targets.map((target) => (
    failedNrc.has(target.did)
      ? { outcome: 'rejected', nrc: failedNrc.get(target.did) }
      : okReadOutcome()
  ));
  const summary = summarizeReadAttempt({ module: 'BCM_hinten_9x1_GT4', plan, results });
  const groups = summary.sources[READ_SOURCE_IDENTITY].rejectedComponents || [];
  const nrc22 = groups.find((group) => group.nrc === 0x22);
  const nrc72 = groups.find((group) => group.nrc === 0x72);
  const didsOf = (group, name) => group?.components?.find((row) => row.name === name)?.didCount;
  ok('身份/版本负响应按 NRC 与子部件汇总 DID 数',
    nrc22?.didCount === 20
      && didsOf(nrc22, '前扰流器') === 4
      && didsOf(nrc22, 'PVTS') === 4
      && didsOf(nrc22, '内后视镜') === 3
      && didsOf(nrc22, '滑动/举升式车顶') === 3
      && didsOf(nrc22, '导流板') === 3
      && didsOf(nrc22, '遮阳板（车顶）') === 2
      && didsOf(nrc22, '遮阳卷帘（车顶）') === 1
      && nrc72?.didCount === 3
      && didsOf(nrc72, '警报器') === 3,
    JSON.stringify({ nrc22, nrc72 }));
  const lines = formatRejectedComponentLines(groups);
  ok('身份/版本负响应日志行包含子部件与 DID 数',
    lines.some((line) => line.includes('NRC 0x22，20 DID') && line.includes('前扰流器 4'))
      && lines.some((line) => line.includes('NRC 0x72，3 DID') && line.includes('警报器 3')),
    JSON.stringify(lines));
}

{
  const failedCoding = new Map([
    [0x04A5, 0x22], [0x04A9, 0x22], [0x04B6, 0x22],
    [0x04B8, 0x22], [0x0623, 0x22], [0x0635, 0x22],
  ]);
  const plan = buildReadPlan({
    ...bcmRefs,
    blocks: bcmSplit.codingReadBlocks,
    scopeSources: [READ_SOURCE_CODING],
  });
  const results = plan.targets.map((target) => (
    failedCoding.has(target.did)
      ? { outcome: 'rejected', nrc: failedCoding.get(target.did) }
      : okReadOutcome()
  ));
  const summary = summarizeReadAttempt({ module: 'BCM_hinten_9x1_GT4', plan, results });
  const groups = summary.sources[READ_SOURCE_CODING].rejectedComponents || [];
  const nrc22 = groups.find((group) => group.nrc === 0x22);
  const didsOf = (name) => nrc22?.components?.find((row) => row.name === name)?.didCount;
  ok('编码分组负响应按编码分组汇总 DID 数',
    nrc22?.didCount === 6
      && didsOf('内部后视镜编码') === 1
      && didsOf('电控后视镜参数') === 1
      && didsOf('VTS（车辆定位跟踪系统）安装编码') === 1
      && didsOf('前扰流器参数') === 1
      && didsOf('扩展/全景天窗编码（MD1）') === 1
      && didsOf('遮阳帘（车顶）编码（MD2）') === 1,
    JSON.stringify(nrc22));
  const lines = formatRejectedComponentLines(groups, { label: '负响应编码分组' });
  ok('编码分组负响应日志行包含分组与 DID 数',
    lines.some((line) => line.includes('负响应编码分组')
      && line.includes('NRC 0x22，6 DID')
      && line.includes('前扰流器参数 1')
      && line.includes('内部后视镜编码 1')),
    JSON.stringify(lines));
}

{
  const firstGroup = bcm.items[0]?.path?.[0] || '';
  const groupItems = bcm.items.filter((p) => (p.path?.[0] || '') === firstGroup);
  const groupRefs = groupItems.map((p) => ({ sid: p.readSid, did: p.lid, name: p.name }))
    .filter((row) => row.sid != null && row.did != null);
  const keys = new Set(groupRefs.map((row) => `${row.sid}:${row.did}`));
  const groupBlocks = bcmSplit.codingReadBlocks.filter((raw) => {
    const sid = Number(raw?.readSid ?? raw?.sid);
    const did = Number(raw?.did ?? raw?.lid);
    return keys.has(`${sid}:${did}`);
  });
  const groupPlan = buildReadPlan({
    blocks: groupBlocks,
    codingRecords: groupRefs,
    identityRecords: bcmRefs.identityRecords,
    scopeSources: [READ_SOURCE_CODING],
  });
  const groupSummary = summarizeReadAttempt({
    module: 'BCM_hinten_9x1_GT4',
    plan: groupPlan,
    results: groupPlan.targets.map(() => okReadOutcome()),
  });
  ok('BCM_hinten 进入具体编码分组只读该组唯一块（首组 1 块）',
    groupPlan.targets.length === 1
      && groupSummary.uniqueBlocks === 1
      && groupSummary.sources[READ_SOURCE_CODING].status === 'complete'
      && groupSummary.sources[READ_SOURCE_IDENTITY].status === 'not_read',
    JSON.stringify({ group: firstGroup, items: groupItems.length, targets: groupPlan.targets.length }));
}

{
  const sharedModel = readJson('data/models/9X7/9x7_tiptrnc_997__9x7_tiptrnc_997_BaseSys.json');
  const refs = modelRefs(sharedModel);
  const split = splitReadBlocksBySource(refs);
  const sharedKey = (rows) => rows.some((row) => Number(row.readSid) === 0x1a && Number(row.did) === 0x96);
  ok('共享来源块同时进入编码与身份版本清单',
    sharedKey(split.codingReadBlocks) && sharedKey(split.identityReadBlocks),
    `coding=${split.codingReadBlocks.length} identity=${split.identityReadBlocks.length}`);

  const cache = new Map();
  const codingPlan = buildReadPlan({ ...refs, blocks: split.codingReadBlocks, scopeSources: [READ_SOURCE_CODING] });
  for (const target of codingPlan.targets) cache.set(`${target.sid}:${target.did}`, [0x01]);
  const identityPlan = buildReadPlan({ ...refs, blocks: split.identityReadBlocks, scopeSources: [READ_SOURCE_IDENTITY] });
  const pending = pendingReadTargets(identityPlan, (target) => cache.has(`${target.sid}:${target.did}`));
  ok('身份页跳过编码阶段已缓存的共享块',
    pending.every(({ target }) => !(target.sid === 0x1a && target.did === 0x96))
      && pending.length < identityPlan.targets.length,
    `identityTargets=${identityPlan.targets.length} pending=${pending.length}`);

  const genericPlan = buildReadPlan({
    ...refs,
    blocks: split.codingReadBlocks,
    scopeSources: [READ_SOURCE_CODING],
  });
  const failedIndex = genericPlan.targets.findIndex((target) => (
    (target.components || []).some((row) => row.source === READ_SOURCE_CODING)
  ));
  const failedTarget = genericPlan.targets[failedIndex];
  const expectedNames = (failedTarget?.components || [])
    .filter((row) => row.source === READ_SOURCE_CODING).map((row) => row.name);
  const genericResults = genericPlan.targets.map((_, index) => (
    index === failedIndex ? { outcome: 'rejected', nrc: 0x33 } : okReadOutcome()
  ));
  const genericSummary = summarizeReadAttempt({
    module: '9x7_tiptrnc_997_BaseSys',
    plan: genericPlan,
    results: genericResults,
  });
  const genericGroup = (genericSummary.sources[READ_SOURCE_CODING].rejectedComponents || [])
    .find((group) => group.nrc === 0x33);
  ok('非 BCM_hinten 编码模块同样按 path[0] 汇总负响应分组',
    failedIndex >= 0
      && expectedNames.length > 0
      && genericGroup?.didCount === 1
      && expectedNames.every((name) => (
        genericGroup.components.some((row) => row.name === name && row.didCount === 1)
      )),
    JSON.stringify({ failedIndex, expectedNames, genericGroup }));
}

{
  const enterAt = app.indexOf('async function enterSystem');
  const enterEnd = app.indexOf('\n}\n', enterAt);
  const enterBody = enterAt >= 0 ? app.slice(enterAt, enterEnd) : '';
  const ensureAt = app.indexOf('async function ensureCurrentIdentityBlocksLoaded');
  const ensureEnd = app.indexOf('\n}\n', ensureAt);
  const ensureBody = ensureAt >= 0 ? app.slice(ensureAt, ensureEnd) : '';
  const renderAt = app.indexOf('async function renderIdentity');
  const renderBody = renderAt >= 0 ? app.slice(renderAt, renderAt + 600) : '';
  const readItemsAt = app.indexOf('async function readBlocksForItems');
  const readItemsEnd = app.indexOf('\n}\n', readItemsAt);
  const readItemsBody = readItemsAt >= 0 ? app.slice(readItemsAt, readItemsEnd) : '';
  ok('loadVariantBundle 按来源拆分读块',
    /splitReadBlocksBySource\(\{[\s\S]*?blocks: readBlocks/.test(app)
      && /codingReadBlocks:\s*split\.codingReadBlocks/.test(app)
      && /identityReadBlocks:\s*split\.identityReadBlocks/.test(app));
  ok('enterSystem 不预读 coding blocks，只保留按需入口提示',
    /编码块按需读取：进入具体设码分组\/功能时再读/.test(enterBody)
      && !/buildReadPlan\(/.test(enterBody)
      && !/coder\.readBlock\(/.test(enterBody));
  ok('具体编码分组按需消费 currentCodingReadBlocks 并复用缓存',
    /currentCodingReadBlocks/.test(readItemsBody)
      && /scopeSources: \[READ_SOURCE_CODING\]/.test(readItemsBody)
      && /pendingReadTargets\(/.test(readItemsBody)
      && /coder\.readBlock\(target\.did, target\.sid\)/.test(readItemsBody));
  ok('身份/版本页按需消费 identityReadBlocks 并复用 currentBlocks 缓存',
    /blocks: currentIdentityReadBlocks/.test(ensureBody)
      && /scopeSources: \[READ_SOURCE_IDENTITY\]/.test(ensureBody)
      && /pendingReadTargets\(/.test(ensureBody)
      && /const key = blockKey\(target\.sid, target\.did\)/.test(ensureBody)
      && /hasOwnProperty\.call\(currentBlocks,\s*key\)/.test(ensureBody));
  ok('版本信息页优先使用当前变体身份/版本记录',
    /if \(currentIdentityRecords\.length\)/.test(renderBody)
      && /ensureCurrentIdentityBlocksLoaded\(/.test(renderBody));
  ok('身份/版本摘要日志输出负响应子部件汇总',
    /component: identityComponentLabel\(r\)/.test(app)
      && /formatRejectedComponentLines\([\s\S]{0,160}rejectedComponents/.test(app));
  ok('编码分组摘要日志输出负响应编码分组汇总',
    /component: codingComponentLabel\(p\)/.test(app)
      && /READ_SOURCE_CODING\]\?\.rejectedComponents[\s\S]{0,160}label:\s*'负响应编码分组'/.test(app));
  ok('连接自检、断开、模拟切换都会使模块读取会话失效',
    /\$\('btnDoctor'\)\.onclick[\s\S]{0,240}invalidateConnectionReadSession\(\)/.test(app)
      && /\$\('btnDisc'\)\.onclick[\s\S]{0,160}invalidateConnectionReadSession\(\)/.test(app)
      && /\$\('btnSim'\)\.onclick[\s\S]{0,160}invalidateConnectionReadSession\(\)/.test(app));
  ok('连接代际变化清空缓存、变体选择并递增 epoch',
    /function invalidateConnectionReadSession\(\)[\s\S]*?stack\.some\(\(s\) => s\.level === 'sys'\)[\s\S]*?connectionEpoch \+= 1;[\s\S]*?state\.selectedVariant = \{\};[\s\S]*?state\.vin = '';/.test(app));
  ok('缓存读取绑定连接代际、车型、模块与当前 tx/rx',
    /function moduleReadContextValid\(\)[\s\S]*?moduleReadContext\.coder === coder[\s\S]*?moduleReadContext\.epoch === connectionEpoch[\s\S]*?moduleReadContext\.model === currentModel[\s\S]*?moduleReadContext\.module === currentModuleReadName[\s\S]*?moduleReadContext\.tx === coder\.tx[\s\S]*?moduleReadContext\.rx === coder\.rx/.test(app)
      && /if \(!moduleReadContextValid\(\)\)/.test(ensureBody));
  ok('连接变化后版本信息页拒绝旧缓存并要求重新进入模块',
    /if \(moduleReadInvalidated\)[\s\S]{0,220}请退出并重新进入模块/.test(app));
  ok('身份/版本页失败结果保留在本会话，重新打开不自动重试',
    /!retryMissing && currentIdentityOutcomes\.has\(key\)/.test(ensureBody)
      && /currentIdentityOutcomes\.set\(blockKey\(target\.sid,\s*target\.did\),\s*outcome\)/.test(ensureBody)
      && /else if \(cachedOutcomes\.has\(key\)\) results\[index\] = currentIdentityOutcomes\.get\(key\)/.test(ensureBody));
  ok('只有“重试未完成块”按钮显式请求重试失败块',
    /renderIdentity\(sys,\s*\{\s*retryMissing:\s*true\s*\}\)/.test(app)
      && /retryMissing:\s*opts\.retryMissing === true/.test(app)
      && /ensureCurrentIdentityBlocksLoaded\(\{\s*retryMissing = false\s*\} = \{\}\)/.test(app));
  ok('退出模块/连接失效及写入失效会清空身份失败结果',
    /function resetModuleReadSessionState[\s\S]*?currentIdentityOutcomes\.clear\(\)/.test(app)
      && /function invalidateBlock\(lid\)[\s\S]*?currentIdentityOutcomes\.delete\(k\)/.test(app)
      && /currentBlocks = \{\};\s*currentIdentityOutcomes\.clear\(\);/.test(app));
}

console.log(`\n===== Issue #22 read-plan split: ${passed} passed / 0 failed =====`);
console.log('ISSUE22_READ_PLAN_PASS');
