#!/usr/bin/env node
/** ELM327 runtime adapter contract for recovered vehicle-VIN policy. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  ELM_VIN_ROUTES, ElmVehicleVinRuntime, VehicleVinRuntimeUnproven, createElmSystemDispatcher,
  extractElmPolicyVin,
} from '../src/elm-vehicle-vin-runtime.js';
import { runVehicleVinPolicy } from '../src/vehicle-identity-policy.js';

const closed = () => Object.assign(new Error('transport closed'), { code: 'TRANSPORT_CLOSED' });
class FakeCoder {
  constructor({ failRoutes = new Set(), replies = true } = {}) {
    this._addressReady = false;
    this.tx = null;
    this.rx = null;
    this.protocol = 6;
    this.failRoutes = failRoutes;
    this.replies = replies;
    this.addresses = [];
    this.sent = [];
    this.allowEmpty = [];
  }
  async address() {
    this.addresses.push([this.tx, this.rx, this.ecuName]);
    if (this.failRoutes.has(this.tx)) throw new Error('AT_NOT_OK');
    this._addressReady = true;
  }
  async uds(payload, _timeout, opts) {
    this.sent.push(payload);
    this.allowEmpty.push(opts.allowEmpty);
    if (!this.replies) return { body: [] };
    return { body: [payload.startsWith('09') ? 0x49 : (parseInt(payload.slice(0, 2), 16) + 0x40), 1, 2] };
  }
}
let pass = 0;
const ok = (name, condition, detail = '') => {
  assert.ok(condition, name + (detail ? ' — ' + detail : ''));
  pass += 1;
  console.log('  ok   ' + name + (detail ? ' — ' + detail : ''));
};

ok('CAN routes decode to ELM-observable addresses',
  ELM_VIN_ROUTES[0xfbe0fd00].tx === 0x7df && ELM_VIN_ROUTES[0xfbe0fd00].rx === 0x7e8
    && ELM_VIN_ROUTES[0xe200ef40].tx === 0x710 && ELM_VIN_ROUTES[0xe200ef40].rx === 0x77a);

{
  const coder = new FakeCoder();
  const rt = new ElmVehicleVinRuntime(coder);
  const first = await runVehicleVinPolicy(rt);
  ok('first CAN route executes actual address setup then 0900→0902',
    first.source === 'can-obd-vin' && coder.addresses[0].slice(0, 2).join(',') === '2015,2024'
      && coder.sent.join(',') === '0900,0902', `${coder.sent.join('→')}`);
}
{
  const coder = new FakeCoder({ failRoutes: new Set([0x7df]) });
  const rt = new ElmVehicleVinRuntime(coder);
  const second = await runVehicleVinPolicy(rt);
  ok('failed functional route falls to gateway route 1003→22F190',
    second.source === 'can-service22-vin'
      && coder.addresses.map((a) => a[0]).join(',') === String(0x7df) + ',' + String(0x710)
      && coder.sent.join(',') === '1003,22F190', `${coder.sent.join('→')}`);
}
{
  const rt = new ElmVehicleVinRuntime(new FakeCoder());
  await assert.rejects(() => rt.dispatch(0x309), (e) => e instanceof VehicleVinRuntimeUnproven
    && e.code === 'VEHICLE_VIN_SYSTEM_DISPATCH_UNPROVEN');
  ok('missing evidence-backed dispatcher remains unproven instead of inventing 55/AA', true);
}
{
  const coder = new FakeCoder();
  const rt = new ElmVehicleVinRuntime(coder);
  ok('positive response maps to native positive reply length',
    await rt.sendCommand({ flag: 1, payload: '22F190' }) === 3);
  ok('flag=0 allows empty response',
    await rt.sendCommand({ flag: 0, payload: '0900' }) === 1
      && coder.allowEmpty.at(-1) === true);
  const originalUds = coder.uds.bind(coder);
  coder.uds = async () => { throw Object.assign(new Error('negative'), { nrc: 0x22 }); };
  ok('NRC maps to negative native-style result',
    await rt.sendCommand({ flag: 1, payload: '22F190' }) === -0x22);
  coder.uds = async () => { throw closed(); };
  await assert.rejects(() => rt.sendCommand({ flag: 1, payload: '22F190' }), { code: 'TRANSPORT_CLOSED' });
  coder.uds = originalUds;
  ok('transport closure propagates and is not converted to a retryable negative', true);
}
{
  const rt = new ElmVehicleVinRuntime(new FakeCoder(), { systemDispatcher: async () => 0x55 });
  ok('injected system profile executor returns its observed native-style status',
    await rt.dispatch(0x309) === 0x55);
}
{
  const coder = new FakeCoder();
  coder.tx = 0x7e0; coder.rx = 0x7e8; coder.protocol = 6; coder._addressReady = true;
  const rt = new ElmVehicleVinRuntime(coder);
  const run = await rt.runPolicy();
  const last = coder.addresses.at(-1);
  ok('policy run restores original ECU address and returns actual response bodies',
    run.source === 'can-obd-vin' && coder.tx === 0x7e0 && coder.rx === 0x7e8
      && last[0] === 0x7e0 && last[1] === 0x7e8
      && run.outputs.length === 2 && run.outputs[1].body.length === 3);
}
{
  const doc = JSON.parse(readFileSync(new URL('./vehicle-identity-system-profiles.json', import.meta.url), 'utf8'));
  const coder = new FakeCoder();
  const rt = new ElmVehicleVinRuntime(coder);
  rt.systemDispatcher = createElmSystemDispatcher(rt, doc.profiles);
  const result = await rt.dispatch(0x0608);
  ok('ELM system dispatcher executes normal 0x0608 profile and returns observed family class',
    result === 0xaa && coder.addresses.length === 1 && coder.sent.length === 2
      && coder.sent.join(',') === '1089,1A9F', `${coder.sent.join('→')}`);
  await assert.rejects(() => rt.dispatch(0x0309), (e) => e instanceof VehicleVinRuntimeUnproven);
  ok('compound script profile is not flattened into guessed ELM frames', true);
  await assert.rejects(() => rt.dispatch(0x0101), (e) => e instanceof VehicleVinRuntimeUnproven);
  ok('flat profile without an ELM address remains unproven', true);
}
{
  const SYNTHETIC_VIN = 'TESTONLY000000001';
  const bytes = [...SYNTHETIC_VIN].map((c) => c.charCodeAt(0));
  bytes[6] = 0;
  const expected = bytes.map((b) => String.fromCharCode(b)).join('');
  const uds = { source: 'can-service22-vin', outputs: [{ body: [0x62, 0xf1, 0x90, ...bytes] }] };
  const obd = { source: 'can-obd-vin', outputs: [{ body: [0x49, 0x02, 0x01, ...bytes] }] };
  const kwp = { source: 'dispatcher-55-kwp-name-vin', outputs: [{ body: [0x61, 0x51, ...bytes] }] };
  ok('ELM policy VIN extraction preserves 17 raw bytes including embedded NUL',
    extractElmPolicyVin(uds) === expected
      && extractElmPolicyVin(obd) === expected
      && extractElmPolicyVin(kwp) === expected);
  ok('wrong response header or short payload never produces VIN',
    extractElmPolicyVin({ source: 'can-service22-vin', outputs: [{ body: [0x62, 0xf1, 0x91, ...bytes] }] }) === ''
      && extractElmPolicyVin({ source: 'dispatcher-aa-1a90', outputs: [{ body: [0x5a, 0x90, ...bytes.slice(0, 16)] }] }) === '');
}

console.log(`\nELM_VEHICLE_VIN_RUNTIME_PASS count=${pass}`);
