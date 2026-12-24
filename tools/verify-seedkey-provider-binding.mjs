#!/usr/bin/env node
/**
 * Falsifiable gate for Issue #8 / P0-02 — seed/key provider 包内字节绑定。
 *
 * Positive: a provider minted from a manifest binding is accepted and its
 * calc reproduces the landed oracle vectors.
 *
 * Negative (each must be rejected / throw, otherwise this gate exits 1):
 *   1. forged `verified:true` plain object (even with all manifest fields copied)
 *   2. calc that returns the wrong key
 *   3. seed width outside the manifest declaration
 *   4. tampered function-byte signature
 *   5. tampered vector
 *   6. tampered manifest digest / artifact hash
 *
 * Extra assertions: all DRIVELINKS-used modes and mode 0x1D states are bound;
 * missing/conflicting/unknown states and legacy makeProvider remain fail-closed;
 * the embedded runtime table matches the checked-in manifest entry by entry.
 */
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  mintBoundProvider,
  seedKeyProviderVerified,
  makeProvider,
  SEEDKEY_PROVIDER_BINDINGS,
} from '../src/seedkey.js';
import { computeVariantKey } from '../src/seedkey-registry.js';
import { makeResolverProvider, resolveKey, resolveRuntimeState } from '../src/seedkey-resolver.js';
import { nativeFile } from './reference-paths.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');
const MANIFEST_PATH = join(HERE, 'seedkey-provider-manifest.json');
const SO_PATH = process.env.PORSCHE_SEEDKEY_SO
  || nativeFile('PORSCHE_ENTERSYSPASSWORD.so', { required: true });

let passed = 0;
const failures = [];
function check(name, condition, detail = '') {
  if (condition) {
    passed++;
    console.log(`  ok   ${name}${detail ? ` — ${detail}` : ''}`);
  } else {
    failures.push(name);
    console.error(`  FAIL ${name}${detail ? ` — ${detail}` : ''}`);
  }
}
function mustThrow(name, fn, matcher = /./) {
  try {
    fn();
    check(name, false, '没有抛错/没有被拒绝');
  } catch (e) {
    check(name, matcher.test(String(e?.message || e)), String(e?.message || e).slice(0, 140));
  }
}

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');
const hexToBytes = (hex) => Uint8Array.from(Buffer.from(hex, 'hex'));
const bytesToHex = (bytes) => Buffer.from(bytes).toString('hex').toLowerCase();
function stableStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  return `{${Object.keys(value).sort()
    .map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(',')}}`;
}
function manifestDigest(m) {
  return sha256(stableStringify({
    schema: m.schema,
    artifact: { sha256: m.artifact.sha256, size: m.artifact.size },
    providers: m.providers,
  }));
}

const manifest = JSON.parse(readFileSync(MANIFEST_PATH, 'utf8'));
const so = readFileSync(SO_PATH);
const oracle = JSON.parse(readFileSync(join(HERE, 'seedkey-so-oracle-vectors.json'), 'utf8'));

/** Independent recomputation of the manifest's own claims (no build-script reuse). */
function manifestClaimsHold(m, artifactBytes) {
  if (m.bindingDigest !== manifestDigest(m)) return false;
  if (m.artifact.sha256 !== sha256(artifactBytes)) return false;
  if (m.artifact.size !== artifactBytes.length) return false;
  for (const p of m.providers) {
    if (!p.verified) return false;
    const off = Number.parseInt(p.fileOffset, 16);
    const len = p.functionLength | 0;
    if (!Number.isInteger(off) || !Number.isInteger(len) || len <= 0) return false;
    if (off + len > artifactBytes.length) return false;
    if (p.functionBytesSha256 !== sha256(artifactBytes.subarray(off, off + len))) return false;
    if (p.artifactSha256 !== sha256(artifactBytes)) return false;
    if (!p.vectors.length) return false;
    for (const v of p.vectors) {
      const seed = hexToBytes(v.seed);
      if (!p.seedWidths.includes(seed.length)) return false;
      if (hexToBytes(v.key).length !== p.outLen) return false;
      let out;
      if (p.algoKind === 'asap-variant') {
        out = computeVariantKey(p.params.variantId, seed).key;
      } else if (p.algoKind === 'mode-dispatch') {
        const word = ((seed[0] << 24) | (seed[1] << 16) | (seed[2] << 8) | seed[3]) >>> 0;
        const r = resolveKey(p.params.mode, word, {});
        const k = r.key >>> 0;
        out = Uint8Array.of((k >>> 24) & 0xff, (k >>> 16) & 0xff, (k >>> 8) & 0xff, k & 0xff);
      } else if (p.algoKind === 'mode-dispatch-state') {
        if (p.params?.mode !== 0x1d || !Number.isInteger(p.params?.state)) return false;
        const word = ((seed[0] << 24) | (seed[1] << 16) | (seed[2] << 8) | seed[3]) >>> 0;
        const r = resolveKey(0x1d, word, { state: p.params.state });
        const k = r.key >>> 0;
        out = Uint8Array.of((k >>> 24) & 0xff, (k >>> 16) & 0xff, (k >>> 8) & 0xff, k & 0xff);
      } else {
        return false;
      }
      if (bytesToHex(out) !== v.key.toLowerCase()) return false;
    }
  }
  return true;
}

// ── Positive ──────────────────────────────────────────────────────────────────
console.log('--- 正例：manifest 与受控工厂 ---');
check('manifest 结构完整（有 providers / 绑定摘要）',
  Array.isArray(manifest.providers) && manifest.providers.length > 0
  && /^[0-9a-f]{64}$/.test(manifest.bindingDigest || ''),
  `providers=${manifest.providers?.length}`);
check('manifest 全部字节/向量/摘要声明成立', manifestClaimsHold(manifest, so));
check('manifest 向量来自 SO 机器码 Unicorn 重放',
  oracle.artifact?.sha256 === manifest.artifact.sha256
    && oracle.artifact?.size === manifest.artifact.size
    && oracle.providers && Object.keys(oracle.providers).length === manifest.providers.length
    && manifest.providers.every((p) => {
      const row = oracle.providers?.[p.id];
      return row && Array.isArray(row.vectors)
        && row.vectors.length === p.vectors.length
        && row.vectors.every((v, i) => v.seed.toLowerCase() === p.vectors[i].seed.toLowerCase()
          && v.key.toLowerCase() === p.vectors[i].key.toLowerCase())
        && ['unicorn-so-replay', 'unicorn-so-replay-security-model-state'].includes(p.oracle?.kind);
    }),
  `oracle providers=${Object.keys(oracle.providers || {}).length}`);
check('运行时绑定表与 manifest 逐条一致',
  SEEDKEY_PROVIDER_BINDINGS.bindingDigest === manifest.bindingDigest
  && SEEDKEY_PROVIDER_BINDINGS.providers.length === manifest.providers.length
  && manifest.providers.every((p, i) => {
    const b = SEEDKEY_PROVIDER_BINDINGS.providers[i];
    return b && b.id === p.id && b.functionBytesSha256 === p.functionBytesSha256
      && JSON.stringify(b.vectors) === JSON.stringify(p.vectors);
  }));

const drivelinks = JSON.parse(readFileSync(join(ROOT, 'data', 'drivelinks.json'), 'utf8'));
const dlRows = Object.values(drivelinks.ecu || {}).flatMap((arr) => arr || []);
const usedModes = [...new Set(dlRows
  .map((r) => Number(r.mode))
  .filter((m) => Number.isInteger(m) && m !== 0 && m !== 0x1d))].sort((a, b) => a - b);
const states1d = [...new Set(dlRows
  .filter((r) => Number(r.mode) === 0x1d && Number.isInteger(Number(r.state)))
  .map((r) => Number(r.state) >>> 0))].sort((a, b) => a - b);
const modeProviders = manifest.providers.filter((p) => p.algoKind === 'mode-dispatch');
const stateProviders = manifest.providers.filter((p) => p.algoKind === 'mode-dispatch-state');
check('DRIVELINKS 使用的全部 mode 均有包内向量 provider',
  usedModes.length === 57 && usedModes.every((m) => modeProviders.some((p) => p.params?.mode === m)),
  `usedModes=${usedModes.length} modeProviders=${modeProviders.length}`);
check('DRIVELINKS mode 0x1D 的全部 state 均独立绑定',
  states1d.length === 3 && states1d.every((s) => stateProviders.some((p) => p.params?.state === s
    && p.id === `mode:0x1d:state:0x${s.toString(16)}`)),
  `states=${states1d.map((s) => '0x' + s.toString(16)).join('/')}`);
check('mode 0x1D state provider 与运行时工厂一致',
  states1d.every((s) => {
    const p = makeResolverProvider(0x1d, { state: s });
    return seedKeyProviderVerified(p) === true && p.state === s
      && p.id === `mode:0x1d:state:0x${s.toString(16)}`;
  }));
check('mode 0x2c/0x36 使用 SO 对拍后的 XOR_CONST_POST',
  [0x2c, 0x36].every((m) => {
    const p = makeResolverProvider(m, {});
    return seedKeyProviderVerified(p) === true
      && bytesToHex(p.calc(hexToBytes('12345678'), 0x09)) === '4af151e7';
  }));
check('algo:A/9x7GW 与 algo:B/9x7GW 仍保持 fail-closed',
  manifest.unverifiable.some((x) => x.id === 'algo:A/9x7GW')
  && manifest.unverifiable.some((x) => x.id === 'algo:B/9x7GW')
  && !manifest.unverifiable.some((x) => x.id === 'mode:0x1d'),
  manifest.unverifiable.map((x) => x.id).join(','));
check('mode 0x1D state 缺失/冲突拒绝解析',
  resolveRuntimeState([{ mode: 0x1d, state: 6333 }, { mode: 0x1d, state: 6333 }]).state === 6333
  && resolveRuntimeState([{ mode: 0x1d, state: 6333 }, { mode: 0x1d, state: 25149 }]).ok === false
  && resolveRuntimeState([{ mode: 0x1d }]).ok === false);
check('app.js 把 DRIVELINKS state 传入 provider，并在 0x1D 失败时禁止名字回落',
  /resolveRuntimeState\(hit\)/.test(readFileSync(join(ROOT, 'src', 'app.js'), 'utf8'))
  && /makeResolverProvider\(mode, modeCtx\)/.test(readFileSync(join(ROOT, 'src', 'app.js'), 'utf8'))
  && /skipNameFallback = true/.test(readFileSync(join(ROOT, 'src', 'app.js'), 'utf8')));

const modeBinding = manifest.providers.find((p) => p.id === 'mode:0x5');
check('正向样本 mode:0x5 存在', Boolean(modeBinding));
const modeCalc = (seed) => {
  const s = ((seed[0] << 24) | (seed[1] << 16) | (seed[2] << 8) | seed[3]) >>> 0;
  const r = resolveKey(5, s, {});
  const k = r.key >>> 0;
  return Uint8Array.of((k >>> 24) & 0xff, (k >>> 16) & 0xff, (k >>> 8) & 0xff, k & 0xff);
};
const positive = mintBoundProvider('mode:0x5', modeCalc, { name: 'binding-gate-positive' });
check('受控工厂铸造的 provider 被 seedKeyProviderVerified 接受',
  seedKeyProviderVerified(positive) === true, positive.id);
check('现场 calc 与 oracle 向量一致（12345678 → 3f36fdc3）',
  bytesToHex(positive.calc(hexToBytes('12345678'), 0x09)) === '3f36fdc3');

const asapBinding = manifest.providers.find((p) => p.id === 'asap:_NEW9x1BKE');
check('正向样本 asap:_NEW9x1BKE 存在', Boolean(asapBinding));
if (asapBinding) {
  const asapCalc = (seed) => computeVariantKey(asapBinding.params.variantId, seed).key;
  const asapProvider = mintBoundProvider(asapBinding.id, asapCalc);
  check('ASAP 变体 provider 通过绑定校验', seedKeyProviderVerified(asapProvider) === true);
}

// ── Negative 1: forged plain object ─────────────────────────────────────────
console.log('--- 反例 1：伪造 verified:true / 复制全部 manifest 字段 ---');
const forged = {
  ...positive,
  verified: true,
  artifactSha256: positive.artifactSha256,
  functionBytesSha256: positive.functionBytesSha256,
  seedWidths: [...positive.seedWidths],
  calc: modeCalc,
};
check('伪造 verified:true 的普通对象被拒绝', seedKeyProviderVerified(forged) === false);
check('把 brand 以外的字段全部复制也不能伪造',
  seedKeyProviderVerified(JSON.parse(JSON.stringify(positive))) === false);
check('verified:false 的 provider 被拒绝',
  seedKeyProviderVerified({ ...positive, verified: false }) === false);

// ── Negative 2: wrong calc ───────────────────────────────────────────────────
console.log('--- 反例 2：错误的 calc ---');
mustThrow('错误 calc 无法铸造 provider',
  () => mintBoundProvider('mode:0x5', () => Uint8Array.of(0, 0, 0, 0)),
  /向量不一致|不一致/);
let flipFlop = 0;
const flakyCalc = (seed) => {
  flipFlop++;
  // 前几条向量按真值返回，铸造成功；之后故意返回错 key，验证时必须被抓。
  if (flipFlop > modeBinding.vectors.length) return Uint8Array.of(0xde, 0xad, 0xbe, 0xef);
  return modeCalc(seed);
};
const flaky = mintBoundProvider('mode:0x5', flakyCalc);
check('铸造后 calc 被换成错误的也被 seedKeyProviderVerified 现场拒绝',
  seedKeyProviderVerified(flaky) === false);

// ── Negative 3: wrong seed width ─────────────────────────────────────────────
console.log('--- 反例 3：错误 seed 宽度 ---');
mustThrow('3 字节 seed 在 provider 闸门被拒',
  () => positive.calc(Uint8Array.of(1, 2, 3), 0x09), /宽度/);
mustThrow('宽度不在 manifest 声明的 calc 无法铸造',
  () => mintBoundProvider('asap:_NEW9x1BKE', (seed) => {
    if (seed.length !== 2) throw new Error('只支持 2 字节 seed');
    return Uint8Array.of(0, 0);
  }), /向量不一致|不一致/);
check('0x1D 缺 state / 未知 state 保持未绑定（拒写）',
  seedKeyProviderVerified(makeResolverProvider(0x1D, { ecuId: null })) === false
  && seedKeyProviderVerified(makeResolverProvider(0x1D, { state: 0xdeadbeef })) === false);
check('makeProvider 旧调用不再自报可写',
  makeProvider({ variant: '9x7GW', algo: 'A' }).verified === false
  && seedKeyProviderVerified(makeProvider({ variant: '9x7GW', algo: 'A' })) === false
  && seedKeyProviderVerified(makeProvider({ variant: '9x7GW', algo: 'B' })) === false);

// ── Negative 4-6: tampered manifest copies ──────────────────────────────────
console.log('--- 反例 4/5/6：篡改函数字节签名 / 向量 / manifest ---');
const cloneManifest = () => JSON.parse(JSON.stringify(manifest));
{
  const bad = cloneManifest();
  bad.providers[0].functionBytesSha256 = '0'.repeat(64);
  check('篡改 functionBytesSha256 被 manifest 自检拒绝', !manifestClaimsHold(bad, so));
}
{
  const bad = cloneManifest();
  bad.providers[0].vectors[0].key = 'ffffffff';
  check('篡改向量输出被 manifest 自检拒绝', !manifestClaimsHold(bad, so));
}
{
  const bad = cloneManifest();
  bad.artifact.sha256 = 'f'.repeat(64);
  check('篡改 artifactSha256 被 manifest 自检拒绝', !manifestClaimsHold(bad, so));
}
{
  const bad = cloneManifest();
  bad.bindingDigest = 'a'.repeat(64);
  check('篡改 bindingDigest 被 manifest 自检拒绝', !manifestClaimsHold(bad, so));
}

const item4 = JSON.parse(readFileSync(join(
  ROOT, 'docs', 'audits', '2026-12-24-item4-protocol-security-evidence.json'), 'utf8'));
check('item-4 协议/安全账本逐 provider 登记且摘要一致',
  item4.summary.providers === manifest.providers.length
    && item4.summary.providerVectors === manifest.providers.reduce((n, p) => n + p.vectors.length, 0)
    && item4.manifestBindingDigest === manifest.bindingDigest
    && item4.providers.every((p, i) => p.id === manifest.providers[i].id
      && p.vectorCount === manifest.providers[i].vectors.length
      && p.verified === manifest.providers[i].verified),
  `providers=${item4.summary.providers} vectors=${item4.summary.providerVectors}`);

const summary = `===== seed/key provider 字节绑定：${passed} 通过 / ${failures.length} 失败 =====`;
if (failures.length) {
  console.error(summary);
  console.error(`失败项：${failures.join(' | ')}`);
  process.exitCode = 1;
} else {
  console.log(summary);
}
