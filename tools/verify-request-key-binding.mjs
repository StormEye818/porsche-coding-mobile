#!/usr/bin/env node
/** F-01 / #29: request-key binding proof without forging the native 0x100359 receipt. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  BINDING_SOURCE_ADAPTER,
  BINDING_SOURCE_NATIVE,
  FAIL_CLOSED_REASON,
  PROBE_FRAME,
  canonicalRequestKey,
  clear,
  confirmAdapterRequestKey,
  reportNative,
  snapshot,
} from '../src/live-map.js';
import { bindPlanRuntimeRows } from '../src/bind-plan-rows.js';

let pass = 0;
function ok(name, condition, detail = '') {
  assert.ok(condition, `${name}${detail ? ` — ${detail}` : ''}`);
  pass += 1;
  console.log(`  ok   ${name}${detail ? ` — ${detail}` : ''}`);
}

const RK = '0x003006CC';
const CAN = Object.freeze({ tx: 0x0714, rx: 0x077e });
const evidence = (overrides = {}) => ({
  ownDesignEnabled: true,
  rowRequestKey: RK,
  planSource: 'truth',
  e0Coord: 'PORSCHE_SYS_DATA.BIN:0x0',
  addressingOk: true,
  probeObserved: true,
  probeFrame: PROBE_FRAME,
  planned: CAN,
  observed: { tx: CAN.tx, rx: CAN.rx, frameId: CAN.rx },
  ...overrides,
});

console.log('\n[1] adapter-request-key-roundtrip 正例');
{
  clear();
  const disabled = confirmAdapterRequestKey(RK, evidence({ ownDesignEnabled: false }));
  ok('自有证明默认关闭：未显式开启返回 OWN_DESIGN_DISABLED 且不绑定',
    disabled.ok === false && disabled.code === FAIL_CLOSED_REASON.OWN_DESIGN_DISABLED
      && disabled.design === 'OUR_DESIGN' && snapshot().size === 0);
  clear();
  const r = confirmAdapterRequestKey(RK, evidence());
  ok('行请求键 + ATSH/ATCRA + 221409 + 实际 frameId==rx 才成立',
    r.ok === true && r.state === 'bound' && r.bindingConfirmed === true
      && r.binding.source === BINDING_SOURCE_ADAPTER
      && r.binding.proof.design === 'OUR_DESIGN'
      && r.binding.proof.behaviorId === 'adapter-request-key-roundtrip'
      && r.binding.proof.ownDesignEnabled === true
      && r.binding.proof.frameId === CAN.rx
      && r.binding.proof.e0Coord === evidence().e0Coord,
  `state=${r.state} source=${r.binding?.source}`);
  ok('adapter proof 不写 native live-map', snapshot().size === 0);
  ok('native 与 adapter 两个来源常量分离',
    BINDING_SOURCE_NATIVE === 'native-0x100359'
      && BINDING_SOURCE_ADAPTER === 'adapter-request-key-roundtrip'
      && BINDING_SOURCE_NATIVE !== BINDING_SOURCE_ADAPTER);

  const lowKey = { kind: 'request-key', value: '0x0000054A' };
  const low = confirmAdapterRequestKey(lowKey, evidence({
    rowRequestKey: '0x0000054A',
  }));
  ok('显式声明的低 16 位补零请求键归一为 0x0030054A 并可绑定',
    canonicalRequestKey(lowKey) === '0x0030054A'
      && low.ok === true && low.requestKey === '0x0030054A'
      && canonicalRequestKey(0x54a) === null);
  ok('包内完整请求键空间 0x0030/0xFF60/0xFF00/0x0010 均可识别',
    canonicalRequestKey('0x003006CC') === '0x003006CC'
      && canonicalRequestKey('0xFF60026B') === '0xFF60026B'
      && canonicalRequestKey('0xFF000248') === '0xFF000248'
      && canonicalRequestKey('0x0010012F') === '0x0010012F');

  const native = reportNative({ requestKey: RK, can: CAN, frameId: CAN.rx, source: 'native' });
  ok('原生 0x100359 路径仍独立登记 source=native-0x100359',
    native.ok && native.binding.source === BINDING_SOURCE_NATIVE
      && native.binding.bindingConfirmed === true && snapshot().size === 1);
}

console.log('\n[2] 缺任一证据必须 fail-closed');
{
  const cases = [
    ['CAN 当请求键', 0x7e0, evidence(), FAIL_CLOSED_REASON.REQUEST_KEY_REQUIRED],
    ['请求键缺失', null, evidence(), FAIL_CLOSED_REASON.REQUEST_KEY_REQUIRED],
    ['行请求键不同', RK, evidence({ rowRequestKey: '0x003006CD' }), FAIL_CLOSED_REASON.REQUEST_KEY_REQUIRED],
    ['derived 计划来源', RK, evidence({ planSource: 'derived' }), FAIL_CLOSED_REASON.REQUEST_KEY_REQUIRED],
    ['缺原始坐标', RK, evidence({ e0Coord: '' }), FAIL_CLOSED_REASON.REQUEST_KEY_REQUIRED],
    ['寻址回执失败', RK, evidence({ addressingOk: false }), FAIL_CLOSED_REASON.BIND_CONFIRMATION_MISSING],
    ['探针未观测', RK, evidence({ probeObserved: false }), FAIL_CLOSED_REASON.BIND_CONFIRMATION_MISSING],
    ['不是 221409', RK, evidence({ probeFrame: '221101' }), FAIL_CLOSED_REASON.BIND_CONFIRMATION_MISSING],
    ['frameId != rx', RK, evidence({ observed: { tx: CAN.tx, rx: CAN.rx, frameId: CAN.rx + 1 } }), FAIL_CLOSED_REASON.ADAPTER_PROOF_INVALID],
    ['观测 CAN 改行', RK, evidence({ observed: { tx: CAN.tx + 1, rx: CAN.rx, frameId: CAN.rx } }), FAIL_CLOSED_REASON.ADAPTER_PROOF_INVALID],
  ];
  for (const [name, key, ev, code] of cases) {
    let r;
    try { r = confirmAdapterRequestKey(key, ev); } catch (e) { r = { ok: false, code: 'THREW', message: e.message }; }
    ok(`${name} → ${code}`, r.ok === false && r.code === code, `code=${r.code}`);
  }
}

console.log('\n[3] app 接线：n==0、多候选、发布闸与连接失效');
{
  const app = readFileSync(new URL('../src/app.js', import.meta.url), 'utf8');
  const plan = JSON.parse(readFileSync(new URL('../data/bind-plan.json', import.meta.url), 'utf8'));
  const runtimeRows = Object.values(plan.ecu || {}).flatMap((entry) => bindPlanRuntimeRows(entry));
  ok('全部 runtime bind-plan 行都带包内 e0Coord 与静态记录来源',
    runtimeRows.length > 0
      && runtimeRows.every((row) => String(row.e0Coord || '').trim().length > 0
        && ['truth', 'commCat10', 'commCat30-enterPair'].includes(row.source)),
    `rows=${runtimeRows.length}`);
  const declaredRows = runtimeRows.filter((row) => row.requestKey != null);
  const nullKeyRows = runtimeRows.length - declaredRows.length;
  const canonicalBad = declaredRows.filter((row) => !canonicalRequestKey({
    kind: 'request-key', value: row.requestKey,
  }));
  ok('全部已声明 runtime 请求键均可归一（含 0x0000054A 补零形态；空键保持显式 fail-closed）',
    declaredRows.length > 0 && canonicalBad.length === 0,
    `declared=${declaredRows.length} null=${nullKeyRows} bad=${canonicalBad.length}`);
  const probeAt = app.indexOf('async function probeAddressFor(');
  const probeEnd = app.indexOf('\n}\n\n/**', probeAt);
  const probeBody = probeAt >= 0 && probeEnd > probeAt ? app.slice(probeAt, probeEnd) : '';
  ok('候选请求键在 bindDirect/n==0 分支前强制检查',
    probeBody.indexOf('const rk = p.requestKey || null') >= 0
      && probeBody.indexOf('if (!rk)') > probeBody.indexOf('const rk = p.requestKey || null')
      && !/if \(bindDirect\)[\s\S]{0,400}return await finish/.test(probeBody));
  ok('n==0 仍做只读 221409 roundtrip，不再 observed-static 提前返回',
    /if \(bindDirect\)[\s\S]{0,300}roundtrip/.test(probeBody)
      && !/observed-static/.test(probeBody));
  ok('probeAddressFor 在 observeProbeCandidate 后调用 confirmAdapterRequestKey',
    probeBody.indexOf('observeProbeCandidate(rkInput(rk)') >= 0
      && probeBody.indexOf('const confirmed = confirmAdapterRequestKey(')
        > probeBody.indexOf('observeProbeCandidate(rkInput(rk)')
      && /confidence: 'adapter-bound', bindingConfirmed: true/.test(probeBody));
  ok('ELM 路径只在调用点显式开启自有证明，且不把它写成 native',
    (app.match(/ownDesignEnabled: true/g) || []).length === 2
      && /ownDesignEnabled: true,[\s\S]{0,220}planSource: row\.source/.test(app)
      && /ownDesignEnabled: true,[\s\S]{0,260}planSource: p\.source/.test(app)
      && !/proof\.design\s*=\s*['"]native/.test(app));
  ok('sweepAndMap 只把确认后的行写入 bound',
    /sweepAndMap[\s\S]{0,5000}confirmAdapterRequestKey\(/.test(app)
      && /state: 'bound', ok: true, bindingConfirmed: true/.test(app)
      && /bindingSource: BINDING_SOURCE_ADAPTER/.test(app));
  ok('真车进入模块无法用 table/measured 绕开绑定确认',
    /const needProbe = !simActive && addr\?\.bindingConfirmed !== true/.test(app));
  ok('writeDeniedReason 只接受 native 或 adapter 两种明确来源',
    /source === BINDING_SOURCE_NATIVE \|\| source === BINDING_SOURCE_ADAPTER/.test(app)
      && /bindingConfirmed !== true \|\| !provenSource/.test(app));
  ok('连接失效/模块重置清空 currentAddr 绑定上下文',
    /function resetModuleReadSessionState[\s\S]{0,1200}state\.currentAddr = null/.test(app)
      && /function invalidateConnectionReadSession[\s\S]{0,400}resetModuleReadSessionState/.test(app));
}

console.log(`\n===== 请求键绑定资格门禁：${pass} 通过 / 0 失败 =====`);
