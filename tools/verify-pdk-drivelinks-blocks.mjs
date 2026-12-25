#!/usr/bin/env node
/** Issue #31：0x0102 块不得被 DRIVELINKS 导出器漏掉。 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { bindPlanRuntimeRows } from '../src/bind-plan-rows.js';
import { canonicalRequestKey } from '../src/live-map.js';
import { describeProbeFailure } from '../src/probe.js';
import { referenceFile } from './reference-paths.mjs';

let pass = 0;
function ok(name, condition, detail = '') {
  assert.ok(condition, `${name}${detail ? ` — ${detail}` : ''}`);
  pass += 1;
  console.log(`  ok   ${name}${detail ? ` — ${detail}` : ''}`);
}
const u16 = (b, o) => b.readUInt16LE(o);
const u32 = (b, o) => b.readUInt32LE(o);
const u48 = (b, o) => BigInt(u32(b, o)) | (BigInt(u16(b, o + 4)) << 32n);

console.log('\n[1] 431 原始 DRIVELINKS：目录与 0x0102 块');
const dl = readFileSync(referenceFile('decoded', 'PORSCHE_DRIVELINKS.BIN'));
const dir = new Map();
for (let off = 0; off + 8 <= dl.length;) {
  const sysId = u32(dl, off);
  if (sysId === 0x7fffffff) break;
  dir.set(sysId, u32(dl, off + 4));
  off += 8;
}
for (const [sysId, count, firstKey, lastKey, blockOff] of [
  [0x0e02, 7, 0x0275, 0x027b, 0x14a70],
  [0x0e44, 2, 0x4462, 0x4463, 0x14ad0],
]) {
  const table = dir.get(sysId);
  ok(`0x${sysId.toString(16).padStart(4, '0')} 目录存在`, Number.isInteger(table));
  const n = dl[table];
  ok(`0x${sysId.toString(16).padStart(4, '0')} 目录 count=${count}`, n === count, `count=${n}`);
  const entries = [];
  for (let i = 0; i < n; i++) {
    const q = table + 1 + i * 6;
    entries.push({ blockKey: u16(dl, q), blockOff: u32(dl, q + 2) });
  }
  ok(`0x${sysId.toString(16).padStart(4, '0')} blockKey 范围闭合`,
    entries[0].blockKey === firstKey && entries.at(-1).blockKey === lastKey,
    entries.map((e) => `0x${e.blockKey.toString(16)}`).join(','));
  ok(`0x${sysId.toString(16).padStart(4, '0')} 全部指向 0x0102 块`,
    entries.every((e) => e.blockOff === blockOff && u16(dl, e.blockOff + 2) === 0x0102));
  ok(`0x${sysId.toString(16).padStart(4, '0')} 块头 count=2`, u16(dl, blockOff + 4) === 2);
  const rows = [0, 1].map((i) => {
    const q = blockOff + 6 + i * 11;
    return {
      idx: dl[q],
      internal: u16(dl, q + 1),
      flags: u16(dl, q + 3),
      cmdptr: u32(dl, q + 5),
      mode: u16(dl, q + 9),
    };
  });
  ok(`0x${sysId.toString(16).padStart(4, '0')} 两行请求键为 0x192/0x196`,
    rows.every((r) => r.flags === 0 && r.mode === 0x1010)
      && rows.map((r) => r.internal).join(',') === '402,406',
    rows.map((r) => `0x${r.internal.toString(16)}`).join(','));
  ok(`0x${sysId.toString(16).padStart(4, '0')} 两行 cmdptr 均落在记录头`,
    rows.every((r) => [0x1000, 0x1010].includes(u16(dl, r.cmdptr))),
    rows.map((r) => `0x${r.cmdptr.toString(16)}→0x${u16(dl, r.cmdptr).toString(16)}`).join(','));
}

console.log('\n[2] 导出生产数据与运行时行');
{
  const v3 = JSON.parse(readFileSync(new URL('../data/drivelinks-v3.json', import.meta.url), 'utf8'));
  const bp = JSON.parse(readFileSync(new URL('../data/bind-plan.json', import.meta.url), 'utf8')).ecu;
  for (const [sid, tx, rx, blockOff, firstKey, lastKey] of [
    ['0x0e02', '0x071E', '0x0788', 0x14a70, '0x0275', '0x027b'],
    ['0x0e44', '0x0753', '0x07BD', 0x14ad0, '0x4462', '0x4463'],
  ]) {
    const rows = (v3.ecu?.[sid]?.blocks || []).flatMap((b) => b.rows || []);
    const keys = [...new Set(rows.map((r) => r.bindKey))].sort();
    ok(`${sid} DRIVELINKS 导出含 0x0102 两行请求键`,
      rows.length > 0 && keys.join(',') === '0x00000192,0x00000196',
      `rows=${rows.length} keys=${keys.join(',')}`);
    const e = bp[sid];
    ok(`${sid} bind-plan 保留静态 CAN 和请求键`,
      !!e && e.cands?.[0] === tx && e.pairs?.[0]?.rx === rx
        && e.requestKeys?.join(',') === '0x00000192,0x00000196'
        && e.blockOff?.includes(blockOff)
        && e.blockKeys?.includes(firstKey) && e.blockKeys?.includes(lastKey),
      e ? `CAN=${e.cands?.[0]}/${e.pairs?.[0]?.rx} keys=${e.requestKeys?.join(',')}` : 'missing');
    const runtime = bindPlanRuntimeRows(e, { sysId: sid });
    ok(`${sid} 运行时为每个请求键生成 commCat10 static 行`,
      runtime.length === 2 && runtime.every((r) => r.tx === Number.parseInt(tx, 16)
        && r.rx === Number.parseInt(rx, 16) && r.source === 'truth'
        && r.provable === 'static' && r.e0Coord),
      runtime.map((r) => `${r.requestKey}@${r.tx.toString(16)}/${r.rx.toString(16)}:${r.source}`).join(' '));
    for (const key of ['0x00000192', '0x00000196']) {
      const canonical = canonicalRequestKey({ kind: 'request-key', value: key });
      ok(`${sid} ${key} 作为显式请求键归一为 0x0030xxxx`,
        canonical === `0x0030${key.slice(-4)}`, canonical);
      ok(`${sid} 裸 CAN 数值不能冒充请求键`,
        canonicalRequestKey(Number.parseInt(tx, 16)) === null);
    }
  }
  const control = bindPlanRuntimeRows(bp['0x1408'], { sysId: '0x1408' });
  ok('无请求键的 0x1408 仍保留 requestKey=null 的 fail-closed 行',
    control.length === 1 && control[0].requestKey === null);
  const app = readFileSync(new URL('../src/app.js', import.meta.url), 'utf8');
  const missing = describeProbeFailure({ code: 'REQUEST_KEY_MISSING' }, '测试模块');
  ok('请求键缺失不再归并为普通通讯失败',
    /lastProbeFailure\s*=\s*\{[\s\S]{0,180}REQUEST_KEY_MISSING/.test(app)
      && app.includes('describeProbeFailure(')
      && missing.title === '测试模块 缺少请求键绑定证据'
      && missing.detail.includes('未发送 221409')
      && missing.detail.includes('不能判定 ECU 无应答或模块未装备'));
}

console.log(`\n===== PDK DRIVELINKS 0x0102 块门禁：${pass} 通过 / 0 失败 =====`);
