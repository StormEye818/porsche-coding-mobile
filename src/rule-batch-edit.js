import { canWrite, fieldInRange, parseFieldInput } from './schema.js';
import { decodeRawValue, rawFieldBytes } from './value-codec.js';

function sameFieldValue(a, b) {
  if (typeof a === 'bigint' || typeof b === 'bigint') {
    try { return BigInt(a) === BigInt(b); } catch { return false; }
  }
  return a === b;
}

function enumValueEquals(key, value) {
  if (value == null) return false;
  try { return BigInt(key) === BigInt(value); } catch { return Number(key) === Number(value); }
}

function hexBytes(bytes) {
  return bytes.map((b) => Number(b).toString(16).toUpperCase().padStart(2, '0')).join(' ');
}

/**
 * Build the batch-edit control model from the same decoded value contract used
 * by the detail page. The HTML layer only renders this model.
 */
export function buildRuleBatchControl(p) {
  const formulaKind = String(p?.formulaDef?.kind || p?.formulaKind || '').toUpperCase();
  const formulaText = formulaKind === 'TEXTTABLE';
  const hasFormula = !!(p?.formulaDef || p?.formulaKind || p?.dataType || p?.baseDataType);
  const decoded = hasFormula && p?.currentValue !== undefined
    ? decodeRawValue(p.currentValue, p) : null;

  if (p?.kind === 'switch' || p?.kind === 'enum' || formulaText) {
    const entries = p.enum ? Object.entries(p.enum)
      : (p.kind === 'switch' ? [[0, '关'], [1, '开']] : []);
    return {
      kind: 'select',
      options: entries.map(([k, v]) => ({
        value: formulaText ? String(v) : String(k),
        label: String(v),
        selected: formulaText
          ? Boolean(decoded?.ok && String(decoded.value) === String(v))
          : enumValueEquals(k, p.currentValue),
      })),
    };
  }

  const rawBytes = p?.currentValue == null ? null : rawFieldBytes(p.currentValue, p);
  const rawDisplay = rawBytes ? hexBytes(rawBytes) : '';
  const value = decoded
    ? (decoded.ok ? String(decoded.display ?? decoded.value)
      : (decoded.display ?? rawDisplay))
    : (p?.currentValue == null ? '' : String(p.currentValue));
  const wide = Number(p?.bitsize) > 53;
  const textInput = p?.kind === 'bytes' || p?.kind === 'string'
    || p?.codecSupported === false || wide || Boolean(decoded && !decoded.ok);
  const unit = decoded?.ok
    ? String(decoded.unit ?? p?.unit ?? '')
    : (hasFormula ? '' : String(p?.unit ?? ''));

  return {
    kind: 'input',
    value,
    unit,
    textInput,
    min: p?.physicalMin ?? p?.min ?? '',
    max: p?.physicalMax ?? p?.max ?? '',
  };
}

/**
 * Validate only rows the user actually changed. Parsing happens after the
 * touched check so an untouched display value can never create a false error.
 */
export function collectRuleBatchChanges(entries) {
  const changes = [];
  const rejected = [];
  for (const entry of entries || []) {
    const p = entry?.p;
    if (!p || entry.touched !== true) continue;
    const value = String(entry.value ?? '');
    const newVal = parseFieldInput(p, value);
    if (newVal == null) {
      rejected.push(`${p.name}: 值无效（${value}）`);
      continue;
    }
    if (p.currentValue !== undefined && sameFieldValue(newVal, p.currentValue)) continue;
    if (!canWrite(p)) {
      rejected.push(`${p.name}: 不可写（只读/无 LID/门禁）`);
      continue;
    }
    if (!fieldInRange(p, newVal)) {
      rejected.push(`${p.name}: ${newVal} 超出字段可表示范围 ${p.min ?? 0}…${p.max ?? '?'}`);
      continue;
    }
    changes.push({ p, newVal });
  }
  return { changes, rejected };
}
