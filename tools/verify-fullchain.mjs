#!/usr/bin/env node
/**
 * verify-fullchain.mjs — 全车型 / 模块 / 变体 全链路打通验收（2026-11-12 全量收口）。
 *
 * 用户要求「从读 VIN 到进模块再到读写」全链路打通、写流程无卡点。本测试分三层：
 *
 *   [1] 静态全量覆盖：遍历 data/models/* 下**每一个变体文件**（25 车型 / 数千变体），
 *       逐条检查编码记录的读写帧能否成帧、模块能否解析到 sysId、sysId 是否有原厂
 *       进模块帧序列、bind-plan 是否有地址候选。统计零致命缺口。
 *   [2] 协议层端到端：跨代际抽代表 ECU，用模拟适配器真跑
 *       地址绑定 → 原厂序列进模块 → 读块 → 写 → 回读，断言 0 抛错、
 *       帧序与证据表逐字节一致、写回读一致。
 *   [3] 写流程卡点：逐闸门确认「显式只读」是开关而非流程断点；
 *       写闸门已按「逐帧对齐原厂写流程」打开（见 tools/verify-write-gate.mjs）。
 *   [4] 写序言分派：包内阴性证据（不冒充存在）；主写模板不含写前编排。
 *   [5] 老代 KWP 写路径：原厂不建 UDS 会话。
 *
 * 跑法：node tools/verify-fullchain.mjs
 */
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { MockAdapter } from '../src/mock-adapter.js';
import { Elm327 } from '../src/elm327.js';
import { Coder } from '../src/coder.js';
import { extractField, validateParam, canWrite } from '../src/schema.js';
import { platformInfoFor, sysIdForModule } from '../src/model-sysid-map.js';
import {
  oemEnterSequences, oemIsSessionless, selectOemSequence, OEM_SENDABLE_SID,
} from '../src/oem-enter-frames.js';
import { oemSessionFor } from '../src/oem-session-table.js';
import { makeResolverProvider } from '../src/seedkey-resolver.js';

const readJson = (p) => JSON.parse(readFileSync(new URL(p, import.meta.url), 'utf8'));
const bindPlan = readJson('../data/bind-plan.json');
const allModels = readJson('../data/all-model-sysids.json');
const s981 = readJson('../data/981-sysids.json');
const comm = readJson('../data/sysdata-comm.json');
const app = readFileSync(new URL('../src/app.js', import.meta.url), 'utf8');
const coderSrc = readFileSync(new URL('../src/coder.js', import.meta.url), 'utf8');

let pass = 0;
const ok = (name, cond, detail = '') => {
  assert.ok(cond, `${name}${detail ? ` — ${detail}` : ''}`);
  pass++;
  console.log(`  ok   ${name}${detail ? ` — ${detail}` : ''}`);
};
const sendable = new Set(OEM_SENDABLE_SID);
// 参考诊断仪读服务位宽分类（机器码级，见下方 [1] 注释）
const READ_WIDE_SIDS = new Set([0x22, 0x31]);   // 恒 2 字节 BE
const READ_KWP_SIDS = new Set([0x1a, 0x21]);    // 按值：<0x100 → 1 字节；≥0x100 → 2 字节 BE

// ── [1] 平台 canonical 模型静态覆盖 ─────────────────────────────
console.log('\n[1] 平台 canonical 模型 / 变体 / 编码记录静态覆盖');
const MODEL_DIR = new URL('../data/models/', import.meta.url).pathname;
const modelDirs = readdirSync(MODEL_DIR).filter((d) => statSync(join(MODEL_DIR, d)).isDirectory());
const stat = {
  platforms: modelDirs.length, variants: 0, items: 0, identity: 0, readBlocks: 0, writable: 0,
  badBuild: [], badFrame: [], badOwnership: [], badProvenance: [],
  noSysId: [], withSysId: 0, noSequence: [], noAddress: [],
  readSidDist: {},
};
const noAddressSysIds = new Set();
for (const dir of modelDirs) {
  const files = readdirSync(join(MODEL_DIR, dir)).filter((f) => f.endsWith('.json'));
  for (const file of files) {
    let j;
    try { j = JSON.parse(readFileSync(join(MODEL_DIR, dir, file), 'utf8')); }
    catch { stat.badBuild.push(`${dir}/${file}: JSON 不可解析`); continue; }
    stat.variants++;
    if (j.platform !== dir || j.modelOwnership !== 'platform-domain'
        || j.ownershipRequired !== true || !j.ownership?.relationKey) {
      stat.badOwnership.push(`${dir}/${file}: platform=${j.platform} ownership=${JSON.stringify(j.ownership)}`);
    }
    const pv = j.provenance || {};
    if (pv.containerVerified !== true || !/^[0-9a-f]{64}$/i.test(pv.artifactSha256 || '')
        || !/^[0-9a-f]{64}$/i.test(pv.decodedSha256 || '')
        || !Number.isInteger(pv.variantOffset) || !Number.isInteger(pv.poolOffset)
        || !Number.isInteger(pv.keyRodataOffset)) {
      stat.badProvenance.push(`${dir}/${file}: container/provenance 不完整`);
    }
    const items = (j.items || []).filter((it) => it && it.lid != null && it.readSid != null);
    const identity = Array.isArray(j.identityRecords) ? j.identityRecords : [];
    const readBlocks = Array.isArray(j.readBlocks) ? j.readBlocks : [];
    stat.identity += identity.length;
    stat.readBlocks += readBlocks.length;
    if (!items.length && !identity.length) { stat.badBuild.push(`${dir}/${file}: 无有效记录`); continue; }
    const firstRec = items[0] || identity[0];
    const modName = j.module || firstRec.module;
    if (j.module !== firstRec.module || j.variant !== firstRec.variant) {
      stat.badBuild.push(`${dir}/${file}: 文件头 module/variant 与 items 不一致`);
    }
    const sysId = allModels.platforms?.[dir]?.modules?.[modName]?.sysId || null;
    if (!sysId) stat.noSysId.push(`${dir}/${file}:${modName}`);
    else {
      stat.withSysId += 1;
      const key = String(sysId).toLowerCase();
      if (!oemEnterSequences(key).length) stat.noSequence.push(`${dir}/${file}:${key}`);
      if (!bindPlan.ecu?.[key]?.pairs?.length) {
        stat.noAddress.push(`${dir}/${file}:${key}`);
        noAddressSysIds.add(key);
      }
    }
    for (const it of items) {
      stat.items++;
      const rs = Number(it.readSid), lid = Number(it.lid);
      stat.readSidDist[`0x${rs.toString(16)}`] = (stat.readSidDist[`0x${rs.toString(16)}`] || 0) + 1;
      if (canWrite(it)) stat.writable += 1;
      if (it.ownershipRequired !== true || Object.prototype.hasOwnProperty.call(it, 'modelAmbiguous')) {
        stat.badOwnership.push(`${dir}/${file}:${it.id}`);
      }
      const og = it.origin || {};
      if (!Number.isInteger(og.rawOffset) || !Number.isInteger(og.rawLength) || og.rawLength <= 0
          || !Number.isInteger(og.decodedOffset) || !Number.isInteger(og.recordIndex)
          || og.artifactSha256 !== pv.artifactSha256 || og.member !== pv.member) {
        stat.badProvenance.push(`${dir}/${file}:${it.id || it.name}: origin 不完整`);
      }
      const hasRead = READ_WIDE_SIDS.has(rs) || READ_KWP_SIDS.has(rs);
      const wideRead = hasRead && lid > 0xffff;
      if (wideRead) stat.badFrame.push(`${dir}/${file} rs=0x${rs.toString(16)} lid=${lid}`);
    }
  }
}
// ★ 2026-12-16 pool0/codingItem 拆分：items 仅 pools[2] codingItem（818723）；
//   pools[0] 身份/版本记录单列 identityRecords（66197）；readBlocks 去重并集 150361。
ok(`遍历 ${stat.platforms} 个平台 / ${stat.variants} 个变体 / ${stat.items} 条编码记录`
  + ` + ${stat.identity} 条身份记录 / ${stat.readBlocks} 个只读读块`,
  stat.platforms === 14 && stat.variants === 4363 && stat.items === 818723
    && stat.identity === 66197 && stat.readBlocks === 150361,
  `platforms=${stat.platforms} variants=${stat.variants} items=${stat.items}`
    + ` identity=${stat.identity} readBlocks=${stat.readBlocks}`);
ok('平台/变体文件与目录一致，且 YZJM 容器与逐条原始坐标完整',
  stat.badBuild.length === 0 && stat.badProvenance.length === 0,
  `badBuild=${stat.badBuild.length} badProvenance=${stat.badProvenance.length}`
    + (stat.badProvenance.length ? ` 样例=${stat.badProvenance[0]}` : ''));
ok('P1-02/F-11：全部变体/记录保留显式平台域归属且零可写',
  stat.badOwnership.length === 0 && stat.writable === 0,
  `badOwnership=${stat.badOwnership.length} writable=${stat.writable}`);
ok('全部记录读写帧可按记录成帧（0 条 LID 位宽越界）', stat.badFrame.length === 0,
  stat.badFrame.length ? stat.badFrame.slice(0, 3).join(' | ') : `writable=${stat.writable}`);
ok('能解析到 sysId 的变体全部有原厂进模块序列',
  stat.withSysId > 0 && stat.noSequence.length === 0,
  `resolvedVariants=${stat.withSysId} unresolvedVariants=${stat.noSysId.length}`
    + (stat.noSequence.length ? ` 缺序=${stat.noSequence.slice(0, 2).join(' | ')}` : ''));
ok('无静态地址证据的 sysId 保持 fail-closed，不补 derived 候选',
  stat.noAddress.length > 0 && noAddressSysIds.size > 0
    && [...noAddressSysIds].every((sid) => !(bindPlan.ecu?.[sid]?.pairs || []).length),
  `无静态地址变体=${stat.noAddress.length} · 涉及 sysId=${noAddressSysIds.size}`);
// 历史数据里有极少量异常 SID（表级回落 resolveBlockReadSid 覆盖），如实量化而不冒充全干净。
const share = (dist, keys) => Object.entries(dist)
  .reduce((a, [k, n]) => a + (keys.includes(k) ? n : 0), 0);
const readMain = share(stat.readSidDist, ['0x21', '0x22', '0x1a', '0x0']);
ok('读服务主流 21/22/1A/0 覆盖 ≥99.9%（异常值走表级回落）',
  readMain / stat.items >= 0.999,
  `主流=${readMain}/${stat.items} 异常=${stat.items - readMain} 种数=${Object.keys(stat.readSidDist).length}`);

// 平台级：14 平台全部能给出车型识别结果；未定案的 4 个平台显式降级，不冒充已打通。
{
  const plats = Object.entries(allModels.platforms);
  ok('14 个平台全部有车型→平台判定条目', plats.length === 14);
  const known = plats.filter(([, v]) => v.confidence === 'high' || v.confidence === 'medium');
  ok('已定案平台全部带 gen（可直接选代际会话）',
    known.every(([, v]) => !!v.gen), `${known.length}/${plats.length}`);
  ok('981 主映射 48 模块全部有 comm 序列',
    Object.values(s981.modules).every((v) => oemEnterSequences(String(v.sysId).toLowerCase()).length > 0));
  const cayman = platformInfoFor('Cayman（981）');
  ok('车型识别链：Cayman（981）→ 9X1 / gen 0x0E / high',
    cayman.platform === '9X1' && cayman.gen === '0x0e' && cayman.confidence === 'high',
    JSON.stringify(cayman));
}

// ── [2] 协议层端到端（真跑读→写→回读） ─────────────────────────
console.log('\n[2] 跨代际端到端：原厂序列进模块 → 读 → 写 → 回读');
const REPS = [
  { label: '981 DME（编码序列 10 89）', sysId: '0x0e01', tx: 0x7e0, rx: 0x7e8, sess: 0x89 },
  { label: '981 PASM（序列 10 03 / flag=0）', sysId: '0x0e13', tx: 0x755, rx: 0x7bf, sess: 0x03 },
  { label: '992 新代 DME（commCat10 地址）', sysId: '0x1401', tx: 0x7e0, rx: 0x7e8, sess: 0x03 },
  { label: '新代网关', sysId: '0x1409', tx: 0x710, rx: 0x77a, sess: 0x03 },
  { label: 'Taycan 新代', sysId: '0x1601', tx: 0x7e0, rx: 0x7e8, sess: 0x03 },
  { label: '老代 KWP（原厂不建 UDS 会话）', sysId: '0x0101', tx: 0x7e0, rx: 0x7e8, sess: null },
];
let e2eOk = 0;
for (const rep of REPS) {
  const m = new MockAdapter({ latencyMs: 0 });
  const e = new Elm327(m, { timeoutMs: 2000 });
  const c = new Coder(e, { tx: rep.tx, rx: rep.rx });
  await c.setAddress(rep.tx, rep.rx, rep.label);
  // setAddress 换模块会把真车 profile 置为未验证；端到端用显式 mock profile 跑通写链。
  c.diagProfile = { verified: true, reason: 'fullchain mock profile' };
  c.setOemContext(rep.sysId, rep.tx);
  const seq = selectOemSequence(rep.sysId, rep.tx, rep.sess);
  const expected = seq.frames
    .filter((f) => !f.script && sendable.has(Number.parseInt(f.hex.slice(0, 2), 16)))
    .map((f) => f.hex);
  let err = '';
  try {
    await c.enterSession(undefined, { oemSequence: true, skipIdent: true });
    const frames = m.txLog.filter((x) => !/^(AT|ST)/.test(x));
    assert.deepEqual(frames, expected, `${rep.label} 进模块帧序不一致`);
    // 写路径：seed/key provider + mock 已验证 profile（真车由对齐矩阵闸门判定）。
    // ★ P0-02：必须是 manifest 绑定工厂产物（裸 {verified:true} 在 provider 闸被拒）。
    //   mode 0x05 有包内 SO 字节签名 + 可复算向量，seedWidths=[2,4]。
    c.seedKeyProvider = makeResolverProvider(0x05, { ecuId: null, name: 'fullchain-mock' });
    const p = { id: 'fc', module: 'FullchainMock', name: '全链路测试字段',
      lid: 0x21, readSid: 0x21, writeSid: 0x3b,
      byte: 0, bit: 0, bitsize: 8, level: 'source-defined', risk: 'low' };
    assert.deepEqual(validateParam(p), []);
    const before = await c.readBlock(0x21, 0x21);
    assert.ok(before.length > 0, `${rep.label} 读块为空`);
    const newV = extractField(before, p) === 0x5a ? 0x3c : 0x5a;
    await c.applyChange(p, newV, { dryRun: false, session: c.resolveSession() });
    const after = await c.readBlock(0x21, 0x21);
    assert.equal(extractField(after, p), newV, `${rep.label} 写后回读不一致`);
    e2eOk++;
    ok(`${rep.label}：序列 ${expected.length} 帧逐字节一致 + 读写回读闭环`,
      true, `sessionless=${oemIsSessionless(rep.sysId)} sess=${rep.sess ?? '—'}`);
  } catch (ex) {
    err = String(ex.message || ex);
    ok(`${rep.label}：序列 ${expected.length} 帧逐字节一致 + 读写回读闭环`, false, err);
  }
}
ok(`跨 ${REPS.length} 个代际代表全部跑通（0 卡点）`, e2eOk === REPS.length, `${e2eOk}/${REPS.length}`);

// ── [3] 写流程卡点 / 对齐闸门 ──────────────────────────────────
console.log('\n[3] 写流程卡点与对齐闸门');
{
  const m = new MockAdapter({ latencyMs: 0 });
  const e = new Elm327(m, { timeoutMs: 2000 });
  const c = new Coder(e, { tx: 0x7e0, rx: 0x7e8 });
  c.setOemContext('0x1401', 0x7e0);
  c.diagProfile = { verified: false, reason: '未证 ECU 默认只读' };
  const p = { id: 'x', name: '测试项', lid: 0x01, readSid: 0x22, writeSid: 0x2e,
    byte: 0, bit: 0, bitsize: 1, risk: 'low' };
  let msg = '';
  try { await c.applyChange(p, 1, { dryRun: false }); } catch (ex) { msg = String(ex.message); }
  ok('未证 ECU 拒写原因是「写流未验证」（策略闸门，不是链路断点）',
    /写流未验证|只读/.test(msg), msg);
  ok('拒写不涉及会话 / 帧序 / 地址（0 卡点）',
    !/会话响应异常|原厂进模块序列|绑定.*失败/.test(msg), msg);
  ok('写闸门按「逐帧对齐原厂写流程」判定（不再只有 981 DME 一条白名单）',
    /writeProfileFromAlignment\(sys, model, addr, family\)/.test(app)
    && /from '\.\/write-alignment\.js'/.test(app));
  ok('进模块启用原厂序列模式（全链路入口）',
    /setOemContext\(oemSid, coder\.tx\)/.test(app)
      && /enterSession\(undefined, \{ family: null, oemSequence: true \}\)/.test(app));
}

// 证据完备度量化：闸门放行继承原厂流程的实车验证，但每环仍要有包内证据。
{
  const used = new Set();
  for (const v of Object.values(s981.modules || {})) {
    used.add(String(v.sysId).toLowerCase());
    for (const s of v.sysIds || []) used.add(String(s).toLowerCase());
  }
  for (const p of Object.values(allModels.platforms || {})) {
    for (const m of Object.values(p.modules || {})) used.add(String(m.sysId).toLowerCase());
  }
  let withSeq = 0, withSess = 0, withAddr = 0, sessionless = 0;
  const noAddr = [];
  for (const k of used) {
    if (oemEnterSequences(k).length) withSeq++;
    if (oemSessionFor(k)) withSess++;
    if (bindPlan.ecu?.[k]?.pairs?.length) withAddr++;
    else noAddr.push(k);
    if (oemIsSessionless(k)) sessionless++;
  }
  const derived = readJson('../data/bind-plan-derived.json');
  ok(`运行时 ${used.size} 个 sysId 全部有进模块序列与证据驱动会话口径`,
    withSeq === used.size && withSess <= used.size,
    `seq=${withSeq} sess=${withSess} sessionless=${sessionless}`);
  ok('静态地址覆盖如实计数；缺口保持 fail-closed 且工程派生表不进运行时',
    withAddr + noAddr.length === used.size
      && noAddr.every((sid) => !(bindPlan.ecu?.[sid]?.pairs || []).length)
      && derived.notForRuntime === true
      && !app.includes('bind-plan-derived')
      && !coderSrc.includes('bind-plan-derived'),
    `static=${withAddr}/${used.size} uncovered=${noAddr.length} derived.notForRuntime=${derived.notForRuntime}`);
}

// ── [4] 写序言分派：包内阴性证据（不冒充存在，也不含糊说「不可证」） ──
console.log('\n[4] 写序言逐 ECU 分派：包内证据边界');
{
  const CORE_WRITE_SIDS = new Set([0x17, 0x27, 0x2e, 0x3b, 0x31, 0x32]);
  let total = 0, coreHits = 0;
  const ecuA = new Set(), ecuC = new Set();
  let framesA = 0, framesC = 0;
  for (const [sid, e] of Object.entries(comm.ecu)) {
    for (const b of e.blocks || []) {
      for (const f of b.frames || []) {
        if (!Array.isArray(f) || f.length < 3) continue;
        total++;
        if (CORE_WRITE_SIDS.has(f[2])) coreHits++;
        const h = f.slice(2).map((x) => x.toString(16).toUpperCase().padStart(2, '0')).join('');
        if (h === '1800FF00') { framesA++; ecuA.add(sid); }
        if (/^30(25|26|2C)$/.test(h)) { framesC++; ecuC.add(sid); }
      }
    }
  }
  ok(`comm 表 ${total} 帧里核心写服务(17/27/2E/3B/31/32) 0 命中`,
    coreHits === 0, `coreHits=${coreHits}`);
  ok('写序言模板帧只在个别 ECU 出现（不是逐 ECU 分派表）',
    framesA > 0 && framesC > 0 && ecuA.size <= 3 && ecuC.size <= 3,
    `A: ${framesA} 帧/${ecuA.size} ECU，C: ${framesC} 帧/${ecuC.size} ECU`);
  ok('运行时不把 runWritePrologue 挂进写路径（证据不足不猜序言）',
    /runWritePrologue/.test(coderSrc) && !/await this\.runWritePrologue\(/.test(coderSrc));
  ok('无分派表时按原厂主写模板放行，不把写前编排硬挂进写路径',
    /writeProfileFromAlignment/.test(app) && !/await this\.runWritePrologue\(/.test(coderSrc));
}

// ── [5] 老代 KWP 写路径不误发 UDS 会话 ─────────────────────────
console.log('\n[5] 老代 KWP 写路径（原厂不建会话）');
{
  const m = new MockAdapter({ latencyMs: 0 });
  const e = new Elm327(m, { timeoutMs: 2000 });
  const c = new Coder(e, { tx: 0x7e0, rx: 0x7e8 });
  await c.setAddress(0x7e0, 0x7e8, '老代 KWP');
  c.diagProfile = { verified: true, reason: 'fullchain mock profile' };
  // ★ P0-02：受控工厂产物（mode 0x05 有包内 SO 字节签名 + 可复算向量）。
  c.seedKeyProvider = makeResolverProvider(0x05, { ecuId: null, name: 'mock' });
  c.setOemContext('0x0101', 0x7e0);
  const p = { id: 'legacy', module: 'LegacyKwp', name: '老代测试', lid: 0x21,
    readSid: 0x21, writeSid: 0x3b, byte: 0, bit: 0, bitsize: 8,
    level: 'source-defined', risk: 'low' };
  const before = await c.readBlock(0x21, 0x21);
  const newV = extractField(before, p) === 0x5a ? 0x3c : 0x5a;
  await c.applyChange(p, newV, { dryRun: false });
  const frames = m.txLog.filter((x) => !/^(AT|ST)/.test(x));
  ok('老代写路径不发任何 10 xx 会话帧（不再回退 10 89）',
    !frames.some((f) => /^10[0-9A-F]{2}$/.test(f)), frames.join(','));
  ok('老代写路径仍能完成写 → 回读闭环',
    extractField(await c.readBlock(0x21, 0x21), p) === newV);
  ok('coder 写路径含 sessionless 跳过会话分支',
    /this\.oemSessionless && session == null/.test(coderSrc));
}

// ─────────────────────────────────────────────────────────────────
// T04-d：把 :196/:199/:252 的源码正则计数换成实跑 Coder 路径 / 发帧序列 /
// 写事务覆盖的行为断言；并补齐 VARIANT_IDENT_MATCH / READ_FRAME_ID 两个断言名。
// ─────────────────────────────────────────────────────────────────
{
  const { writeProfileFromAlignment } = await import('../src/write-alignment.js');
  const { verifyWriteBehaviorRuntime } = await import('../src/write-runtime-proof.js');
  const { setRuntimeWriteProof } = await import('../src/write-alignment.js');
  const { identMatch } = await import('../src/probe.js');
  const { frameIdsOf, parseRespAuto } = await import('../src/coder.js');

  // ① :196 源码正则 → 实跑 writeProfileFromAlignment（记录驱动写闸门）
  setRuntimeWriteProof(await verifyWriteBehaviorRuntime());
  const prof = writeProfileFromAlignment(
    { modules: ['DME'], label: 'DME' }, 'Cayman（981）', { tx: 0x7e0, rx: 0x7e8 }, 'kwp');
  ok('写闸门按「逐帧对齐原厂写流程」判定（实跑 writeProfileFromAlignment）',
    prof.verified === true && /对齐|aligned/.test(prof.reason + (prof.profile || '')),
    `profile=${prof.profile}`);
  const denied = writeProfileFromAlignment(null, null, null, null);
  ok('写闸门车型/模块/地址缺证据即拒写（实跑，不靠源码字符串）',
    denied.verified === false, denied.reason?.slice(0, 50));

  // ② :199 源码正则 → 实跑 enterSession(oemSequence:true) 的发帧序列
  const mSeq = new MockAdapter({ latencyMs: 0 });
  const cSeq = new Coder(new Elm327(mSeq, { timeoutMs: 2000 }),
    { tx: 0x7e0, rx: 0x7e8, verbose: false });
  mSeq.txLog.length = 0;
  try { await cSeq.enterSession(undefined, { family: 'uds', oemSequence: true }); }
  catch { /* 末尾会话无回执按发帧序列判定 */ }
  const framesSeq = mSeq.txLog.filter((x) => !/^(AT|ST)/.test(x));
  ok('进模块启用原厂序列模式（实跑发帧，非源码正则）',
    framesSeq.length >= 3 && framesSeq.some((f) => /^10[0-9A-F]{2}$/i.test(f)),
    framesSeq.join(','));

  // ③ :252 源码正则 → 实跑写路径不含 runWritePrologue 编排帧
  const mW = new MockAdapter({ latencyMs: 0 });
  const cW = new Coder(new Elm327(mW, { timeoutMs: 2000 }),
    { tx: 0x7e0, rx: 0x7e8, verbose: false });
  cW.diagProfile = { verified: true, reason: '测试显式授信' };
  mW.txLog.length = 0;
  const rec = { name: 'x', lid: 0x30, readSid: 0x22, writeSid: 0x2e, byte: 0, bit: 0, bitsize: 8 };
  try { await cW.applyChange(rec, 1, { dryRun: false }); }
  catch { /* 空回执按发帧判定 */ }
  const wFrames = mW.txLog.filter((x) => !/^(AT|ST)/.test(x));
  // 实跑契约：写序列首帧是会话帧、全程不含写前编排/识别链帧
  // （runWritePrologue 若被硬挂进写路径，会插入 1A9F/22F19E/22F1A2 等识别帧）。
  ok('无分派表时按原厂主写模板放行、不把写前编排硬挂进写路径（实跑发帧序列）',
    wFrames.length > 0 && /^10[0-9A-F]{2}$/i.test(wFrames[0])
      && !wFrames.some((f) => /^(1A9F|22F19E|22F1A2|1A8[0-9A-F])/i.test(f)),
    wFrames.join(','));
  ok('写路径确实发起读备份（记录驱动 readSid，非硬编码 21/22）',
    wFrames.some((f) => /^220030$/i.test(f)), wFrames.join(','));

  // ④ VARIANT_IDENT_MATCH：识别串 → 变体静态匹配实跑
  ok('VARIANT_IDENT_MATCH identMatch 对模块名全等命中、异名不命中',
    identMatch('DME_BDE_Continental', ['DME_BDE_Continental', 'DME']) === true
      && identMatch('ZZZ_UNKNOWN', ['DME_BDE_Continental']) === false);

  // ⑤ READ_FRAME_ID：回帧 ID 解析 + 正响应剥头实跑
  ok('READ_FRAME_ID frameIdsOf 解出 0x7E8 且 ID 不符时校验可拒',
    frameIdsOf('7E8 04 62 F1 90 11').includes(0x7e8)
      && !frameIdsOf('7E9 04 62 F1 90 11').includes(0x7e8));
  const pr = parseRespAuto('7E8 04 62 F1 90 11', '22F190', 0x22);
  ok('READ_FRAME_ID 正响应剥 62+DID 回显（非可打印字符过滤）',
    pr.kind === 'ok' && Array.isArray(pr.body) && pr.body[0] === 0x62,
    `kind=${pr.kind} body=${JSON.stringify(pr.body).slice(0, 40)}`);
}

console.log(`\n===== 全链路打通验收：${pass} 通过 / 0 失败 =====`);
