/**
 * Runtime proof for the write path.
 *
 * Unlike write-alignment.js's frozen snapshot, this module executes the
 * current Coder/Elm327 implementation against an in-memory MockAdapter and
 * derives its checks from the frames actually emitted in this process.
 */
import { Coder } from './coder.js';
import { Elm327 } from './elm327.js';
import { MockAdapter } from './mock-adapter.js';
import { extractField, injectField } from './schema.js';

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
  Object.freeze(proof);
  mintedProofs.add(proof);
  return proof;
}

const T_MAIN_KWP = [
  /^1089$/i, /^3E00$/i, /^21[0-9A-F]{2}$/i, /^170000$/i, /^3B[0-9A-F]+$/i, /^21[0-9A-F]{2}$/i,
];
const T_MAIN_UDS = [
  /^10[0-9A-F]{2}$/i, /^3E00$/i, /^10[0-9A-F]{2}$/i, /^22[0-9A-F]{4}$/i,
  /^2709[0-9A-F]*$/i, /^270A[0-9A-F]+$/i, /^2E[0-9A-F]+$/i, /^22[0-9A-F]{4}$/i,
];
const T_OEM_KWP = [
  /^10[0-9A-F]{2}$/i, /^3E00$/i, /^21[0-9A-F]{2}$/i, /^170000$/i,
  /^3B[0-9A-F]+$/i, /^21[0-9A-F]{2}$/i,
];
const T_OEM_UDS = [
  /^3E00$/i, /^10[0-9A-F]{2}$/i, /^22[0-9A-F]{4}$/i,
  /^2709[0-9A-F]*$/i, /^270A[0-9A-F]+$/i, /^2E[0-9A-F]+$/i, /^22[0-9A-F]{4}$/i,
];
const IDENT_FRAME = /^(1A[0-9A-F]{2}|22F1A2|22F19E)$/i;

const shape = (frames, tpl) => frames.length === tpl.length
  && tpl.every((re, i) => re.test(frames[i] || ''));
const sessionByte = (frame) => Number.parseInt(String(frame || '').slice(2, 4), 16);
const hexBytes = (frame) => {
  const s = String(frame || '').replace(/[^0-9A-Fa-f]/g, '').toUpperCase();
  if (!s || s.length % 2) return null;
  return Array.from(s.match(/../g), (x) => Number.parseInt(x, 16));
};
const hexOf = (bytes) => bytes.map((x) => x.toString(16).padStart(2, '0')).join('').toUpperCase();

/**
 * Reassemble ISO-TP frames emitted by Coder into logical requests. Invalid
 * segmentation remains a failed runtime proof instead of being ignored.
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
      if (b.length < 8) { ok = false; break; }
      const total = ((b[0] & 0x0f) << 8) | b[1];
      const body = b.slice(2);
      let seq = 1;
      while (body.length < total && i + 1 < rawFrames.length) {
        const next = hexBytes(rawFrames[++i]);
        if (!next || (next[0] >> 4) !== 2 || (next[0] & 0x0f) !== (seq & 0x0f)) {
          ok = false;
          break;
        }
        const remaining = total - body.length;
        if (next.length - 1 < Math.min(remaining, 7)) { ok = false; break; }
        body.push(...next.slice(1, 1 + Math.min(remaining, 7)));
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

async function capture(family, { sysId = null, tx = 0x7e0, rx = 0x7e8 } = {}) {
  const mock = new MockAdapter({ latencyMs: 0 });
  const elm = new Elm327(mock, { timeoutMs: 2000 });
  const coder = new Coder(elm, { tx, rx, family });
  if (sysId) coder.setOemContext(sysId, tx);
  coder.diagProfile = { verified: true, reason: 'write-runtime-proof' };
  coder.seedKeyProvider = {
    name: 'runtime-proof', verified: true, seedWidths: [2, 4],
    calc: () => new Uint8Array([0x12, 0x34]),
  };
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
    const oemKwpOk = shape(kwpOem.frames, T_OEM_KWP) && sessionByte(kwpOem.frames[0]) === 0x86;
    const oemUdsOk = shape(udsOem.frames, T_OEM_UDS) && sessionByte(udsOem.frames[1]) === 0x03;

    const checks = [
      { id: 'kwp-frame-shape', ok: shape(kwp.frames, T_MAIN_KWP) },
      { id: 'uds-frame-shape', ok: shape(uds.frames, T_MAIN_UDS) },
      { id: 'readback-verify', ok: kwp.readBackOk && uds.readBackOk },
      { id: 'bounds-strict', ok: strictRange },
      { id: 'no-ident-chain-in-write', ok: noIdent && segmentationOk },
      { id: 'skip-ident-on-write', ok: noIdent && segmentationOk },
      { id: 'no-auto-restore', ok: kwp.readBackOk && uds.readBackOk && segmentationOk
        && kwp.frames.filter((x) => /^3B/i.test(x)).length === 1
        && uds.frames.filter((x) => /^2E/i.test(x)).length === 1 },
      { id: 'no-security-brute', ok: segmentationOk
        && uds.frames.filter((x) => /^27/i.test(x)).length === 2
        && kwp.frames.filter((x) => /^17/i.test(x)).length === 1 },
      { id: 'record-driven-sid', ok: segmentationOk
        && kwp.frames.some((x) => /^3B/i.test(x))
        && uds.frames.some((x) => /^2E/i.test(x)) },
      { id: 'session-evidence', ok: oemKwpOk && oemUdsOk },
      { id: 'address-selected', ok: kwp.endpointOk && uds.endpointOk
        && kwpOem.endpointOk && udsOem.endpointOk },
      { id: 'oem-context-kwp', ok: oemKwpOk },
      { id: 'oem-context-uds', ok: oemUdsOk },
    ].map((x) => ({ ...x, grade: x.ok ? 'A' : '非A' }));

    return mintProof({
      verified: checks.length === 13 && checks.every((x) => x.ok && x.grade === 'A'),
      checks,
      frames: { kwp: kwp.frames, uds: uds.frames, kwpOem: kwpOem.frames, udsOem: udsOem.frames },
      generatedAt: Date.now(),
    });
  } catch (e) {
    return {
      verified: false,
      checks: [],
      error: String(e?.message || e),
      generatedAt: Date.now(),
    };
  }
}
