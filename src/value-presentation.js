const UNIT_ALIASES = new Map([
  ['秒', 's'],
  ['sek', 's'],
  ['s (second)', 's'],
  ['毫秒', 'ms'],
  ['Millisek.', 'ms'],
  ['分', 'min'],
  ['小时', 'h'],
  ['日', 'd'],
  ['天', 'd'],
  ['年', 'a'],
  ['Year', 'a'],
  ['y', 'a'],
  ['Day', 'd'],
  ['米', 'm'],
  ['Meter', 'm'],
  ['千米', 'km'],
  ['厘米', 'cm'],
  ['英寸', 'in'],
  ['英里', 'mi'],
  ['码', 'yd'],
  ['Yard', 'yd'],
  ['千米每小时', 'km/h'],
  ['度', '°'],
  ['步', '步骤'],
  ['巴', 'bar'],
  ['摄氏度', '°C'],
  ['华氏度', '°F'],
  ['转/分', 'rpm'],
  ['转/秒', 'r/s'],
  ['毫安', 'mA'],
  ['毫伏', 'mV'],
  ['千欧', 'kΩ'],
  ['kohm', 'kΩ'],
  ['Ohm', 'Ω'],
  ['ohm', 'Ω'],
  ['（单位：欧姆）', 'Ω'],
  ['升', 'L'],
  ['l', 'L'],
  ['ml', 'mL'],
  ['升/小时', 'L/h'],
  ['km/l', 'km/L'],
  ['l/100km', 'L/100 km'],
  ['l/100 km', 'L/100 km'],
  ['kg/100 km', 'kg/100 km'],
  ['kWh/100 km', 'kWh/100 km'],
  ['kWh/100k', 'kWh/100 km'],
  ['mpg (US)', 'mpg (US)'],
  ['mpg US', 'mpg (US)'],
  ['mpg（美制）', 'mpg (US)'],
  ['mpg (UK)', 'mpg (UK)'],
  ['mpg UK', 'mpg (UK)'],
  ['mpg（英制）', 'mpg (UK)'],
  ['pulse/Km', 'pulse/km'],
  ['us', 'µs'],
  ['千瓦', 'kW'],
  ['克', 'g'],
  ['Lux', 'lx'],
  ['Volt', 'V'],
  ['比特', 'bit'],
  ['BIT', 'bit'],
]);

// Reviewed display symbols only. Unit symbols are case-sensitive, so unknown
// text is never normalized merely because it "looks like" a unit.
const CANONICAL_UNITS = new Set([
  's', 'ms', 'µs', 'min', 'h', 'd', 'a', '%', '%/s', '%/ms', 'mm', 'cm', 'm',
  'km', 'in', 'yd', 'mi', 'm/s', 'm/s^2', 'km/h', 'knot', 'Nm', 'rpm',
  'rpm/s', 'r/s', '°', '°C', '°F', '°/s', '°/s^2', '°TPS', 'rad', 'rad/s^2',
  'A', 'mA', 'Ah', 'V', 'mV', 'kW', 'kWh', 'Wh', 'S', 'Hz', 'kHz', 'MHz', 'Ω',
  'kΩ', 'mOhm', 'bar', 'hPa', 'kPa', 'MPa', 'psi', 'L', 'mL', 'L/h',
  'L/100 km', 'km/L', 'kg/100 km', 'kWh/100 km', 'mpg', 'mpg (US)',
  'mpg (UK)', 'g', 'mg', 'kg', 'kg/h', 'mg/冲程', 'mg / 冲程', 'cm^2', 'K', 'W',
  'W/m2', 'W/m^2', 'N', 'N/m', 'Nm/s', 'dB', 'dB(A)', 'dBuV', 'lx', 'cd/m2',
  'px', 'bit', 'frames', '步骤', 'pulse/km', 'V/s', 'Lambda', '1/1000', '1/s',
  '1/s^2', '1/m', '1/km',
]);

const NON_NUMERIC_KINDS = new Set(['TEXTTABLE', 'COMPUCODE']);
const NON_NUMERIC_FIELD_KINDS = new Set(['switch', 'enum', 'bytes', 'string', 'raw']);

/**
 * Whether a coding parameter presents a numeric physical value.
 * Unsupported codecs remain in this category so validation can report them
 * as unsupported rather than silently treating them as raw bytes.
 */
export function isPhysicalNumericParameter(p) {
  if (!p || NON_NUMERIC_FIELD_KINDS.has(p.kind)) return false;
  const formulaKind = String(p.formulaDef?.kind || p.formulaKind || '').toUpperCase();
  if (NON_NUMERIC_KINDS.has(formulaKind)) return false;
  return Boolean(p.formulaDef || p.formula || p.formulaId || p.formulaKind
    || p.dataType || p.baseDataType);
}

export function describeDisplayUnit(rawUnit, { dimensionless = false } = {}) {
  const source = rawUnit == null ? '' : String(rawUnit).trim();
  if (dimensionless) {
    return { state: 'dimensionless', unit: '', rawUnit: source, label: '' };
  }
  if (!source) {
    return { state: 'unrecognized', unit: '', rawUnit: source, label: '单位待识别' };
  }
  const alias = UNIT_ALIASES.get(source);
  const unit = alias || source;
  if (alias || CANONICAL_UNITS.has(source)) {
    return { state: 'known', unit, rawUnit: source, label: unit };
  }
  return { state: 'unrecognized', unit: '', rawUnit: source, label: '单位待识别' };
}

function explicitDimensionless(p) {
  return p?.unitState === 'dimensionless' || p?.dimensionless === true
    || p?.formulaDef?.dimensionless === true;
}

export function describeParameterUnit(p, decoded = null) {
  if (!isPhysicalNumericParameter(p)) {
    return { state: 'not-applicable', unit: '', rawUnit: '', label: '' };
  }
  const rawUnit = decoded?.unit ?? p?.unit ?? p?.formulaDef?.unit ?? '';
  return describeDisplayUnit(rawUnit, { dimensionless: explicitDimensionless(p) });
}

function finiteComparable(value) {
  if (value == null || value === '') return null;
  if (typeof value === 'bigint') return value;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function boundText(value) {
  if (typeof value === 'bigint') return String(value);
  if (typeof value === 'string' && /^\d+$/.test(value) && value.length > 15) return value;
  return String(finiteComparable(value));
}

export function comparePhysicalValue(value, min, max) {
  const candidate = finiteComparable(value);
  const lo = finiteComparable(min);
  const hi = finiteComparable(max);
  if (candidate == null) return { ok: false, bounded: lo != null || hi != null };
  if (lo != null && candidate < lo) return { ok: false, bounded: true };
  if (hi != null && candidate > hi) return { ok: false, bounded: true };
  return { ok: true, bounded: lo != null || hi != null };
}

function formatRange(min, max, unit) {
  const lo = finiteComparable(min);
  const hi = finiteComparable(max);
  const suffix = unit?.state === 'known'
    ? ` ${unit.unit}`
    : (unit?.state === 'unrecognized' ? '（单位待识别）' : '');
  if (lo == null && hi == null) return { status: 'missing', min, max, text: '范围未提供' };
  if (lo != null && hi != null) {
    return { status: 'complete', min, max, text: `范围 ${boundText(min)}–${boundText(max)}${suffix}` };
  }
  if (lo != null) {
    return { status: 'lower', min, max, text: `范围 ≥ ${boundText(min)}${suffix}` };
  }
  return { status: 'upper', min, max, text: `范围 ≤ ${boundText(max)}${suffix}` };
}

export function describeCodingRange(p, unit = describeParameterUnit(p)) {
  const min = p?.physicalMin ?? p?.formulaDef?.physicalMin
    ?? p?.formulaDef?.lower ?? null;
  const max = p?.physicalMax ?? p?.formulaDef?.physicalMax
    ?? p?.formulaDef?.upper ?? null;
  return formatRange(min, max, unit);
}

export function describeRawRange(p) {
  const min = p?.min ?? 0;
  const max = p?.max ?? p?.maxText ?? null;
  const maxText = String(max ?? '');
  if (/^\d+$/.test(maxText) && maxText.length > 15) {
    let bits = Number(p?.bitsize ?? p?.BitLength ?? 0);
    if (!Number.isFinite(bits) || bits <= 0) {
      try { bits = BigInt(maxText).toString(2).length; } catch { bits = 0; }
    }
    if (bits > 0) {
      return {
        status: 'complete', min, max,
        text: `范围 ${boundText(min)}–2^${bits}-1（${Math.ceil(bits / 8)} 字节）`,
      };
    }
  }
  return formatRange(min, max, null);
}

export function formatPhysicalDisplay(decoded, p = null) {
  const shown = String(decoded?.display ?? decoded?.value ?? '');
  if (!decoded?.ok) return shown;
  if (!p || !isPhysicalNumericParameter(p)) return shown;
  const unit = describeParameterUnit(p, decoded);
  if (unit.state === 'known') return `${shown} ${unit.unit}`;
  if (unit.state === 'dimensionless') return shown;
  return `${shown}（单位待识别）`;
}

export function formatPhysicalTarget(value, unit) {
  const text = String(value ?? '');
  if (unit?.state === 'known') return `${text} ${unit.unit}`;
  if (unit?.state === 'unrecognized') return `${text}（单位待识别）`;
  return text;
}

