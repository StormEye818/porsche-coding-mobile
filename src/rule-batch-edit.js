import { canWrite } from './schema.js';
import { rawFieldBytes } from './value-codec.js';
import { describeCodingValue, validateCodingInput } from './coding-value.js';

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

function escapeHtml(value) {
  return String(value ?? '').replace(/[<>&"]/g, (c) => ({
    '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;',
  }[c]));
}

function primaryRangeText(view) {
  if (view.physical) return view.range?.text || '范围未提供';
  return view.rawRange?.text || '范围未提供';
}

/**
 * Build the batch-edit control model from the same decoded value contract used
 * by the detail page. The HTML layer only renders this model.
 */
export function buildCodingControl(p) {
  const hasCurrentValue = p?.currentValue !== undefined && p?.currentValue !== null;
  const view = describeCodingValue(p, hasCurrentValue ? p.currentValue : undefined);
  const formulaKind = String(p?.formulaDef?.kind || p?.formulaKind || '').toUpperCase();
  const formulaText = formulaKind === 'TEXTTABLE';

  if (p?.kind === 'switch' || p?.kind === 'enum' || formulaText) {
    const entries = p.enum ? Object.entries(p.enum)
      : (p.kind === 'switch' ? [[0, '关'], [1, '开']] : []);
    const options = entries.map(([k, v]) => ({
      value: formulaText ? String(v) : String(k),
      label: String(v),
      selected: hasCurrentValue && (formulaText
        ? Boolean(view.decoded?.ok && String(view.decoded.value) === String(v))
        : enumValueEquals(k, p.currentValue)),
    }));
    if (!hasCurrentValue) {
      options.unshift({ value: '', label: '未读（不可用）', selected: true, disabled: true });
    }
    const selected = options.find((option) => option.selected);
    return {
      kind: 'select',
      value: selected?.value ?? '',
      options,
      currentDisplay: view.hasValue ? view.display : '未读取（不可用）',
      rangeText: '',
      rawRangeText: '',
      unit: '',
      unitState: 'not-applicable',
      disabled: p?.codecSupported === false || !hasCurrentValue,
      unread: !hasCurrentValue,
    };
  }

  const rawBytes = p?.currentValue == null ? null : rawFieldBytes(p.currentValue, p);
  const rawDisplay = rawBytes ? hexBytes(rawBytes) : '';
  const decoded = view.decoded;
  const value = view.physical
    ? (decoded ? (decoded.ok ? String(decoded.display ?? decoded.value)
      : (decoded.display ?? rawDisplay))
      : (p?.currentValue == null ? '' : String(p.currentValue)))
    : (p?.currentValue == null ? '' : String(p.currentValue));
  const wide = Number(p?.bitsize) > 53;
  const textInput = p?.kind === 'bytes' || p?.kind === 'string'
    || p?.codecSupported === false || wide || Boolean(decoded && !decoded.ok);
  const canShowUnit = !view.physical || !decoded || decoded.ok;
  const unitState = canShowUnit ? (view.unit?.state || 'not-applicable') : 'not-applicable';
  const unit = unitState === 'known' ? view.unit.unit : '';

  return {
    kind: 'input',
    value: hasCurrentValue ? value : '',
    unit,
    unitState,
    unitLabel: canShowUnit ? (view.unit?.label || '') : '',
    rangeText: primaryRangeText(view),
    rawRangeText: view.physical ? (view.rawRange?.text || '范围未提供') : '',
    currentDisplay: view.hasValue ? view.display : '未读取（不可用）',
    textInput,
    disabled: p?.codecSupported === false || !hasCurrentValue,
    unread: !hasCurrentValue,
    min: view.physical ? (view.range?.min ?? '') : (p?.min ?? ''),
    max: view.physical ? (view.range?.max ?? '') : (p?.max ?? p?.maxText ?? ''),
  };
}

// Kept as the public batch-editing name for existing callers and regressions.
export const buildRuleBatchControl = buildCodingControl;

/**
 * Render one edit control from the shared model. Detail, legacy detail and
 * batch pages all use this function so the same field gets the same widget,
 * value formatting, unit suffix and range description.
 */
export function renderCodingControl(control, options = {}) {
  const {
    id = '',
    className = '',
    groupClass = '',
    unitClass = '',
    unitId = '',
    ariaLabel = '',
    describedBy = '',
    dataIdx = null,
    dataTouched = false,
    style = '',
  } = options;
  const classes = [className, 'codingControl'].filter(Boolean).join(' ');
  const common = [
    id ? ` id="${escapeHtml(id)}"` : '',
    classes ? ` class="${escapeHtml(classes)}"` : '',
    dataIdx != null ? ` data-idx="${escapeHtml(dataIdx)}"` : '',
    dataTouched ? ' data-touched="0"' : '',
    ariaLabel ? ` aria-label="${escapeHtml(ariaLabel)}"` : '',
    describedBy ? ` aria-describedby="${escapeHtml(describedBy)}"` : '',
  ].join('');
  let body;
  if (control.kind === 'select') {
    body = `<select${common}${control.disabled ? ' disabled' : ''}>${(control.options || []).map((o) =>
      `<option value="${escapeHtml(o.value)}"${o.selected ? ' selected' : ''}${o.disabled ? ' disabled' : ''}>${escapeHtml(o.label)}</option>`).join('')}</select>`;
  } else {
    const wide = control.textInput || String(control.value).length > 16;
    const inputStyle = style || (wide ? 'width:150px' : 'width:70px');
    const unit = control.unitState === 'known'
      ? `<span${unitId ? ` id="${escapeHtml(unitId)}"` : ''} class="${escapeHtml(unitClass || 'codingUnit')}">${escapeHtml(control.unit)}</span>`
      : (control.unitState === 'unrecognized'
        ? `<span${unitId ? ` id="${escapeHtml(unitId)}"` : ''} class="${escapeHtml(`${unitClass || 'codingUnit'} unknown`)}">单位待识别</span>`
        : '');
    const min = control.min === '' || control.min == null ? '' : ` min="${escapeHtml(control.min)}"`;
    const max = control.max === '' || control.max == null ? '' : ` max="${escapeHtml(control.max)}"`;
    body = `<input${common} type="${control.textInput ? 'text' : 'number'}" inputmode="${control.textInput ? 'text' : 'decimal'}"
      ${control.textInput ? '' : 'step="any"'} value="${escapeHtml(control.value)}"${control.unread ? ' placeholder="未读（不可用）"' : ''}${min}${max}
      ${control.disabled ? 'disabled' : ''} style="${escapeHtml(inputStyle)}">${unit}`;
  }
  return groupClass ? `<span class="${escapeHtml(groupClass)}">${body}</span>` : body;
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
    if (p.currentValue === undefined || p.currentValue === null) {
      rejected.push(`${p.name}: 当前值未读取/不可用，禁止基于默认值写入`);
      continue;
    }
    const value = String(entry.value ?? '');
    const checked = validateCodingInput(p, value);
    if (!checked.ok) {
      rejected.push(checked.message);
      continue;
    }
    const newVal = checked.rawValue;
    if (p.currentValue !== undefined && sameFieldValue(newVal, p.currentValue)) continue;
    if (!canWrite(p)) {
      rejected.push(`${p.name}: 不可写（只读/无 LID/门禁）`);
      continue;
    }
    changes.push({ p, newVal });
  }
  return { changes, rejected };
}
