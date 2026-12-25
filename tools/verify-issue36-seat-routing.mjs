#!/usr/bin/env node
/** Issue #36：座椅模块的 cat=0x30 会话子记录 → ELM 探针候选与失败提示。 */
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
  '0x0e4c': { tx: 0x0519, rx: 0x0302, offset: 0x12e30 },
  '0x0e4e': { tx: 0x04ef, rx: 0x0303, offset: 0x12f51 },
};

for (const [sid, want] of Object.entries(expected)) {
  const entry = plan.ecu[sid];
  const pair = entry?.pairs?.[0];
  ok(`${sid} 从 cat=0x30 会话子记录取得唯一探针地址`,
    entry?.mode === '0x1002' && entry?.n === 0 && entry?.bindDirect === false
      && entry.pairs.length === 1 && pair.tx.toLowerCase() === `0x${want.tx.toString(16).padStart(4, '0')}`
      && pair.rx.toLowerCase() === `0x${want.rx.toString(16).padStart(4, '0')}`
      && pair.rxSource === 'commCat30-enterPair' && pair.provable === 'static'
      && pair.e0Coord === `PORSCHE_SYS_DATA.BIN:0x${want.offset.toString(16).toUpperCase()}`,
    JSON.stringify(pair));
  ok(`${sid} 保留 9 个请求键且不把请求键低 16 位当 CAN`,
    entry.requestKeys.length === 9 && entry.requestKeys.every((x) => /^0x001003[78][0-9A-F]$/.test(x))
      && entry.cands.length === 1 && entry.requestKeys.every((x) => !entry.cands.includes(x)));

  const block = comm.ecu[sid].blocks.find((b) => b.cat === 0x30);
  const groups = [];
  let pos = 0;
  for (const sub of block.subs) {
    const frames = block.frames.slice(pos, pos + sub.m);
    pos += sub.m;
    if (sub.tx === want.tx && sub.rx === want.rx) groups.push({ sub, frames });
  }
  ok(`${sid} 的候选地址与进模块帧处于同一原始子记录组`,
    groups.length === 2 && groups.some((g) => g.frames.some((f) => f[2] === 0x22))
      && groups.some((g) => g.frames.some((f) => f[2] === 0x10 && f[3] === 0x89))
      && groups.some((g) => g.sub.decodedOffset === want.offset), JSON.stringify(groups));

  const rows = selectAddrRows(plan, [sid]);
  ok(`${sid} 进入真实运行时行，仅生成 221409 探针候选`,
    rows.length === 9 && new Set(rows.map((r) => `${r.tx}/${r.rx}`)).size === 1
      && rows.every((r) => r.tx === want.tx && r.rx === want.rx
        && r.source === 'commCat30-enterPair' && r.provable === 'static'
        && r.requestKey && r.e0Coord === pair.e0Coord), `rows=${rows.length}`);

  const removed = JSON.parse(JSON.stringify(plan));
  delete removed.ecu[sid].requestKeys;
  ok(`${sid} 删除请求键后运行时零行（保持 fail-closed）`,
    bindPlanRuntimeRows(removed.ecu[sid], { sysId: sid }).length === 0);

  const relabelled = JSON.parse(JSON.stringify(plan));
  relabelled.ecu[sid].pairs[0].rxSource = 'crossgen';
  ok(`${sid} 把来源伪装成跨代推导后运行时零行`,
    selectAddrRows(relabelled, [sid]).length === 0);

  ok(`${sid} 的跨代工程候选仍隔离在 derived 文件`,
    derived.notForRuntime === true && derived.ecu[sid]?.pairs?.some(
      (p) => p.provable === 'derived') === true
      && selectAddrRows(plan, [sid]).every((r) => r.provable === 'static'));
}

ok('生产 cat=0x30 候选只在同一子记录出现 0x10 会话帧时导出',
  Object.entries(plan.ecu).flatMap(([sid, e]) => (e.provenance || [])
    .filter((p) => p.provenance === 'commCat30-enterPair').map((p) => ({ sid, p })))
    .every(({ sid, p }) => (comm.ecu[sid].blocks || []).some((b) => b.cat === 0x30
      && (b.subs || []).some((s) => s.tx === Number.parseInt(p.can, 16)
        && s.rx === Number.parseInt(p.rx, 16)))));

const noRoute = describeProbeFailure(
  { code: 'NO_AUTHORITATIVE_ROUTE', label: '驾驶员侧座椅存储器' }, '驾驶员侧座椅存储器');
ok('未发帧的无权威路由与通讯失败分开提示',
  noRoute.title === '驾驶员侧座椅存储器 缺少权威 CAN 路由'
    && noRoute.detail.includes('未发送 221409') && !noRoute.title.includes('通讯失败'));
const noResponse = describeProbeFailure({
  code: 'PROBES_NO_RESPONSE', label: '驾驶员侧座椅存储器',
  candidates: [{ tx: 0x0519, rx: 0x0302 }],
}, '驾驶员侧座椅存储器');
ok('已发帧无有效回帧单独提示并列出实际候选',
  noResponse.title === '驾驶员侧座椅存储器 已发帧但无有效应答'
    && noResponse.detail.includes('已发送 221409') && noResponse.detail.includes('0x519/0x302'));
const app = read('src/app.js');
ok('应用接线在入口保留结构化失败原因并交给统一提示器',
  app.includes("code: 'NO_AUTHORITATIVE_ROUTE'") && app.includes("code: 'PROBES_NO_RESPONSE'")
    && app.includes('describeProbeFailure(') && app.includes('lastProbeFailure?.label === sys.label'));

console.log(`\n===== Issue #36 seat routing: ${passed} passed / 0 failed =====`);
assert.ok(passed >= 18);
console.log('ISSUE36_SEAT_ROUTING_PASS');
