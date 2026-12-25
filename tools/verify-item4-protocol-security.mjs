#!/usr/bin/env node
/** Verify the item-4 raw routing/session/provider ledger and runtime guards. */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { Coder } from '../src/coder.js';
import {
  OEM_ENTER_SEQ_BY_SYSID, OEM_SESSION_BY_SYSID, oemSessionFor,
} from '../src/oem-session-table.js';
import {
  oemEnterSequences, oemIsSessionless, selectOemSequence,
} from '../src/oem-enter-frames.js';
import { selectAddrRows } from '../src/sweep.js';
import {
  mintBoundProvider, SEEDKEY_PROVIDER_BINDINGS, seedKeyProviderVerified,
} from '../src/seedkey.js';
import { computeVariantKey } from '../src/seedkey-registry.js';
import { resolveKey, resolveRuntimeState } from '../src/seedkey-resolver.js';
import { nativeFile, referenceFile } from './reference-paths.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const read = (rel) => readFileSync(join(ROOT, rel));
const readJson = (rel) => JSON.parse(read(rel).toString('utf8'));
const sha = (buf) => createHash('sha256').update(buf).digest('hex');
const hexBytes = (hex) => Uint8Array.from(Buffer.from(hex, 'hex'));

const evidence = readJson('docs/audits/2026-12-24-item4-protocol-security-evidence.json');
const routing = readJson('data/sysdata-routing.json');
const comm = readJson('data/sysdata-comm.json');
const bind = readJson('data/bind-plan.json');
const manifest = readJson('tools/seedkey-provider-manifest.json');
const oracle = readJson('tools/seedkey-so-oracle-vectors.json');

let pass = 0;
const ok = (name, cond, detail = '') => {
  assert.ok(cond, `${name}${detail ? ` — ${detail}` : ''}`);
  pass += 1;
  console.log(`  ok   ${name}${detail ? ` — ${detail}` : ''}`);
};

/* Source and consumer hashes are recomputed from the actual bytes. */
const sourceFiles = {
  'PORSCHE_SYS_DATA.BIN': referenceFile('decoded', 'PORSCHE_SYS_DATA.BIN'),
  'GAG_COMMAND.GAG.bin': referenceFile('decoded', 'GAG_COMMAND.GAG.bin'),
  'libPORSCHE_ENTERSYSPASSWORD.so': nativeFile('PORSCHE_ENTERSYSPASSWORD.so', { required: true }),
};
ok('账本三个原始来源字节哈希可复算', Object.entries(sourceFiles).every(([name, file]) => {
  const bytes = readFileSync(file);
  const row = evidence.sourceArtifacts[name];
  return row && row.bytes === bytes.length && row.sha256 === sha(bytes);
}), Object.keys(sourceFiles).join('/'));
for (const [rel, digest] of Object.entries(evidence.consumerArtifacts || {})) {
  assert.equal(sha(read(rel)), digest, `consumer artifact hash drifted: ${rel}`);
}
ok('五个消费产物的落盘哈希与账本一致', Object.keys(evidence.consumerArtifacts).length === 5);

/* Raw table totals and classifications. */
const summary = evidence.summary;
ok('路由 721 条/110 owner 且静态地址 457 对/451 ECU',
  summary.routeRecords === 721 && summary.routeOwners === 110
    && summary.bindStaticPairs === 457 && summary.bindStaticPairEcu === 451,
  JSON.stringify(summary.classification));
ok('comm 805 ECU/874 记录/3350 命令与 506 唯一 cat10 对闭合',
  summary.commEcu === 805 && summary.commBlocks === 874
    && summary.commCommandHits === 3350 && summary.cat10PairsUnique === 506,
  `cat10Raw=${summary.cat10PairsRaw} cat10Ecu=${summary.cat10Ecu}`);
ok('bind-plan 625 ECU 全部进入逐 ECU 账本',
  summary.bindPlanEcu === 625 && summary.ledgerEcu === 805
    && evidence.ledger.length === 805);
ok('逐 ECU 分类仅含 verified/placeholder/unproven',
  evidence.ledger.every((row) => ['verified', 'placeholder', 'unproven'].includes(row.classification))
    && summary.classification.verified === 451
    && summary.classification.placeholder + summary.classification.unproven === 354);
ok('仅含 0x10 会话帧的 cat=0x30 子记录提供 45 条探针地址对，其中 39 条无 cat10 替代项',
  summary.cat30EnterPairsUnique === 45 && summary.cat30EnterEcu === 45
    && new Set(evidence.cat30EnterPairs.map((p) => `${p.sysId}:${p.tx}/${p.rx}`)).size === 45
    && Object.values(bind.ecu || {}).filter((e) => (e.provenance || []).some(
      (p) => p.provenance === 'commCat30-enterPair')).length === 39);

/* Routing JSON consumer is byte-equivalent to the independent raw scan. */
const evRoutes = evidence.routing.records.map((r) => ({
  off: r.off, owner: r.owner, sig: `${r.sigA.toString(16).padStart(2, '0').toUpperCase()} ${r.sigB.toString(16).padStart(2, '0').toUpperCase()}`,
  sel: r.sel, ff: r.ff, can: r.can, m: r.m,
}));
ok('sysdata-routing.json 每条记录与原始重扫双向相等',
  routing.records.length === evRoutes.length && routing.records.every((row, i) => {
    const want = evRoutes[i];
    return row.off === want.off && row.owner === want.owner && row.sig === want.sig
      && row.sel === want.sel && row.ff === want.ff && row.can === want.can && row.m === want.m;
  }));

/* Runtime session/sequence tables match the raw ledger. */
ok('运行时会话表 737、序列生成器 803、账本 805 ECU',
  Object.keys(OEM_SESSION_BY_SYSID).length === 737
    && Object.keys(OEM_ENTER_SEQ_BY_SYSID).length === 803
    && evidence.ledger.length === 805);
let sessionRows = 0;
let sequenceRows = 0;
let sequenceFrames = 0;
for (const row of evidence.ledger) {
  const sid = row.sysId;
  const sessions = row.comm.sessionFrames || [];
  const runtimeSession = oemSessionFor(sid);
  if (sessions.length) {
    sessionRows += 1;
    assert.equal(runtimeSession?.session, sessions[0].session, `${sid} session`);
    assert.equal(runtimeSession?.requireResponse, sessions[0].requireResponse, `${sid} flag`);
  } else {
    assert.equal(runtimeSession, null, `${sid} must not synthesize a session`);
  }
  const expected = row.comm.sequences || [];
  const actual = oemEnterSequences(sid);
  assert.equal(actual.length, expected.length, `${sid} sequence count`);
  if (expected.length) sequenceRows += 1;
  for (let i = 0; i < expected.length; i += 1) {
    assert.equal(actual[i].cat, expected[i].cat, `${sid} cat`);
    assert.equal(actual[i].tx, expected[i].tx, `${sid} tx`);
    assert.equal(actual[i].rx, expected[i].rx, `${sid} rx`);
    assert.equal(actual[i].frames.length, expected[i].frames.length, `${sid} frames`);
    for (let j = 0; j < expected[i].frames.length; j += 1) {
      const a = actual[i].frames[j];
      const e = expected[i].frames[j];
      assert.equal(a.flag, e.flag, `${sid} frame flag`);
      assert.equal(a.script, e.script, `${sid} script flag`);
      assert.equal(a.hex, e.payloadHex, `${sid} payload`);
      sequenceFrames += 1;
    }
  }
  if (sessions.length === 0 && expected.length) {
    assert.equal(oemIsSessionless(sid), true, `${sid} sessionless`);
  }
}
ok('805 ECU 的会话/序列/3350 帧与运行时逐项一致',
  sessionRows === 737 && sequenceRows === 803 && sequenceFrames === 3350);
const dmeCoding = selectOemSequence('0x0e01', 0x7e0, 0x89);
const dmeIdent = selectOemSequence('0x0e01', 0x7e0, 0x03);
ok('代表 ECU 按地址与会话选择不同原厂序列',
  dmeCoding?.frames.map((f) => f.hex).join(',') === '1089,1A9F,1089'
    && dmeIdent?.frames.map((f) => f.hex).join(',') === '3E00,22F19E,22F1A2,1003');

/* Static bind-plan pairs must exist as exact raw cat10 or cat30 session pairs. */
const rawBySid = new Map();
for (const pair of evidence.cat10Pairs) {
  const key = pair.sysId;
  if (!rawBySid.has(key)) rawBySid.set(key, new Set());
  rawBySid.get(key).add(`${pair.tx}:${pair.rx}`);
}
for (const pair of evidence.cat30EnterPairs) {
  const key = pair.sysId;
  if (!rawBySid.has(key)) rawBySid.set(key, new Set());
  rawBySid.get(key).add(`${pair.tx}:${pair.rx}`);
}
let staticPairsChecked = 0;
let runtimePairEcus = 0;
for (const row of evidence.ledger) {
  if (!(row.bindStaticPairs || []).length) continue;
  const runtime = selectAddrRows(bind, [row.sysId]);
  const runtimeSet = new Set(runtime.map((x) => `${x.tx}:${x.rx}`));
  assert.ok(runtime.length > 0, `${row.sysId} runtime rows missing`);
  const allowed = new Set(row.bindStaticPairs.map((x) => `${x.tx}:${x.rx}`));
  assert.ok([...runtimeSet].every((x) => allowed.has(x)), `${row.sysId} runtime picked a non-ledger pair`);
  runtimePairEcus += 1;
  for (const pair of row.bindStaticPairs) {
    staticPairsChecked += 1;
    assert.ok(rawBySid.get(row.sysId)?.has(`${pair.tx}:${pair.rx}`),
      `${row.sysId} raw cat10 pair missing ${pair.tx}/${pair.rx}`);
  }
}
ok('451 ECU 的 457 个静态 pair 均命中原始 comm 记录，运行时首轮只从这些 pair 选择',
  staticPairsChecked === 457 && runtimePairEcus === 451);

/* In-memory counterexamples: deleting the request key yields zero rows; a
 * wrong pair is detected by the raw ledger lookup before it reaches runtime. */
const e23Rows = selectAddrRows(bind, ['0x0e23']);
const mutated = JSON.parse(JSON.stringify(bind));
delete mutated.ecu['0x0e23'].requestKeys;
ok('删除 requestKeys 后 0x0e23 零行，不改动落盘数据',
  e23Rows.length > 0 && selectAddrRows(mutated, ['0x0e23']).length === 0);
const wrongPair = { tx: 0x7e8, rx: 0x7e0 };
ok('错地址 pair 不能命中 0x0e23 的原始 cat10 证据',
  !rawBySid.get('0x0e23')?.has(`${wrongPair.tx}:${wrongPair.rx}`));

/* Missing-session runtime counterexample. */
const fakeElm = (responses) => {
  const calls = [];
  return {
    mock: true,
    calls,
    async cmd(cmd) {
      calls.push(cmd);
      if (responses[cmd] !== undefined) return responses[cmd];
      return /^AT/i.test(cmd) ? 'OK' : 'NO DATA';
    },
  };
};
{
  const elm = fakeElm({ '1089': '7E8 02 50 89' });
  const coder = new Coder(elm, { tx: 0x7e0, rx: 0x7e8, ecuName: 'DME', verbose: false });
  await assert.rejects(() => coder.enterSessionFor('coding'),
    (e) => e.code === 'SESSION_EVIDENCE_MISSING');
  ok('无当前 ECU 会话证据时零诊断帧拒绝',
    elm.calls.length === 0 && oemSessionFor('0xdead') === null);
}

/* Provider matrix and runtime binding. */
ok('manifest/oracle 仍为 204 provider、1208 向量',
  manifest.providers.length === 204 && Object.keys(oracle.providers).length === 204
    && manifest.providers.reduce((n, p) => n + p.vectors.length, 0) === 1208);
const calcFor = (p) => {
  if (p.algoKind === 'asap-variant') {
    return (seed) => computeVariantKey(p.params.variantId, seed).key;
  }
  return (seed) => {
    const word = ((seed[0] << 24) | (seed[1] << 16) | (seed[2] << 8) | seed[3]) >>> 0;
    const r = resolveKey(p.params.mode, word,
      p.algoKind === 'mode-dispatch-state' ? { state: p.params.state } : {});
    const k = r.key >>> 0;
    return Uint8Array.of(k >>> 24, k >>> 16, k >>> 8, k & 0xff);
  };
};
let minted = 0;
for (const p of manifest.providers) {
  const provider = mintBoundProvider(p.id, calcFor(p));
  assert.equal(seedKeyProviderVerified(provider), true, `${p.id} runtime binding`);
  minted += 1;
}
ok('204 个 provider 均能从 manifest 铸造并通过现场向量复核', minted === 204);
ok('运行时绑定表与 manifest 条目/摘要一致',
  SEEDKEY_PROVIDER_BINDINGS.bindingDigest === manifest.bindingDigest
    && SEEDKEY_PROVIDER_BINDINGS.providers.length === 204);
const first = manifest.providers.find((p) => p.algoKind === 'asap-variant');
const firstCalc = calcFor(first);
assert.throws(() => mintBoundProvider(first.id, () => Uint8Array.of(0, 0, 0, 0)));
const goodProvider = mintBoundProvider(first.id, firstCalc);
const forged = { ...goodProvider, verified: true };
assert.throws(() => goodProvider.calc(Uint8Array.of(1, 2, 3), 0x09));
ok('伪造 verified、错误向量和错误 seed 宽度均拒绝',
  seedKeyProviderVerified(forged) === false
    && seedKeyProviderVerified(JSON.parse(JSON.stringify(goodProvider))) === false);
ok('0x1D 缺 state/冲突 state 保持未绑定',
  resolveRuntimeState([{ mode: 0x1d, state: 6333 }, { mode: 0x1d, state: 6333 }]).state === 6333
    && resolveRuntimeState([{ mode: 0x1d, state: 6333 }, { mode: 0x1d, state: 25149 }]).ok === false
    && resolveRuntimeState([{ mode: 0x1d }]).ok === false);
{
  const elm = fakeElm({});
  const coder = new Coder(elm, { tx: 0x7e0, rx: 0x7e8, ecuName: 'DME', verbose: false });
  coder.seedKeyProvider = forged;
  await assert.rejects(() => coder.securityAccessEx({ level: 0x09, domain: 'coding' }),
    /provider 未验证/);
  ok('未验证 provider 在安全访问前拒绝且零发帧', elm.calls.length === 0);
}

/* In-memory manifest tamper must not satisfy the claim checker. */
function stableStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  return `{${Object.keys(value).sort()
    .map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(',')}}`;
}
const manifestClaims = (m) => {
  const digestInput = {
    schema: m.schema,
    artifact: { sha256: m.artifact.sha256, size: m.artifact.size },
    providers: m.providers,
  };
  return sha(Buffer.from(stableStringify(digestInput), 'utf8')) === m.bindingDigest;
};
// The exact canonical digest is validated in the Python ledger; this guard
// checks that any field mutation breaks either digest or vector equality.
const tampered = JSON.parse(JSON.stringify(manifest));
tampered.providers[0].vectors[0].key = 'ffffffff';
ok('manifest 自检为真，内存篡改 provider 向量后转红',
  manifestClaims(manifest) === true && manifestClaims(tampered) === false);

console.log(`\nITEM4_PROTOCOL_SECURITY_PASS count=${pass} ecu=805 routes=721 providers=204`);
