#!/usr/bin/env node
/**
 * Issue #36: keep SYS_DATA cat=0x30 family-default pairs out of runtime.
 *
 * The 2026-12-28 real-car session sent 221409 to 0x0519/0x0302 nine times and
 * received NO DATA for every probe. The independent SYS_DATA exporter already
 * documents A>>5/C>>5 as family defaults rather than per-vehicle routes, so
 * these pairs remain offline evidence and never become executable candidates.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { bindPlanRuntimeRows } from '../src/bind-plan-rows.js';
import { describeProbeFailure } from '../src/probe.js';
import { selectAddrRows } from '../src/sweep.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');
const readJson = (rel) => JSON.parse(read(rel));
const plan = readJson('data/bind-plan.json');
const comm = readJson('data/sysdata-comm.json');
const derived = readJson('data/bind-plan-derived.json');
let passed = 0;
function ok(name, condition, detail = '') {
  if (!condition) throw new Error(`${name}${detail ? ` — ${detail}` : ''}`);
  passed += 1;
  console.log(`  ok   ${name}${detail ? ` — ${detail}` : ''}`);
}

const expected = {
  '0x0e4c': { tx: 0x0519, rx: 0x0302, offsets: [0x12e30, 0x12e3e] },
  '0x0e4e': { tx: 0x04ef, rx: 0x0303, offsets: [0x12f51, 0x12f5f] },
};

for (const [sid, want] of Object.entries(expected)) {
  const entry = plan.ecu[sid];
  ok(`${sid} 保留请求键但生产计划不输出 cat=0x30 地址`,
    entry?.mode === '0x1002' && entry?.n === 0 && entry?.bindDirect === false
      && entry.requestKeys.length === 9
      && entry.requestKeys.every((x) => /^0x001003[78][0-9A-F]$/.test(x))
      && entry.pairs.length === 0 && entry.cands.length === 0,
    JSON.stringify({ pairs: entry?.pairs, cands: entry?.cands }));

  const block = comm.ecu[sid].blocks.find((b) => b.cat === 0x30);
  const groups = [];
  let pos = 0;
  for (const sub of block.subs) {
    const frames = block.frames.slice(pos, pos + sub.m);
    pos += sub.m;
    if (sub.tx === want.tx && sub.rx === want.rx) groups.push({ sub, frames });
  }
  ok(`${sid} 的原始 A/C 仍只作为带会话帧的家族默认记录保留`,
    groups.length === 2
      && groups.every((g) => want.offsets.includes(g.sub.decodedOffset))
      && groups.some((g) => g.frames.some((f) => f[2] === 0x22))
      && groups.some((g) => g.frames.some((f) => f[2] === 0x10 && f[3] === 0x89)),
    JSON.stringify(groups));

  ok(`${sid} 运行时零候选，保持未发帧 fail-closed`,
    selectAddrRows(plan, [sid]).length === 0
      && bindPlanRuntimeRows(entry, { sysId: sid }).length === 0);

  const injected = JSON.parse(JSON.stringify(plan));
  injected.ecu[sid].pairs.push({
    tx: `0x${want.tx.toString(16).padStart(4, '0')}`,
    rx: `0x${want.rx.toString(16).padStart(4, '0')}`,
    rxRule: 'family-default', rxSource: 'commCat30-enterPair', provable: 'static',
    e0Coord: `PORSCHE_SYS_DATA.BIN:0x${want.offsets[0].toString(16).toUpperCase()}`,
  });
  injected.ecu[sid].cands = [`0x${want.tx.toString(16).padStart(4, '0')}`];
  ok(`${sid} 即使离线记录被重新标成静态来源，运行时仍拒绝消费`,
    selectAddrRows(injected, [sid]).length === 0);

  ok(`${sid} 的跨代工程候选继续隔离在 derived 文件`,
    derived.notForRuntime === true && derived.ecu[sid]?.pairs?.some(
      (p) => p.provable === 'derived') === true);
}

ok('生产 bind-plan 不再把 cat=0x30 家族默认写成可执行 pair',
  Object.values(plan.ecu).every((entry) => (entry.pairs || []).every(
    (p) => p.rxSource !== 'commCat30-enterPair')
    && (entry.provenance || []).every((p) => p.provenance !== 'commCat30-enterPair')));

const noRoute = describeProbeFailure(
  { code: 'NO_AUTHORITATIVE_ROUTE', label: '驾驶员侧座椅存储器' }, '驾驶员侧座椅存储器');
ok('无权威路由明确表示未发送 221409',
  noRoute.title === '驾驶员侧座椅存储器 缺少权威 CAN 路由'
    && noRoute.detail.includes('未发送 221409') && !noRoute.title.includes('通讯失败'));
const noResponse = describeProbeFailure({
  code: 'PROBES_NO_RESPONSE', label: '驾驶员侧座椅存储器',
  candidates: [{ tx: 0x0519, rx: 0x0302 }],
}, '驾驶员侧座椅存储器');
ok('已发帧无有效回帧继续与实际候选和 NO DATA 分开提示',
  noResponse.title === '驾驶员侧座椅存储器 已发帧但无有效应答'
    && noResponse.detail.includes('已发送 221409') && noResponse.detail.includes('0x519/0x302'));
const app = read('src/app.js');
ok('应用接线保留结构化失败原因并交给统一提示器',
  app.includes("code: 'NO_AUTHORITATIVE_ROUTE'") && app.includes("code: 'PROBES_NO_RESPONSE'")
    && app.includes('describeProbeFailure(') && app.includes('lastProbeFailure?.label === sys.label'));

console.log(`\n===== Issue #36 seat routing: ${passed} passed / 0 failed =====`);
assert.ok(passed >= 11);
console.log('ISSUE36_SEAT_ROUTING_PASS');
