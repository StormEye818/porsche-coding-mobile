#!/usr/bin/env node
/** Component integration for Coder.readVehicleVinByElmPolicy(). */
import assert from 'node:assert/strict';
import { MockAdapter } from '../src/mock-adapter.js';
import { Elm327 } from '../src/elm327.js';
import { Coder } from '../src/coder.js';

const VIN = 'TESTONLY000000001'; // synthetic fixture: no relation to a real vehicle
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
const make = async (replay, coderOpts = {}) => {
  const adapter = new MockAdapter({ latencyMs: 0, replay });
  const elm = new Elm327(adapter, { timeoutMs: 1000 });
  await elm.init({ protocol: 6 });
  const coder = new Coder(elm, { tx: 0x7e0, rx: 0x7e8, ecuName: 'DME', verbose: false, ...coderOpts });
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
  const obd = [0x49, 0x02, 0x01, ...ascii];
  const { adapter, coder } = await make([
    { req: '0900', resp: '7E8 03 49 00 01' },
    { req: '0902', resp: isoResponse('7E8', obd) },
    { req: '221102', resp: '7E8 07 62 11 02 53 44 49 39' },
  ], { vehicleVinPolicy: 'elm-first' });
  const result = await coder.readVehicleIdentity('uds');
  ok('elm-first mode feeds policy VIN into existing identity result with provenance',
    result.vin === VIN && result.vinSrc === 'elm-policy:can-obd-vin'
      && coder._lastVehicleVinPolicy?.used === true
      && result.name === 'SDI9' && result.nameSrc === '221102', `${result.vinSrc}/${result.nameSrc}`);
  ok('elm-first mode still restores ECU address before name lookup',
    coder.tx === 0x7e0 && coder.rx === 0x7e8
      && adapter.txLog.map(norm).includes('ATSH7E0') && adapter.txLog.map(norm).includes('221102'));
}

{
  const uds = [0x62, 0xf1, 0x90, ...ascii];
  const { coder } = await make([
    { req: '0900', resp: 'NO DATA' },
    { req: '0902', resp: 'NO DATA' },
    { req: '1003', resp: 'NO DATA' },
    { req: '221102', resp: '7E8 07 62 11 02 53 44 49 39' },
    { req: '1003', resp: '7E8 02 50 03' },
    { req: '22F190', resp: isoResponse('7E8', uds) },
  ], { vehicleVinPolicy: 'elm-first' });
  const result = await coder.readVehicleIdentity('uds', {
    family: 'uds', vin: '', vinSrc: '', steps: [],
  });
  ok('unproven policy falls back to existing chain and records why',
    coder._lastVehicleVinPolicy?.fallback === true
      && coder._lastVehicleVinPolicy?.used === false
      && /UNPROVEN/.test(coder._lastVehicleVinPolicy?.reason || '')
      && result.vin === VIN && result.vinSrc === '22F190'
      && result.name === 'SDI9', coder._lastVehicleVinPolicy?.reason);
}

console.log(`\nELM_VEHICLE_VIN_INTEGRATION_PASS count=${pass}`);
