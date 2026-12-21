/**
 * Package-driven value codec.
 *
 * `BaseDataType` describes the bytes on the wire.  `DataType` describes the
 * value produced by the diagnostic formula.  They are deliberately kept separate:
 * for example, A_ASCIISTRING/ISO-8859-2 can produce A_UNICODE2STRING, while
 * the raw bytes remain an 8-bit ASCII string.
 *
 * The module never guesses a formula, formula kind or byte order.  Anything
 * it cannot decode and invert is returned as raw-only and is refused by
 * schema.canWrite before a frame can be constructed.
 */

const UNSIGNED_TYPES = new Set([
  'A_UINT8', 'A_UINT16', 'A_UINT32', 'A_UINT64',
]);
const SIGNED_TYPES = new Set([
  'A_INT8', 'A_INT16', 'A_INT32', 'A_INT64',
]);
const FLOAT_TYPES = new Set(['A_FLOAT32', 'A_FLOAT64']);
const BYTE_TYPES = new Set(['A_BYTEFIELD']);
const STRING_TYPES = new Set([
  'A_ASCIISTRING', 'A_UNICODE2STRING', 'A_UTF8STRING',
]);
const TEXT_TYPES = new Set([...BYTE_TYPES, ...STRING_TYPES]);
const NUMERIC_TYPES = new Set([
  ...UNSIGNED_TYPES, ...SIGNED_TYPES, ...FLOAT_TYPES,
]);
const SUPPORTED_KINDS = new Set([
  'IDENTICAL', 'LINEAR', 'TEXTTABLE', 'SCALE-LINEAR', 'TAB-INTP',
]);

const encoderMaps = new Map();

function typeName(value) {
  return String(value || '').trim().toUpperCase();
}

function formulaOf(desc) {
  if (desc?.formulaDef && typeof desc.formulaDef === 'object') return desc.formulaDef;
  if (desc?.formula && typeof desc.formula === 'object') return desc.formula;
  return desc || {};
}

function packageDisallows(desc, formula) {
  if (desc?.formulaUnsupported === true) {
    return desc.codecUnsupportedReason || formula?.codecUnsupportedReason || 'formula-unsupported';
  }
  if (formula?.codecSupported === false) {
    return formula.codecUnsupportedReason || 'formula-unsupported';
  }
  if (desc?.codecSupported === false) {
    return desc.codecUnsupportedReason || formula?.codecUnsupportedReason || 'formula-unsupported';
  }
  return null;
}

function storageTypeOf(desc, formula) {
  return typeName(formula.baseDataType || desc?.baseDataType
    || formula.dataType || desc?.dataType);
}

function resultTypeOf(desc, formula) {
  return typeName(formula.dataType || desc?.dataType
    || formula.baseDataType || desc?.baseDataType);
}

function kindOf(desc, formula) {
  return typeName(formula.kind || formula.formulaKind || desc?.formulaKind);
}

function widthOf(desc, formula) {
  const n = Number(formula.effectiveBitLength ?? formula.bitLength
    ?? desc?.bitsize ?? formula.bitSize);
  return Number.isInteger(n) && n > 0 && n <= 4096 ? n : 0;
}

function highLowOf(desc, formula) {
  const raw = formula.highLow ?? desc?.highLow;
  if (raw == null) return null;
  const n = Number(raw);
  return n === 0 || n === 1 ? n : null;
}

function bigOf(value) {
  if (typeof value === 'bigint') return value;
  if (typeof value === 'number' && Number.isSafeInteger(value)) return BigInt(value);
  if (typeof value === 'string' && /^0x[0-9a-f]+$/i.test(value.trim())) {
    try { return BigInt(value.trim()); } catch { return null; }
  }
  return null;
}

function numberIfSafe(value) {
  return typeof value === 'bigint' && value <= BigInt(Number.MAX_SAFE_INTEGER)
    ? Number(value)
    : value;
}

function hexBytes(bytes) {
  return Array.from(bytes || [])
    .map((b) => Number(b).toString(16).toUpperCase().padStart(2, '0'))
    .join(' ');
}

function bytesEqual(a, b) {
  const x = Array.from(a || []);
  const y = Array.from(b || []);
  return x.length === y.length && x.every((v, i) => v === y[i]);
}

function maskOf(formula, width) {
  if (formula.bitMask == null || formula.bitMask === 0 || formula.bitMask === '0') {
    return { ok: true, mask: null };
  }
  try {
    const mask = BigInt(String(formula.bitMask));
    const all = (1n << BigInt(width)) - 1n;
    if (mask < 0n || mask > all) return { ok: false, reason: 'bit-mask-outside-width' };
    return { ok: true, mask };
  } catch {
    return { ok: false, reason: 'invalid-bit-mask' };
  }
}

function usesBigEndianBytes(highLow, width, bit = 0) {
  return highLow === 1 && bit === 0 && width > 8 && width % 8 === 0;
}

function fieldLayout(rawBytes, desc, width, highLow, { text = false } = {}) {
  const byte = Number(desc?.byte);
  const bit = Number(desc?.bit ?? 0);
  if (!Number.isInteger(byte) || byte < 0
      || !Number.isInteger(bit) || bit < 0 || bit > 7) {
    return { ok: false, reason: 'invalid-field-layout' };
  }
  if (text && (bit !== 0 || width % 8 !== 0)) {
    return { ok: false, reason: 'text-field-not-byte-aligned' };
  }
  const n = Math.ceil((bit + width) / 8);
  if (byte + n > rawBytes.length) return { ok: false, reason: 'field-out-of-response' };
  return {
    ok: true,
    byte,
    bit,
    n,
    storageBytes: Array.from(rawBytes.slice(byte, byte + n)),
  };
}

function bitsToBigInt(bytes, bit, width) {
  let v = 0n;
  for (let i = 0; i < width; i++) {
    const abs = bit + i;
    const b = bytes[abs >> 3];
    if (b == null) return null;
    if ((b >> (abs & 7)) & 1) v |= 1n << BigInt(i);
  }
  return v;
}

function rawFieldFromLayout(layout, width, highLow) {
  const logical = layout.storageBytes.slice();
  if (usesBigEndianBytes(highLow, width, layout.bit)) logical.reverse();
  return bitsToBigInt(logical, layout.bit, width);
}

function wireBytesFromRaw(raw, width, highLow, bit = 0) {
  const n = width / 8;
  let v = raw;
  const logical = new Array(n);
  for (let i = 0; i < n; i++) {
    logical[i] = Number(v & 0xffn);
    v = v >> 8n;
  }
  return usesBigEndianBytes(highLow, width, bit) ? logical.reverse() : logical;
}

export function rawFieldBytes(rawValue, desc) {
  const formula = formulaOf(desc);
  const width = widthOf(desc, formula) || Number(desc?.bitsize || 0);
  const raw = bigOf(rawValue);
  if (!width || width % 8 || raw == null) return null;
  const highLow = highLowOf(desc, formula);
  return wireBytesFromRaw(raw, width, highLow, Number(desc?.bit ?? 0));
}

function rawFromWireBytes(bytes, width, highLow, bit = 0) {
  const n = width / 8;
  if (bytes.length !== n) return null;
  const logical = usesBigEndianBytes(highLow, width, bit)
    ? Array.from(bytes).reverse() : Array.from(bytes);
  let v = 0n;
  for (let i = n - 1; i >= 0; i--) v = (v << 8n) | BigInt(logical[i]);
  return numberIfSafe(v);
}

function bytesToBigEndianInt(bytes) {
  let v = 0n;
  for (const b of bytes) v = (v << 8n) | BigInt(b);
  return v;
}

function integerFromBigEndian(value, n) {
  const all = 1n << BigInt(n * 8);
  if (value < 0n || value >= all) return null;
  const out = new Array(n);
  let v = value;
  for (let i = n - 1; i >= 0; i--) {
    out[i] = Number(v & 0xffn);
    v >>= 8n;
  }
  return out;
}

function floatFromBits(raw, width) {
  if (width !== 32 && width !== 64) return null;
  const bytes = new Uint8Array(width / 8);
  let v = raw;
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = Number(v & 0xffn);
    v >>= 8n;
  }
  const dv = new DataView(bytes.buffer);
  const out = width === 32 ? dv.getFloat32(0, true) : dv.getFloat64(0, true);
  return Number.isFinite(out) ? out : null;
}

function storageNumber(raw, width, storageType) {
  if (FLOAT_TYPES.has(storageType)) return floatFromBits(raw, width);
  if (SIGNED_TYPES.has(storageType)) {
    if (width < 1) return null;
    const sign = 1n << BigInt(width - 1);
    const signed = raw >= sign ? raw - (1n << BigInt(width)) : raw;
    return numberIfSafe(signed);
  }
  if (UNSIGNED_TYPES.has(storageType)) return numberIfSafe(raw);
  return null;
}

function packScalar(value, width, storageType) {
  if (FLOAT_TYPES.has(storageType)) {
    const n = Number(value);
    if (!Number.isFinite(n)) return null;
    const out = new Uint8Array(width / 8);
    const dv = new DataView(out.buffer);
    if (storageType === 'A_FLOAT32' && width === 32) dv.setFloat32(0, n, true);
    else if (storageType === 'A_FLOAT64' && width === 64) dv.setFloat64(0, n, true);
    else return null;
    let raw = 0n;
    for (let i = out.length - 1; i >= 0; i--) raw = (raw << 8n) | BigInt(out[i]);
    return raw;
  }
  let v;
  if (typeof value === 'bigint') v = value;
  else if (typeof value === 'number' && Number.isInteger(value)) v = BigInt(value);
  else if (typeof value === 'string' && /^-?\d+$/.test(value.trim())) v = BigInt(value.trim());
  else return null;
  if (SIGNED_TYPES.has(storageType)) {
    const lo = -(1n << BigInt(width - 1));
    const hi = (1n << BigInt(width - 1)) - 1n;
    if (v < lo || v > hi) return null;
    return v < 0n ? (1n << BigInt(width)) + v : v;
  }
  if (UNSIGNED_TYPES.has(storageType)) {
    const all = (1n << BigInt(width)) - 1n;
    if (v < 0n || v > all) return null;
    return v;
  }
  return null;
}

function finiteNumber(v) {
  const n = typeof v === 'bigint' ? Number(v) : Number(v);
  return Number.isFinite(n) ? n : null;
}

function applyLinear(desc, x) {
  const xa = Number(desc.xa ?? 0);
  const xb = Number(desc.xb ?? 1);
  const xc = Number(desc.xc ?? 1);
  if (![xa, xb, xc].every(Number.isFinite) || xb === 0 || xc === 0) return null;
  // 线性换算公式：(x * Xc - Xa) / Xb
  const out = (Number(x) * xc - xa) / xb;
  return Number.isFinite(out) ? out : null;
}

function inverseLinear(desc, physical) {
  const xa = Number(desc.xa ?? 0);
  const xb = Number(desc.xb ?? 1);
  const xc = Number(desc.xc ?? 1);
  if (![xa, xb, xc].every(Number.isFinite) || xb === 0 || xc === 0) return null;
  const x = (Number(physical) * xb + xa) / xc;
  return Number.isFinite(x) ? x : null;
}

function formulaMaps(formula) {
  const maps = Array.isArray(formula?.maps) ? formula.maps : [];
  const ic = Array.isArray(formula?.ic) ? formula.ic : [];
  return [...maps, ...ic];
}

function mapLabel(hit) {
  return String(hit?.label ?? hit?.textId);
}

function texttableBounds(m) {
  const loRaw = Array.isArray(m) ? m[0] : m?.lower;
  const hiRaw = Array.isArray(m) ? m[1] : m?.upper;
  if (loRaw == null || hiRaw == null) return null;
  try {
    return {
      lower: BigInt(String(loRaw)),
      upper: BigInt(String(hiRaw)),
      label: Array.isArray(m) ? String(m[3] ?? m[2]) : mapLabel(m),
    };
  } catch {
    return null;
  }
}

function texttableHasConflict(formula) {
  const maps = formulaMaps(formula).map(texttableBounds).filter(Boolean)
    .sort((a, b) => (a.lower < b.lower ? -1 : a.lower > b.lower ? 1 : 0));
  for (let i = 1; i < maps.length; i += 1) {
    const current = maps[i];
    for (let j = i - 1; j >= 0; j -= 1) {
      const previous = maps[j];
      if (previous.upper < current.lower) break;
      if (current.upper >= previous.lower && current.label !== previous.label) return true;
    }
  }
  return false;
}

function findMap(formula, raw) {
  const maps = formulaMaps(formula);
  if (texttableHasConflict(formula)) return { conflict: true };
  let matched = null;
  let n;
  try {
    n = typeof raw === 'bigint' ? raw : BigInt(raw);
  } catch {
    return null;
  }
  for (const m of maps) {
    const loRaw = Array.isArray(m) ? m[0] : m?.lower;
    const hiRaw = Array.isArray(m) ? m[1] : m?.upper;
    if (loRaw == null || hiRaw == null) continue;
    let lo;
    let hi;
    try {
      lo = BigInt(String(loRaw));
      hi = BigInt(String(hiRaw));
    } catch {
      continue;
    }
    if (n >= lo && n <= hi) {
      const hit = {
        lower: lo,
        upper: hi,
        textId: Array.isArray(m) ? m[2] : (m?.textId ?? m?.label),
        label: Array.isArray(m) ? (m[3] ?? m[2]) : (m?.label ?? m?.textId),
      };
      if (matched && mapLabel(matched) !== mapLabel(hit)) {
        return { conflict: true, lower: lo, upper: hi };
      }
      if (!matched) matched = hit;
    }
  }
  return matched;
}

function findSegment(segments, x) {
  const n = Number(x);
  if (!Number.isFinite(n)) return null;
  for (const seg of segments || []) {
    const lo = Number(seg.lower);
    const hi = Number(seg.upper);
    if (Number.isFinite(lo) && Number.isFinite(hi) && n >= lo && n <= hi) return seg;
  }
  return null;
}

function decodePhysicalNumber(desc, formula, x, raw, width, storageType, resultType) {
  const kind = kindOf(desc, formula);
  if (!kind) return { ok: false, rawOnly: true, reason: 'formula-missing' };
  if (kind === 'IDENTICAL') {
    let value = x;
    if (SIGNED_TYPES.has(resultType) || UNSIGNED_TYPES.has(resultType)) {
      if (SIGNED_TYPES.has(storageType) !== SIGNED_TYPES.has(resultType)) {
        value = storageNumber(raw, width, resultType);
      }
    }
    if (value == null) return { ok: false, rawOnly: true, reason: 'datatype-conversion-failed' };
    return { ok: true, value, display: String(value) };
  }
  if (kind === 'LINEAR' || kind === 'SCALE-LINEAR' || kind === 'TAB-INTP') {
    let d = formula;
    if (kind === 'SCALE-LINEAR' || kind === 'TAB-INTP') {
      d = findSegment(formula.segments, x);
      if (!d) return { ok: false, rawOnly: true, reason: 'piecewise-range-missing' };
    }
    const value = applyLinear(d, x);
    if (value == null) return { ok: false, rawOnly: true, reason: 'formula-non-finite' };
    const precision = Number.isInteger(formula.precision) ? formula.precision : null;
    return {
      ok: true,
      value,
      display: precision == null ? String(value) : value.toFixed(precision),
    };
  }
  if (kind === 'TEXTTABLE') {
    const hit = findMap(formula, x);
    if (!hit) return { ok: false, rawOnly: true, reason: 'texttable-unmapped' };
    if (hit.conflict) return { ok: false, rawOnly: true, reason: 'texttable-map-conflict' };
    const label = String(hit.label ?? hit.textId);
    return { ok: true, value: label, display: label };
  }
  if (kind === 'COMPUCODE') {
    return { ok: false, rawOnly: true, reason: 'compucode-not-executed' };
  }
  return { ok: false, rawOnly: true, reason: `formula-kind-${kind}` };
}

function encodingLabel(formula, storageType, highLow) {
  const raw = String(formula.encoding || '').trim().toUpperCase();
  if (storageType === 'A_UNICODE2STRING') {
    if (/BE$/.test(raw) || raw === 'UCS-2BE') return 'utf-16be';
    if (/LE$/.test(raw) || raw === 'UCS-2LE') return 'utf-16le';
    return highLow === 1 ? 'utf-16be' : 'utf-16le';
  }
  if (storageType === 'A_UTF8STRING' || raw === 'UTF-8' || raw === 'UTF8') return 'utf-8';
  if (raw === 'ISO-8859-2' || raw === 'ISO8859-2') return 'iso-8859-2';
  if (raw === 'ISO-8859-1' || raw === 'ISO8859-1') return 'iso-8859-1';
  if (raw === 'GB18030' || raw === 'GBK') return 'gb18030';
  if (!raw || raw === 'UNDEFINED' || raw === 'ASCII') return 'ascii';
  return null;
}

function trimDecodedText(bytes, formula, unicode = false) {
  const termination = String(formula.termination || '').trim().toUpperCase();
  if (termination === 'ZERO' || termination === 'END-OF-PDU') {
    const cut = bytes.indexOf(0);
    if (termination === 'ZERO' && cut >= 0) return bytes.slice(0, cut);
  }
  if (!unicode) {
    let end = bytes.length;
    while (end > 0 && bytes[end - 1] === 0) end--;
    return bytes.slice(0, end);
  }
  return bytes;
}

function decodeTextValue(layout, desc, formula, width, storageType, highLow) {
  const wire = layout.storageBytes.slice(0, width / 8);
  if (storageType === 'A_BYTEFIELD') {
    const kind = kindOf(desc, formula);
    if (kind === 'TEXTTABLE') {
      const hit = findMap(formula, bytesToBigEndianInt(wire));
      if (!hit) {
        return {
          ok: false, rawOnly: true, reason: 'texttable-unmapped',
          rawBytes: wire, rawValue: wire, display: hexBytes(wire),
        };
      }
      if (hit.conflict) {
        return {
          ok: false, rawOnly: true, reason: 'texttable-map-conflict',
          rawBytes: wire, rawValue: wire, display: hexBytes(wire),
        };
      }
      const label = String(hit.label ?? hit.textId);
      return {
        ok: true, value: label, display: label,
        rawBytes: wire, rawValue: wire,
      };
    }
    if (kind !== 'IDENTICAL') {
      return {
        ok: false, rawOnly: true, reason: `text-formula-${kind || 'missing'}`,
        rawBytes: wire, rawValue: wire, display: hexBytes(wire),
      };
    }
    return {
      ok: true, value: wire, display: hexBytes(wire),
      rawBytes: wire, rawValue: wire,
    };
  }

  const unicode = storageType === 'A_UNICODE2STRING';
  const enc = encodingLabel(formula, storageType, highLow);
  if (!enc) {
    return {
      ok: false, rawOnly: true, reason: 'unsupported-text-encoding',
      rawBytes: wire, rawValue: wire, display: hexBytes(wire),
    };
  }
  if (unicode && wire.length % 2) {
    return {
      ok: false, rawOnly: true, reason: 'unicode2-odd-byte-length',
      rawBytes: wire, rawValue: wire, display: hexBytes(wire),
    };
  }
  const trimmed = trimDecodedText(wire, formula, unicode);
  try {
    const text = new TextDecoder(enc, { fatal: true }).decode(Uint8Array.from(trimmed));
    const clean = unicode ? text.replace(/\0+$/g, '') : text;
    return {
      ok: true, value: clean, display: clean,
      rawBytes: wire, rawValue: wire,
    };
  } catch {
    return {
      ok: false, rawOnly: true, reason: 'string-decode-failed',
      rawBytes: wire, rawValue: wire, display: hexBytes(wire),
    };
  }
}

function decodeNumericRaw(raw, desc, formula, width, storageType, resultType) {
  const kind = kindOf(desc, formula);
  if (!SUPPORTED_KINDS.has(kind)) {
    return { ok: false, rawOnly: true, reason: kind ? `formula-kind-${kind}` : 'formula-missing' };
  }
  const mask = maskOf(formula, width);
  if (!mask.ok) return { ok: false, rawOnly: true, reason: mask.reason };
  const masked = mask.mask == null ? raw : raw & mask.mask;
  const base = storageNumber(masked, width, storageType);
  if (base == null) {
    return { ok: false, rawOnly: true, reason: 'datatype-conversion-failed' };
  }
  const decoded = decodePhysicalNumber(
    desc, formula, base, masked, width, storageType, resultType,
  );
  return {
    ...decoded,
    rawValue: numberIfSafe(raw),
    logicalRaw: numberIfSafe(masked),
  };
}

function commonMeta(desc, formula, width, storageType, resultType, highLow) {
  return {
    width,
    highLow,
    baseDataType: storageType,
    dataType: resultType,
    formulaKind: kindOf(desc, formula) || null,
    unit: formula.unit ?? desc?.unit ?? null,
    precision: Number.isInteger(formula.precision) ? formula.precision
      : (Number.isInteger(desc?.precision) ? desc.precision : null),
  };
}

function failure(reason, rawHex, storageType, resultType, formula) {
  return {
    ok: false, rawOnly: true, reason, rawHex,
    baseDataType: storageType || null,
    dataType: resultType || null,
    formulaKind: kindOf({}, formula) || null,
  };
}

/**
 * Decode a complete response block read from an ECU.
 */
export function decodePhysical(rawBytes, desc) {
  const bytes = Array.from(rawBytes || []);
  const formula = formulaOf(desc);
  const width = widthOf(desc, formula);
  const storageType = storageTypeOf(desc, formula);
  const resultType = resultTypeOf(desc, formula);
  const highLow = highLowOf(desc, formula);
  const rawHex = hexBytes(bytes);
  if (!width) return failure('missing-bit-width', rawHex, storageType, resultType, formula);
  const blocked = packageDisallows(desc, formula);
  if (blocked) {
    return {
      ...failure(blocked, rawHex, storageType, resultType, formula),
      display: rawHex, rawBytes: bytes, rawValue: bytes,
    };
  }
  if (TEXT_TYPES.has(storageType)) {
    const layout = fieldLayout(bytes, desc, width, highLow, { text: true });
    if (!layout.ok) return failure(layout.reason, rawHex, storageType, resultType, formula);
    const decoded = decodeTextValue(layout, desc, formula, width, storageType, highLow);
    return {
      ...decoded,
      rawHex,
      fieldHex: hexBytes(layout.storageBytes.slice(0, width / 8)),
      ...commonMeta(desc, formula, width, storageType, resultType, highLow),
    };
  }
  if (!NUMERIC_TYPES.has(storageType)) {
    return failure(`unsupported-base-type-${storageType || 'missing'}`, rawHex,
      storageType, resultType, formula);
  }
  if (highLow == null) return failure('missing-or-invalid-high-low', rawHex,
    storageType, resultType, formula);
  const layout = fieldLayout(bytes, desc, width, highLow);
  if (!layout.ok) return failure(layout.reason, rawHex, storageType, resultType, formula);
  const raw = rawFieldFromLayout(layout, width, highLow);
  if (raw == null) return failure('bit-read-out-of-range', rawHex, storageType, resultType, formula);
  const decoded = decodeNumericRaw(raw, desc, formula, width, storageType, resultType);
  return {
    ...decoded,
    rawHex,
    fieldHex: hexBytes(layout.storageBytes),
    ...commonMeta(desc, formula, width, storageType, resultType, highLow),
  };
}

/**
 * Decode an already-extracted raw field value.
 */
export function decodeRawValue(rawValue, desc) {
  const formula = formulaOf(desc);
  const width = widthOf(desc, formula) || Number(desc?.bitsize || 0);
  const raw = bigOf(rawValue);
  const storageType = storageTypeOf(desc, formula);
  const resultType = resultTypeOf(desc, formula);
  const highLow = highLowOf(desc, formula);
  if (raw == null || width < 1) {
    return { ok: false, rawOnly: true, reason: 'raw-value-unavailable' };
  }
  const blocked = packageDisallows(desc, formula);
  if (blocked) {
    const fieldBytes = width % 8 === 0
      ? wireBytesFromRaw(raw, width, highLow, Number(desc?.bit ?? 0)) : null;
    return {
      ok: false, rawOnly: true, reason: blocked,
      rawHex: fieldBytes ? hexBytes(fieldBytes) : null,
      fieldHex: fieldBytes ? hexBytes(fieldBytes) : null,
      display: fieldBytes ? hexBytes(fieldBytes) : String(raw),
      ...commonMeta(desc, formula, width, storageType, resultType, highLow),
    };
  }
  if (TEXT_TYPES.has(storageType)) {
    if (!Number.isInteger(width) || width % 8) {
      return { ok: false, rawOnly: true, reason: 'text-field-not-byte-aligned' };
    }
    const wire = wireBytesFromRaw(raw, width, highLow, Number(desc?.bit ?? 0));
    const layout = { storageBytes: wire, n: wire.length };
    const decoded = decodeTextValue(layout, desc, formula, width, storageType, highLow);
    return {
      ...decoded,
      ...commonMeta(desc, formula, width, storageType, resultType, highLow),
    };
  }
  if (!NUMERIC_TYPES.has(storageType)) {
    return { ok: false, rawOnly: true, reason: `unsupported-base-type-${storageType || 'missing'}` };
  }
  if (highLow == null) return { ok: false, rawOnly: true, reason: 'missing-or-invalid-high-low' };
  const decoded = decodeNumericRaw(raw, desc, formula, width, storageType, resultType);
  const fieldBytes = width % 8 === 0
    ? wireBytesFromRaw(raw, width, highLow, Number(desc?.bit ?? 0)) : null;
  return {
    ...decoded,
    rawHex: fieldBytes ? hexBytes(fieldBytes) : null,
    fieldHex: fieldBytes ? hexBytes(fieldBytes) : null,
    ...(decoded.ok ? {} : { display: fieldBytes ? hexBytes(fieldBytes) : String(raw) }),
    ...commonMeta(desc, formula, width, storageType, resultType, highLow),
  };
}

function singleByteReverseMap(label) {
  if (encoderMaps.has(label)) return encoderMaps.get(label);
  let out;
  try {
    const decoder = new TextDecoder(label, { fatal: true });
    out = new Map();
    for (let b = 0; b <= 255; b++) {
      const ch = decoder.decode(Uint8Array.of(b));
      if ([...ch].length === 1 && !out.has(ch)) out.set(ch, b);
    }
  } catch {
    out = null;
  }
  encoderMaps.set(label, out);
  return out;
}

function encodeTextBytes(text, storageType, formula, highLow) {
  const s = String(text ?? '');
  if (s.includes('\0')) return { ok: false, reason: 'string-contains-nul' };
  if (storageType === 'A_UNICODE2STRING') {
    const be = encodingLabel(formula, storageType, highLow) === 'utf-16be';
    const out = [];
    for (let i = 0; i < s.length; i++) {
      const code = s.charCodeAt(i);
      if (be) out.push(code >> 8, code & 0xff);
      else out.push(code & 0xff, code >> 8);
    }
    return { ok: true, bytes: out };
  }
  if (storageType === 'A_UTF8STRING') {
    return { ok: true, bytes: Array.from(new TextEncoder().encode(s)) };
  }
  const enc = encodingLabel(formula, storageType, highLow);
  const map = enc ? singleByteReverseMap(enc) : null;
  if (!map) return { ok: false, reason: 'text-encoding-not-invertible' };
  const out = [];
  for (const ch of s) {
    if (!map.has(ch)) return { ok: false, reason: 'character-unmappable' };
    out.push(map.get(ch));
  }
  return { ok: true, bytes: out };
}

function encodeTextField(physical, desc, formula, width, storageType, highLow) {
  const n = width / 8;
  if (storageType === 'A_BYTEFIELD') {
    const kind = kindOf(desc, formula);
    if (kind === 'TEXTTABLE') {
      const maps = formulaMaps(formula);
      const wanted = String(physical);
      const numeric = /^\d+$/.test(wanted) ? Number(wanted) : null;
      const hit = maps.find((m) => {
        const label = String(m?.label ?? m?.textId);
        if (label === wanted) return true;
        const lo = m?.lower;
        const hi = m?.upper;
        return numeric != null && lo != null && hi != null
          && String(lo) === String(hi) && Number(lo) === numeric;
      });
      if (!hit || String(hit.lower) !== String(hit.upper)) {
        return { ok: false, reason: 'texttable-not-invertible' };
      }
      const wire = integerFromBigEndian(BigInt(String(hit.lower)), n);
      if (!wire) return { ok: false, reason: 'texttable-key-outside-width' };
      const raw = rawFromWireBytes(wire, width, highLow, Number(desc?.bit ?? 0));
      return raw == null ? { ok: false, reason: 'bytefield-pack-failed' } : { ok: true, rawValue: raw };
    }
    if (kind !== 'IDENTICAL') return { ok: false, reason: `text-formula-${kind || 'missing'}` };
    let wire;
    if (Array.isArray(physical) || ArrayBuffer.isView(physical)) {
      wire = Array.from(physical);
    } else {
      const h = String(physical).replace(/^0x/i, '').replace(/[\s:]/g, '');
      if (!h || h.length % 2 || !/^[0-9a-f]+$/i.test(h)) {
        return { ok: false, reason: 'invalid-bytefield-input' };
      }
      wire = h.match(/../g).map((x) => parseInt(x, 16));
    }
    if (wire.length !== n) return { ok: false, reason: 'bytefield-width-mismatch' };
    const raw = rawFromWireBytes(wire, width, highLow, Number(desc?.bit ?? 0));
    return raw == null ? { ok: false, reason: 'bytefield-pack-failed' } : { ok: true, rawValue: raw };
  }
  if (kindOf(desc, formula) !== 'IDENTICAL') {
    return { ok: false, reason: `text-formula-${kindOf(desc, formula) || 'missing'}` };
  }
  const encoded = encodeTextBytes(physical, storageType, formula, highLow);
  if (!encoded.ok) return encoded;
  if (encoded.bytes.length > n) return { ok: false, reason: 'text-exceeds-field-width' };
  const wire = [...encoded.bytes, ...new Array(n - encoded.bytes.length).fill(0)];
  const raw = rawFromWireBytes(wire, width, highLow, Number(desc?.bit ?? 0));
  return raw == null ? { ok: false, reason: 'string-pack-failed' } : { ok: true, rawValue: raw };
}

function inverseForFormula(desc, formula, physical) {
  const kind = kindOf(desc, formula);
  if (kind === 'IDENTICAL') {
    if (typeof physical === 'bigint') return physical;
    if (typeof physical === 'number' && Number.isFinite(physical)) return physical;
    if (typeof physical === 'string' && /^-?\d+$/.test(physical.trim())) {
      return BigInt(physical.trim());
    }
    return null;
  }
  if (kind === 'LINEAR') return inverseLinear(formula, physical);
  if (kind === 'SCALE-LINEAR' || kind === 'TAB-INTP') {
    const hits = [];
    for (const seg of formula.segments || []) {
      const x = inverseLinear(seg, physical);
      if (!Number.isFinite(x)) continue;
      const lo = Number(seg.lower);
      const hi = Number(seg.upper);
      if (x >= lo && x <= hi) hits.push(x);
    }
    const unique = [...new Set(hits)];
    return unique.length === 1 ? unique[0] : null;
  }
  if (kind === 'TEXTTABLE') {
    const wanted = String(physical);
    const numeric = /^-?\d+$/.test(wanted) ? BigInt(wanted) : null;
    const maps = formulaMaps(formula);
    const hits = [];
    for (const m of maps) {
      const label = String(m?.label ?? m?.textId);
      const numericHit = numeric != null && m?.lower != null && m?.upper != null
        && String(m.lower) === String(m.upper) && BigInt(String(m.lower)) === numeric;
      if (label !== wanted && !numericHit) continue;
      if (m?.lower == null || m?.upper == null || String(m.lower) !== String(m.upper)) {
        return null;
      }
      hits.push(BigInt(String(m.lower)));
    }
    // 同一显示文本可对应多个原始码时必须拒写，不能靠 find() 取首项猜一个。
    const unique = [...new Set(hits.map(String))];
    return unique.length === 1 ? BigInt(unique[0]) : null;
  }
  return null;
}

function samePhysical(a, b) {
  if (Array.isArray(a) || ArrayBuffer.isView(a)) {
    return Array.isArray(b) && bytesEqual(a, b);
  }
  if (typeof a === 'string') return typeof b === 'string' && a === b;
  if (typeof a === 'bigint' || typeof b === 'bigint') {
    try { return BigInt(a) === BigInt(b); } catch { return false; }
  }
  const x = Number(a);
  const y = Number(b);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return false;
  return Math.abs(x - y) <= 1e-9 * Math.max(1, Math.abs(x), Math.abs(y));
}

/**
 * Encode a physical value to a raw field value.
 *
 * For a non-zero BitMask, rawValue contains only the bits covered by the mask.
 * Coder.applyChange merges those bits with the preserved unmasked bits before
 * calling injectField.
 */
export function encodePhysicalValue(physical, desc) {
  const formula = formulaOf(desc);
  const width = widthOf(desc, formula);
  const storageType = storageTypeOf(desc, formula);
  const resultType = resultTypeOf(desc, formula);
  const highLow = highLowOf(desc, formula);
  const kind = kindOf(desc, formula);
  if (!width) return { ok: false, reason: 'missing-bit-width' };
  const blocked = packageDisallows(desc, formula);
  if (blocked) return { ok: false, reason: blocked };
  if (!SUPPORTED_KINDS.has(kind)) {
    return { ok: false, reason: kind ? `formula-kind-${kind}` : 'formula-missing' };
  }
  if (kind === 'TEXTTABLE' && texttableHasConflict(formula)) {
    return { ok: false, reason: 'texttable-map-conflict' };
  }
  if (TEXT_TYPES.has(storageType)) {
    if (width % 8) return { ok: false, reason: 'text-field-not-byte-aligned' };
    if (resultType !== storageType && resultType !== 'A_UNICODE2STRING') {
      return { ok: false, reason: `numeric-to-text-${resultType}` };
    }
    const encoded = encodeTextField(
      physical, desc, formula, width, storageType, highLow == null ? 1 : highLow,
    );
    if (!encoded.ok) return encoded;
    const again = decodeRawValue(encoded.rawValue, desc);
    if (!again.ok || !samePhysical(physical, again.value)) {
      return { ok: false, reason: 'roundtrip-mismatch' };
    }
    return { ok: true, rawValue: encoded.rawValue };
  }
  if (!NUMERIC_TYPES.has(storageType)) {
    return { ok: false, reason: `unsupported-base-type-${storageType || 'missing'}` };
  }
  if (highLow == null) return { ok: false, reason: 'missing-or-invalid-high-low' };
  let physicalNorm = physical;
  if (kind !== 'TEXTTABLE' && typeof physical === 'string') {
    const s = physical.trim();
    if (/^-?\d+$/.test(s)) physicalNorm = BigInt(s);
    else if (/^[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?$/i.test(s)) physicalNorm = Number(s);
    else return { ok: false, reason: 'invalid-numeric-input' };
  }
  const inverse = inverseForFormula(desc, formula, physicalNorm);
  if (inverse == null) return { ok: false, reason: 'formula-not-invertible' };
  let raw = packScalar(inverse, width, storageType);
  if (raw == null) return { ok: false, reason: 'raw-value-out-of-range' };
  const mask = maskOf(formula, width);
  if (!mask.ok) return { ok: false, reason: mask.reason };
  if (mask.mask != null) raw &= mask.mask;
  const again = decodeRawValue(numberIfSafe(raw), desc);
  if (!again.ok) return { ok: false, reason: 'roundtrip-failed' };
  if (!samePhysical(physicalNorm, again.value)) return { ok: false, reason: 'roundtrip-mismatch' };
  return {
    ok: true,
    rawValue: numberIfSafe(raw),
    bitMask: mask.mask == null ? null : numberIfSafe(mask.mask),
  };
}

/**
 * Merge an encoded masked value into the current raw field.  Bits outside the
 * package BitMask are preserved byte-for-byte.
 */
export function mergeMaskedRaw(currentRaw, nextRaw, desc) {
  const formula = formulaOf(desc);
  const width = widthOf(desc, formula);
  const current = bigOf(currentRaw);
  const next = bigOf(nextRaw);
  if (!width || current == null || next == null) return null;
  const mask = maskOf(formula, width);
  if (!mask.ok) return null;
  const all = (1n << BigInt(width)) - 1n;
  if (current < 0n || current > all || next < 0n || next > all) return null;
  if (mask.mask == null) return numberIfSafe(next);
  return numberIfSafe((current & (~mask.mask & all)) | (next & mask.mask));
}

export const VALUE_CODEC_REASONS = Object.freeze({
  RAW_ONLY: 'raw-only',
  TEXT_BYTES: 'text-bytes',
  HIGH_LOW: 'high-low',
  BIT_MASK: 'bit-mask',
});
