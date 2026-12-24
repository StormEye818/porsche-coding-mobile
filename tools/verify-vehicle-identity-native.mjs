#!/usr/bin/env node
/** F-01 offline state-machine and native-vector contract gate. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  classifyNativeIdentityResponse, identityTransition, nativeRequestMap, runIdentityNative,
} from '../src/vehicle-identity-native.js';
import { runVehicleVinPolicy } from '../src/vehicle-identity-policy.js';

const read = (name) => JSON.parse(readFileSync(new URL(`./${name}`, import.meta.url), 'utf8'));
const native = read('vehicle-identity-native-vectors.json');
const wire = read('vehicle-identity-wire-vectors.json');
const callers = read('vehicle-identity-caller-profiles.json');
let pass = 0;
const ok = (name, condition, detail = '') => {
  assert.ok(condition, `${name}${detail ? ` — ${detail}` : ''}`);
  pass += 1;
  console.log(`  ok   ${name}${detail ? ` — ${detail}` : ''}`);
};

ok('原生向量39条且均未虚报 wireComplete',
  native.vectors.length === 39 && native.vectors.every((v) => v.wireComplete === false)
    && native.summary.directCallSitesCovered === 12);
const requests = nativeRequestMap(wire);
ok('原厂 GAG 命令 ID 映射到线上请求载荷',
  requests.get('0x0030008e') === '221102'
    && requests.get('0x00100113') === '221101'
    && requests.get('0x00001827') === '22F190'
    && requests.get('0x0010001d') === '22F190'
    && requests.get('0x00000303') === '2151'
    && wire.vectors.every((v) => v.wireComplete === true
      && v.commandBufferHex === `${v.flag.toString(16).padStart(2, '0')}${v.length.toString(16).padStart(2, '0')}${v.payloadHex.toLowerCase()}`),
  `mapped=${requests.size}`);
ok('原厂缺项 22140A 不被补造',
  wire.missingTargets.includes('22140A') && ![...requests.values()].includes('22140A'));
const callerSequences = Object.fromEntries(callers.profiles.map((p) => [p.id, p.requests.map((r) => r.payloadHex).join(',')]));
ok('PorscheReadVehicleVin 六条原厂选择分支实跑请求序',
  callers.staticEvidence.evidenceId === 'ev_360860ac43251af4633b3c53a32d48bb4c2965204dbf2bb1dc48c08e09490344'
    && callerSequences['can-obd-vin'] === '0900,0902'
    && callerSequences['can-service22-vin'] === '1003,22F190'
    && callerSequences['dispatcher-55-kwp-name-vin'] === '1A9B,2150,2151'
    && callerSequences['dispatcher-aa-1a90'] === '1A90'
    && callerSequences['dispatcher-other-system608-1a90'] === '1A90'
    && callerSequences['dispatcher-101-1a9a-then-1a90'] === '1A9A,1A90',
  JSON.stringify(callerSequences));
for (const nativeProfile of callers.profiles) {
  const can = [...nativeProfile.inputs.canInitialize];
  const sent = [...nativeProfile.inputs.sendReturns];
  const dispatched = [...nativeProfile.inputs.dispatchReturns];
  const runtime = {
    async connectorIdentify() { return nativeProfile.inputs.connectorIdentify; },
    async canInitialize() { return can.shift() ?? 0; },
    async sendCommand() { return sent.shift() ?? 0; },
    async dispatch() { return dispatched.shift() ?? -1; },
  };
  const actual = await runVehicleVinPolicy(runtime);
  const expected = nativeProfile.requests.map((r) => r.payloadHex).join(',');
  ok(`原厂选择树JS不变量 ${nativeProfile.id}`,
    actual.source === nativeProfile.id && actual.requests.join(',') === expected
      && (actual.result === 0) === (nativeProfile.return === 0),
    `${actual.source}: ${actual.requests.join('→')}`);
}

const key = (state, kind, value) => `${state}\u0000${kind}\u0000${value}`;
const profile = {
  initialState: 'start', traceLength: 3, timeoutMs: 1,
  transitions: {
    [key('start', 'start', 'start')]: { kind: 'request', request: requests.get('0x00001827'), retain: true, nextState: 'await-vin' },
    [key('await-vin', 'response', 'positive')]: { kind: 'request', request: requests.get('0x00000303'), retain: true, nextState: 'await-name' },
    [key('await-name', 'response', 'positive')]: { kind: 'stop', ok: true, result: { complete: true } },
  },
};
ok('转换器只按显式表和线上帧请求',
  identityTransition(profile, { state: 'start', kind: 'start', value: 'start' }).request === '22F190'
    && identityTransition(profile, { state: 'start', kind: 'response', value: 'positive' }).reason === 'NATIVE_IDENTITY_UNPROVEN');

const calls = [];
const adapter = { async uds(request) {
  calls.push(request);
  return { body: request === '22F190' ? [0x62, 0xf1, 0x90] : [0x61, 0x51] };
} };
const success = await runIdentityNative(adapter, profile);
ok('两请求自然路径逐帧差分通过',
  success.ok === true && success.result.complete === true
    && calls.join(',') === '22F190,2151' && success.steps.map((s) => s.responseKind).join(',') === 'positive,positive');

const negativeAdapter = { async uds(request) {
  calls.push(request);
  return request === '22F190' ? { body: [0x7f, 0x22, 0x12] } : { body: [0x61, 0x51] };
} };
calls.length = 0;
const negative = await runIdentityNative(negativeAdapter, profile);
ok('负响应无转换时立即停止且不发猜测帧',
  negative.ok === false && negative.reason === 'NATIVE_IDENTITY_UNPROVEN'
    && calls.length === 1 && calls[0] === '22F190');

const timeout = await runIdentityNative({ async uds() { return null; } }, profile);
ok('空响应映射为empty并停止', timeout.steps[0].responseKind === 'empty' && timeout.ok === false);
ok('错误分类区分超时、负响应、传输错误',
  classifyNativeIdentityResponse(null, { code: 'TIMEOUT' }) === 'timeout'
    && classifyNativeIdentityResponse({ body: [0x7f, 0x22, 0x12] }) === 'negative'
    && classifyNativeIdentityResponse(null, new Error('socket closed')) === 'transport-error');

const loopProfile = { initialState: 'loop', traceLength: 1, transitions: {
  [key('loop', 'start', 'start')]: { kind: 'request', request: '22F190', nextState: 'again' },
} };
calls.length = 0;
const overflow = await runIdentityNative(adapter, loopProfile);
ok('超过profile轨迹长度仍fail-closed', overflow.reason === 'NATIVE_IDENTITY_TRACE_OVERFLOW' && calls.length === 1);
ok('非法请求字节与缺adapter不发帧',
  identityTransition({ transitions: { [key('s', 'start', 'x')]: { kind: 'request', request: '2G', nextState: 'n' } } }, { state: 's', kind: 'start', value: 'x' }).reason === 'NATIVE_IDENTITY_UNPROVEN'
    && (await runIdentityNative(null, profile)).reason === 'NATIVE_IDENTITY_ADAPTER_MISSING');

console.log(`\nVEHICLE_IDENTITY_NATIVE_PASS count=${pass}`);
