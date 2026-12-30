#!/usr/bin/env node
/**
 * Issue #34: keep protocol-family evidence from the current ECU when a later
 * OEM sequence uses the shared 0x22 service.
 *
 * The 981 frames below are offline replay inputs from the read-only sessions
 * recorded in issue #34. They prove this implementation's request selection
 * and response parsing only; they are not a new real-car observation.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Coder } from '../src/coder.js';
import { decodeDtcResponse } from '../src/dtc.js';
import {
  resolveDtcFamily,
  selectDtcReadRequest,
} from '../src/dtc-request.js';
import { referenceFile } from './reference-paths.mjs';

const ascii = (s) => [...String(s)].map((ch) => ch.charCodeAt(0) & 0xff);
const hex = (bytes) => bytes.map((b) => b.toString(16).toUpperCase().padStart(2, '0')).join(' ');
const isoTp = (can, payload) => {
  const b = Array.from(payload);
  if (b.length <= 7) return `${can} ${b.length.toString(16).toUpperCase().padStart(2, '0')} ${hex(b)}`;
  const out = [`${can} 10 ${b.length.toString(16).toUpperCase().padStart(2, '0')} ${hex(b.slice(0, 4))}`];
  for (let i = 4, seq = 1; i < b.length; i += 7, seq += 1) {
    out.push(`${can} ${(0x20 | seq).toString(16).toUpperCase().padStart(2, '0')} ${hex(b.slice(i, i + 7))}`);
  }
  return out.join('\r');
};
const frame = (can, ...body) => isoTp(can, body.flat());
const fakeElm = (responses) => {
  const calls = [];
  return {
    mock: true,
    calls,
    async cmd(req) {
      calls.push(req);
      if (responses[req] !== undefined) return responses[req];
      return /^AT/i.test(req) ? 'OK' : 'NO DATA';
    },
  };
};
const makeCoder = (tx, rx, responses) => new Coder(fakeElm(responses), {
  tx, rx, ecuName: '回放 ECU', verbose: false,
});
const descriptors = JSON.parse(readFileSync(new URL('../data/dtc-descriptors.json', import.meta.url), 'utf8'));
const dmeDescriptor = descriptors.bySysId['0x0e01'].byVariant.SDI9_1_981_3_4L_EU5;

let passed = 0;
function ok(name, condition, detail = '') {
  assert.ok(condition, `${name}${detail ? ` — ${detail}` : ''}`);
  passed += 1;
  console.log(`  ok   ${name}${detail ? ` — ${detail}` : ''}`);
}

const dmeNative = readFileSync(referenceFile('porche-v24.58', 'V24.58', 'libPORSCHE_SPEC_DME.so'));
ok('DME 专用库证据字节绑定到固定原件',
  createHash('sha256').update(dmeNative).digest('hex')
    === 'ea8df9c2e661ad2443b9e197d43d473752d2bb18e998345408455bec35475d8e'
    && dmeNative.subarray(0x6d7ac, 0x6d7b8).toString('hex') === '05041800ff0000040314ff00'
    && dmeNative.subarray(0x6d7b3, 0x6d7b8).toString('hex') === '040314ff00'
    && dmeNative.subarray(0x1a8d2, 0x1a8ea).toString('hex')
      === '4846ff21f9f74ceb1c980368dff8400406214a4678449847',
  '0x1a8d2 发送缓冲清理/绑定指令，0x6d7ac 为 KWP 读全码、0x6d7b3 为清码模板');

// Priority and fail-closed rules at the pure request-selection seam.
ok('KWP 专有正响应优先于后来收到的共享 22 正响应',
  resolveDtcFamily({ observedPositiveSids: [0x1a, 0x22], lastReadSid: 0x22 }) === 'kwp');
ok('21 正响应同样形成 KWP 专有证据',
  resolveDtcFamily({ observedPositiveSids: [0x21, 0x22] }) === 'kwp');
ok('只有共享 22 正响应时仍回落 UDS，保留 EPS 路径',
  resolveDtcFamily({ observedPositiveSids: [0x22], lastReadSid: 0x22 }) === 'uds');
ok('实际成功的 KWP 读码正响应形成直接证据',
  resolveDtcFamily({ observedPositiveSids: [0x18, 0x22] }) === 'kwp');
ok('实际成功的 UDS 读码正响应形成直接证据',
  resolveDtcFamily({ observedPositiveSids: [0x19, 0x1a] }) === 'uds');
ok('显式协议族仍由调用方决定',
  resolveDtcFamily({ family: 'uds', observedPositiveSids: [0x1a] }) === 'uds');
ok('没有正响应证据时不猜测协议族',
  resolveDtcFamily({ observedPositiveSids: [] }) === null);
ok('非正响应不会进入证据集合',
  resolveDtcFamily({ observedPositiveSids: [0x7f, -1, 0x10, 'not-a-sid'] }) === null);
ok('读码选择器消费累计正响应证据',
  selectDtcReadRequest({ sysId: '0x0e01', lastReadSid: 0x22, observedPositiveSids: [0x1a, 0x22] }).hex
    === '1800FF00');

// 981 DME replay: coding sequence proves 1A, then the ident sequence answers
// 22. The later shared service must not overwrite the KWP-only evidence.
{
  const c = makeCoder(0x7e0, 0x7e8, {
    '1089': frame('7E8', [0x50, 0x89]),
    '1A9F': frame('7E8', [0x5A, 0x9F, ...ascii('P200')]),
    '3E00': 'NO DATA',
    '22F19E': frame('7E8', [0x62, 0xF1, 0x9E, ...ascii('BDE_SVDO')]),
    '22F1A2': frame('7E8', [0x7F, 0x22, 0x12]),
    '1003': frame('7E8', [0x7F, 0x10, 0x12]),
    '1800FF00': frame('7E8', [0x58, 0x00]),
  });
  c.setOemContext('0x0e01', 0x7e0);
  await c.enterSession(undefined, { family: null, oemSequence: true });
  await c.enterSessionFor('ident');
  ok('DME 跨原厂序列保留 1A 正响应，同时记录后来成功的 22',
    c.observedPositiveSids.includes(0x1a) && c.observedPositiveSids.includes(0x22)
      && c.lastReadSid === 0x22,
    JSON.stringify({ evidence: c.observedPositiveSids, lastReadSid: c.lastReadSid }));

  const start = c.elm.calls.length;
  const r = await c.readDtc(0x02, 0x89);
  const sent = c.elm.calls.slice(start).filter((x) => !String(x).startsWith('AT'));
  ok('981 DME 回放不再发送被拒的 190289',
    !sent.includes('190289') && sent.includes('1800FF00'), JSON.stringify(sent));
  ok('981 DME 回放选择 KWP 证据请求并返回来源',
    r.dtcProtocol === 'kwp' && r.dtcRequest.hex === '1800FF00'
      && r.dtcRequest.source === 'gag-command-family-default',
    JSON.stringify(r.dtcRequest));
  const zero = decodeDtcResponse(r.body, dmeDescriptor, r.dtcProtocol);
  ok('DME 明确 KWP 58 00 正响应解析为零故障码',
    Array.from(r.body).map((x) => x.toString(16).padStart(2, '0')).join(' ') === '58 00'
      && zero.decoded && zero.responseValid
      && zero.protocol === 'kwp' && zero.declaredCount === 0 && zero.dtcs.length === 0,
    JSON.stringify(zero));
}

// A protocol-choice repair must not turn transport failure or an NRC into a
// zero-fault result or silently retry the other protocol's request.
for (const [name, response] of [
  ['NO DATA', 'NO DATA'],
  ['KWP NRC', frame('7E8', [0x7F, 0x18, 0x11])],
  ['KWP NRC 0x12', frame('7E8', [0x7F, 0x18, 0x12])],
]) {
  const c = makeCoder(0x7e0, 0x7e8, { '1A9F': frame('7E8', [0x5A, 0x9F, ...ascii('P200')]),
    '1800FF00': response });
  c._recordPositiveService('1A9F', [0x5A, 0x9F]);
  const start = c.elm.calls.length;
  let error = null;
  try { await c.readDtc(0x02, 0x89); } catch (e) { error = e; }
  const sent = c.elm.calls.slice(start).filter((x) => !String(x).startsWith('AT'));
  ok(`${name} 保持读码失败且不自动改发 190289`,
    Boolean(error) && sent.length === 1 && sent[0] === '1800FF00'
      && !sent.includes('190289'), error?.message || JSON.stringify(sent));
}

ok('KWP 声明数量与记录长度一致时按 descriptor 解码',
  (() => {
    const d = decodeDtcResponse([0x58, 0x01, 0x01, 0x23, 0x08], dmeDescriptor, 'kwp');
    return d.decoded && d.responseValid && d.declaredCount === 1 && d.dtcs.length === 1
      && d.dtcs[0].rawCodeHex === '0123' && d.dtcs[0].status === 0x08;
  })());
ok('KWP 58 00 后携带记录时不冒充零故障码',
  (() => {
    const d = decodeDtcResponse([0x58, 0x00, 0x01, 0x23, 0x08], dmeDescriptor, 'kwp');
    return !d.decoded && !d.responseValid && d.reason === 'kwp-zero-count-with-records';
  })());
ok('KWP 声明两条但只收到一条时拒绝半包',
  (() => {
    const d = decodeDtcResponse([0x58, 0x02, 0x01, 0x23, 0x08], dmeDescriptor, 'kwp');
    return !d.decoded && !d.responseValid && d.reason === 'kwp-count-length-mismatch'
      && d.dtcs.length === 0;
  })());
ok('空响应与 NRC 均不能解码为零故障码',
  !decodeDtcResponse([], dmeDescriptor, 'kwp').decoded
    && !decodeDtcResponse([0x7F, 0x18, 0x11], dmeDescriptor, 'kwp').decoded);
{
  const app = readFileSync(new URL('../src/app.js', import.meta.url), 'utf8');
  ok('界面先校验完整 DTC 响应，再决定是否显示无故障码',
    app.includes('decodeDtcResponse(wireBody, descriptor, dtcProtocol)')
      && app.includes("parsed.responseValid === false")
      && app.includes('不显示无故障码'));
}

// 981 EPS replay: only 22 answers positively, then its real 190289 response is
// a positive UDS payload. This keeps the already-working UDS path intact.
{
  const epsBody = [0x59, 0x02, 0xff, 0xc1, 0x20, 0x02, 0x28, 0xc1, 0x20, 0x85, 0x28];
  const c = makeCoder(0x712, 0x77c, {
    '3E00': 'NO DATA',
    '22F1A2': frame('77C', [0x62, 0xF1, 0xA2, ...ascii('EPS_A2_3')]),
    '22F19E': frame('77C', [0x62, 0xF1, 0x9E, ...ascii('EPS')]),
    '22F1DF': frame('77C', [0x62, 0xF1, 0xDF, ...ascii('EPS')]),
    '1003': frame('77C', [0x50, 0x03]),
    '190289': frame('77C', epsBody),
  });
  c.setOemContext('0x0e45', 0x712);
  await c.enterSession(undefined, { family: null, oemSequence: true });
  const before = c.elm.calls.length;
  const r = await c.readDtc(0x02, 0x89);
  const sent = c.elm.calls.slice(before).filter((x) => !String(x).startsWith('AT'));
  ok('EPS 回放只凭 22 正响应进入 UDS 分支',
    c.lastReadSid === 0x22 && !c.observedPositiveSids.includes(0x1a));
  ok('EPS 回放继续发送 190289 并解析回传载荷',
    sent.includes('190289') && !sent.includes('1800FF00')
      && r.dtcProtocol === 'uds' && r.dtcRequest.hex === '190289'
      && JSON.stringify(Array.from(r.body)) === JSON.stringify(epsBody),
    JSON.stringify({ sent, request: r.dtcRequest }));
  ok('EPS 成功的 19 正响应被记为直接协议证据',
    c.observedPositiveSids.includes(0x19), JSON.stringify(c.observedPositiveSids));
}

// The recorder requires the response SID to match request SID + 0x40.
{
  const c = makeCoder(0x7e0, 0x7e8, {});
  c._recordPositiveService('1A9F', [0x7f, 0x1a, 0x11]);
  c._recordPositiveService('22F19E', [0x5a, 0x9e, 0x00]);
  c._recordPositiveService('22F19E', []);
  ok('负响应、错配正响应与空响应均不污染协议证据',
    c.observedPositiveSids.length === 0, JSON.stringify(c.observedPositiveSids));
  c._recordPositiveService('1A9F', [0x5a, 0x9f, 0x00]);
  c.setOemContext('0x0e01', 0x7e0);
  c.setOemContext('0x0e45', 0x712);
  ok('切换到另一 sysId 会清空上一 ECU 的协议证据',
    c.observedPositiveSids.length === 0, JSON.stringify(c.observedPositiveSids));
}

console.log(`\n===== Issue #34 DTC protocol family: ${passed} passed / 0 failed =====`);
console.log('ISSUE34_DTC_PROTOCOL_FAMILY_PASS');
