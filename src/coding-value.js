import { decodeValue, fieldInRange, parseFieldInput } from './schema.js';
import { decodeRawValue, encodePhysicalValue } from './value-codec.js';
import {
  comparePhysicalValue,
  describeCodingRange,
  describeParameterUnit,
  describeRawRange,
  formatPhysicalDisplay,
  formatPhysicalTarget,
  isPhysicalNumericParameter,
} from './value-presentation.js';

function fail(code, message, extra = {}) {
  return { ok: false, code, message, ...extra };
}

function sameRaw(a, b) {
  if (typeof a === 'bigint' || typeof b === 'bigint') {
    try { return BigInt(a) === BigInt(b); } catch { return false; }
  }
  return a === b;
}

function rangeFailure(p, decoded, unit) {
  const range = describeCodingRange(p, unit);
  if (range.status === 'missing') return null;
  const comparison = comparePhysicalValue(decoded.value, range.min, range.max);
  if (comparison.ok || !comparison.bounded) return null;
  const target = formatPhysicalTarget(decoded.value, unit);
  return fail(
    'physical-range',
    `${p.name} 超出物理定义范围：${range.text}，当前 ${target}`,
    { range, target: decoded.value },
  );
}

function rawFailure(p, rawValue) {
  if (fieldInRange(p, rawValue)) return null;
  const range = describeRawRange(p);
  return fail(
    'raw-representability',
    `${p.name} 超出字段可表示范围：${range.text}，当前 ${String(rawValue)}`,
    { range, target: rawValue },
  );
}

function numericInputValue(text) {
  if (/^[-+]?\d+$/.test(text)) {
    try { return BigInt(text); } catch { return Number(text); }
  }
  if (/^[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?$/i.test(text)) return Number(text);
  return null;
}

function codecBlocked(p) {
  if (p?.codecSupported === false || p?.formulaUnsupported === true) return true;
  return Boolean(p?.formulaDef && 'codecSupported' in p.formulaDef
    && p.formulaDef.codecSupported !== true);
}

function mapEncodeFailure(p, reason, input) {
  const text = String(reason || '');
  if (/roundtrip|not-invertible/.test(text)) {
    return fail(
      'roundtrip-mismatch',
      `${p.name} 的值无效（${text}），目标 ${String(input ?? '')}`,
    );
  }
  if (/formula|datatype|unsupported|raw-only/.test(text)) {
    return fail(
      'unsupported-codec',
      `${p.name} 的公式或类型未闭合（${text}），只读原始值`,
    );
  }
  if (/raw-value-out-of-range|raw-field/.test(text)) {
    return fail(
      'raw-representability',
      `${p.name} 的值无效（${text}），目标 ${String(input ?? '')}`,
    );
  }
  return fail(
    'invalid-number',
    `${p.name} 的值无效（${String(input ?? '')}）`,
  );
}

/**
 * Describe one coding value from the same decoded contract used by writes.
 * This is a view model only; it never mutates the parameter.
 */
export function describeCodingValue(p, rawValue) {
  const physical = isPhysicalNumericParameter(p);
  const hasValue = rawValue !== undefined && rawValue !== null;
  if (!physical) {
    const decoded = hasValue && (p?.formulaDef || p?.formulaKind || p?.dataType || p?.baseDataType)
      ? decodeRawValue(rawValue, p) : null;
    return {
      physical: false,
      hasValue,
      decoded,
      display: hasValue ? decodeValue(p, rawValue) : '',
      unit: describeParameterUnit(p),
      range: null,
      rawRange: describeRawRange(p),
    };
  }

  const decoded = hasValue ? decodeRawValue(rawValue, p) : null;
  const unit = describeParameterUnit(p, decoded);
  const range = describeCodingRange(p, unit);
  const display = decoded?.ok
    ? formatPhysicalDisplay(decoded, p)
    : (decoded?.display ?? (hasValue ? String(rawValue) : ''));
  return {
    physical: true,
    hasValue,
    decoded,
    display,
    unit,
    range,
    rawRange: describeRawRange(p),
  };
}

/**
 * Validate text from a physical-value input before any write confirmation.
 */
export function validateCodingInput(p, inputText) {
  const text = String(inputText ?? '').trim();
  if (isPhysicalNumericParameter(p)) {
    if (codecBlocked(p)) {
      return fail('unsupported-codec', `${p.name} 的公式或类型未闭合，不能写入物理值`);
    }
    if (!text) return fail('invalid-number', `${p.name} 的值无效（空值）`);
    const numericInput = numericInputValue(text);
    if (numericInput != null) {
      const unit = describeParameterUnit(p);
      const physicalProblem = rangeFailure(p, { value: numericInput }, unit);
      if (physicalProblem) return physicalProblem;
    }
    const encoded = encodePhysicalValue(text, p);
    if (!encoded.ok) return mapEncodeFailure(p, encoded.reason, text);
    const decoded = decodeRawValue(encoded.rawValue, p);
    if (!decoded.ok) return mapEncodeFailure(p, decoded.reason, text);
    const unit = describeParameterUnit(p, decoded);
    const physicalProblem = rangeFailure(p, decoded, unit);
    if (physicalProblem) return physicalProblem;
    const rawProblem = rawFailure(p, encoded.rawValue);
    if (rawProblem) return rawProblem;
    return {
      ok: true,
      rawValue: encoded.rawValue,
      physicalValue: decoded.value,
      display: formatPhysicalDisplay(decoded, p),
      unit,
    };
  }

  const rawValue = parseFieldInput(p, text);
  if (rawValue == null) return fail('invalid-number', `${p.name} 的值无效（${text}）`);
  const rawProblem = rawFailure(p, rawValue);
  if (rawProblem) return rawProblem;
  return { ok: true, rawValue, physicalValue: null, display: text, unit: describeParameterUnit(p) };
}

/**
 * Validate an already encoded raw target at the write boundary.
 */
export function validateCodingTarget(p, rawValue) {
  if (isPhysicalNumericParameter(p)) {
    if (codecBlocked(p)) {
      return fail('unsupported-codec', `${p.name} 的公式或类型未闭合，拒绝写入`);
    }
    const decoded = decodeRawValue(rawValue, p);
    if (!decoded.ok) return mapEncodeFailure(p, decoded.reason, rawValue);
    const encoded = encodePhysicalValue(decoded.value, p);
    if (!encoded.ok || !sameRaw(encoded.rawValue, rawValue)) {
      return fail(
        'roundtrip-mismatch',
        `${p.name} 的公式逆变换未通过（${encoded.reason || 'roundtrip-mismatch'}），拒绝构写`,
      );
    }
    const unit = describeParameterUnit(p, decoded);
    const physicalProblem = rangeFailure(p, decoded, unit);
    if (physicalProblem) return physicalProblem;
    const rawProblem = rawFailure(p, rawValue);
    if (rawProblem) return rawProblem;
    return {
      ok: true,
      rawValue,
      physicalValue: decoded.value,
      display: formatPhysicalDisplay(decoded, p),
      unit,
    };
  }

  const rawProblem = rawFailure(p, rawValue);
  if (rawProblem) return rawProblem;
  return { ok: true, rawValue, physicalValue: null, display: String(rawValue), unit: describeParameterUnit(p) };
}

