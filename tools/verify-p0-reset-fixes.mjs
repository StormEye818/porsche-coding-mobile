#!/usr/bin/env node
/**
 * P0 reset-audit regression.
 *
 * These assertions intentionally exercise the production code paths that the
 * 2026-12-15 zero-based audit found unsafe. They must fail before the fixes.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Coder } from '../src/coder.js';
import { injectField, fieldInRange } from '../src/schema.js';
import { pickVariant, makeProvider } from '../src/seedkey.js';
import { makeResolverProvider } from '../src/seedkey-resolver.js';
import {
  WRITE_GATE,
  writeProfileFromAlignment,
} from '../src/write-alignment.js';

let passed = 0;
const ok = (name, condition, detail = '') => {
  if (!condition) {
    console.error(`FAIL  ${name}${detail ? ` — ${detail}` : ''}`);
    process.exitCode = 1;
    return;
  }
  passed++;
  console.log(`  ok   ${name}${detail ? ` — ${detail}` : ''}`);
};

const fakeElm = () => {
  const calls = [];
  return {
    mock: false,
    calls,
    async cmd(hex) {
      calls.push(hex);
      return /^AT/.test(hex) ? 'OK' : 'NO DATA';
    },
  };
};
const coder = () => new Coder(fakeElm(), { tx: 0x7e0, rx: 0x7e8, ecuName: 'P0', verbose: false });
const field8 = { byte: 0, bit: 0, bitsize: 8, min: 0, max: 255, kind: 'number', name: 'u8' };
const APP_SRC = readFileSync(new URL('../src/app.js', import.meta.url), 'utf8');
// P0-02 之后：测试里要「可写」的 provider 必须来自 manifest 绑定工厂，
// 裸对象 {verified:true} 不再能通过 seedKeyProviderVerified()。mode 0x05 有
// 包内 SO 字节签名 + 落盘可复算向量，是生产同一条工厂路径。
const verifiedProvider = () => makeResolverProvider(0x05, { ecuId: null });

// P0-03: impossible values must fail before any mutation/wire operation.
{
  ok('P0_RANGE 255 accepted by representability check', fieldInRange(field8, 255));
  ok('P0_RANGE 256 is representability failure', !fieldInRange(field8, 256));
  ok('P0_RANGE injectField rejects 256', injectField([0x12], field8, 256) === null);
  ok('P0_RANGE injectField rejects -1', injectField([0x12], field8, -1) === null);

  const c = coder();
  c.diagProfile = { verified: true, reason: 'test' };
  c.writeRelease = true;
  c.seedKeyProvider = verifiedProvider();
  let err = null;
  try {
    await c.applyChange({
      id: 'range', name: 'u8', lid: 1, readSid: 0x21, writeSid: 0x3b,
      ...field8,
    }, 256, { dryRun: false });
  } catch (e) {
    err = e;
  }
  ok('P0_RANGE Coder rejects impossible value', /超出|范围|表示|range/i.test(String(err?.message || '')),
    String(err?.message || ''));
  ok('P0_RANGE Coder rejects before sending diagnostic frames',
    c.elm.calls.filter((x) => !/^AT/i.test(x)).length === 0,
    JSON.stringify(c.elm.calls));
}

// P0-02: only an explicitly verified provider may reach security access.
{
  const seed = await import('../src/seedkey.js');
  const canWrite = seed.seedKeyProviderVerified;
  ok('P0_SEEDKEY verified helper exists', typeof canWrite === 'function');
  if (typeof canWrite === 'function') {
    const verified = verifiedProvider();
    const unverifiedExact = makeProvider(pickVariant('EPB'));
    const unverifiedAlias = makeProvider(pickVariant('BV_Allrad'));
    const forged = { ...verified, verified: true, calc: verified.calc };
    ok('P0_SEEDKEY manifest-bound provider accepted', canWrite(verified) === true);
    ok('P0_SEEDKEY forged plain verified:true rejected', canWrite(forged) === false);
    ok('P0_SEEDKEY self-reported makeProvider(verified:true) rejected',
      canWrite(makeProvider({ variant: '9x7GW', algo: 'A', verified: true })) === false);
    ok('P0_SEEDKEY exact unverified provider rejected',
      unverifiedExact.verified === false && canWrite(unverifiedExact) === false);
    ok('P0_SEEDKEY alias unverified provider rejected',
      unverifiedAlias.variantSource === 'alias' && canWrite(unverifiedAlias) === false);
  }

  const c = coder();
  c.diagProfile = { verified: true, reason: 'test' };
  c.writeRelease = true;   // 越过 coding 发布闸，单独验证 provider 证明闸。
  c.seedKeyProvider = makeProvider(pickVariant('EPB'));
  let err = null;
  try {
    await c.securityAccessEx({ level: 0x09, kwp: false, domain: 'coding' });
  } catch (e) {
    err = e;
  }
  ok('P0_SEEDKEY Coder rejects unverified provider', /未验证|verified/i.test(String(err?.message || '')),
    String(err?.message || ''));
  ok('P0_SEEDKEY Coder sends no seed request',
    c.elm.calls.filter((x) => /^(17|27)/i.test(x)).length === 0,
    JSON.stringify(c.elm.calls));
}

// Phase 0 stop-loss: real transports must not emit write-class frames until
// the remaining full-chain audit findings have a release decision.
{
  const c = coder();
  c.diagProfile = { verified: true, reason: 'test' };
  c.seedKeyProvider = verifiedProvider();
  const attempts = [
    ['security', () => c.securityAccessEx({ level: 0x09, kwp: false }), /^(17|27)/i],
    ['write', () => c.uds('2E002100'), /^2E/i],
    ['routine', () => c.uds('31010300'), /^31/i],
    ['io', () => c.uds('2F010103'), /^2F/i],
    ['clear', () => c.uds('14FF00'), /^14/i],
  ];
  let denied = 0;
  for (const [name, run, re] of attempts) {
    let message = '';
    try { await run(); } catch (e) { message = String(e?.message || e); }
    if (/写发布闸/.test(message) && c.elm.calls.filter((x) => re.test(x)).length === 0) denied++;
    else console.error(`  FAIL write hold ${name}: message=${message} calls=${JSON.stringify(c.elm.calls)}`);
  }
  ok('P0_HOLD default real transport blocks every write-class SID before the wire',
    denied === attempts.length, `${denied}/${attempts.length}`);
}

// P0-04: a static snapshot must not authorize a runtime write profile.
{
  let wa;
  try { wa = await import('../src/write-alignment.js'); } catch { wa = null; }
  const validator = await import('../src/write-runtime-proof.js').catch(() => null);
  ok('P0_WRITE runtime proof module exists', validator !== null);
  ok('P0_WRITE profile cannot be granted without a current runtime proof',
    typeof wa?.clearRuntimeWriteProof === 'function'
      && (() => {
        wa.clearRuntimeWriteProof();
        const old = WRITE_GATE.mode;
        try {
          if (typeof wa.setWriteGateMode === 'function') wa.setWriteGateMode('aligned');
          const p = writeProfileFromAlignment(
            { label: 'ECM/DME(发动机控制模块)', modules: ['DME_BDE_Continental'] },
            'Cayman（981）', { tx: 0x7e0, rx: 0x7e8 }, 'kwp');
          return p?.verified === false;
        } finally {
          if (typeof wa.setWriteGateMode === 'function') wa.setWriteGateMode(old);
        }
      })());
  if (wa?.setRuntimeWriteProof && wa?.clearRuntimeWriteProof) {
    wa.clearRuntimeWriteProof();
    const staticSnapshot = wa.WRITE_ALIGNMENT;
    const forged = {
      verified: true,
      checks: staticSnapshot.checks,
      frames: {
        kwp: staticSnapshot.measuredKwp,
        uds: staticSnapshot.measuredUds,
      },
      generatedAt: Date.now(),
    };
    const accepted = wa.setRuntimeWriteProof(forged);
    const old = WRITE_GATE.mode;
    let granted = true;
    try {
      wa.setWriteGateMode('aligned');
      granted = writeProfileFromAlignment(
        { label: 'ECM/DME(发动机控制模块)', modules: ['DME_BDE_Continental'] },
        'Cayman（981）', { tx: 0x7e0, rx: 0x7e8 }, 'kwp').verified;
    } finally {
      wa.clearRuntimeWriteProof();
      wa.setWriteGateMode(old);
    }
    ok('P0_WRITE static snapshot and reconstructed proof cannot authorize writes',
      accepted === false && granted === false,
      JSON.stringify({ accepted, granted }));
  }

  if (validator?.verifyWriteBehaviorRuntime) {
    const proof = await validator.verifyWriteBehaviorRuntime();
    ok('P0_WRITE current Coder actually passes proof run',
      proof?.verified === true && Array.isArray(proof.checks) && proof.checks.length === 13,
      `checks=${proof?.checks?.length}`);
    wa.setRuntimeWriteProof(proof);
    const old = WRITE_GATE.mode;
    try {
      wa.setWriteGateMode('aligned');
      const p = writeProfileFromAlignment(
        { label: 'ECM/DME(发动机控制模块)', modules: ['DME_BDE_Continental'] },
        'Cayman（981）', { tx: 0x7e0, rx: 0x7e8 }, 'kwp');
      ok('P0_WRITE verified current behavior grants aligned profile', p?.verified === true, p?.reason || '');
    } finally {
      wa.setWriteGateMode(old);
      wa.clearRuntimeWriteProof();
    }
  }
}

// P0-01: ambiguous read-back must not synthesize a default selected variant.
{
  const variant = await import('../src/variant.js');
  const decide = variant.selectVariantAfterRead;
  ok('P0_VARIANT read-back decision helper exists', typeof decide === 'function');
  if (typeof decide === 'function') {
    const same = decide({ sameMap: true, fitNames: [], defaultValue: 'A_BaseSys' });
    ok('P0_VARIANT identical maps may use one equivalent default',
      same?.select === 'A_BaseSys' && same?.source === 'allVariantsIdentical');
    const one = decide({ sameMap: false, fitNames: ['A_2'], defaultValue: 'A_BaseSys' });
    ok('P0_VARIANT unique fit may select the fitted variant',
      one?.select === 'A_2' && one?.source === 'uniqueReadFit');
    const none = decide({ sameMap: false, fitNames: [], defaultValue: 'A_BaseSys' });
    ok('P0_VARIANT zero fits stays unresolved', none?.select === null && none?.unresolved === true);
    const many = decide({ sameMap: false, fitNames: ['A_1', 'A_2'], defaultValue: 'A_BaseSys' });
    ok('P0_VARIANT ambiguous fits stay unresolved', many?.select === null && many?.unresolved === true);
  }

  const settleStart = APP_SRC.indexOf('const mod = activeMod, mi = activeMi;');
  const settleEnd = settleStart >= 0
    ? APP_SRC.indexOf('// 地址资格来自本次地址绑定/身份证据', settleStart)
    : -1;
  const settleSrc = settleStart >= 0 && settleEnd > settleStart
    ? APP_SRC.slice(settleStart, settleEnd)
    : '';
  ok('P0_VARIANT terminal settlement block is executable', settleSrc.length > 0,
    `bytes=${settleSrc.length}`);

  const settle = async (state) => {
    const fn = new Function(
      'state', 'activeMod', 'activeMi', 'cat', 'simMode', 'variantMapsIdentical',
      'loadVariantItems', 'variantFitsBlocks', 'selectVariantAfterRead', 'autoPickVariant',
      'currentBlocks', 'log', 'IDV_BLOCKING',
      `return (async () => { ${settleSrc}; return state; })();`,
    );
    return fn(
      state,
      'BCM_hinten',
      { variants: [{ name: 'A_1', file: 'A_1.json' }, { name: 'A_2', file: 'A_2.json' }] },
      { slug: 'Cayman_981_' },
      false,
      async () => true,
      async () => [],
      () => false,
      variant.selectVariantAfterRead,
      () => ({ name: 'A_1', how: '未识别（不自动兜底）' }),
      {},
      () => {},
      new Set(['mismatch', 'truncated', 'unknown']),
    );
  };

  if (settleSrc) {
    for (const state of [
      {
        identityUnresolved: false,
        identityVerdict: { verdict: 'mismatch' },
        selectedVariant: {},
        multiVariantModules: new Set(['BCM_hinten']),
      },
      {
        identityUnresolved: true,
        identityVerdict: null,
        selectedVariant: {},
        multiVariantModules: new Set(['BCM_hinten']),
      },
    ]) {
      const after = await settle(state);
      ok('P0_VARIANT blocked identity cannot auto-select an identical-map default',
        after.selectedVariant.BCM_hinten === undefined && after.identityUnresolved === true,
        JSON.stringify({ selectedVariant: after.selectedVariant, identityUnresolved: after.identityUnresolved }));
    }
  }
}

console.log(`\n===== P0 reset fixes：${passed} 通过 / ${process.exitCode ? 1 : 0} 失败 =====`);
