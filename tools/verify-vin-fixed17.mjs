#!/usr/bin/env node
/** 原厂 SYSP:0x2a5bc movs r2,#0x11 → VIN 必须固定取 17 个原始字节。 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { Coder } from '../src/coder.js';
import { referencePath } from './reference-paths.mjs';

let pass = 0;
const ok = (name, cond, detail = '') => {
  assert.ok(cond, name + (detail ? ' — ' + detail : ''));
  pass += 1;
  console.log('  ok   ' + name + (detail ? ' — ' + detail : ''));
};
const raw = readFileSync(referencePath('porche-v24.58', 'V24.58', 'libPORSCHE_SYSP.so'));
const sha = createHash('sha256').update(raw).digest('hex');
ok('原厂库身份', raw.length === 415272 && sha === 'a1e81fe9ade6f9a016d997988568253d92f778e9b0a43822da8e98b1af6082ca', sha);
ok('固定长度指令字节证据', raw[0x2a5bc] === 0x11 && raw[0x2a5bd] === 0x22,
  'SYSP:+0x2a5bc = 11 22 → movs r2,#0x11');

const ascii = (s) => [...s].map((ch) => ch.charCodeAt(0) & 0xff);
const hex = (bytes) => bytes.map((b) => b.toString(16).toUpperCase().padStart(2, '0')).join(' ');
const isoTp = (can, payload) => {
  const b = Array.from(payload);
  if (b.length <= 7) return can + ' ' + b.length.toString(16).toUpperCase().padStart(2, '0') + ' ' + hex(b);
  const out = [can + ' 10 ' + b.length.toString(16).toUpperCase().padStart(2, '0') + ' ' + hex(b.slice(0, 4))];
  for (let i = 4, seq = 1; i < b.length; i += 7, seq += 1) {
    out.push(can + ' ' + (0x20 | seq).toString(16).toUpperCase().padStart(2, '0') + ' ' + hex(b.slice(i, i + 7)));
  }
  return out.join('\r');
};
const fakeElm = (responses) => ({
  mock: true,
  calls: [],
  async cmd(req) {
    this.calls.push(req);
    if (responses[req] !== undefined) return responses[req];
    return /^AT/i.test(req) ? 'OK' : 'NO DATA';
  },
});
const make = (responses) => new Coder(fakeElm(responses), { tx: 0x7e0, rx: 0x7e8, ecuName: 'DME', verbose: false });
const frame = (can, bytes) => isoTp(can, bytes);

{
  const bytes17 = ascii('WP0AB29830K190083');
  bytes17[6] = 0x00;
  const c = make({ '22F190': frame('7E8', [0x62, 0xF1, 0x90, ...bytes17]) });
  const idn = await c.readVehicleIdentity('uds');
  ok('UDS 固定保留 17 个原始字节', idn.vin.length === 17 && idn.vin.charCodeAt(6) === 0
    && idn.vin === 'WP0AB2\0' + '830K190083', JSON.stringify([...idn.vin].map((x) => x.charCodeAt(0))));
}
{
  const c = make({ '22F190': frame('7E8', [0x62, 0xF1, 0x90, ...ascii('WP0AB2983EK')]) });
  const idn = await c.readVehicleIdentity('uds');
  ok('11B 截短 VIN 不得接受', idn.vin === '' && c.elm.calls.includes('22F190'));
}
{
  const c = make({ '1A90': frame('7E8', [0x5A, 0x90, ...ascii('WP0AB2983EK190083EXTRA')]) });
  const idn = await c.readVehicleIdentity('kwp');
  ok('KWP 只取前 17B，不吞后续字节', idn.vin === 'WP0AB2983EK190083' && idn.vin.length === 17, idn.vin);
}

console.log('\nVIN_FIXED17_PASS count=' + pass);
