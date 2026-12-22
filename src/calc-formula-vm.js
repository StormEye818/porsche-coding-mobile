/**
 * Bounded interpreter for package CALC identity formulas (issue #26).
 *
 * The generator emits the already-parsed AST and the exact SYSP dispatcher
 * metadata.  This module never evaluates source text with eval/new Function.
 * Every input read is bounds-checked; absent live inputs are reported as
 * record-local failures so one record cannot disable its whole platform.
 */

const MAX_NODES = 4096;
const MAX_DEPTH = 96;
const MAX_OUTPUT = 8192;
// GetCalcFormSidPid clears this 0x200-byte stack scratch buffer before copying
// the response vector.  Reads beyond responseLen but inside the scratch buffer
// therefore observe 0x00; reads beyond the buffer remain fail-closed.
const DSN_SCRATCH_SIZE = 512;

class CalcVmError extends Error {
  constructor(reason, details = {}) {
    super(reason);
    this.reason = reason;
    this.details = details;
  }
}

const fail = (reason, details = {}) => { throw new CalcVmError(reason, details); };

function toBytes(input) {
  if (input instanceof Uint8Array) return input;
  if (ArrayBuffer.isView(input)) return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  if (Array.isArray(input)) return Uint8Array.from(input, (v) => Number(v) & 0xff);
  return new Uint8Array(0);
}

function cString(values) {
  const bytes = [];
  for (const value of values) {
    const byte = Number(value) & 0xff;
    if (byte === 0) break;
    bytes.push(byte);
  }
  return String.fromCharCode(...bytes);
}

function requireByte(bytes, index, width = 1) {
  if (!Number.isInteger(index) || index < 0 || index + width > DSN_SCRATCH_SIZE) {
    fail('field-out-of-response', { index, width, length: bytes.length });
  }
  return index < bytes.length ? bytes[index] : 0;
}

function hex2(value) {
  return (Number(value) & 0xff).toString(16).toUpperCase().padStart(2, '0');
}

function hex2Lower(value) {
  return (Number(value) & 0xff).toString(16).padStart(2, '0');
}

function dec2(value) {
  return String(Math.max(0, Number(value) | 0)).padStart(2, '0');
}

function numeric(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    fail('formula-type-mismatch');
  }
  return value;
}

function integer(value) {
  return Math.trunc(numeric(value)) | 0;
}

function formatResult(value) {
  if (typeof value === 'string') {
    return trimCString(value);
  }
  if (typeof value !== 'number' || !Number.isFinite(value)) fail('formula-non-finite-result');
  let out;
  if (Number.isInteger(value)) {
    if (!Number.isSafeInteger(value)) fail('formula-integer-out-of-range');
    out = String(Object.is(value, -0) ? 0 : value);
  } else {
    out = value.toFixed(2);
  }
  if (out.length > MAX_OUTPUT) fail('formula-output-too-large');
  return out;
}

function trimCString(value) {
  const nul = value.indexOf('\0');
  return nul >= 0 ? value.slice(0, nul) : value;
}

function evalExpression(node, ctx, depth = 0) {
  if (!node || typeof node !== 'object') fail('formula-ast-invalid');
  if (depth > MAX_DEPTH) fail('formula-depth-limit');
  if (ctx.nodes + 1 > MAX_NODES) fail('formula-node-limit');
  ctx.nodes += 1;
  switch (node.t) {
    case 'number':
      return numeric(Number(node.value));
    case 'variable': {
      const index = Number(node.index);
      const absolute = Number(ctx.byteOffset) + (Number.isInteger(index) && index >= 0 ? index : 0);
      return requireByte(ctx.bytes, absolute);
    }
    case 'unary': {
      const value = evalExpression(node.expr, ctx, depth + 1);
      if (node.op === '!') return numeric(value) === 0 ? 1 : 0;
      if (node.op === '~') return (~integer(value)) >>> 0;
      if (node.op === '-') return -numeric(value);
      if (node.op === '+') return numeric(value);
      fail('formula-operator-unsupported', { op: node.op });
      break;
    }
    case 'bit': {
      const bit = Number(node.bit);
      if (!Number.isInteger(bit) || bit < 0 || bit > 31) fail('formula-bit-index');
      const value = integer(evalExpression(node.expr, ctx, depth + 1));
      return (value >>> bit) & 1;
    }
    case 'binary': {
      const op = node.op;
      const left = evalExpression(node.left, ctx, depth + 1);
      if (op === '&&') return numeric(left) !== 0 && numeric(evalExpression(node.right, ctx, depth + 1)) !== 0 ? 1 : 0;
      if (op === '||') return numeric(left) !== 0 || numeric(evalExpression(node.right, ctx, depth + 1)) !== 0 ? 1 : 0;
      const right = evalExpression(node.right, ctx, depth + 1);
      const a = numeric(left);
      const b = numeric(right);
      switch (op) {
        case '+': return a + b;
        case '-': return a - b;
        case '*': return a * b;
        case '/':
          if (b === 0) fail('formula-division-by-zero');
          return a / b;
        case '%':
          if (b === 0) fail('formula-division-by-zero');
          return a % b;
        case '==': return a === b ? 1 : 0;
        case '!=': return a !== b ? 1 : 0;
        case '<': return a < b ? 1 : 0;
        case '<=': return a <= b ? 1 : 0;
        case '>': return a > b ? 1 : 0;
        case '>=': return a >= b ? 1 : 0;
        case '&': return (integer(a) & integer(b)) >>> 0;
        case '|': return (integer(a) | integer(b)) >>> 0;
        case '^': return (integer(a) ^ integer(b)) >>> 0;
        case '<<': return (integer(a) << (integer(b) & 31)) >>> 0;
        case '>>': return integer(a) >> (integer(b) & 31);
        default: fail('formula-operator-unsupported', { op });
      }
      break;
    }
    case 'call': {
      const args = (node.args || []).map((arg) => evalExpression(arg, ctx, depth + 1));
      switch (node.fn) {
        case 'ASCII':
          return String.fromCharCode(...args.map((value) => integer(value) & 0xff));
        case 'HEX':
          return args.map((value) => hex2Lower(integer(value) & 0xff)).join('');
        case 'string':
          return String.fromCharCode(...args.map((value) => integer(value) & 0xff));
        case 'INT':
          if (args.length !== 1) fail('formula-arity-mismatch', { fn: node.fn });
          return Math.trunc(numeric(args[0]));
        default:
          fail('formula-function-unsupported', { fn: node.fn });
      }
      break;
    }
    default:
      fail('formula-ast-invalid', { type: node.t });
  }
  fail('formula-ast-invalid');
}

function evalStatement(stmt, ctx, depth = 0) {
  if (!stmt || typeof stmt !== 'object') fail('formula-statement-invalid');
  if (depth > MAX_DEPTH) fail('formula-depth-limit');
  if (stmt.t === 'assign') return evalExpression(stmt.expr, ctx, depth + 1);
  if (stmt.t === 'if') {
    const cond = evalExpression(stmt.cond, ctx, depth + 1);
    if (numeric(cond) !== 0) return evalStatement(stmt.then, ctx, depth + 1);
    return stmt.else ? evalStatement(stmt.else, ctx, depth + 1) : '';
  }
  if (stmt.t === 'switch') {
    const actual = numeric(evalExpression(stmt.expr, ctx, depth + 1));
    for (const item of stmt.cases || []) {
      if (actual === numeric(evalExpression(item.value, ctx, depth + 1))) {
        return evalStatement(item.body, ctx, depth + 1);
      }
    }
    return stmt.default ? evalStatement(stmt.default, ctx, depth + 1) : 'N/A';
  }
  fail('formula-statement-invalid', { type: stmt.t });
}

function evalExpressionMode(ast, bytes, byteOffset) {
  const ctx = { bytes, byteOffset, nodes: 0 };
  return formatResult(evalStatement(ast, ctx));
}

function padding0(value) {
  return String(value | 0).padStart(2, '0');
}

/** Exact branches from libPORSCHE_SYSP.so GetSpeDsnCalcInfo @ 0x2B74C. */
function evalSpeDsn(index, bytes, offset) {
  const b = (at) => requireByte(bytes, offset + at);
  const a = (at) => requireByte(bytes, at);
  const len = bytes.length;
  switch (index) {
    case 0:
      if (len === 2) {
        const v = b(0);
        return v === 4 ? `PSM${hex2(v)}` : `A${hex2(v)}`;
      }
      if (len === 3) return `PSM${hex2(b(0))}${hex2(b(1))}`;
      return `A${hex2(a(12))}`;
    case 1: {
      if (len === 4) return cString([b(0), b(1), b(2)]);
      const raw = [b(0), b(1), b(2), b(3)];
      if (raw.every((v) => v === 0xff)) return 'MJU';
      return `M${cString(raw)}`;
    }
    case 2:
      return `G${hex2(b(0))}${hex2(b(1))}`;
    case 3:
      return `G${hex2(b(0))}${hex2(b(1))}${hex2(b(2))}${hex2(b(3))}`;
    case 4:
    case 5:
      return `H${hex2(b(0))}${hex2(b(1))}`;
    case 6:
      return `P${hex2(b(0))}${hex2(b(1))}`;
    case 7:
      return `I${dec2(b(0))}`;
    case 8:
      return `UEB${hex2(b(0))}`;
    case 9:
      return `S${cString([b(0), b(1)])}`;
    case 10:
      return len === 2 ? '' : `T${hex2(b(0))}${hex2(b(1))}`;
    case 11:
      return `0x${hex2(b(0))} ${hex2(b(1))}`;
    case 12: {
      const v = b(0);
      return v & 0x80 ? `I${dec2(v - 0x80)}` : `W${dec2(v)}`;
    }
    case 13: {
      const v = b(0);
      if (v === 0xff) return 'H255';
      return v <= 0x0f ? `H${hex2(v)}` : '';
    }
    case 14:
      return `S${String.fromCharCode(b(0), b(1))}`;
    case 15:
      if (len !== 2) fail('formula-pointer-dependent', { handler: 'LWR', len });
      return `LWR${hex2(b(0))}`;
    case 16:
      if (len !== 2) fail('formula-pointer-dependent', { handler: 'P', len });
      return `P${hex2(b(0))}`;
    case 17:
      return String.fromCharCode(b(-1), b(0), b(1));
    case 18:
      return String(b(0) & 0x0f);
    case 19:
      if (len !== 2) fail('formula-pointer-dependent', { handler: 'V', len });
      return `V${hex2(b(-1))}`;
    case 20:
      return String(b(-2));
    case 21:
      return hex2(b(0) & 0x0f);
    case 22:
      return String(b(0) & 4);
    case 23:
      return String(b(0) & 3);
    case 24:
      return String(b(0) & 0x20);
    case 25: {
      const b0 = b(0) & 0x7f;
      const b1 = b(1);
      const b2 = b(2);
      const b3 = b(3);
      let value = ((b0 << 24) | (b1 << 16) | (b2 << 8) | b3) >>> 0;
      const signedOffset = (value - 0x8c) >>> 0;
      if (signedOffset < 9) return '6';
      value &= 0x7fffffff;
      const adjusted = (value - 0x8a) >>> 0;
      if (adjusted <= 0x10) {
        const mask = 1 << adjusted;
        if ((mask & 0x0001c001) !== 0) return '6';
      }
      return '4';
    }
    case 26: {
      const hi = b(0);
      const lo = b(1);
      let value = (hi << 8) | lo;
      if (lo & 0x80) value -= 0x80;
      return String(value);
    }
    case 27:
      return `${hex2(b(0))}${hex2(b(1))}`;
    default:
      fail('formula-special-handler-unsupported', { index });
  }
}

function rawFourAt(bytes, start) {
  return [
    requireByte(bytes, start),
    requireByte(bytes, start + 1),
    requireByte(bytes, start + 2),
    requireByte(bytes, start + 3),
  ];
}

/** libPORSCHE_SYSP.so GetSpeDsn1A87CalcInfo @ 0x2BAF8 for 0x8F000001. */
function eval1A87Extract4(bytes) {
  for (let index = 0; index + 1 < bytes.length; index += 1) {
    const first = bytes[index];
    const second = bytes[index + 1];
    if ((first === 0x06 && second === 0x50) || (first === 0x0d && second === 0x55)) {
      const value = rawFourAt(bytes, index + 2);
      if (value.every((v) => v === 0xff)) return 'AAAA';
      return cString(value);
    }
  }
  return cString(rawFourAt(bytes, requireByte(bytes, 6) < 0x30 ? 2 : 3));
}

function normalizeRuntimeCommand(value) {
  if (!value) return null;
  if (Array.isArray(value) || ArrayBuffer.isView(value)) {
    return { status: 1, body: toBytes(value) };
  }
  if (typeof value === 'object' && value.body != null) {
    return { status: Number(value.status ?? 1), body: toBytes(value.body) };
  }
  return null;
}

/** libPORSCHE_SYSP.so GetSpeDsn1A87CalcInfo @ 0x2BAF8 for 0x8F000002. */
function eval1A87Hsa(bytes, options) {
  const hsa = (requireByte(bytes, 19) & 8) ? 'HSA' : 'kein HSA';
  const command = normalizeRuntimeCommand(options?.runtimeCommands?.['03022123']);
  if (!command) {
    fail('formula-runtime-command-unavailable', {
      command: '03022123',
      commandFunction: 'PorscheSendCommandByIDEX',
      commandImplSo: 'libPORSCHE_COMM.so:0x13240',
    });
  }
  if (command.status <= 0) return `${hsa}*kein Sondermodell`;
  const retained = requireByte(command.body, 3);
  return `${hsa}*${retained === 0x18 ? 'Sondermodell' : 'kein Sondermodell'}`;
}

function md5Upper(input) {
  const src = toBytes(input);
  const bitLength = src.length * 8;
  const paddedLength = (((src.length + 9) + 63) >> 6) << 6;
  const data = new Uint8Array(paddedLength);
  data.set(src);
  data[src.length] = 0x80;
  const view = new DataView(data.buffer);
  view.setUint32(paddedLength - 8, bitLength >>> 0, true);
  view.setUint32(paddedLength - 4, Math.floor(bitLength / 0x100000000), true);
  const shifts = [7, 12, 17, 22, 5, 9, 14, 20, 4, 11, 16, 23, 6, 10, 15, 21];
  const table = Array.from({ length: 64 }, (_, i) => Math.floor(Math.abs(Math.sin(i + 1)) * 0x100000000) >>> 0);
  let a0 = 0x67452301;
  let b0 = 0xefcdab89;
  let c0 = 0x98badcfe;
  let d0 = 0x10325476;
  for (let chunk = 0; chunk < data.length; chunk += 64) {
    const m = new Uint32Array(16);
    for (let i = 0; i < 16; i += 1) m[i] = view.getUint32(chunk + i * 4, true);
    let a = a0; let b = b0; let c = c0; let d = d0;
    for (let i = 0; i < 64; i += 1) {
      let f; let g;
      if (i < 16) { f = (b & c) | (~b & d); g = i; }
      else if (i < 32) { f = (d & b) | (~d & c); g = (5 * i + 1) & 15; }
      else if (i < 48) { f = b ^ c ^ d; g = (3 * i + 5) & 15; }
      else { f = c ^ (b | ~d); g = (7 * i) & 15; }
      const tmp = d;
      d = c;
      c = b;
      const sum = (a + f + table[i] + m[g]) >>> 0;
      const rotate = shifts[(i >> 4) * 4 + (i & 3)];
      b = (b + ((sum << rotate) | (sum >>> (32 - rotate)))) >>> 0;
      a = tmp;
    }
    a0 = (a0 + a) >>> 0;
    b0 = (b0 + b) >>> 0;
    c0 = (c0 + c) >>> 0;
    d0 = (d0 + d) >>> 0;
  }
  return [a0, b0, c0, d0].map((v) => {
    let out = '';
    for (let i = 0; i < 4; i += 1) out += hex2((v >>> (i * 8)) & 0xff);
    return out;
  }).join('');
}

// GetSpeDsn @ libPORSCHE_READWRITE.so:0xF3BAC appends this eight-byte literal
// (file offset 0x21ADCA) before MyMd5DecryptString @ 0x1058BC.  Keep it as
// raw bytes so the published bundle carries no internal source spelling.
const DSN_MD5_SUFFIX = Object.freeze([0x5f, 0x46, 0x75, 0x63, 0x6b, 0x55, 0x73, 0x61]);

export function evaluateCalcFormula(vm, input, options = {}) {
  if (!vm || vm.engine !== 'porsche-calc') {
    return { ok: false, reason: 'formula-vm-missing', isolate: true };
  }
  const bytes = toBytes(input);
  const byteOffset = Number(options.byteOffset ?? 0);
  if (!Number.isInteger(byteOffset) || byteOffset < 0) {
    return { ok: false, reason: 'invalid-selector-layout', isolate: true };
  }
  try {
    if (bytes.length > DSN_SCRATCH_SIZE || byteOffset >= DSN_SCRATCH_SIZE) {
      fail('field-out-of-response', { length: bytes.length, byteOffset, limit: DSN_SCRATCH_SIZE });
    }
    let value;
    if (vm.mode === 'expression') {
      value = evalExpressionMode(vm.ast, bytes, byteOffset);
    } else if (vm.mode === 'sysp-spe-dsn') {
      value = evalSpeDsn(Number(vm.index), bytes, byteOffset);
    } else if (vm.mode === 'sysp-1a87-extract4') {
      value = eval1A87Extract4(bytes);
    } else if (vm.mode === 'sysp-1a87-hsa-sondermodell') {
      value = eval1A87Hsa(bytes, options);
    } else if (vm.mode === 'sysp-payload-md5') {
      const payload = [];
      for (let i = byteOffset; i < bytes.length; i += 1) {
        if (bytes[i] === 0x00 || bytes[i] === 0xff) break;
        payload.push(bytes[i]);
      }
      value = payload.length
        ? md5Upper(Uint8Array.from([...payload, ...DSN_MD5_SUFFIX]))
        : '';
    } else if (vm.mode === 'sysp-raw3') {
      value = cString([
        requireByte(bytes, byteOffset),
        requireByte(bytes, byteOffset + 1),
        requireByte(bytes, byteOffset + 2),
      ]);
    } else if (vm.mode === 'empty') {
      value = '';
    } else {
      fail('formula-vm-mode-unsupported', { mode: vm.mode });
    }
    if (typeof value === 'string') value = trimCString(value);
    if (typeof value !== 'string' || value.length > MAX_OUTPUT) fail('formula-output-invalid');
    return {
      ok: true,
      value,
      display: value,
      rawValue: Array.from(bytes),
      formulaEngine: 'CALC_VM',
    };
  } catch (error) {
    if (!(error instanceof CalcVmError)) throw error;
    return {
      ok: false,
      reason: error.reason,
      isolate: true,
      details: error.details,
    };
  }
}

export const __test = Object.freeze({ md5Upper, DSN_MD5_SUFFIX });
