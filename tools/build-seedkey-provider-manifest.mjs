#!/usr/bin/env node
/**
 * Build the seed/key provider byte-binding manifest (Issue #8 / P0-02).
 *
 * The manifest binds every writable seed/key provider to verifiable bytes that
 * already exist inside the package:
 *   - the exact function bytes of the original libPORSCHE_ENTERSYSPASSWORD.so
 *     (virtual address, file offset, length, SHA-256 of the byte range);
 *   - SHA-256 of the whole artifact;
 *   - recomputable input/output vectors taken from landed forensic JSON, never
 *     invented at build time.
 *
 * This script NEVER invents vectors. Every vector must be reproduced by the
 * shipped JavaScript implementation before its provider is marked verified.
 * Anything that lacks a VA, a signature, an oracle vector, or a matching JS
 * implementation is written into `unverifiable` and stays fail-closed.
 *
 * Usage:
 *   node tools/build-seedkey-provider-manifest.mjs
 *   node tools/build-seedkey-provider-manifest.mjs --write-bindings
 *
 * Optional environment overrides (for a clean clone where the mapper sibling
 * lives elsewhere):
 *   PORSCHE_SEEDKEY_SO        absolute path to the original .so
 *   PORSCHE_SEEDKEY_EVIDENCE  directory containing the SEEDKEY-*.json files
 */
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { nativeFile, referencePath } from './reference-paths.mjs';
import { computeVariantKey } from '../src/seedkey-registry.js';
import { resolveKey } from '../src/seedkey-resolver.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');
const SO_PATH = process.env.PORSCHE_SEEDKEY_SO
  || nativeFile('PORSCHE_ENTERSYSPASSWORD.so', { required: true });
const EVIDENCE_DIR = process.env.PORSCHE_SEEDKEY_EVIDENCE || referencePath('analysis');
const MANIFEST_PATH = join(HERE, 'seedkey-provider-manifest.json');
const SO_ORACLE_PATH = join(HERE, 'seedkey-so-oracle-vectors.json');
const DRIVELINKS_PATH = join(ROOT, 'data', 'drivelinks.json');
const SEEDKEY_SRC = join(ROOT, 'src', 'seedkey.js');
const SCHEMA = 'seedkey-provider-binding/v1';
const BINDING_BEGIN = '// BEGIN GENERATED SEEDKEY PROVIDER BINDINGS';
const BINDING_END = '// END GENERATED SEEDKEY PROVIDER BINDINGS';

/** Deterministic JSON: object keys sorted, arrays kept in order. */
function stableStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(',')}}`;
}

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');
const hexToBytes = (hex) => Uint8Array.from(Buffer.from(hex, 'hex'));
const bytesToHex = (bytes) => Buffer.from(bytes).toString('hex').toLowerCase();
const hexVa = (n) => `0x${(n >>> 0).toString(16)}`;

/** DRIVELINKS rows are generated from the package; use them as the write-scope set. */
function drivelinksSeedKeyEvidence() {
  const doc = JSON.parse(readFileSync(DRIVELINKS_PATH, 'utf8'));
  const rows = Object.values(doc.ecu || {}).flatMap((arr) => arr || []);
  const usedModes = new Set(rows
    .map((r) => Number(r.mode))
    .filter((m) => Number.isInteger(m) && m !== 0 && m !== 0x1d));
  const states = new Set(rows
    .filter((r) => Number(r.mode) === 0x1d && Number.isInteger(Number(r.state)))
    .map((r) => Number(r.state) >>> 0));
  return { usedModes, states };
}

/** Parse a 32-bit little-endian ELF: program headers (VA -> file offset) + dynamic symbols. */
function parseElf(data) {
  if (data.length < 52 || data.readUInt32BE(0) !== 0x7f454c46 || data[4] !== 1) {
    throw new Error('不是 32 位 little-endian ELF，无法做包内字节绑定');
  }
  const phoff = data.readUInt32LE(28);
  const phentsize = data.readUInt16LE(42);
  const phnum = data.readUInt16LE(44);
  const segments = [];
  for (let i = 0; i < phnum; i++) {
    const o = phoff + i * phentsize;
    segments.push({
      type: data.readUInt32LE(o),
      offset: data.readUInt32LE(o + 4),
      vaddr: data.readUInt32LE(o + 8),
      filesz: data.readUInt32LE(o + 16),
    });
  }
  const shoff = data.readUInt32LE(32);
  const shentsize = data.readUInt16LE(46);
  const shnum = data.readUInt16LE(48);
  const shstrndx = data.readUInt16LE(50);
  const sections = [];
  const sectionAt = (i) => {
    const o = shoff + i * shentsize;
    return {
      nameOff: data.readUInt32LE(o),
      type: data.readUInt32LE(o + 4),
      addr: data.readUInt32LE(o + 12),
      offset: data.readUInt32LE(o + 16),
      size: data.readUInt32LE(o + 20),
      link: data.readUInt32LE(o + 24),
      entsize: data.readUInt32LE(o + 36),
    };
  };
  for (let i = 0; i < shnum; i++) sections.push(sectionAt(i));
  const shstr = sections[shstrndx];
  const sectionName = (s) => {
    const start = shstr.offset + s.nameOff;
    return data.subarray(start, data.indexOf(0, start)).toString('utf8');
  };
  for (const s of sections) s.name = sectionName(s);
  const dynsym = sections.find((s) => s.name === '.dynsym');
  if (!dynsym || !dynsym.entsize) throw new Error('SO 缺少 .dynsym');
  const dynstr = sections[dynsym.link];
  const symbols = [];
  const tableEnd = dynsym.offset + dynsym.size;
  for (let o = dynsym.offset; o + dynsym.entsize <= tableEnd; o += dynsym.entsize) {
    const nameOff = data.readUInt32LE(o);
    const value = data.readUInt32LE(o + 4);
    const size = data.readUInt32LE(o + 8);
    const nameStart = dynstr.offset + nameOff;
    const nameEnd = data.indexOf(0, nameStart);
    if (nameEnd <= nameStart) continue;
    symbols.push({
      name: data.subarray(nameStart, nameEnd).toString('utf8'),
      va: value & ~1, // Thumb bit is encoded in bit0 of the dynamic symbol value.
      size,
    });
  }
  const fileOffsetFor = (va) => {
    for (const seg of segments) {
      if (seg.type !== 1) continue; // PT_LOAD only
      if (va >= seg.vaddr && va - seg.vaddr < seg.filesz) {
        return seg.offset + (va - seg.vaddr);
      }
    }
    return null;
  };
  return { symbols, fileOffsetFor };
}

/** Read a function's exact bytes from the artifact; never guess its length. */
function functionSignature(data, elf, sym) {
  if (!sym || sym.size <= 0) return null;
  const off = elf.fileOffsetFor(sym.va);
  if (off == null || off + sym.size > data.length) return null;
  return {
    symbol: sym.name,
    functionVa: hexVa(sym.va),
    fileOffset: hexVa(off),
    functionLength: sym.size,
    functionBytesSha256: sha256(data.subarray(off, off + sym.size)),
  };
}

function buildAsapBindings(data, elf, oracle) {
  const symbols = new Map();
  for (const sym of elf.symbols) {
    // 4 个历史变体符号省略了 ComputeKeyFromSeed_ 中缀；格式由 dynsym 实证。
    const m = /^_Z\d+ASAP1A_CCP_(?:ComputeKeyFromSeed_)?(.+)PhtS_tPt$/.exec(sym.name);
    if (m) {
      symbols.set(m[1], sym);
      // 少数 oracle id 保留 ASAP1A_CCP_ 前缀；两种键都指向同一个 dynsym。
      symbols.set(`ASAP1A_CCP_${m[1]}`, sym);
    }
  }
  const providers = [];
  const unverifiable = [];
  for (const [id, oracleRow] of Object.entries(oracle.providers || {})) {
    if (oracleRow.algoKind !== 'asap-variant') continue;
    const variantId = id.replace(/^asap:/, '');
    const exactSymbol = elf.symbols.find((s) => s.name === oracleRow.symbol) || symbols.get(variantId);
    const sig = functionSignature(data, elf, exactSymbol);
    if (!sig) {
      unverifiable.push({ id, reason: 'SO 中无该变体的函数 VA/字节签名' });
      continue;
    }
    const vectors = (oracleRow.vectors || []).map((v) => ({ seed: v.seed.toLowerCase(), key: v.key.toLowerCase() }));
    const reproduced = vectors.length > 0 && vectors.every((v) => {
      try {
        const r = computeVariantKey(variantId, hexToBytes(v.seed));
        return bytesToHex(r.key) === v.key;
      } catch (e) {
        return false;
      }
    });
    if (!reproduced) {
      unverifiable.push({ id, reason: 'SO 重放向量无法被包内 JS 实现复算' });
      continue;
    }
    const outLens = [...new Set(vectors.map((v) => v.key.length / 2))];
    if (outLens.length !== 1) {
      unverifiable.push({ id, reason: `SO 重放 outLen 不一致：${outLens.join(',')}` });
      continue;
    }
    providers.push({
      id,
      algoKind: 'asap-variant',
      ...sig,
      artifactSha256: sha256(data),
      seedWidths: [...new Set(vectors.map((v) => v.seed.length / 2))].sort((a, b) => a - b),
      outLen: outLens[0],
      params: { variantId },
      vectors,
      oracle: { kind: 'unicorn-so-replay', soSha256: oracle.artifact.sha256 },
      verified: true,
    });
  }
  return { providers, unverifiable };
}

function buildModeBindings(data, elf, oracle, modeMap, artifactSha256, drivelinks) {
  let emptyAlgoCount = 0;
  for (const row of modeMap.rows || []) {
    const mode = row.psw_mode;
    if (mode == null) continue;
    if (!(row.outlen > 0) || !(row.samples || []).length) {
      emptyAlgoCount++;
    }
  }
  const dispatch = elf.symbols.find((s) => s.name === 'PORSCHESecurityModel');
  const dispatchSig = functionSignature(data, elf, dispatch);
  const providers = [];
  const unverifiable = [];
  if (!dispatchSig) {
    unverifiable.push({ id: 'mode:*', reason: 'SO 中找不到 PORSCHESecurityModel 的函数 VA/字节签名' });
  } else {
    for (const [id, oracleRow] of Object.entries(oracle.providers || {})) {
      if (!['mode-dispatch', 'mode-dispatch-state'].includes(oracleRow.algoKind)) continue;
      const mode = Number(oracleRow.mode);
      const state = oracleRow.algoKind === 'mode-dispatch-state'
        ? Number(oracleRow.state) : null;
      if (mode === 0x1d && state != null && !drivelinks.states.has(state >>> 0)) {
        unverifiable.push({ id, reason: `0x1D state 0x${state.toString(16)} 不存在于 DRIVELINKS` });
        continue;
      }
      const exactSymbol = oracleRow.algoKind === 'mode-dispatch'
        ? elf.symbols.find((s) => s.name === oracleRow.symbol)
        : dispatchSig;
      const sig = oracleRow.algoKind === 'mode-dispatch'
        ? functionSignature(data, elf, exactSymbol)
        : dispatchSig;
      if (!sig) {
        unverifiable.push({ id, reason: `SO 中无 ${oracleRow.symbol} 的函数 VA/字节签名` });
        continue;
      }
      const vectors = (oracleRow.vectors || []).map((v) => ({ seed: v.seed.toLowerCase(), key: v.key.toLowerCase() }));
      const reproduced = vectors.length > 0 && vectors.every((v) => {
        try {
          const s = Number.parseInt(v.seed, 16) >>> 0;
          const r = resolveKey(mode, s, state != null ? { state } : {});
          if ((r.outlen | 0) <= 0) return false;
          const word = (r.key >>> 0).toString(16).padStart(8, '0');
          return word === v.key;
        } catch (e) {
          return false;
        }
      });
      if (!reproduced) {
        unverifiable.push({ id, reason: 'SO mode 重放向量无法被包内 JS 实现复算' });
        continue;
      }
      const seedWidths = [...new Set(vectors.map((v) => v.seed.length / 2))].sort((a, b) => a - b);
      if (!seedWidths.length || seedWidths.some((w) => ![2, 4].includes(w))) {
        unverifiable.push({ id, reason: `向量 seed 宽度非法：${seedWidths.join(',')}` });
        continue;
      }
      const provider = {
        id,
        algoKind: oracleRow.algoKind,
        ...sig,
        ...(oracleRow.algoKind === 'mode-dispatch' ? {
          dispatchSymbol: 'PORSCHESecurityModel',
          dispatchFunctionBytesSha256: dispatchSig.functionBytesSha256,
        } : {}),
        artifactSha256,
        // 只声明真实有向量证明的 seed 宽度；没有 2 字节向量的 mode 不得自报支持 2 字节。
        seedWidths,
        outLen: 4,
        params: state != null
          ? { mode, state, stateSource: 'PORSCHE_DRIVELINKS.BIN:rec+4' }
          : { mode },
        vectors,
        oracle: {
          kind: state != null ? 'unicorn-so-replay-security-model-state' : 'unicorn-so-replay',
          soSha256: oracle.artifact.sha256,
        },
        verified: true,
      };
      providers.push(provider);
    }
  }
  const providerIds = new Set(providers.map((p) => p.id));
  for (const mode of [...drivelinks.usedModes].sort((a, b) => a - b)) {
    const id = `mode:0x${mode.toString(16)}`;
    if (!providerIds.has(id)) {
      throw new Error(`DRIVELINKS 使用的 mode ${id} 缺少 SO 向量 provider，拒绝生成 manifest`);
    }
  }
  for (const state of [...drivelinks.states].sort((a, b) => a - b)) {
    const id = `mode:0x1d:state:0x${state.toString(16)}`;
    if (!providerIds.has(id)) {
      throw new Error(`DRIVELINKS mode 0x1D state ${id} 缺少 SO 向量 provider，拒绝生成 manifest`);
    }
  }
  if (emptyAlgoCount) {
    unverifiable.push({
      id: 'mode:no-key',
      reason: `${emptyAlgoCount} 条 outlen=0（原厂无 case/不需 key）不是可复算算法，保持 fail-closed`,
    });
  }
  return { providers, unverifiable };
}

function buildOtherUnverifiable(sa2Verify, oracle, providers = []) {
  const out = [];
  const providerIds = new Set(providers.map((p) => p.id));
  for (const r of sa2Verify.results || []) {
    if (providerIds.has(`asap:${r.id}`)) continue;
    out.push({
      id: `nonasap:${r.id}`,
      reason: 'SA2 有 oracle 但包内 JS computeNonAsapKey 尚不能复算，拒写',
    });
  }
  for (const [name, reasons] of [
    ['algo:A/9x7GW', '仅遗留 2 字节包装；DRIVELINKS 无对应 0x7B 行，且其 seed 小端打包与 SO 实际 2 字节语义不一致，保持未绑定'],
    ['algo:B/9x7GW', '仅遗留 2 字节包装（对应 SK_SW_SG_CAYENNE/mode 0x79）；DRIVELINKS 无 0x79 行，且其 seed 小端打包与 SO 实际 2 字节语义不一致，保持未绑定'],
  ]) {
    out.push({ id: name, reason: reasons });
  }
  const idsWithVectors = new Set(Object.keys(oracle.providers || {}));
  out.push({
    id: 'asap:missing-oracle',
    reason: `${idsWithVectors.size} 个 provider 有 SO oracle 重放向量；其余保持 fail-closed`,
  });
  return out;
}

function generateBindingsLiteral(manifest) {
  const compact = {
    schema: manifest.schema,
    artifactSha256: manifest.artifact.sha256,
    bindingDigest: manifest.bindingDigest,
    providers: manifest.providers.map((p) => ({
      id: p.id,
      algoKind: p.algoKind,
      symbol: p.symbol,
      functionVa: p.functionVa,
      fileOffset: p.fileOffset,
      functionLength: p.functionLength,
      functionBytesSha256: p.functionBytesSha256,
      artifactSha256: p.artifactSha256,
      seedWidths: p.seedWidths,
      outLen: p.outLen,
      params: p.params,
      vectors: p.vectors,
      verified: p.verified,
    })),
  };
  return JSON.stringify(compact, null, 2);
}

function injectBindings(literal) {
  const src = readFileSync(SEEDKEY_SRC, 'utf8');
  const begin = src.indexOf(BINDING_BEGIN);
  const end = src.indexOf(BINDING_END, begin);
  if (begin < 0 || end < 0) {
    throw new Error(`src/seedkey.js 缺少生成标记 ${BINDING_BEGIN} / ${BINDING_END}`);
  }
  const block = `${BINDING_BEGIN}\nconst GENERATED_BINDINGS = ${literal};\n${BINDING_END}`;
  const next = `${src.slice(0, begin)}${block}${src.slice(end + BINDING_END.length)}`;
  writeFileSync(SEEDKEY_SRC, next, 'utf8');
}

function main() {
  const data = readFileSync(SO_PATH);
  const elf = parseElf(data);
  const artifactSha256 = sha256(data);
  const load = (name) => JSON.parse(readFileSync(join(EVIDENCE_DIR, name), 'utf8'));
  const modeMap = load('SEEDKEY-MODE-MAP.json');
  const sa2Verify = load('SEEDKEY-SA2-VERIFY.json');
  const oracle = JSON.parse(readFileSync(SO_ORACLE_PATH, 'utf8'));
  const drivelinks = drivelinksSeedKeyEvidence();
  if (oracle.artifact?.sha256 !== artifactSha256 || oracle.artifact?.size !== data.length) {
    throw new Error('SO oracle artifact hash/size 不一致，拒绝生成 manifest');
  }

  const asap = buildAsapBindings(data, elf, oracle);
  const modes = buildModeBindings(data, elf, oracle, modeMap, artifactSha256, drivelinks);
  const providers = [...asap.providers, ...modes.providers]
    .sort((a, b) => a.id.localeCompare(b.id));
  const unverifiable = [
    ...asap.unverifiable,
    ...modes.unverifiable,
    ...buildOtherUnverifiable(sa2Verify, oracle, providers),
  ].sort((a, b) => a.id.localeCompare(b.id));

  const manifest = {
    schema: SCHEMA,
    note: '仅绑定原厂 SO 包内字节与已落盘可复算向量；verified:false 的项一律拒写。',
    artifact: {
      path: 'libPORSCHE_ENTERSYSPASSWORD.so',
      sha256: artifactSha256,
      size: data.length,
    },
    evidence: {
      dir: 'ref/analysis',
      selfcheck: 'SEEDKEY-REGISTRY-SELFCHECK.json',
      sa2Verify: 'SEEDKEY-SA2-VERIFY.json',
      modeMap: 'SEEDKEY-MODE-MAP.json',
      oracle: 'seedkey-so-oracle-vectors.json',
      oracleSha256: sha256(readFileSync(SO_ORACLE_PATH)),
      variants: 'SEEDKEY-VARIANTS.json',
      implAddrs: 'SEEDKEY-IMPL-ADDRS.json',
    },
    providers,
    unverifiable,
  };
  // Digest covers exactly what the runtime binding table also carries.
  manifest.bindingDigest = sha256(stableStringify({
    schema: manifest.schema,
    artifact: { sha256: artifactSha256, size: data.length },
    providers,
  }));

  writeFileSync(MANIFEST_PATH, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  if (process.argv.includes('--write-bindings')) injectBindings(generateBindingsLiteral(manifest));

  const vectorCount = providers.reduce((n, p) => n + p.vectors.length, 0);
  console.log(`SEEDKEY_MANIFEST_OK providers=${providers.length} vectors=${vectorCount} `
    + `unverifiable=${unverifiable.length} digest=${manifest.bindingDigest}`);
  console.log(`  -> ${MANIFEST_PATH}`);
  if (process.argv.includes('--write-bindings')) console.log(`  -> ${SEEDKEY_SRC} (bindings block)`);
}

main();
