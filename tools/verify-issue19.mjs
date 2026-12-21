#!/usr/bin/env node
/** Issue #19：DME 身份日志一致；KWP 自动搜索不再发送 22 服务回落请求。 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Coder } from '../src/coder.js';
import { evaluateIdentityRules } from '../src/identity-rules.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const readText = (rel) => readFileSync(join(ROOT, rel), 'utf8');
const readJson = (rel) => JSON.parse(readText(rel));
const app = readText('src/app.js');
const coderSrc = readText('src/coder.js');
const rules = readJson('data/ident-rules.json');

let passed = 0;
function ok(name, condition, detail = '') {
  assert.ok(condition, `${name}${detail ? ` — ${detail}` : ''}`);
  passed += 1;
  console.log(`  ok   ${name}${detail ? ` — ${detail}` : ''}`);
}

const vin = 'WP0AB2983EK190083';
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
const makeCoder = (responses = {}) => new Coder(fakeElm(responses), {
  tx: 0x7e0, rx: 0x7e8, ecuName: 'DME', verbose: false,
});

{
  const c = makeCoder({
    '1089': frame('7E8', [0x50, 0x89]),
    '1A9F': frame('7E8', [0x5A, 0x9F, ...ascii('P200')]),
    '1A90': frame('7E8', [0x5A, 0x90, ...ascii(vin)]),
    '2151': frame('7E8', [0x61, 0x51, ...ascii('Cayman')]),
    '221102': frame('7E8', [0x7F, 0x22, 0x12]),
    '221101': frame('7E8', [0x7F, 0x22, 0x12]),
  });
  c.setOemContext('0x0e01', 0x7e0);
  await c.enterSession(undefined, { family: null, oemSequence: true });
  const family = c.familyFromOemEvidence();
  ok('原厂 981 DME 进入序列得到的在线证据为 KWP',
    family === 'kwp' && c.identByCmd?.['1A9F'] === 'P200',
    JSON.stringify({ family, ident: c.identByCmd }));

  const start = c.elm.calls.length;
  const idn = await c.readVehicleIdentity(family);
  const sent = c.elm.calls.slice(start);
  ok('KWP DME 自动搜索不发送 221102/221101',
    !sent.includes('221102') && !sent.includes('221101'),
    JSON.stringify(sent));
  ok('KWP DME 自动搜索仍通过 1A90/2151 读 VIN 与车名',
    idn.vin === vin && idn.name === 'Cayman'
      && sent.includes('1A90') && sent.includes('2151'),
    JSON.stringify({ vin: idn.vin, name: idn.name, sent }));
}

{
  const c = makeCoder({
    '221102': frame('7E8', [0x62, 0x11, 0x02, ...ascii('SDI9')]),
    '1003': frame('7E8', [0x50, 0x03]),
    '22F190': frame('7E8', [0x62, 0xF1, 0x90, ...ascii(vin)]),
  });
  const idn = await c.readVehicleIdentity('uds');
  const sent = c.elm.calls.join(' ');
  ok('UDS 路径仍保留 221102 与 UDS 22F190 读取',
    sent.includes('221102') && sent.includes('22F190') && idn.name === 'SDI9' && idn.vin === vin,
    JSON.stringify({ sent: c.elm.calls, name: idn.name, vin: idn.vin }));
}

{
  const c = makeCoder({});
  c.identByCmd = { '1A9F': 'P200', '22F1A2': 'UDS' };
  ok('同一序列同时出现 KWP/UDS 正响应证据时保持未定，不猜协议族',
    c.familyFromOemEvidence() === null, String(c.familyFromOemEvidence()));
}

{
  const outcome = evaluateIdentityRules({
    rules,
    platform: '9X1',
    modules: ['BV_ECM_UDS', 'BV_EnginContrModul1UDS', 'DME_BDE_Continental', 'MED17_1_11'],
    responses: { '1A9F': [0x5A, 0x9F, ...ascii('P200')] },
  });
  ok('981 DME 身份由 DSN 规则首命中，不进入旧 mismatch 裁决文案',
    outcome.status === 'matched'
      && outcome.module === 'DME_BDE_Continental'
      && outcome.variant === 'SDI9_1_981_3_4L_EU5'
      && outcome.rule === 'P200'
      && outcome.recordRef === '0x1D77E',
    JSON.stringify({ status: outcome.status, module: outcome.module,
      variant: outcome.variant, rule: outcome.rule, recordRef: outcome.recordRef }));

  const enterAt = app.indexOf('async function enterSystem');
  const enterEnd = app.indexOf('\n}\n', enterAt);
  const enterBody = enterAt >= 0 ? app.slice(enterAt, enterEnd) : '';
  const rulesAt = enterBody.indexOf('evaluateIdentityRules');
  const legacyAt = enterBody.indexOf('identityAdjudicate');
  ok('enterSystem 以 DSN 规则为主判，旧 identityAdjudicate 仅作无规则兼容路径',
    rulesAt >= 0 && (legacyAt < 0 || rulesAt < legacyAt)
      && /模块身份规则首命中/.test(enterBody));
}

{
  const autoAt = app.indexOf('async function autoSearch');
  const autoEnd = app.indexOf('\n}\n', autoAt);
  const autoBody = autoAt >= 0 ? app.slice(autoAt, autoEnd) : '';
  ok('autoSearch 使用本次原厂序列证据判定协议族并传入身份读取',
    /const vehicleFamily = coder\.familyFromOemEvidence\(\)/.test(autoBody)
      && /readVehicleIdentity\(vehicleFamily\)/.test(autoBody));
  ok('readVehicleIdentity 在 KWP 已知时跳过 22 服务回落请求',
    /if \(identityFamily !== 'kwp'\)/.test(coderSrc)
      && /221102\/221101 保留为探测回落/.test(coderSrc));
}

console.log(`\n===== Issue #19 DME auto-search: ${passed} passed / 0 failed =====`);
console.log('ISSUE19_DME_AUTOSEARCH_PASS');
