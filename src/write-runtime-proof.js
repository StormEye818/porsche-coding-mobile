/**
 * Runtime proof for the write path.
 *
 * Issue #9 / 审计 P0-04：授权写入的运行证明不再由手写形态正则（旧 T_MAIN_KWP /
 * T_MAIN_UDS / T_OEM_KWP / T_OEM_UDS）自证。期望帧来自参考诊断仪原始包字节：
 * GAG_COMMAND.GAG.bin 命令记录密文解码 + libPORSCHE_READWRITE.so 写函数机器码立即数，
 * 由 tools/verify-write-proof-binding.mjs 生成 tools/write-expected-manifest.json
 * 并原样内嵌到本文件下方 EXPECTED_FRAMES 块。运行时用当前 Coder + MockAdapter
 * 实发帧与内嵌期望逐帧、逐字节精确比较；任何改帧/换位/重复/缺帧都会让 proof 为 false。
 */
import { Coder } from './coder.js';
import { Elm327 } from './elm327.js';
import { MockAdapter } from './mock-adapter.js';
import { extractField, injectField } from './schema.js';
import { mintBoundProvider } from './seedkey.js';
import { resolveKey } from './seedkey-resolver.js';

const mintedProofs = new WeakSet();

/** A runtime proof is usable only if this module actually minted the object. */
export function isRuntimeWriteProof(proof) {
  return Boolean(proof && mintedProofs.has(proof));
}

function mintProof(proof) {
  Object.freeze(proof.checks);
  for (const check of proof.checks) Object.freeze(check);
  if (proof.frames) {
    Object.freeze(proof.frames);
    for (const frames of Object.values(proof.frames)) Object.freeze(frames);
  }
  if (proof.frameBinding) {
    Object.freeze(proof.frameBinding);
    for (const report of Object.values(proof.frameBinding.scenarios || {})) Object.freeze(report);
  }
  Object.freeze(proof);
  mintedProofs.add(proof);
  return proof;
}

/* === WRITE_EXPECTED_FRAMES_BEGIN（由 tools/verify-write-proof-binding.mjs --emit 从原始包重生，勿手改）=== */
export const EXPECTED_FRAMES = {
  "kwp": [
    "1089",
    "3E00",
    "2121",
    "170000",
    "3B215A531473F493D4B3B4D394F37413543334531473F493D4B3B4D394F374135433",
    "2121"
  ],
  "uds": [
    "1003",
    "3E00",
    "1089",
    "220021",
    "27090100",
    "270A3F36FDC3",
    "2E00215A531473F493D4B3B4D394F37413543334531473F493D4B3B4D394F374135433",
    "220021"
  ],
  "kwpOem": [
    "1086",
    "3E00",
    "2121",
    "170000",
    "3B215A531473F493D4B3B4D394F37413543334531473F493D4B3B4D394F374135433",
    "2121"
  ],
  "udsOem": [
    "3E00",
    "1003",
    "220021",
    "27090100",
    "270A3F36FDC3",
    "2E00215A531473F493D4B3B4D394F37413543334531473F493D4B3B4D394F374135433",
    "220021"
  ]
};
/* === WRITE_EXPECTED_FRAMES_END === */

const IDENT_FRAME = /^(1A[0-9A-F]{2}|22F1A2|22F19E)$/i;

const sessionByte = (frame) => Number.parseInt(String(frame || '').slice(2, 4), 16);
const hexBytes = (frame) => {
  const s = String(frame || '').replace(/[^0-9A-Fa-f]/g, '').toUpperCase();
  if (!s || s.length % 2) return null;
  return Array.from(s.match(/../g), (x) => Number.parseInt(x, 16));
};
const hexOf = (bytes) => bytes.map((x) => x.toString(16).padStart(2, '0')).join('').toUpperCase();

/**
 * 逻辑帧逐项比较：帧数 / 顺序 / SID / LID-DID / 数据字节 / 回读帧。
 * 纯函数、不读文件、不依赖 Coder —— 供 proof 与门禁反例注入共用。
 *
 * @param {Array<string>} got 当前实现实发（或注入）的逻辑帧
 * @param {Array<string>} want 原始包字节派生的期望帧
 * @returns {{ok:boolean,reason:string,countOk:boolean,orderOk:boolean,sidOk:boolean,idOk:boolean,dataOk:boolean,readbackOk:boolean,mismatchIndices:number[]}}
 */
export function compareWriteFrames(got, want) {
  const g = Array.isArray(got) ? got.map((x) => String(x ?? '').toUpperCase()) : [];
  const w = Array.isArray(want) ? want.map((x) => String(x ?? '').toUpperCase()) : [];
  const countOk = g.length === w.length && w.length > 0;
  const n = Math.min(g.length, w.length);
  const mismatchIndices = [];
  for (let i = 0; i < n; i++) if (g[i] !== w[i]) mismatchIndices.push(i);
  for (let i = n; i < Math.max(g.length, w.length); i++) mismatchIndices.push(i);
  const orderOk = mismatchIndices.length === 0;
  const sidOk = n > 0 && g.slice(0, n).every((f, i) => f.slice(0, 2) === w[i].slice(0, 2));
  // 标识符：21/3B 取 SID 后 1 字节（LID8）；22/2E 取 SID 后 2 字节（DID16be）；27/17 取子功能字节。
  const idWidth = (frame) => {
    const sid = String(frame || '').slice(0, 2);
    return sid === '21' || sid === '3B' ? 2 : (sid === '22' || sid === '2E' ? 4 : (sid === '27' || sid === '17' ? 4 : 2));
  };
  const idOk = n > 0 && g.slice(0, n).every((f, i) => {
    const width = Math.min(idWidth(w[i]), w[i].length, f.length);
    return f.slice(0, width) === w[i].slice(0, width);
  });
  // 数据字节：写帧（3B/2E）与 seed/key（27 0A）的尾部载荷必须逐字节相等。
  const dataOk = n > 0 && g.slice(0, n).every((f, i) => {
    const sid = w[i].slice(0, 2);
    const isData = sid === '3B' || sid === '2E' || (sid === '27' && w[i].slice(2, 4) === '0A');
    if (!isData) return f === w[i];
    const off = sid === '3B' ? 4 : (sid === '2E' ? 6 : 4);
    return f.slice(off) === w[i].slice(off);
  });
  // 回读帧：末帧必须与期望末帧逐字节相等（读帧 SID 与备份读帧同形且值一致由实发帧保证）。
  const readbackOk = g.length > 0 && w.length > 0 && g[g.length - 1] === w[w.length - 1];
  const ok = countOk && orderOk && sidOk && idOk && dataOk && readbackOk && mismatchIndices.length === 0;
  const reason = ok ? '' : `帧数 ${g.length}/${w.length}；差异下标 [${mismatchIndices.join(',')}]；`
    + `count=${countOk} order=${orderOk} sid=${sidOk} id=${idOk} data=${dataOk} readback=${readbackOk}`;
  return { ok, reason, countOk, orderOk, sidOk, idOk, dataOk, readbackOk, mismatchIndices };
}

/**
 * Reassemble ISO-TP frames emitted by Coder into logical requests. Invalid
 * segmentation remains a failed runtime proof instead of being ignored.
 *
 * 强化（Issue #9）：FF 长度必须 >7；CF 序号必须 1.. 递增；重组长度恰等于 FF 声明长度；
 * 末帧超出声明长度的填充字节必须为 0；任何截断/跳号/重复/多余 CF 一律 false。
 */
export function logicalFramesOf(rawFrames) {
  const out = [];
  let ok = true;
  for (let i = 0; i < rawFrames.length; i++) {
    const b = hexBytes(rawFrames[i]);
    if (!b) { ok = false; break; }
    // CAF1 is used for short payloads: MockAdapter records the logical payload
    // without a PCI byte. CAF0 + explicit ISO-TP is used for payloads > 7 B.
    if (b.length < 8) {
      out.push(hexOf(b));
      continue;
    }
    const pci = b[0] >> 4;
    if (pci === 1) {
      const total = ((b[0] & 0x0f) << 8) | b[1];
      if (total <= 7) { ok = false; break; }
      const body = b.slice(2);
      let seq = 1;
      while (body.length < total && i + 1 < rawFrames.length) {
        const next = hexBytes(rawFrames[++i]);
        if (!next || (next[0] >> 4) !== 2 || (next[0] & 0x0f) !== (seq & 0x0f)) {
          ok = false;
          break;
        }
        const remaining = total - body.length;
        const used = Math.min(remaining, 7);
        if (next.length - 1 < used) { ok = false; break; }
        // 末帧未用字节必须是 0 填充，不能携带额外数据（否则长度声明被篡改）。
        if (next.slice(1 + used).some((byte) => byte !== 0)) { ok = false; break; }
        body.push(...next.slice(1, 1 + used));
        seq++;
      }
      if (!ok || body.length !== total) { ok = false; break; }
      out.push(hexOf(body));
      continue;
    }
    ok = false;
    break;
  }
  return { frames: out, ok };
}

/** 固定 seed/key 测试输入：mode:0x5 的 4B seed→4B key，绑定见 seedkey-provider-manifest.json。 */
const PROOF_SEED = Object.freeze([0x12, 0x34, 0x56, 0x78]);

function proofCalc(seed) {
  const s = (((seed[0] << 24) | (seed[1] << 16) | (seed[2] << 8) | seed[3]) >>> 0);
  const r = resolveKey(0x05, s, {});
  const k = r.key >>> 0;
  return Uint8Array.of((k >>> 24) & 0xff, (k >>> 16) & 0xff, (k >>> 8) & 0xff, k & 0xff);
}

async function capture(family, { sysId = null, tx = 0x7e0, rx = 0x7e8 } = {}) {
  const mock = new MockAdapter({ latencyMs: 0, seedBytes: [...PROOF_SEED] });
  const elm = new Elm327(mock, { timeoutMs: 2000 });
  const coder = new Coder(elm, { tx, rx, family });
  if (sysId) coder.setOemContext(sysId, tx);
  coder.diagProfile = { verified: true, reason: 'write-runtime-proof' };
  // 与 impl-seedkey-bind 的品牌化 provider 契约对齐：裸对象 verified:true 会被拒。
  coder.seedKeyProvider = mintBoundProvider('mode:0x5', proofCalc, { name: 'runtime-proof' });
  const p = {
    id: 'runtime-proof', module: 'RuntimeProof', name: 'runtime proof',
    lid: 0x21, readSid: family === 'uds' ? 0x22 : 0x21,
    writeSid: family === 'uds' ? 0x2e : 0x3b,
    byte: 0, bit: 0, bitsize: 8, min: 0, max: 255,
    level: 'source-defined', risk: 'low',
  };
  const before = await coder.readBlock(0x21, p.readSid);
  const value = extractField(before, p) === 0x5a ? 0x3c : 0x5a;
  mock.txLog.length = 0;
  await coder.applyChange(p, value, { dryRun: false });
  const rawFrames = mock.txLog.filter((x) => !/^(AT|ST)/.test(x)).map((x) => String(x).toUpperCase());
  const normalized = logicalFramesOf(rawFrames);
  const frames = normalized.frames;
  const after = await coder.readBlock(0x21, p.readSid);
  return {
    frames,
    rawFrames,
    segmentationOk: normalized.ok,
    readBackOk: extractField(after, p) === value,
    endpointOk: coder.tx === tx && coder.rx === rx,
  };
}

/**
 * Execute the real write transaction in memory and return a per-process proof.
 * 期望帧固定来自 EXPECTED_FRAMES（原始包字节派生），Coder 实发帧逐字节比较。
 * A failure is represented as verified:false and never grants a write profile.
 */
export async function verifyWriteBehaviorRuntime() {
  try {
    const kwp = await capture('kwp');
    const uds = await capture('uds');
    const kwpOem = await capture('kwp', { sysId: '0x0108' });
    const udsOem = await capture('uds', { sysId: '0x0e13', tx: 0x755, rx: 0x7bf });
    const allFrames = [...kwp.frames, ...uds.frames, ...kwpOem.frames, ...udsOem.frames];
    const segmentationOk = kwp.segmentationOk && uds.segmentationOk
      && kwpOem.segmentationOk && udsOem.segmentationOk;
    const noIdent = !allFrames.some((frame) => IDENT_FRAME.test(frame));
    const strictRange = injectField([0x12], { byte: 0, bit: 0, bitsize: 8 }, 256) === null
      && injectField([0x12], { byte: 0, bit: 0, bitsize: 8 }, -1) === null;

    // 逐帧、逐字节绑定比较（取代旧 T_* 形态正则）。
    const scenarios = { kwp: kwp.frames, uds: uds.frames, kwpOem: kwpOem.frames, udsOem: udsOem.frames };
    const reports = {};
    for (const [name, got] of Object.entries(scenarios)) {
      reports[name] = compareWriteFrames(got, EXPECTED_FRAMES[name]);
    }
    const boundOk = Object.values(reports).every((r) => r.ok);
    const frameBinding = {
      verified: boundOk && segmentationOk,
      source: 'tools/write-expected-manifest.json（参考诊断仪原始包字节派生）',
      scenarios: reports,
      mismatches: Object.entries(reports).flatMap(([name, r]) => r.mismatchIndices.map((i) => `${name}#${i}`)),
    };

    const checks = [
      { id: 'kwp-frame-shape', ok: reports.kwp.ok },
      { id: 'uds-frame-shape', ok: reports.uds.ok },
      { id: 'readback-verify', ok: kwp.readBackOk && uds.readBackOk
        && reports.kwp.readbackOk && reports.uds.readbackOk },
      { id: 'bounds-strict', ok: strictRange },
      { id: 'no-ident-chain-in-write', ok: noIdent && segmentationOk },
      { id: 'skip-ident-on-write', ok: noIdent && segmentationOk },
      { id: 'no-auto-restore', ok: kwp.readBackOk && uds.readBackOk && segmentationOk
        && reports.kwp.ok && reports.uds.ok
        && kwp.frames.filter((x) => /^3B/i.test(x)).length === 1
        && uds.frames.filter((x) => /^2E/i.test(x)).length === 1 },
      { id: 'no-security-brute', ok: segmentationOk && boundOk
        && uds.frames.filter((x) => /^27/i.test(x)).length === 2
        && kwp.frames.filter((x) => /^17/i.test(x)).length === 1 },
      { id: 'record-driven-sid', ok: segmentationOk && boundOk
        && reports.kwp.sidOk && reports.uds.sidOk
        && kwp.frames.some((x) => /^3B/i.test(x))
        && uds.frames.some((x) => /^2E/i.test(x)) },
      { id: 'session-evidence', ok: boundOk
        && reports.kwpOem.ok && reports.udsOem.ok },
      { id: 'address-selected', ok: kwp.endpointOk && uds.endpointOk
        && kwpOem.endpointOk && udsOem.endpointOk },
      { id: 'oem-context-kwp', ok: reports.kwpOem.ok
        && sessionByte(kwpOem.frames[0]) === 0x86 },
      { id: 'oem-context-uds', ok: reports.udsOem.ok
        && sessionByte(udsOem.frames[1]) === 0x03 },
    ].map((x) => ({ ...x, grade: x.ok ? 'A' : '非A' }));

    return mintProof({
      verified: checks.length === 13 && checks.every((x) => x.ok && x.grade === 'A')
        && frameBinding.verified,
      checks,
      frameBinding,
      frames: scenarios,
      generatedAt: Date.now(),
    });
  } catch (e) {
    return {
      verified: false,
      checks: [],
      frameBinding: { verified: false, scenarios: {}, mismatches: [], error: String(e?.message || e) },
      error: String(e?.message || e),
      generatedAt: Date.now(),
    };
  }
}
