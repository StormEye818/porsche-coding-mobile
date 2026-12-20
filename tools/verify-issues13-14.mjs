#!/usr/bin/env node
/**
 * Issues #13/#14 regression gate.
 *
 * #13: a single bind-plan candidate with bindDirect=false is still a static
 *      candidate and must not be promoted to "table unique, no probe".
 * #14: online identity evidence for the current tx/rx outranks aggregated
 *      module-family statistics; mixed statistics must stay unresolved.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readModuleIdentity } from '../src/module-identity-read.js';
import { sweepPlan } from '../src/sweep.js';
import { ProtocolResolver, protocolHints } from '../src/protocol-resolver.js';
import {
  addressNeedsProbe,
  tableUniqueAddress,
} from '../src/routing-evidence.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const readJson = (rel) => JSON.parse(readFileSync(join(ROOT, rel), 'utf8'));
const appSource = readFileSync(join(ROOT, 'src/app.js'), 'utf8');
let passed = 0;

function ok(name, condition, detail = '') {
  assert.ok(condition, `${name}${detail ? ` — ${detail}` : ''}`);
  passed += 1;
  console.log(`  ok   ${name}${detail ? ` — ${detail}` : ''}`);
}

// ── #13: real 981 EPS data and address decision ─────────────────────────────
{
  const bindPlan = readJson('data/bind-plan.json');
  const plan = bindPlan.ecu['0x0e45'];
  const pair = plan?.pairs?.[0] || {};
  ok('#13 W04 5 原始账本给出 0x0712/0x077C 静态候选及 requestKey',
    pair.tx === '0x0712' && pair.rx === '0x077C'
      && pair.provable === 'static'
      && Array.isArray(plan.requestKeys) && plan.requestKeys.includes('0x00300762'),
    JSON.stringify({ tx: pair.tx, rx: pair.rx, requestKeys: plan?.requestKeys }));
  ok('#13 W04 5 bindDirect=false，即使唯一静态候选也不得免探测',
    plan?.bindDirect === false
      && plan.cands?.length === 1
      && plan.pairs?.length === 1);
  const rows = sweepPlan({ bindPlan, sysIds: ['0x0e45'] });
  ok('#13 运行时候选链从真实 bind-plan 取得 0x0712/0x077C + requestKey',
    rows.length === 1
      && rows[0].tx === 0x0712 && rows[0].rx === 0x077c
      && rows[0].requestKey === '0x00300762',
    JSON.stringify(rows));

  const hardcoded = { tx: 0x0730, rx: 0x0738, state: 'candidate' };
  ok('#13 非直绑 bind-plan 覆盖旧硬编码候选，强制进入探测链',
    addressNeedsProbe({ address: hardcoded, shortlistCount: 0, plan }) === true);
  ok('#13 唯一表候选不会绕过 bindDirect=false',
    tableUniqueAddress({ tx: 0x0712, rx: 0x077C }, plan) === null);

  const epsModules = ['Hinterachslenkung', 'Steering_Control_Unit'];
  const epsHints = protocolHints({
    modules: epsModules,
    moduleFamily: readJson('data/module-family.json'),
  });
  const probeFnAt = appSource.indexOf('function probeChainFor');
  const probeFn = probeFnAt >= 0 ? appSource.slice(probeFnAt, probeFnAt + 320) : '';
  const probeFrame = (/return \['([0-9A-F]+)'\]/.exec(probeFn) || [])[1] || '';
  ok('#13 0x0e45 静态提示 UDS 优先，但地址发现帧与协议族无关且固定为原厂 221409',
    epsHints.order[0] === 'uds' && epsHints.hints[0]?.confidence === 'hint'
      && /function probeChainFor\s*\(\s*\)/.test(probeFn)
      && probeFrame === '221409' && !/family/.test(probeFn),
    JSON.stringify({ order: epsHints.order, hints: epsHints.hints, frame: probeFrame }));

  const directPlan = { bindDirect: true, pairs: [{ tx: '0x0712', rx: '0x077C' }] };
  const directCandidate = { tx: 0x0712, rx: 0x077C, state: 'candidate' };
  ok('#13 bindDirect=true 的唯一候选仍可直进',
    tableUniqueAddress(directCandidate, directPlan) === directCandidate
      && addressNeedsProbe({ address: directCandidate, shortlistCount: 1, plan: directPlan }) === false);
  ok('#13 已实测地址优先于静态计划，不回归其他模块',
    addressNeedsProbe({
      address: { tx: 0x0712, rx: 0x077C, state: 'measured' },
      shortlistCount: 0,
      plan,
    }) === false);

  ok('#13 app 不再给 981 EPS 填无证据的 0x730/0x738',
    !/'EPS\(电动助力转向系统\)':\s*\{\s*tx:\s*0x730,\s*rx:\s*0x738/.test(appSource));
  ok('#13 enterSystem 使用真实 bind-plan 判定探测需求',
    /ensureBindPlan\(\)[\s\S]{0,1600}addressNeedsProbe\(/.test(appSource)
      && /tableUniqueAddress\(/.test(appSource));
}

// ── #14: online evidence overrides mixed module statistics ─────────────────
{
  const moduleFamily = readJson('data/module-family.json');
  const dmeModules = [
    'DME_BDE_Continental',
    'MED17_1_11',
    'BV_EnginContrModul1UDS',
    'BV_ECM_UDS',
  ];
  const bootstrap = {
    tx: 0x07E0,
    rx: 0x07E8,
    family: 'kwp',
    command: '1A9F',
    raw: '7E8 5A 9F 50 32 30 30',
    protocol: 6,
  };

  const dmeHints = protocolHints({
    modules: dmeModules,
    moduleFamily,
  });
  ok('#14 多个冲突候选模块不按记录总数投票，只保留默认 KWP→UDS 顺序',
    dmeHints.order[0] === 'kwp' && dmeHints.hints.length === 0
      && dmeHints.mixed === true && !Object.hasOwn(dmeHints, 'family'),
    JSON.stringify(dmeHints));

  const seedCalls = [];
  const seeded = new ProtocolResolver({
    address: () => ({ tx: 0x07e0, rx: 0x07e8, canProtocol: 6 }),
    flowControlPath: () => 'mode1',
    async sendIdentity(command) {
      seedCalls.push(command);
      return { body: [0x5A, 0x9F, 0x50, 0x32, 0x30, 0x30] };
    },
    async applyFlowControlPairFallback() {
      return { ok: true };
    },
  });
  ok('#14 精确作用域的 1A9F→5A9F 自检证据可写入 resolver 种子',
    seeded.seed(bootstrap) === true);
  const online = await seeded.resolve({
    tx: 0x07e0,
    rx: 0x07e8,
    canProtocol: 6,
    hints: { order: ['uds', 'kwp'] },
    timeoutMs: 100,
  });
  ok('#14 当前地址的在线正响应证据优先于冲突静态提示',
    online.family === 'kwp' && online.evidenceType === 'cache'
      && online.cacheHit === true
      && JSON.stringify(seedCalls) === '["1A9F"]',
    JSON.stringify({ online, calls: seedCalls }));

  const unrelated = new ProtocolResolver({
    address: () => ({ tx: 0x0710, rx: 0x077a, canProtocol: 6 }),
    flowControlPath: () => 'mode1',
    async sendIdentity() { throw new Error('must not send'); },
  });
  ok('#14 不同地址的连接自检证据不得串用',
    unrelated.seed(bootstrap) === false);

  const udsOnly = protocolHints({
    modules: ['BV_ECM_UDS'],
    moduleFamily,
  });
  const kwpOnly = protocolHints({
    modules: ['DME_BDE_Continental'],
    moduleFamily,
  });
  ok('#14 单族候选只排序探测，仍不输出最终协议族',
    udsOnly.order[0] === 'uds' && kwpOnly.order[0] === 'kwp'
      && !Object.hasOwn(udsOnly, 'family') && !Object.hasOwn(kwpOnly, 'family'),
    JSON.stringify({ uds: udsOnly.order, kwp: kwpOnly.order }));

  const explicitUds = protocolHints({
    modules: ['DME_BDE_Continental'],
    moduleFamily,
    readSid: 0x22,
    items: [{ readSid: 0x22 }],
  });
  ok('#14 显式 UDS 记录只调整探测顺序，不产生最终裁决',
    explicitUds.order[0] === 'uds'
      && explicitUds.hints[0]?.confidence === 'hint'
      && explicitUds.moduleStats.kwp > explicitUds.moduleStats.uds,
    JSON.stringify(explicitUds));

  const explicitKwp = protocolHints({
    modules: ['BV_ECM_UDS'],
    moduleFamily,
    readSid: 0x21,
  });
  ok('#14 显式 KWP 记录同样只提供顺序提示',
    explicitKwp.order[0] === 'kwp'
      && explicitKwp.hints[0]?.confidence === 'hint'
      && explicitKwp.moduleStats.uds > explicitKwp.moduleStats.kwp,
    JSON.stringify(explicitKwp));

  ok('#14 app 只使用 protocolHintsFor/readModuleIdentity，不再直接产生静态 family',
    /function protocolHintsFor\(/.test(appSource)
      && !/function familyDecisionFor\(/.test(appSource)
      && !/function familyFor\(/.test(appSource)
      && !/resolveDiagnosticFamily|resolveProbeFamily/.test(appSource));
}

// ── #14: bounded protocol probe when no family evidence exists ─────────────
{
  const makeCoder = (handler) => {
    const calls = [];
    const coder = {
      calls,
      tx: 0x7e0,
      rx: 0x7e8,
      protocol: 6,
      identByCmd: {},
      lastIdent: '',
      async uds(command) {
        calls.push(command);
        return handler(command);
      },
      getProtocolResolver() {
        if (!this.protocolResolver) {
          this.protocolResolver = new ProtocolResolver({
            address: () => ({
              tx: this.tx,
              rx: this.rx,
              canProtocol: Number(this.protocol),
            }),
            flowControlPath: () => 'mode1',
            sendIdentity: (command) => this.uds(command),
            applyFlowControlPairFallback: async () => ({ ok: false }),
          });
        }
        return this.protocolResolver;
      },
    };
    return coder;
  };
  const positive = (family) => {
    if (family === 'kwp') {
      return { body: [0x5A, 0x9F, 0x50, 0x32, 0x30, 0x30] };
    }
    return { body: [0x62, 0xF1, 0xA2, 0x30, 0x35, 0x30, 0x30, 0x31, 0x38] };
  };
  const nrc = (code = 0x12) => {
    const error = new Error(`服务被拒（NRC 0x${code.toString(16).toUpperCase()}）`);
    error.nrc = code;
    throw error;
  };

  const kwpCoder = makeCoder((command) => {
    if (command === '1A9F') return positive('kwp');
    return nrc(0x12);
  });
  const kwp = await readModuleIdentity(kwpCoder, null, 100);
  ok('#14 无族证据时先做有界 KWP 身份探测，正响应后不再猜发 22F1A2',
    kwp.status === 'ok' && kwp.family === 'kwp'
      && JSON.stringify(kwpCoder.calls) === '["1A9F"]'
      && kwp.identity?.dsn === 'P200',
    JSON.stringify({ status: kwp.status, family: kwp.family, calls: kwpCoder.calls }));

  const udsCoder = makeCoder((command) => {
    if (command === '1A9F') return nrc(0x11);
    return positive('uds');
  });
  const uds = await readModuleIdentity(udsCoder, null, 100);
  ok('#14 KWP 探测无匹配正响应时只再试一次 UDS 22F1A2',
    uds.status === 'ok' && uds.family === 'uds'
      && JSON.stringify(udsCoder.calls) === '["1A9F","22F1A2"]'
      && uds.identity?.dsn === '050018',
    JSON.stringify({ status: uds.status, family: uds.family, calls: udsCoder.calls }));

  const neitherCoder = makeCoder(() => nrc(0x11));
  const neither = await readModuleIdentity(neitherCoder, null, 100);
  ok('#14 两帧均无匹配正响应时 fail-closed，报告族未确定',
    neither.status === 'unknown_family' && neither.family === null
      && JSON.stringify(neitherCoder.calls) === '["1A9F","22F1A2"]',
    JSON.stringify({ status: neither.status, family: neither.family, calls: neitherCoder.calls }));

  const wrongKwpCoder = makeCoder((command) => {
    if (command === '1A9F') return { body: [0x5a, 0x94, 0x42, 0x41, 0x44] };
    return positive('uds');
  });
  const wrongKwp = await readModuleIdentity(wrongKwpCoder, null, 100);
  ok('#14 未匹配的 KWP 探测帧不得污染后续 UDS 身份缓存',
    wrongKwp.status === 'ok' && wrongKwp.family === 'uds'
      && wrongKwpCoder.identByCmd['1A9F'] == null
      && wrongKwpCoder.identByCmd['22F1A2'] === '050018'
      && wrongKwpCoder.lastIdent === '050018',
    JSON.stringify({ family: wrongKwp.family, identByCmd: wrongKwpCoder.identByCmd, lastIdent: wrongKwpCoder.lastIdent }));

  const malformedCoder = makeCoder((command) => (
    command === '1A9F'
      ? { body: [0x5a, 0x94, 0x42, 0x41, 0x44] }
      : { body: [0x62, 0xf1, 0x00, 0x42, 0x41, 0x44] }
  ));
  const malformed = await readModuleIdentity(malformedCoder, null, 100);
  ok('#14 两帧均为可打印但非匹配正响应时仍 fail-closed 且不写身份缓存',
    malformed.status === 'unknown_family'
      && Object.keys(malformedCoder.identByCmd).length === 0
      && malformedCoder.lastIdent === '',
    JSON.stringify({ status: malformed.status, identByCmd: malformedCoder.identByCmd, lastIdent: malformedCoder.lastIdent }));

  const explicitCoder = makeCoder(() => positive('uds'));
  const explicit = await readModuleIdentity(explicitCoder, 'uds', 100);
  ok('#14 已判定 UDS 的路径仍只发 22F1A2，不增加探测帧',
    explicit.status === 'ok' && explicit.family === 'uds'
      && JSON.stringify(explicitCoder.calls) === '["22F1A2"]');
}

console.log(`\n===== Issues #13/#14 regression: ${passed} passed / 0 failed =====`);
console.log('ISSUES_13_14_PASS');
