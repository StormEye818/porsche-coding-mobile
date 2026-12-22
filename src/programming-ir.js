/**
 * Offline programming IR planner / state machine.
 *
 * This module never imports a transport or Coder. It accepts only
 * `{ mode: 'offline-replay' }` and is used to prove the package-derived control
 * flow and frame construction. Real ECU flashing remains disabled.
 */

const HEX = /^(?:[0-9A-Fa-f]{2})*$/;
const REQUIRED_EXPORTS = Object.freeze([
  'PorscheProgrammingFunc',
  'PorschePreProgramming',
  'PorscheDoProgramming',
  'PorschePostProgramming',
  'PorscheEraseAndFlashBlock',
]);
const FLASH_ONLY_TYPES = new Set([
  'DRIVER', 'ERASE_PROGRAMMING_ROUTINE', 'ERASE_ROUTINE',
]);
const MAX_SOURCE_START = 0xff;
const MAX_COMPRESSED_SIZE = 0xffffff;
const MAX_CHUNK = 253;
const MAX_SECURITY_BYTES = 20;

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let value = i;
    for (let bit = 0; bit < 8; bit += 1) {
      value = (value & 1) ? (0xedb88320 ^ (value >>> 1)) : (value >>> 1);
    }
    table[i] = value >>> 0;
  }
  return table;
})();

function asHexBytes(hex, label = 'hex') {
  const text = String(hex ?? '').replace(/\s+/g, '');
  if (!HEX.test(text)) throw new Error(`${label}: invalid hexadecimal`);
  const out = new Uint8Array(text.length / 2);
  for (let i = 0; i < out.length; i += 1) out[i] = parseInt(text.slice(i * 2, i * 2 + 2), 16);
  return out;
}

function toHex(bytes) {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function crc32Hex(bytes) {
  let crc = 0xffffffff;
  for (const b of bytes) crc = CRC_TABLE[(crc ^ b) & 0xff] ^ (crc >>> 8);
  return ((crc ^ 0xffffffff) >>> 0).toString(16).padStart(8, '0');
}

function templateMap(ir) {
  return new Map((ir?.programmingSo?.templates || []).map((t) => [t.id, t]));
}

/** Structural + command-template integrity validation. Source-file hashes are rechecked by the gate. */
export function validateProgrammingIr(ir) {
  const errors = [];
  if (!ir || ir.schemaVersion !== 1 || ir.kind !== 'programming-ir') {
    return { ok: false, errors: ['schema/kind mismatch'] };
  }
  if (!Array.isArray(ir.artifacts) || ir.artifacts.length !== 11) {
    errors.push(`expected 11 FLASHCMDS artifacts, got ${ir.artifacts?.length ?? 0}`);
  }
  for (const artifact of ir.artifacts || []) {
    const expected = artifact.container?.memberCount;
    if (!expected || !Array.isArray(artifact.members) || artifact.members.length !== expected) {
      errors.push(`${artifact.platform}: member count mismatch`);
      continue;
    }
    for (let i = 0; i < artifact.members.length; i += 1) {
      const member = artifact.members[i];
      if (member.index !== i || member.origin?.member !== artifact.file) {
        errors.push(`${artifact.platform}[${i}]: origin/index mismatch`);
      }
      if (member.state !== 'parsed' && member.state !== 'quarantined') {
        errors.push(`${artifact.platform}[${i}]: invalid state`);
      }
      if (member.state === 'quarantined' && !member.disposition) {
        errors.push(`${artifact.platform}[${i}]: quarantine lacks disposition`);
      }
    }
  }

  const exportNames = new Set((ir.programmingSo?.exports || []).map((e) => e.name));
  for (const name of REQUIRED_EXPORTS) {
    if (!exportNames.has(name)) errors.push(`missing export ${name}`);
  }
  if (ir.programmingSo?.stateMachine?.ourDesign?.realExecutionEnabled !== false
      || ir.programmingSo?.stateMachine?.ourDesign?.transportAttached !== false) {
    errors.push('real programming execution must remain disabled');
  }

  const seenTemplates = new Set();
  for (const tpl of ir.programmingSo?.templates || []) {
    if (seenTemplates.has(tpl.id)) errors.push(`duplicate template ${tpl.id}`);
    seenTemplates.add(tpl.id);
    if (tpl.bytesHex == null) continue;
    if (!HEX.test(tpl.bytesHex) || tpl.bytesHex.length / 2 !== tpl.length) {
      errors.push(`${tpl.id}: invalid bytes/length`);
      continue;
    }
    const actualCrc = crc32Hex(asHexBytes(tpl.bytesHex));
    if (actualCrc !== tpl.crc32) {
      errors.push(`${tpl.id}: crc32 mismatch ${actualCrc} != ${tpl.crc32}`);
    }
  }
  for (const phase of ir.programmingSo?.stateMachine?.phases || []) {
    for (const id of phase.templates || []) {
      if (!seenTemplates.has(id)) errors.push(`${phase.id}: missing template ${id}`);
    }
  }
  return { ok: errors.length === 0, errors };
}

function patchBytes(bytes, patches, values) {
  for (const patch of patches || []) {
    let value;
    switch (patch.source) {
      case 'preflightValue24BE': value = values.preflightValue24; break;
      case 'segment.sourceStartLowByte': value = values.sourceStart; break;
      case 'segment.compressedSize24BE': value = values.compressedSize; break;
      case 'chunkLength+2': value = values.chunkLength + 2; break;
      case 'sequence': value = values.sequence; break;
      default: throw new Error(`unknown patch source ${patch.source}`);
    }
    if (!Number.isInteger(value) || value < patch.range[0] || value > patch.range[1]) {
      throw new Error(`${patch.source}: value ${value} outside ${patch.range.join('..')}`);
    }
    if (patch.length === 1) {
      bytes[patch.offset] = value;
    } else if (patch.length === 3 && patch.source.endsWith('24BE')) {
      bytes[patch.offset] = (value >>> 16) & 0xff;
      bytes[patch.offset + 1] = (value >>> 8) & 0xff;
      bytes[patch.offset + 2] = value & 0xff;
    } else {
      throw new Error(`unsupported patch width ${patch.length}`);
    }
  }
  return bytes;
}

function frameFromTemplate(ir, id, values = {}, append = null) {
  const tpl = templateMap(ir).get(id);
  if (!tpl || tpl.bytesHex == null) throw new Error(`template unavailable: ${id}`);
  const base = patchBytes(asHexBytes(tpl.bytesHex), tpl.patches, values);
  if (!append) return base;
  const out = new Uint8Array(base.length + append.length);
  out.set(base);
  out.set(append, base.length);
  return out;
}

/** Export for boundary tests: mirrors PorscheDoDownload@0x1EBAA's chunk-count formula. */
export function deriveDownloadChunks(totalBytes, chunkLength) {
  if (!Number.isInteger(totalBytes) || totalBytes < 1 || totalBytes > MAX_COMPRESSED_SIZE) {
    throw new Error(`invalid totalBytes ${totalBytes}`);
  }
  if (!Number.isInteger(chunkLength) || chunkLength < 1 || chunkLength > MAX_CHUNK) {
    throw new Error(`invalid chunkLength ${chunkLength}`);
  }
  const count = totalBytes < chunkLength ? 1 : Math.floor(totalBytes / chunkLength) + 1;
  const chunks = [];
  let offset = 0;
  for (let sequence = 1; sequence <= count; sequence += 1) {
    const length = (count !== 1 && sequence === count)
      ? totalBytes % chunkLength
      : Math.min(chunkLength, totalBytes - offset);
    chunks.push({ sequence, offset, length, zeroRemainder: length === 0 });
    offset += length;
  }
  return chunks;
}

function normalizeResponse(value) {
  if (value == null) return [];
  if (value instanceof Uint8Array) return Array.from(value);
  if (Array.isArray(value)) return value.map(Number);
  if (Array.isArray(value.body)) return value.body.map(Number);
  if (typeof value === 'string') return Array.from(asHexBytes(value, 'response'));
  if (typeof value.hex === 'string') return Array.from(asHexBytes(value.hex, 'response.hex'));
  throw new Error('unsupported offline replay response');
}

function responsePasses(policy, response) {
  if (!policy || policy === 'none' || policy === 'unchecked') return true;
  if (policy === 'nonempty_or_abort' || policy === 'nonempty' || policy === 'nonempty_and_chunk_window') {
    return response.length >= 1;
  }
  if (policy === 'nonempty_and_tail_zero_from_4') {
    if (response.length < 1) return false;
    return response.length < 5 || response.slice(4).every((b) => b === 0);
  }
  if (policy === 'byte3_zero') return response.length >= 4 && response[3] === 0;
  throw new Error(`unknown response policy ${policy}`);
}

function validateBlocks(input) {
  const blocks = input?.blocks;
  if (!Array.isArray(blocks)) return 'blocks must be an array';
  for (let i = 0; i < blocks.length; i += 1) {
    const block = blocks[i];
    if (!block || typeof block.type !== 'string' || !block.type) return `block[${i}]: missing type`;
    if (block.type === 'ERASE') continue;
    if (!FLASH_ONLY_TYPES.has(block.type)) {
      return `block[${i}]: unknown TYPE ${JSON.stringify(block.type)}; reference falls through to flash, OUR_DESIGN quarantines it`;
    }
    if (!Array.isArray(block.segments) || block.segments.length === 0) return `block[${i}]: no segments`;
    for (let s = 0; s < block.segments.length; s += 1) {
      const seg = block.segments[s];
      if (!Number.isInteger(seg.sourceStart) || seg.sourceStart < 0 || seg.sourceStart > MAX_SOURCE_START) {
        return `block[${i}].segment[${s}]: sourceStart outside 0..255`;
      }
      if (!Number.isInteger(seg.compressedSize) || seg.compressedSize < 1 || seg.compressedSize > MAX_COMPRESSED_SIZE) {
        return `block[${i}].segment[${s}]: compressedSize outside 1..0xffffff`;
      }
    }
    if (!Array.isArray(block.security) || !block.security.length) return `block[${i}]: no security`;
    const sigHex = block.security[0]?.fwSignatureHex;
    if (typeof sigHex !== 'string' || !sigHex || !HEX.test(sigHex)) return `block[${i}]: invalid FW-SIGNATURE value`;
    if (sigHex.length / 2 > MAX_SECURITY_BYTES) return `block[${i}]: FW-SIGNATURE exceeds 20 bytes`;
    if (typeof block.dataHex !== 'string' || !HEX.test(block.dataHex) || !block.dataHex.length) {
      return `block[${i}]: invalid FLASHDATA`;
    }
    const dataLength = block.dataHex.length / 2;
    if (block.segments.some((seg) => seg.compressedSize > dataLength)) {
      return `block[${i}]: FLASHDATA shorter than COMPRESSED-SIZE`;
    }
  }
  return null;
}

/**
 * Execute the package-derived state machine only against an offline replay callback.
 * `io.exchange({phase, templateId, rawHex, purpose, index})` returns response hex/bytes.
 */
export async function runProgrammingStateMachine(ir, input, io) {
  const checked = validateProgrammingIr(ir);
  if (!checked.ok) return { ok: false, failure: 'IR_INVALID', errors: checked.errors, frames: [], phases: [] };
  if (!io || io.mode !== 'offline-replay' || typeof io.exchange !== 'function') {
    throw new Error('真实编程执行已禁用；runProgrammingStateMachine 只接受 offline-replay');
  }
  const frames = [];
  const phases = [];
  const templates = templateMap(ir);
  const sm = ir.programmingSo.stateMachine;

  if (!Number.isInteger(input?.tokenByte)) {
    return { ok: false, failure: 'TOKEN_BYTE_MISSING', frames, phases };
  }
  if (input.tokenByte !== 0x10) {
    phases.push('dispatch_non_uds_failed');
    return { ok: false, failure: 'TOKEN_DISPATCH_NOT_UDS', frames, phases, postRan: false };
  }
  if (!Number.isInteger(input.preflightValue24)
      || input.preflightValue24 < 0 || input.preflightValue24 > 0xffffff) {
    return { ok: false, failure: 'PREFLIGHT_VALUE_INVALID', frames, phases };
  }
  const blockError = validateBlocks(input);
  if (blockError) return { ok: false, failure: 'BLOCK_PREFLIGHT_FAILED', detail: blockError, frames, phases };

  const exchange = async (phase, templateId, bytes, purpose, index = null) => {
    const rawHex = toHex(bytes);
    frames.push({ phase, templateId, purpose, index, rawHex });
    const response = normalizeResponse(await io.exchange({
      phase, templateId, purpose, index, rawHex,
    }));
    return response;
  };

  phases.push('dispatch_uds');
  const preIds = sm.phases.find((p) => p.id === 'preprogramming').templates;
  for (const id of preIds) {
    const tpl = templates.get(id);
    const bytes = frameFromTemplate(ir, id, { preflightValue24: input.preflightValue24 });
    const response = await exchange('preprogramming', id, bytes, tpl.role, tpl.order);
    if (!responsePasses(tpl.response, response)) {
      return { ok: false, failure: `PRE_RESPONSE_GATE:${id}`, frames, phases, postRan: false };
    }
  }
  phases.push('preprogramming_complete');

  let flashOk = true;
  let flashFailure = null;
  outer: for (let bi = 0; bi < input.blocks.length; bi += 1) {
    const block = input.blocks[bi];
    if (block.type === 'ERASE') {
      const erase = frameFromTemplate(ir, sm.eraseAndFlash.eraseTemplate);
      const response = await exchange('flashBlocks', sm.eraseAndFlash.eraseTemplate, erase, 'erase', bi);
      if (!responsePasses(templates.get(sm.eraseAndFlash.eraseTemplate).response, response)) {
        flashOk = false; flashFailure = `ERASE_RESPONSE_GATE:${bi}`; break;
      }
      continue;
    }
    for (let si = 0; si < block.segments.length; si += 1) {
      const segment = block.segments[si];
      const header = frameFromTemplate(ir, sm.eraseAndFlash.flashHeaderTemplate, {
        sourceStart: segment.sourceStart,
        compressedSize: segment.compressedSize,
      });
      const headerResponse = await exchange(
        'flashBlocks', sm.eraseAndFlash.flashHeaderTemplate, header, 'flash-header', bi,
      );
      if (headerResponse.length < 3) {
        flashOk = false; flashFailure = `FLASH_WINDOW_RESPONSE_TOO_SHORT:${bi}:${si}`; break outer;
      }
      const chunkLength = ((headerResponse[1] << 8) | headerResponse[2]) - 2;
      if (chunkLength < 1 || chunkLength > MAX_CHUNK) {
        flashOk = false; flashFailure = `FLASH_WINDOW_INVALID:${bi}:${si}:${chunkLength}`; break outer;
      }
      const data = asHexBytes(block.dataHex, `block[${bi}].dataHex`);
      if (data.length < segment.compressedSize) {
        flashOk = false; flashFailure = `BLOCK_DATA_SHORT:${bi}:${si}`; break outer;
      }
      const chunks = deriveDownloadChunks(segment.compressedSize, chunkLength);
      if (chunks.some((chunk) => chunk.zeroRemainder)) {
        flashOk = false; flashFailure = `ZERO_REMAINDER_DOWNLOAD_QUARANTINED:${bi}:${si}`; break outer;
      }
      for (const chunk of chunks) {
        const base = frameFromTemplate(ir, sm.eraseAndFlash.downloadHeaderTemplate, {
          chunkLength: chunk.length, sequence: chunk.sequence,
        });
        const payload = data.slice(chunk.offset, chunk.offset + chunk.length);
        const frame = new Uint8Array(base.length + payload.length);
        frame.set(base); frame.set(payload, base.length);
        const response = await exchange(
          'flashBlocks', sm.eraseAndFlash.downloadHeaderTemplate, frame,
          'download-chunk', `${bi}:${si}:${chunk.sequence}`,
        );
        if (!responsePasses(templates.get(sm.eraseAndFlash.downloadHeaderTemplate).response, response)) {
          flashOk = false; flashFailure = `DOWNLOAD_RESPONSE_GATE:${bi}:${si}:${chunk.sequence}`; break outer;
        }
        const ack = frameFromTemplate(ir, sm.eraseAndFlash.downloadAckTemplate);
        const ackResponse = await exchange(
          'flashBlocks', sm.eraseAndFlash.downloadAckTemplate, ack,
          'download-ack', `${bi}:${si}:${chunk.sequence}`,
        );
        if (!responsePasses(templates.get(sm.eraseAndFlash.downloadAckTemplate).response, ackResponse)) {
          flashOk = false; flashFailure = `DOWNLOAD_ACK_GATE:${bi}:${si}:${chunk.sequence}`; break outer;
        }
      }
    }
    const sig = asHexBytes(block.security[0].fwSignatureHex, 'FW-SIGNATURE');
    const padded = new Uint8Array(MAX_SECURITY_BYTES);
    padded.set(sig);
    const security = frameFromTemplate(ir, sm.eraseAndFlash.securityTemplate, {}, padded);
    const securityResponse = await exchange(
      'flashBlocks', sm.eraseAndFlash.securityTemplate, security, 'security', bi,
    );
    if (!responsePasses(templates.get(sm.eraseAndFlash.securityTemplate).response, securityResponse)) {
      flashOk = false; flashFailure = `SECURITY_RESPONSE_GATE:${bi}`; break;
    }
  }
  phases.push(flashOk ? 'flashBlocks_complete' : 'flashBlocks_failed');

  // 原厂控制流在 flashEntireData 返回失败后仍执行 PostProgramming。
  const postIds = sm.phases.find((p) => p.id === 'postprogramming').templates;
  let postGatePassed = true;
  for (const id of postIds) {
    const tpl = templates.get(id);
    if (id === 'post.sleep') {
      phases.push('post_sleep_observed:1000000us');
      continue;
    }
    const bytes = id === 'pre.final'
      ? frameFromTemplate(ir, id, { preflightValue24: input.preflightValue24 })
      : frameFromTemplate(ir, id);
    const response = await exchange('postprogramming', id, bytes, tpl.role, tpl.order);
    const policy = id === 'post.gate' ? 'nonempty_or_abort' : 'unchecked';
    if (!responsePasses(policy, response)) {
      postGatePassed = false;
      phases.push(`postprogramming_failed:${id}`);
      break;
    }
  }
  if (postGatePassed) phases.push('postprogramming_complete');

  if (!flashOk) {
    return {
      ok: false,
      failure: flashFailure,
      frames,
      phases,
      postRan: true,
      postGatePassed,
      postCompleted: postGatePassed,
    };
  }
  if (!postGatePassed) {
    return { ok: false, failure: 'POST_RESPONSE_GATE:post.gate', frames, phases, postRan: true, postGatePassed };
  }
  return { ok: true, failure: null, frames, phases, postRan: true, postGatePassed, postCompleted: true };
}
