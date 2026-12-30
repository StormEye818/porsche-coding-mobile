#!/usr/bin/env node
/** Regression gate for the 2026-12-22 P0 fixes (restore LID, actuator state, proof digest). */
import assert from 'node:assert/strict';
import fs from 'node:fs';

import { Coder } from '../src/coder.js';
import { attestBackupRead } from '../src/coding-backup-integrity.js';
import { MockAdapter } from '../src/mock-adapter.js';
import { Elm327 } from '../src/elm327.js';
import { canWrite, featureFramesFor } from '../src/schema.js';
import { filterMeasuresForContext } from '../src/measure-page.js';
import { filterActuatorsForContext } from '../src/actuator-context.js';
import {
  selectDtcReadRequest, selectDtcClearRequest,
} from '../src/dtc-request.js';
import { DTC_REQUEST_TABLE } from '../src/dtc-request-table.js';
import {
  dmeTargetForPlatform, commAddressForSysId,
} from '../src/model-sysid-map.js';
import {
  verifyWriteBehaviorRuntime, sha256HexUtf8,
} from '../src/write-runtime-proof.js';

const readJson = (p) => JSON.parse(fs.readFileSync(new URL(p, import.meta.url), 'utf8'));
let pass = 0;
const ok = (name, cond, detail = '') => {
  if (!cond) throw new Error(`${name} FAIL${detail ? `：${detail}` : ''}`);
  pass += 1;
  console.log(`  ok   ${name}${detail ? ` — ${detail}` : ''}`);
};

async function restoreStub() {
  const frames = [];
  const c = Object.create(Coder.prototype);
  c.tx = 0x700;
  c.rx = 0x708;
  c.ecuName = 'restore-stub';
  c.writeRelease = true;
  c._say = () => {};
  c.address = async () => {};
  c.enterSession = async () => true;
  c.securityAccessEx = async () => true;
  c.readBlock = async () => [0xAA, 0xBB];
  c.uds = async (payload) => {
    const p = String(payload).toUpperCase();
    frames.push(p);
    if (p === '3B0101AABB') return { body: [0x7B, 0x01, 0x01] };
    if (p === '3B04AABB') return { body: [0x7B, 0x04] };
    return { body: [0x7B, 0x21] };
  };
  return { c, frames };
}

console.log('\n[1] 9X7 restore LID encoding');
{
  const a = await restoreStub();
  await a.c._restore(attestBackupRead({ raw: 'AABB', lid: 0x0A, readSid: 0x21, writeSid: 0x3B,
    platform: '9X7', session: 0x89, tx: 0x700, rx: 0x708 }));
  ok('9X7 0x3B + LID 0x0A 写线上 LID 0x04', a.frames.includes('3B04AABB'), a.frames.join(' / '));

  const b = await restoreStub();
  await b.c._restore(attestBackupRead({ raw: 'AABB', lid: 0x0101, readSid: 0x21, writeSid: 0x3B,
    platform: '9X7', session: 0x89, tx: 0x700, rx: 0x708 }));
  ok('9X7 0x3B + LID >= 0x100 写两字节 LID', b.frames.includes('3B0101AABB'), b.frames.join(' / '));

  const c = await restoreStub();
  let rejected = false;
  try {
    await c.c._restore({ raw: 'AABB', lid: 0x0A, readSid: 0x21, writeSid: 0x3B,
      session: 0x89, tx: 0x700, rx: 0x708 });
  } catch (e) {
    rejected = /旧备份缺平台证据/.test(String(e.message || e));
  }
  ok('缺平台的旧 0x0A 备份 fail-closed', rejected);
}

console.log('\n[2] actuator provenance / fail-closed');
{
  const doc = readJson('../data/actuator.json');
  const items2f = doc.items.filter((x) => x.form === '2f');
  const defaults = items2f.filter((x) => x.stateSrc === 'default');
  const enabled = items2f.filter((x) => x.driveDisabled !== true);
  ok('actuator.json 平台为 9x1', String(doc.platform).toLowerCase() === '9x1', String(doc.platform));
  ok('默认状态条目全部禁用', defaults.every((x) => x.driveDisabled === true),
    `default=${defaults.length} disabled=${defaults.filter((x) => x.driveDisabled === true).length}`);
  ok('默认状态条目的 state 为空且 0 帧', defaults.every((x) =>
    !x.drive?.state && (featureFramesFor('actuator', x) || []).length === 0
    && String(x.driveDisabledReason || '').includes('禁止使用生成的默认')));
  ok('可出帧 2F 全部来自 measured', enabled.length > 0 && enabled.every((x) => x.stateSrc === 'measured'),
    `enabled=${enabled.length}`);
  const actionable = doc.items.filter((x) => x.form === '2f' || x.form === '31');
  ok('所有可驱动目录项带精确模块投影', actionable.every((x) =>
    Array.isArray(x.runtimeModules) && x.runtimeModules.length > 0
      && x.runtimeModules.every((tag) => /^9x1\//.test(tag))),
  `actionable=${actionable.length}`);
  const unbound = filterActuatorsForContext(doc.items, {
    documentPlatform: doc.platform, platform: '9X1', modules: ['BCM_hinten'], selectedVariants: {},
  });
  const bke = filterActuatorsForContext(doc.items, {
    documentPlatform: doc.platform, platform: '9X1', modules: ['BKE'], selectedVariants: {},
  });
  ok('执行器投影不放行未选变体的 2F，且只保留当前模块记录',
    unbound.every((x) => x.form !== '2f') && bke.length > 0
      && bke.every((x) => x.runtimeModules.some((tag) => tag === '9x1/BKE'
        || tag.startsWith('9x1/BKE_'))),
    `unbound=${unbound.length} BKE=${bke.length} BKE-2F=${bke.filter((x) => x.form === '2f').length}`);
  ok('执行器投影跨平台 fail-closed', filterActuatorsForContext(doc.items, {
    documentPlatform: doc.platform, platform: '9X7', modules: ['BKE'], selectedVariants: {},
  }).length === 0);
  const index = readJson('../data/actuator/index.json');
  const platforms = Object.keys(index.platforms || {});
  ok('执行器目录覆盖 ALL_ACTINFO 全部 8 个唯一平台块',
    platforms.length === 8 && platforms.every((p) => {
      const row = index.platforms[p];
      return row.count > 0 && fs.existsSync(new URL(`../${row.file}`, import.meta.url));
    }), `platforms=${platforms.join(',')}`);
  const e2 = readJson('../data/actuator/e2.json');
  const e2Actionable = e2.items.filter((x) => x.form === '2f' || x.form === '31');
  ok('非 9X1 执行器条目只投影本平台模块，缺失坐标项禁驱动',
    e2Actionable.some((x) => x.runtimeModules?.some((tag) => tag.startsWith('E2/')))
      && e2.items.filter((x) => x.provenanceMissing === true)
        .every((x) => x.form !== '2f' && x.form !== '31' || x.driveDisabled === true));
  const appSrc = fs.readFileSync(new URL('../src/app.js', import.meta.url), 'utf8');
  ok('执行器页按当前平台加载分平台文件',
    appSrc.includes("code === '9X1' ? 'data/actuator.json' : `data/actuator/${code.toLowerCase()}.json`"));
}

console.log('\n[3] write proof expected-frame digest');
{
  ok('SHA-256 自实现已知向量', sha256HexUtf8('abc') === 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  const manifest = readJson('../tools/write-expected-manifest.json');
  const proof = await verifyWriteBehaviorRuntime();
  ok('runtime proof verified', proof.verified === true, proof.error || '');
  ok('digest 三方一致（manifest / embedded / proof）',
    proof.frameBinding?.digestOk === true
    && proof.frameBinding.expectedFramesSha256 === manifest.expectedFramesSha256
    && proof.frameBinding.computedExpectedSha256 === manifest.expectedFramesSha256,
    String(manifest.expectedFramesSha256).slice(0, 16) + '…');
}

console.log('\n[4] runtime DSN variant proof unlocks only a platform-domain copy');
{
  const eps = readJson('../data/models/9X1/Steering_Control_Unit__EPS_A2_3.json');
  const item = eps.items.find((p) => p.writeSid && p.codecSupported === true);
  ok('static EPS item remains ownership-required/read-only',
    item && item.ownershipRequired === true && !('modelAmbiguous' in item)
      && canWrite({ ...item, ownership: eps.ownership }) === false);
  const runtime = {
    ...item,
    ownership: eps.ownership,
    runtimeVariantVerified: true,
    runtimeVariantEvidence: {
      source: 'dsn-packaged', platform: '9X1', module: 'Steering_Control_Unit',
      variant: 'EPS_A2_3', recordRef: '0x21FC3',
      relationKey: eps.ownership.relationKey,
    },
  };
  ok('exact platform-domain + DSN record copy can pass canWrite', canWrite(runtime) === true);
}

console.log('\n[5] seed/key manifest truthful coverage');
{
  const sk = readJson('../tools/seedkey-provider-manifest.json');
  const ids = new Set(sk.providers.map((p) => p.id));
  ok('4 个省略中缀的 ASAP 变体已绑定', [
    'asap:ASAP1A_CCP_AerodContrUnitUDS_Marquardt_3',
    'asap:ASAP1A_CCP_BV_TirePressMonit1UDS_RDKHUF_21',
    'asap:ASAP1A_CCP_DashBoardUDS_LGE_21',
    'asap:ASAP1A_CCP_MUTI001_Delphi_21',
  ].every((id) => ids.has(id)), `providers=${sk.providers.length}`);
  ok('重复 nonasap 分类已清除', !sk.unverifiable.some((x) => String(x.id).startsWith('nonasap:')),
    `unverifiable=${sk.unverifiable.length}`);
  ok('seedWidths 只声明真实有向量的 4 字节',
    sk.providers.every((p) => JSON.stringify(p.seedWidths) === '[4]')
      && sk.providers.every((p) => p.vectors.every((v) => v.seed.length === 8)));
  const soOracle = readJson('../tools/seedkey-so-oracle-vectors.json');
  ok('全部 provider 向量由 SO 机器码重放生成并与 manifest 完全一致',
    Object.keys(soOracle.providers || {}).length === sk.providers.length
      && sk.providers.every((p) => {
        const row = soOracle.providers[p.id];
        return row && ['unicorn-so-replay', 'unicorn-so-replay-security-model-state'].includes(p.oracle?.kind)
          && row.vectors.length === p.vectors.length
          && row.vectors.every((v, i) => v.seed === p.vectors[i].seed && v.key === p.vectors[i].key);
      }),
    `oracle=${Object.keys(soOracle.providers || {}).length}`);
  const stateProviders = sk.providers.filter((p) => p.algoKind === 'mode-dispatch-state');
  ok('mode:0x1d 已按 DRIVELINKS rec+4 state 绑定 SO provider',
    stateProviders.length === 3
      && stateProviders.every((p) => p.params?.mode === 0x1d && Number.isInteger(p.params?.state))
      && !sk.unverifiable.some((x) => x.id === 'mode:0x1d'),
    `stateProviders=${stateProviders.length}`);
  ok('algo:A/9x7GW 与 algo:B/9x7GW 保持 fail-closed',
    sk.unverifiable.some((x) => x.id === 'algo:A/9x7GW')
      && sk.unverifiable.some((x) => x.id === 'algo:B/9x7GW'));
}

console.log('\n[6] measurement projection respects selected variant');
{
  const params = readJson('../data/measure.json').params;
  const none = filterMeasuresForContext(params, {
    platform: '9X1', modules: ['BCM_hinten'], systemLabel: '后端电子设备', selectedVariants: {},
  });
  const gt4 = filterMeasuresForContext(params, {
    platform: '9X1', modules: ['BCM_hinten'], systemLabel: '后端电子设备',
    selectedVariants: { BCM_hinten: 'BCM_hinten_9x1_GT4' },
  });
  ok('未确认变体时不展开跨变体测量项', none.length === 0, `rows=${none.length}`);
  ok('确认 GT4 后只投影 GT4 行且无重复名称',
    gt4.length > 0 && gt4.every((x) => x.variant === 'BCM_hinten_9x1_GT4')
      && new Set(gt4.map((x) => x.name)).size === gt4.length,
    `rows=${gt4.length}`);
  const index = readJson('../data/measure/index.json');
  const platforms = Object.keys(index.platforms || {});
  ok('测量 IR 覆盖全部 14 平台',
    platforms.length === 14
      && platforms.every((p) => index.platforms[p].count > 0
        && fs.existsSync(new URL(`../${index.platforms[p].file}`, import.meta.url))),
    `platforms=${platforms.length} total=${platforms.reduce((n, p) => n + index.platforms[p].count, 0)}`);
  ok('compound SubIndexNum 已按 DSTREAM 子项展开',
    index.platforms['9X1'].compoundExpanded > 0
      && params.some((x) => x.compoundName === true && x.nameParts.length === 2
        && x.namePartIds.length === 2 && !String(x.name).startsWith('SubIndexNum='))
      && !params.some((x) => x.codecUnsupportedReason === 'compound-subindex-record'),
    `9X1-expanded=${index.platforms['9X1'].compoundExpanded}`);
  const appSrc = fs.readFileSync(new URL('../src/app.js', import.meta.url), 'utf8');
  ok('测量页按当前平台加载分平台文件',
    appSrc.includes("fetch('data/measure.json')")
      && appSrc.includes("fetch(`data/measure/${code}.json`)")
      && appSrc.includes('loadMeasureDocForPlatform(modelPlatform)'));
}

console.log('\n[7] DTC request evidence selection');
{
  const evidence = readJson('../data/dtc-requests.json');
  ok('GAG_COMMAND DTC 观测帧与运行时表一致',
    evidence.defaults.kwpRead.hex === DTC_REQUEST_TABLE.familyDefaults.kwp
      && evidence.defaults.udsRead.hex === DTC_REQUEST_TABLE.familyDefaults.uds
      && evidence.defaults.clear.hex === DTC_REQUEST_TABLE.clearDefault
      && evidence.stats.observedRead === DTC_REQUEST_TABLE.observedRead.length
      && evidence.stats.observedClear === DTC_REQUEST_TABLE.observedClear.length,
    `read=${evidence.stats.observedRead} clear=${evidence.stats.observedClear} exact=${evidence.stats.sysidsWithExactRead}`);
  const exact = selectDtcReadRequest({ sysId: '0x0501', family: 'uds' });
  ok('逐 sysId comm 精确读请求优先于家族默认帧',
    exact.hex === '1800FF00' && exact.family === 'kwp' && exact.source === 'sysdata-comm-exact',
    JSON.stringify(exact));
  ok('KWP/UDS 家族默认都能追到 GAG 观测帧',
    selectDtcReadRequest({ sysId: '0x0e01', family: 'kwp' }).hex === '1800FF00'
      && selectDtcReadRequest({ sysId: '0x0e13', family: 'uds' }).hex === '190289');
  let noFamily = false;
  try { selectDtcReadRequest({ sysId: '0x0e01', family: null, lastReadSid: null }); }
  catch (e) { noFamily = /缺少协议族证据/.test(String(e.message)); }
  ok('协议族未证明时 DTC 读请求 fail-closed，不默认猜 19', noFamily);
  let unobservedClear = false;
  try { selectDtcClearRequest({ sysId: '0x0e13', family: 'uds', group: 0xffff }); }
  catch (e) { unobservedClear = /不在包内 GAG_COMMAND/.test(String(e.message)); }
  ok('未入证的清码组号拒绝发送', unobservedClear);

  const calls = [];
  const c = Object.create(Coder.prototype);
  c.oemSysId = '0x0e13';
  c.family = 'uds';
  c.lastReadSid = null;
  c.specialWriteRelease = true;   // 离线原型仅验证 DTC 证据帧选择，不走真实传输；写域门禁独立覆盖。
  c.uds = async (payload) => {
    calls.push(payload);
    return { body: payload.startsWith('19') ? [0x59, 0x02, 0x89] : [0x54] };
  };
  const read = await c.readDtc();
  const cleared = await c.clearDtc();
  ok('Coder 实发请求来自证据表并返回 provenance',
    calls[0] === '190289' && calls[1] === '14FF00'
      && read.dtcRequest?.source === 'gag-command-family-default'
      && cleared.dtcRequest?.hex === '14FF00', calls.join(','));
}

console.log('\n[8] per-ECU service sessions + platform-scoped auto search');
{
  const { sessionKindForFrame, SESSION_FOR_SERVICE } = await import('../src/coder.js');
  ok('routine2 0x4F 可由功能序列帧显式选择',
    SESSION_FOR_SERVICE.routine2 === 0x4f && sessionKindForFrame('104F') === 'routine2'
      && /sessionKindForFrame\(raw\)/.test(fs.readFileSync(new URL('../src/app.js', import.meta.url), 'utf8')));
  const m = new MockAdapter({ latencyMs: 0 });
  const c = new Coder(new Elm327(m, { timeoutMs: 50 }), { tx: 0x755, rx: 0x7bf, family: 'kwp', verbose: false });
  c.setOemContext('0x0e13', 0x755);
  m.txLog.length = 0;
  await c.enterSessionFor('routine', { skipIdent: true });
  const wire = m.txLog.filter((x) => /^[0-9A-F]+$/i.test(x));
  ok('PASM 例程会话取逐 ECU 证据 1003，不覆盖为固定 1040',
    wire.includes('1003') && !wire.includes('1040'), wire.join(','));

  const m2 = new MockAdapter({ latencyMs: 0 });
  const c2 = new Coder(new Elm327(m2, { timeoutMs: 50 }), { tx: 0x755, rx: 0x7bf, family: 'kwp', verbose: false });
  c2.setOemContext('0x0e13', 0x755);
  m2.txLog.length = 0;
  await c2.enterSessionFor('routine');
  const wire2 = m2.txLog.filter((x) => /^[0-9A-F]+$/i.test(x));
  ok('普通服务路径按该 sysId 的完整原厂序列进入',
    wire2.join(',') === '3E00,22F19E,22F1A2,22F1DF,1003', wire2.join(','));

  const targets = {
    '9X1': '0x0e01', '9X7': '0x0501', 'E2': '0x0b01',
    G1: '0x0c01', CAJUN: '0x0f01', CS1: '0x1301',
  };
  ok('自动搜索 DME sysId 按平台来自包内模块表',
    Object.entries(targets).every(([p, sid]) => dmeTargetForPlatform(p)?.sysId === sid)
      && dmeTargetForPlatform('992') === null);
  ok('自动搜索 CAN 对按平台来自 comm cat=0x10 静态表',
    commAddressForSysId('0x0e01')?.tx === 0x7e0 && commAddressForSysId('0x0e01')?.rx === 0x7e8
      && commAddressForSysId('0x0501')?.tx === 0x5f0 && commAddressForSysId('0x0501')?.rx === 0x6f0
      && commAddressForSysId('0x0101') === null);
  const appSrc = fs.readFileSync(new URL('../src/app.js', import.meta.url), 'utf8');
  const a = appSrc.indexOf('async function autoSearch');
  const body = appSrc.slice(a, appSrc.indexOf('\n}\n', a));
  ok('自动搜索先广播 VIN 定平台，再选平台 DME 地址',
    body.indexOf('readVinByObd()') > 0
      && body.indexOf('readVinByObd()') < body.indexOf('dmeTargetForPlatform(platform)')
      && body.indexOf('dmeTargetForPlatform(platform)') < body.indexOf('coder.setAddress(pair.tx'));
}

console.log(`\nZERO_BASE_P0_FIXES_PASS ${pass} passed / 0 failed`);
