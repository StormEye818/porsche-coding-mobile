#!/usr/bin/env node
/**
 * Issue #20 protocol resolution gate.
 *
 * Static module records may only suggest probe order. A final KWP/UDS family
 * must come from an exact positive online response in the current connection,
 * CAN protocol and tx/rx scope.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  PROTOCOL_PROBES,
  ProtocolResolver,
  matchIdentityFamily,
  protocolHints,
} from '../src/protocol-resolver.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const readJson = (rel) => JSON.parse(readFileSync(join(ROOT, rel), 'utf8'));
const moduleFamily = readJson('data/module-family.json');

let passed = 0;
function ok(name, condition, detail = '') {
  assert.ok(condition, `${name}${detail ? ` — ${detail}` : ''}`);
  passed += 1;
  console.log(`  ok   ${name}${detail ? ` — ${detail}` : ''}`);
}

console.log('\n[1] static protocol signals are probe-order hints only');
{
  const dme = protocolHints({
    modules: ['DME_BDE_Continental'],
    moduleFamily,
  });
  ok('DME statistic hints KWP first', dme.order[0] === 'kwp' && dme.order[1] === 'uds',
    JSON.stringify(dme.order));
  ok('mixed DME statistic does not vote by record count',
    dme.hints.length === 0 && dme.mixed === true,
    JSON.stringify(dme.hints));
  ok('hint payload has no final family field',
    !Object.hasOwn(dme, 'family') && dme.hints.every((hint) => !Object.hasOwn(hint, 'family')
      || typeof hint.family === 'string'),
    JSON.stringify(dme));

  const readUds = protocolHints({ readSid: 0x22 });
  ok('readSid 0x22 only hints UDS priority',
    readUds.order[0] === 'uds' && readUds.hints.length === 1
      && readUds.hints[0].family === 'uds'
      && readUds.hints[0].confidence === 'hint',
    JSON.stringify(readUds));

  const readKwp = protocolHints({ readSid: 0x21 });
  ok('readSid 0x21 only hints KWP priority',
    readKwp.order[0] === 'kwp' && readKwp.hints.length === 1
      && readKwp.hints[0].family === 'kwp'
      && readKwp.hints[0].confidence === 'hint',
    JSON.stringify(readKwp));

  const mixedItems = protocolHints({
    items: [{ readSid: 0x21 }, { readSid: 0x22 }],
  });
  ok('a mixed record set is unresolved instead of voting by count',
    mixedItems.hints.length === 0 && mixedItems.mixed === true
      && JSON.stringify(mixedItems.order) === '["kwp","uds"]',
    JSON.stringify(mixedItems));

  const mixedModules = protocolHints({
    modules: ['DME_BDE_Continental', 'BV_ECM_UDS'],
    moduleFamily,
  });
  ok('candidate modules with conflicting families are not counted as votes',
    mixedModules.hints.length === 0 && mixedModules.mixed === true
      && JSON.stringify(mixedModules.order) === '["kwp","uds"]',
    JSON.stringify(mixedModules));

  const noSignal = protocolHints();
  ok('no static signal uses fixed KWP then UDS probe order',
    noSignal.hints.length === 0 && noSignal.mixed === false
      && JSON.stringify(noSignal.order) === '["kwp","uds"]'
      && noSignal.moduleStats && noSignal.moduleStats.kwp === 0
      && noSignal.moduleStats.uds === 0,
    JSON.stringify(noSignal));
}

function makeTransport({
  tx = 0x7e0,
  rx = 0x7e8,
  canProtocol = 6,
  replies = [],
  path = 'mode1',
  fallback = null,
} = {}) {
  const queue = [...replies];
  const state = {
    calls: [],
    fallbackCalls: 0,
    tx,
    rx,
    canProtocol,
  };
  const transport = {
    state,
    address: () => ({
      tx: state.tx,
      rx: state.rx,
      canProtocol: state.canProtocol,
    }),
    flowControlPath: () => (typeof path === 'function' ? path(state) : path),
    async sendIdentity(command, timeoutMs) {
      state.calls.push({ command, timeoutMs });
      const reply = queue.shift();
      if (reply instanceof Error) throw reply;
      if (typeof reply === 'function') return reply(command, state);
      return reply ?? { body: [] };
    },
    async applyFlowControlPairFallback() {
      state.fallbackCalls += 1;
      if (typeof fallback === 'function') return fallback(state);
      return fallback || { ok: true, pair: `${state.tx.toString(16)},${state.rx.toString(16)}` };
    },
  };
  return transport;
}

const posKwp = { body: [0x5A, 0x9F, 0x50, 0x32, 0x30, 0x30] };
const posUds = { body: [0x62, 0xF1, 0xA2, 0x30, 0x35, 0x30, 0x30, 0x31, 0x38] };
const nrc = (code = 0x12) => {
  const error = new Error(`服务被拒（NRC 0x${code.toString(16).toUpperCase()}）`);
  error.nrc = code;
  return error;
};
const truncated = (expected = 9, received = 6) => {
  const error = new Error(`多帧应答被截断：声明 ${expected} 字节，实收 ${received} 字节`);
  error.kind = 'truncated';
  error.expected = expected;
  error.received = received;
  error.raw = '7E8 10 09 62 F1 A2 30 35 30';
  return error;
};

console.log('\n[2] exact online response matching');
{
  ok('KWP exact header resolves KWP', matchIdentityFamily('1A9F', [0x5A, 0x9F, 0x50]) === 'kwp');
  ok('UDS exact header resolves UDS',
    matchIdentityFamily('22F1A2', [0x62, 0xF1, 0xA2, 0x30]) === 'uds');
  ok('lookalike header does not resolve',
    matchIdentityFamily('1A9F', [0x5A, 0x94, 0x50]) === null
      && matchIdentityFamily('22F1A2', [0x62, 0xF1, 0x00]) === null);
  ok('unknown command never resolves',
    matchIdentityFamily('2E000001', [0x62, 0xF1, 0xA2]) === null);
}

console.log('\n[3] scoped online probing and cache');
{
  const transport = makeTransport({ replies: [posKwp] });
  const resolver = new ProtocolResolver(transport);
  const result = await resolver.resolve({
    tx: 0x7e0,
    rx: 0x7e8,
    canProtocol: 6,
    hints: { order: ['kwp', 'uds'] },
    timeoutMs: 123,
  });
  ok('KWP exact positive response resolves on first probe',
    result.family === 'kwp' && result.evidenceType === 'probe'
      && result.status === 'ok' && result.identity?.dsn === 'P200',
    JSON.stringify(result));
  ok('KWP hit sends only 1A9F',
    JSON.stringify(transport.state.calls.map((call) => call.command)) === '["1A9F"]',
    JSON.stringify(transport.state.calls));

  const cacheTransport = makeTransport({
    tx: 0x70d,
    rx: 0x777,
    replies: [posUds, posUds],
  });
  const cacheResolver = new ProtocolResolver(cacheTransport);
  await cacheResolver.resolve({
    tx: 0x70d, rx: 0x777, canProtocol: 6, hints: { order: ['uds', 'kwp'] }, timeoutMs: 10,
  });
  const cached = await cacheResolver.resolve({
    tx: 0x70d, rx: 0x777, canProtocol: 6, hints: { order: ['kwp', 'uds'] }, timeoutMs: 10,
  });
  ok('cache hit reuses prior exact online evidence and still reads current identity',
    cached.family === 'uds' && cached.evidenceType === 'cache'
      && cached.cacheHit === true && cached.identity?.status === 'ok'
      && cacheTransport.state.calls.length === 2
      && cacheTransport.state.calls.every((call) => call.command === '22F1A2'),
    JSON.stringify(cached));

  const staleTransport = makeTransport({
    tx: 0x70d,
    rx: 0x777,
    replies: [posUds, posKwp, posKwp],
  });
  const staleResolver = new ProtocolResolver(staleTransport);
  const staleFirst = await staleResolver.resolve({
    tx: 0x70d, rx: 0x777, canProtocol: 6,
    hints: { order: ['uds', 'kwp'] }, timeoutMs: 10,
  });
  const staleHit = await staleResolver.resolve({
    tx: 0x70d, rx: 0x777, canProtocol: 6,
    hints: { order: ['kwp', 'uds'] }, timeoutMs: 10,
  });
  ok('cache hit with a lookalike response fails closed instead of reusing stale family',
    staleFirst.family === 'uds' && staleHit.family === null
      && staleHit.status === 'unknown_family' && staleHit.cacheHit === true
      && staleTransport.state.calls.length === 2,
    JSON.stringify({ first: staleFirst, hit: staleHit }));
  const staleRecovered = await staleResolver.resolve({
    tx: 0x70d, rx: 0x777, canProtocol: 6,
    hints: { order: ['kwp', 'uds'] }, timeoutMs: 10,
  });
  ok('shape mismatch removes stale cache and forces fresh online proof',
    staleRecovered.family === 'kwp' && staleRecovered.cacheHit === false
      && staleRecovered.evidenceType === 'probe',
    JSON.stringify(staleRecovered));

  const cachedFailureTransport = makeTransport({
    tx: 0x70d,
    rx: 0x777,
    replies: [posUds, nrc(0x22)],
  });
  const cachedFailureResolver = new ProtocolResolver(cachedFailureTransport);
  await cachedFailureResolver.resolve({
    tx: 0x70d, rx: 0x777, canProtocol: 6,
    hints: { order: ['uds', 'kwp'] }, timeoutMs: 10,
  });
  const cachedFailure = await cachedFailureResolver.resolve({
    tx: 0x70d, rx: 0x777, canProtocol: 6,
    hints: { order: ['uds', 'kwp'] }, timeoutMs: 10,
  });
  ok('cache hit with an incomplete current identity fails closed',
    cachedFailure.family === null && cachedFailure.status === 'unknown_family'
      && cachedFailure.identity?.status === 'error' && cachedFailure.cacheHit === true,
    JSON.stringify(cachedFailure));

  const wrongHintTransport = makeTransport({ replies: [nrc(), posKwp] });
  const wrongHintResolver = new ProtocolResolver(wrongHintTransport);
  const wrongHint = await wrongHintResolver.resolve({
    tx: 0x7e0, rx: 0x7e8, canProtocol: 6,
    hints: { order: ['uds', 'kwp'] }, timeoutMs: 10,
  });
  ok('wrong static hint falls through to the exact online candidate',
    wrongHint.family === 'kwp' && wrongHint.attempts.length === 2
      && JSON.stringify(wrongHintTransport.state.calls.map((call) => call.command))
        === '["22F1A2","1A9F"]',
    JSON.stringify({ result: wrongHint, calls: wrongHintTransport.state.calls }));

  const lookalikeTransport = makeTransport({
    replies: [{ body: [0x5A, 0x94, 0x42, 0x41, 0x44] }, posUds],
  });
  const lookalikeResolver = new ProtocolResolver(lookalikeTransport);
  const lookalike = await lookalikeResolver.resolve({
    tx: 0x7e0, rx: 0x7e8, canProtocol: 6,
    hints: { order: ['kwp', 'uds'] }, timeoutMs: 10,
  });
  ok('printable wrong header is not cached and probing continues to UDS',
    lookalike.family === 'uds' && lookalike.evidenceType === 'probe'
      && JSON.stringify(lookalikeTransport.state.calls.map((call) => call.command))
        === '["1A9F","22F1A2"]',
    JSON.stringify(lookalike));

  const unresolvedTransport = makeTransport({ replies: [nrc(0x11), nrc(0x12)] });
  const unresolvedResolver = new ProtocolResolver(unresolvedTransport);
  const unresolved = await unresolvedResolver.resolve({
    tx: 0x7e0, rx: 0x7e8, canProtocol: 6, timeoutMs: 10,
  });
  ok('two exact-probe failures return unknown_family',
    unresolved.family === null && unresolved.evidenceType === 'unresolved'
      && unresolved.status === 'unknown_family'
      && JSON.stringify(unresolvedTransport.state.calls.map((call) => call.command))
        === '["1A9F","22F1A2"]',
    JSON.stringify(unresolved));
  const unresolvedAgain = await unresolvedResolver.resolve({
    tx: 0x7e0, rx: 0x7e8, canProtocol: 6, timeoutMs: 10,
  });
  ok('failed probes are not cached',
    unresolvedAgain.evidenceType === 'unresolved'
      && unresolvedTransport.state.calls.length === 4,
    JSON.stringify({ result: unresolvedAgain, calls: unresolvedTransport.state.calls }));

  const emptyTransport = makeTransport({ replies: [{ body: [] }, posUds] });
  const emptyResolver = new ProtocolResolver(emptyTransport);
  const empty = await emptyResolver.resolve({
    tx: 0x7e0, rx: 0x7e8, canProtocol: 6, timeoutMs: 10,
  });
  ok('NO DATA is not cached',
    empty.family === 'uds' && empty.attempts[0].status === 'empty'
      && empty.attempts[0].matched === false,
    JSON.stringify(empty));

  const errorTransport = makeTransport({
    replies: [new Error('CAN ERROR'), posKwp],
  });
  const errorResolver = new ProtocolResolver(errorTransport);
  const errored = await errorResolver.resolve({
    tx: 0x7e0, rx: 0x7e8, canProtocol: 6,
    hints: { order: ['uds', 'kwp'] }, timeoutMs: 10,
  });
  ok('transport errors are not cached and probing continues',
    errored.family === 'kwp' && errored.attempts[0].status === 'error',
    JSON.stringify(errored));
}

console.log('\n[4] at most one flow-control pair fallback');
{
  const transport = makeTransport({
    tx: 0x70d,
    rx: 0x777,
    replies: [truncated(), posUds],
    path: 'mode1',
  });
  const resolver = new ProtocolResolver(transport);
  const recovered = await resolver.resolve({
    tx: 0x70d, rx: 0x777, canProtocol: 6,
    hints: { order: ['uds', 'kwp'] }, timeoutMs: 10,
  });
  ok('truncation applies one pair fallback and retries the same command',
    recovered.family === 'uds' && recovered.evidenceType === 'probe'
      && transport.state.fallbackCalls === 1
      && JSON.stringify(transport.state.calls.map((call) => call.command))
        === '["22F1A2","22F1A2"]'
      && recovered.logs.some((line) => /流控.*回落/.test(line)),
    JSON.stringify({ result: recovered, state: transport.state }));

  const secondTransport = makeTransport({
    tx: 0x70d,
    rx: 0x777,
    replies: [truncated(), truncated(), truncated()],
  });
  const secondResolver = new ProtocolResolver(secondTransport);
  const bounded = await secondResolver.resolve({
    tx: 0x70d, rx: 0x777, canProtocol: 6,
    hints: { order: ['uds', 'kwp'] }, timeoutMs: 10,
  });
  ok('fallback is applied at most once across both candidates',
    bounded.family === null && secondTransport.state.fallbackCalls === 1
      && secondTransport.state.calls.length === 3,
    JSON.stringify({ result: bounded, state: secondTransport.state }));

  for (const [path, expectedFallback] of [
    ['replay', 0],
    ['non-isotp', 0],
    ['pair', 0],
  ]) {
    const noFallbackTransport = makeTransport({
      tx: 0x70d,
      rx: 0x777,
      replies: [truncated(), truncated()],
      path,
    });
    const resolver = new ProtocolResolver(noFallbackTransport);
    await resolver.resolve({
      tx: 0x70d, rx: 0x777, canProtocol: 6, timeoutMs: 10,
    });
    ok(`${path} path does not claim or trigger pair fallback`,
      noFallbackTransport.state.fallbackCalls === expectedFallback,
      JSON.stringify(noFallbackTransport.state));
  }

  const unsupportedTransport = makeTransport({
    tx: 0x70d,
    rx: 0x777,
    replies: [truncated(), truncated()],
    fallback: { ok: false, unsupported: true },
  });
  const unsupportedResolver = new ProtocolResolver(unsupportedTransport);
  const unsupported = await unsupportedResolver.resolve({
    tx: 0x70d, rx: 0x777, canProtocol: 6, timeoutMs: 10,
  });
  ok('adapter-declared unsupported fallback is not reported as recovered',
    unsupported.family === null
      && unsupported.attempts.every((attempt) => !attempt.fallbackRecovered),
    JSON.stringify(unsupported));
}

console.log('\n[5] cache scope and read-only command whitelist');
{
  const transport = makeTransport({
    tx: 0x70d,
    rx: 0x777,
    replies: [posUds, posUds, posUds, posKwp],
  });
  const resolver = new ProtocolResolver(transport);
  await resolver.resolve({ tx: 0x70d, rx: 0x777, canProtocol: 6, timeoutMs: 10 });
  transport.state.tx = 0x710;
  transport.state.rx = 0x77a;
  const otherPair = await resolver.resolve({
    tx: 0x710, rx: 0x77a, canProtocol: 6, timeoutMs: 10,
  });
  ok('different tx/rx does not hit cache', otherPair.cacheHit === false,
    JSON.stringify(otherPair));

  transport.state.tx = 0x70d;
  transport.state.rx = 0x777;
  transport.state.canProtocol = 8;
  const otherProtocol = await resolver.resolve({
    tx: 0x70d, rx: 0x777, canProtocol: 8, timeoutMs: 10,
  });
  ok('different CAN protocol does not hit cache', otherProtocol.cacheHit === false,
    JSON.stringify(otherProtocol));

  resolver.resetConnection();
  transport.state.canProtocol = 6;
  const afterReset = await resolver.resolve({
    tx: 0x70d, rx: 0x777, canProtocol: 6, timeoutMs: 10,
  });
  ok('resetConnection invalidates every prior scope', afterReset.cacheHit === false,
    JSON.stringify(afterReset));

  const freshTransport = makeTransport({
    tx: 0x70d,
    rx: 0x777,
    replies: [posUds],
  });
  const freshResolver = new ProtocolResolver(freshTransport);
  const fresh = await freshResolver.resolve({
    tx: 0x70d, rx: 0x777, canProtocol: 6, timeoutMs: 10,
  });
  ok('new resolver starts with no shared cache', fresh.cacheHit === false);

  const mismatchTransport = makeTransport({ replies: [posKwp] });
  const mismatchResolver = new ProtocolResolver(mismatchTransport);
  const mismatch = await mismatchResolver.resolve({
    tx: 0x70d, rx: 0x777, canProtocol: 6, timeoutMs: 10,
  });
  ok('requested scope must match live transport before any frame is sent',
    mismatch.family === null && mismatch.evidenceType === 'unresolved'
      && mismatchTransport.state.calls.length === 0,
    JSON.stringify(mismatch));

  const allCommands = transport.state.calls.map((call) => call.command);
  ok('resolver emitted only whitelisted identity probes',
    allCommands.every((command) => PROTOCOL_PROBES.some((probe) => probe.command === command)),
    JSON.stringify(allCommands));
  ok('no write-class service appears in protocol probe definitions',
    PROTOCOL_PROBES.every((probe) => !/^(2E|2F|31|3B)/i.test(probe.command)),
    JSON.stringify(PROTOCOL_PROBES));

  const compactSeedTransport = makeTransport({ replies: [posKwp] });
  const compactSeedResolver = new ProtocolResolver(compactSeedTransport);
  ok('LinkDoctor compact raw response seeds the exact positive family',
    compactSeedResolver.seed({
      tx: 0x7e0,
      rx: 0x7e8,
      protocol: 6,
      family: 'kwp',
      command: '1A9F',
      raw: '7E8055A9F50323030',
    }) === true);
  const compactSeed = await compactSeedResolver.resolve({
    tx: 0x7e0, rx: 0x7e8, canProtocol: 6, timeoutMs: 10,
  });
  ok('seeded compact response is used as scoped cache evidence',
    compactSeed.cacheHit === true && compactSeed.family === 'kwp'
      && JSON.stringify(compactSeedTransport.state.calls.map((call) => call.command))
        === '["1A9F"]',
    JSON.stringify(compactSeed));
}

console.log(`\n===== protocol resolver: ${passed} passed / 0 failed =====`);
console.log('PROTOCOL_RESOLVER_PASS');
