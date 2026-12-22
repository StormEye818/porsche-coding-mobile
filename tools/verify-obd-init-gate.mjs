#!/usr/bin/env node
/** Issue #28：OBD 初始化完成前禁止自动搜索与手动选择（模拟模式除外）。 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  OBD_READINESS,
  REQUIRED_OBD_LAYERS,
  createObdReadiness,
  requiredObdInitializationPassed,
} from '../src/obd-readiness.js';

let pass = 0;
function ok(name, condition, detail = '') {
  assert.ok(condition, `${name}${detail ? ` — ${detail}` : ''}`);
  pass += 1;
  console.log(`  ok   ${name}${detail ? ` — ${detail}` : ''}`);
}

const passedSteps = REQUIRED_OBD_LAYERS.map((id) => ({ id, ok: true }));
const passingResult = { ok: 4, fail: 0, steps: passedSteps };

console.log('\n[1] 就绪状态机与必需层');
{
  const r = createObdReadiness();
  ok('初始未连接：自动搜索与手动选择均拒绝',
    r.snapshot().phase === OBD_READINESS.IDLE
      && r.snapshot().canSelectModel === false
      && /连接自检.*模拟模式/.test(r.modelSelectionBlockReason()));

  r.enterSimulation();
  ok('模拟模式建立后立即允许选择',
    r.snapshot().simulationReady === true
      && r.snapshot().canSelectModel === true
      && r.modelSelectionBlockReason() === null);

  r.beginSelfTest();
  ok('自检开始立即失效旧模拟/真车就绪',
    r.snapshot().phase === OBD_READINESS.INITIALIZING
      && r.snapshot().canSelectModel === false
      && /正在初始化/.test(r.modelSelectionBlockReason()));

  r.completeSelfTest(passingResult);
  ok('真车 L1-L4 全部通过才允许选择',
    r.snapshot().trueCarReady === true
      && r.snapshot().canSelectModel === true);

  const missingL4 = { ok: 3, fail: 0, steps: passedSteps.slice(0, 3) };
  ok('必需层缺记录即使 fail=0 也不放行',
    requiredObdInitializationPassed(missingL4) === false);
  r.completeSelfTest(missingL4);
  ok('未完成必需层进入 FAILED 且阻止两个入口',
    r.snapshot().phase === OBD_READINESS.FAILED
      && r.snapshot().canSelectModel === false
      && /重新完成「连接自检」/.test(r.modelSelectionBlockReason()));

  const failedL3 = {
    ok: 3, fail: 1,
    steps: passedSteps.map((s) => (s.id === 'L3' ? { id: 'L3', ok: false } : s)),
  };
  ok('必需层失败结果不合格', requiredObdInitializationPassed(failedL3) === false);

  r.beginSelfTest();
  r.completeSelfTest(passingResult);
  r.invalidate();
  ok('断开/退出模拟/退出真车后旧 READY 立即失效',
    r.snapshot().phase === OBD_READINESS.IDLE
      && r.snapshot().canSelectModel === false);
}

console.log('\n[2] app.js 接线与绕过反例');
{
  const app = readFileSync(new URL('../src/app.js', import.meta.url), 'utf8');
  const block = (start, end) => {
    const a = app.indexOf(start);
    const b = a >= 0 ? app.indexOf(end, a + start.length) : -1;
    return a >= 0 && b > a ? app.slice(a, b) : '';
  };

  const doctorBody = block("$('btnDoctor').onclick", "// ★ 系统扫描");
  const doctorRun = doctorBody.indexOf('await doctor.run()');
  const begin = doctorBody.indexOf('obdReadiness.beginSelfTest()');
  const complete = doctorBody.indexOf('obdReadiness.completeSelfTest(r)');
  ok('连接自检开始时立即 beginSelfTest', begin >= 0 && begin < doctorRun);
  ok('自检返回后只由 completeSelfTest(result) 判定真车就绪',
    complete > doctorRun && /completeSelfTest\(r\)/.test(doctorBody));

  const simBody = block("$('btnSim').onclick", '// 返回上一级');
  ok('模拟进入：Adapter/Coder 建立后 enterSimulation',
    simBody.indexOf('coder = new Coder') < simBody.indexOf('obdReadiness.enterSimulation()'));
  ok('退出模拟与真车→模拟都在 await 前失效旧状态',
    (simBody.match(/obdReadiness\.invalidate\(\)/g) || []).length >= 2);

  const discBody = block("$('btnDisc').onclick", '// 换接头设备');
  ok('断开始终 invalidate 旧就绪', /obdReadiness\.invalidate\(\)/.test(discBody));

  const autoBody = block('async function autoSearch', '\n}\n\n/**\n * 由 VIN 推车型');
  const autoGuard = autoBody.indexOf('denyModelSelectionIfBlocked()');
  const coderCheck = autoBody.indexOf('if (!coder)');
  const firstCoder = autoBody.indexOf('coder.');
  ok('自动搜索业务闸先于 coder 与任何诊断调用',
    autoGuard >= 0 && coderCheck > autoGuard && firstCoder > autoGuard,
    `guard=${autoGuard} coderCheck=${coderCheck} firstCoder=${firstCoder}`);

  const selectBody = block('async function onSelect', '\n}\n\nfunction pushModel');
  ok('手动选择入口与残留导航栈均有业务层二次闸',
    /enteringManual/.test(selectBody) && /continuingManual/.test(selectBody)
      && /denyModelSelectionIfBlocked\(\)/.test(selectBody));

  const pushBody = block('function pushModel', '$(' + "'searchIn').oninput");
  ok('程序化 pushModel 在落定车型前重新校验',
    pushBody.indexOf('denyModelSelectionIfBlocked()') >= 0
      && pushBody.indexOf('denyModelSelectionIfBlocked()') < pushBody.indexOf('currentModel ='));

  const renderBody = block('function renderNav', 'function showRuleCoding');
  ok('UI 项按统一理由置 disabled/aria-disabled 且不挂 onclick',
    /item.*disabled/.test(renderBody)
      && /aria-disabled/.test(renderBody)
      && /if \(disabledReason\).*else/s.test(renderBody));
  ok('侧栏自动搜索绑定到 autoSearch，不再误触地址扫描',
    /_sbBind\('sbSearch', \(\) => \{ autoSearch\(\); \}\)/.test(app));

  const helperBody = block('function denyModelSelectionIfBlocked()', 'function inManualSelectionFlow()');
  ok('拒绝路径不调用 coder、uds 或任何发帧 API',
    !/coder\.|readVinByObd|\.uds\(|\.cmd\(/.test(helperBody));
}

console.log(`\n===== OBD 初始化前置门：${pass} 通过 / 0 失败 =====`);
