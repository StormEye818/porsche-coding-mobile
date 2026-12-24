#!/usr/bin/env node
/** Component integration for Coder.readVehicleVinByElmPolicy(). */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { MockAdapter } from '../src/mock-adapter.js';
import { Elm327 } from '../src/elm327.js';
import { Coder } from '../src/coder.js';

const VIN = 'WP0ZZZ991GS123456';
const ascii = [...VIN].map((c) => c.charCodeAt(0));
const hex = (bytes) => bytes.map((b) => b.toString(16).toUpperCase().padStart(2, '0')).join(' ');
const isoResponse = (can, bytes) => {
  const n = bytes.length;
  const first = bytes.slice(0, 4);
  const rows = [`${can} 10 ${n.toString(16).toUpperCase().padStart(2, '0')} ${hex(first)}`];
  let seq = 1;
  for (let i = 4; i < bytes.length; i += 6, seq += 1) {
    const chunk = bytes.slice(i, i + 6);
    rows.push(`${can} ${(0x20 | seq).toString(16).toUpperCase()} ${hex(chunk)}`);
  }
  return rows.join('\r');
};
let pass = 0;
const ok = (name, condition, detail = '') => {
  assert.ok(condition, name + (detail ? ' — ' + detail : ''));
  pass += 1;
  console.log('  ok   ' + name + (detail ? ' — ' + detail : ''));
};
const make = async (replay) => {
  const adapter = new MockAdapter({ latencyMs: 0, replay });
  const elm = new Elm327(adapter, { timeoutMs: 1000 });
  await elm.init({ protocol: 6 });
  const coder = new Coder(elm, { tx: 0x7e0, rx: 0x7e8, ecuName: 'DME', verbose: false });
  return { adapter, coder };
};
const norm = (s) => String(s).replace(/\s+/g, '').toUpperCase();

{
  const obd = [0x49, 0x02, 0x01, ...ascii];
  const { adapter, coder } = await make([
    { req: '0900', resp: '7E8 03 49 00 01' },
    { req: '0902', resp: isoResponse('7E8', obd) },
  ]);
  const result = await coder.readVehicleVinByElmPolicy({ timeoutMs: 200 });
  const sent = adapter.txLog.map(norm);
  ok('OBD branch uses ELM327 address setup and emits 0900→0902',
    result.source === 'can-obd-vin' && result.requests.join(',') === '0900,0902'
      && sent.includes('ATSH7DF') && sent.includes('ATCRA7E8'), result.requests.join('→'));
  ok('OBD multipart reply yields exact 17-byte VIN and restores physical address',
    result.vin === VIN && result.vinSrc === 'can-obd-vin'
      && coder.tx === 0x7e0 && coder.rx === 0x7e8 && sent.includes('ATSH7E0') && sent.includes('ATCRA7E8'), result.vin);
}

{
  const uds = [0x62, 0xf1, 0x90, ...ascii];
  const { adapter, coder } = await make([
    { req: '0900', resp: 'NO DATA' },
    { req: '0902', resp: 'NO DATA' },
    { req: '1003', resp: '7E8 02 50 03' },
    { req: '22F190', resp: isoResponse('7E8', uds) },
  ]);
  const result = await coder.readVehicleVinByElmPolicy({ timeoutMs: 200 });
  const sent = adapter.txLog.map(norm);
  ok('failed broadcast branch switches to real gateway addressing',
    result.source === 'can-service22-vin' && result.requests.join(',') === '0900,0902,1003,22F190'
      && sent.includes('ATSH710') && sent.includes('ATCRA77A'), result.requests.join('→'));
  ok('service-22 branch extracts VIN and restores original ECU context',
    result.vin === VIN && result.vinSrc === 'can-service22-vin'
      && coder.tx === 0x7e0 && coder.rx === 0x7e8 && coder.protocol === 6);
}

{
  const vector = JSON.parse(readFileSync(new URL('./vectors/realcar-981-bcm-20261120.json', import.meta.url), 'utf8'));
  const captured = vector.observedFrames.find((f) => f.request === '0902' && f.verdict === 'ok');
  assert.ok(captured);
  const { adapter, coder } = await make([
    { req: '0900', resp: 'NO DATA' },
    { req: '0902', resp: captured.response.join('\r') },
  ]);
  const result = await coder.readVehicleVinByElmPolicy({ timeoutMs: 200 });
  ok('captured 981 Cayman 0902 multipart response yields exact 17-byte redacted VIN',
    result.source === 'can-obd-vin' && result.vin === captured.parsedVin && result.vin.length === 17,
    result.vin);
  ok('captured-response policy run leaves ECU at original physical address',
    coder.tx === 0x7e0 && coder.rx === 0x7e8
      && adapter.txLog.map(norm).includes('ATSH7E0') && adapter.txLog.map(norm).includes('ATCRA7E8'));
}

console.log(`\nELM_VEHICLE_VIN_INTEGRATION_PASS count=${pass}`);
