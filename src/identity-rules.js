/**
 * Module-scoped DSN identity-rule evaluation (issue #13).
 *
 * Rules are deterministic and fail closed on missing metadata. Consumption
 * follows the original diagnostic order and returns the first matching
 * (module, variant).
 */
import { decodePhysical } from './value-codec.js';
import { evaluateCalcFormula } from './calc-formula-vm.js';

const SUPPORTED_SELECTOR_SIDS = new Set([0x22, 0x1A, 0x21]);

function normalizeHexKey(value) {
  const text = String(value ?? '').trim();
  if (/^0x[0-9a-f]+$/i.test(text)) return `0x${text.slice(2).toUpperCase()}`;
  return text;
}

function normalizeRequest(value) {
  return String(value ?? '').replace(/[^0-9A-Fa-f]/g, '').toUpperCase();
}

function selectorCommand(selector) {
  if (typeof selector?.request === 'string' && selector.request.trim()) {
    return normalizeRequest(selector.request);
  }
  const sid = Number(selector?.sid);
  const did = Number(selector?.did);
  if (!Number.isInteger(sid) || !Number.isInteger(did)) return '';
  if (sid === 0x22) return `${sid.toString(16).padStart(2, '0')}${did.toString(16).padStart(4, '0')}`.toUpperCase();
  const width = did <= 0xff ? 2 : 4;
  return `${sid.toString(16).padStart(2, '0')}${did.toString(16).padStart(width, '0')}`.toUpperCase();
}

function responseMap(responses) {
  const map = new Map();
  for (const [key, value] of Object.entries(responses || {})) {
    const normalized = normalizeRequest(key);
    if (normalized) map.set(normalized, value);
  }
  return map;
}

function formulaFor(rules, selector) {
  const formulas = rules?.formulas;
  if (!formulas || typeof formulas !== 'object') return null;
  const key = normalizeHexKey(selector?.formula);
  if (Object.prototype.hasOwnProperty.call(formulas, key)) return formulas[key];
  if (selector?.formulaId != null) {
    const byId = normalizeHexKey(`0x${Number(selector.formulaId).toString(16).padStart(8, '0')}`);
    if (Object.prototype.hasOwnProperty.call(formulas, byId)) return formulas[byId];
  }
  return null;
}

function formulaSupported(formula) {
  if (!formula || formula.ok === false) return false;
  if (typeof formula.identityRuleSupported === 'boolean') return formula.identityRuleSupported;
  return formula.codecSupported === true;
}

function metadataError(reason, details = {}) {
  return {
    status: 'metadata-error',
    reason,
    matches: [],
    ...details,
  };
}

/**
 * The reference identity formatter renders a 16-bit IDENTICAL bytefield as
 * `0x42 10` (uppercase hex, one leading 0x). DSN rules store that exact text.
 * Keep raw arrays for every other layout until its native formatter is proved.
 */
function identitySelectorValue(formula, decoded) {
  const bytes = decoded?.value;
  if (formula?.kind === 'IDENTICAL'
      && formula.baseDataType === 'A_BYTEFIELD'
      && formula.dataType === 'A_BYTEFIELD'
      && Number(formula.bitLength) === 16
      && Number(formula.highLow) === 1
      && Array.isArray(bytes) && bytes.length === 2) {
    const hex = bytes.map((byte) => Number(byte).toString(16).toUpperCase().padStart(2, '0'));
    return `0x${hex.join(' ')}`;
  }
  return bytes;
}

/**
 * Original MinStr tokenization: `#` flushes the current field, leading/repeated
 * separators preserve empty fields, and a trailing `#` does not add an empty
 * field because MinStr only appends a non-empty tail buffer.
 */
export function splitRuleFields(rule) {
  if (typeof rule !== 'string' || rule.length === 0) return [];
  const fields = [];
  let current = '';
  for (const ch of rule) {
    if (ch === '#') {
      fields.push(current);
      current = '';
    } else {
      current += ch;
    }
  }
  if (current.length) fields.push(current);
  return fields;
}

/** CmpVeInfo-style prefix comparison: exact, case-sensitive and non-empty. */
export function compareExpectedPrefix(expected, actual) {
  if (!Array.isArray(expected) || !Array.isArray(actual)) return false;
  if (expected.length === 0 || expected.length > actual.length) return false;
  for (let index = 0; index < expected.length; index += 1) {
    if (expected[index] == null || actual[index] == null) return false;
    if (String(expected[index]) !== String(actual[index])) return false;
  }
  return true;
}

/**
 * Match one DSN rule against the decoded selector vector. Empty `#` segments
 * consume the selector value at the same position, preserving placeholders.
 */
export function ruleMatches(rule, actualValues) {
  const fields = splitRuleFields(rule);
  if (!fields.length || !Array.isArray(actualValues)) return false;
  const expected = [];
  for (let index = 0; index < fields.length; index += 1) {
    if (fields[index] === '') {
      if (index >= actualValues.length || actualValues[index] == null) return false;
      expected.push(String(actualValues[index]));
    } else {
      expected.push(fields[index]);
    }
  }
  return compareExpectedPrefix(expected, actualValues);
}

/** Return every platform/module reference in the requested candidate scope. */
export function identityRuleRecords(rules, platform, modules) {
  const out = [];
  const seen = new Set();
  const platformTable = rules?.platforms?.[platform];
  if (!platformTable || !Array.isArray(modules)) return out;
  const requested = new Set(modules);
  const physicalOrder = rules?.moduleTables?.[platform]?.moduleOrder;
  const orderedModules = Array.isArray(physicalOrder)
    ? [...new Set(physicalOrder.filter((module) => requested.has(module)))]
    : [...requested];
  for (const module of orderedModules) {
    const refs = platformTable[module];
    if (!Array.isArray(refs)) continue;
    for (const recordRef of refs) {
      const key = `${module}\u0000${recordRef}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({
        module,
        recordRef,
        record: rules?.records?.[recordRef] || null,
      });
    }
  }
  return out;
}

/**
 * Decode one selector from an already-received positive response body.
 * `byteOffset` is measured from the echoed DID/LID, i.e. body[1].
 */
export function decodeSelectorValue(selector, responseBody, formula, options = {}) {
  const sid = Number(selector?.sid);
  const did = Number(selector?.did);
  if (!SUPPORTED_SELECTOR_SIDS.has(sid)) {
    return { ok: false, reason: 'unsupported-selector-sid', metadata: true };
  }
  if (!Number.isInteger(did) || did < 0 || did > 0xffff) {
    return { ok: false, reason: 'invalid-selector-did', metadata: true };
  }
  if (!formula || typeof formula !== 'object' || !formulaSupported(formula)) {
    return { ok: false, reason: 'formula-unavailable', metadata: true };
  }
  const byteOffset = Number(selector?.byteOffset);
  const bitOffset = Number(selector?.bitOffset ?? 0);
  if (!Number.isInteger(byteOffset) || byteOffset < 0
      || !Number.isInteger(bitOffset) || bitOffset < 0 || bitOffset > 7) {
    return { ok: false, reason: 'invalid-selector-layout', metadata: true };
  }
  if (!responseBody || (!Array.isArray(responseBody) && !ArrayBuffer.isView(responseBody))) {
    return { ok: false, reason: 'missing-response' };
  }
  const body = Array.from(responseBody, (value) => Number(value) & 0xff);
  const expectedSid = (sid + 0x40) & 0xff;
  if (!body.length || body[0] !== expectedSid) {
    return { ok: false, reason: 'response-not-positive' };
  }
  const echoLength = sid === 0x22 ? 2 : 1;
  if (body.length < 1 + echoLength) {
    return { ok: false, reason: 'response-echo-missing' };
  }
  const echoed = sid === 0x22
    ? ((body[1] << 8) | body[2])
    : body[1];
  const expectedEcho = sid === 0x22 ? did : (did & 0xff);
  if (echoed !== expectedEcho) {
    return { ok: false, reason: 'response-echo-mismatch' };
  }
  const responseBuffer = body.slice(1);
  if (formula.vm && typeof formula.vm === 'object') {
    const decoded = evaluateCalcFormula(formula.vm, responseBuffer, {
      byteOffset,
      bitOffset,
      runtimeCommands: options.runtimeCommands || {},
    });
    if (!decoded.ok) {
      return {
        ok: false,
        reason: decoded.reason || 'calc-vm-failed',
        metadata: false,
        isolate: decoded.isolate !== false,
        details: decoded.details || null,
      };
    }
    return {
      ok: true,
      value: decoded.value,
      display: decoded.display,
      rawValue: Array.from(responseBuffer),
      formulaEngine: decoded.formulaEngine || 'CALC_VM',
    };
  }
  const storageType = String(
    formula.baseDataType || formula.fields?.BaseDataType || '',
  ).trim().toUpperCase();
  if (/STRING$/.test(storageType)
      && (formula.lengthInfo || formula.minLength != null || formula.maxLength != null
        || formula.termination)) {
    const tail = body.slice(1 + byteOffset);
    const termination = String(formula.termination || '').trim().toUpperCase();
    const minLength = Number.isFinite(Number(formula.minLength))
      ? Number(formula.minLength) : null;
    const maxLength = Number.isFinite(Number(formula.maxLength))
      ? Number(formula.maxLength) : null;
    // Original GetIDENTICAL MinMax: precheck available bytes against MinLength,
    // truncate to MaxLength, then for Termination=ZERO scan the first NUL and
    // exclude it from the bit length. No second MinLength check is performed.
    if (minLength != null && tail.length < minLength) {
      return { ok: false, reason: 'field-out-of-response' };
    }
    let length = maxLength == null ? tail.length : Math.min(tail.length, maxLength);
    if (termination === 'ZERO') {
      const zeroAt = tail.slice(0, length).indexOf(0);
      if (zeroAt >= 0) length = zeroAt;
    }
    if (length === 0) {
      return { ok: true, value: '', display: '', rawValue: [] };
    }
    const effectiveFormula = {
      ...formula,
      bitLength: length * 8,
      effectiveBitLength: length * 8,
    };
    const decoded = decodePhysical(body.slice(1), {
      byte: byteOffset,
      bit: bitOffset,
      formulaDef: effectiveFormula,
    });
    if (!decoded.ok) {
      return { ok: false, reason: decoded.reason || 'selector-decode-failed' };
    }
    return {
      ok: true,
      value: decoded.value,
      display: decoded.display,
      rawValue: decoded.rawValue,
    };
  }
  const decoded = decodePhysical(body.slice(1), {
    byte: byteOffset,
    bit: bitOffset,
    formulaDef: formula,
  });
  if (!decoded.ok) {
    return { ok: false, reason: decoded.reason || 'selector-decode-failed' };
  }
  return {
    ok: true,
    value: identitySelectorValue(formula, decoded),
    display: decoded.display,
    rawValue: decoded.rawValue,
  };
}

/**
 * Evaluate DSN records in original diagnostic consumption order:
 *   moduleOrder → record reference order → variant order → rule order.
 * The first matching variant wins and later candidates are not evaluated.
 * Missing selector responses make that record non-matching so a later physical
 * module can still be tried; schema/formula/rule defects fail closed.
 */
export function evaluateIdentityRules({
  rules,
  platform,
  modules,
  responses,
  runtimeCommands,
} = {}) {
  if (!rules || typeof rules !== 'object' || !Array.isArray(modules)) {
    return metadataError('rules-unavailable');
  }
  const platformTable = rules?.platforms?.[platform];
  if (!platformTable || typeof platformTable !== 'object') {
    return { status: 'not-applicable', reason: 'no-scope-records', matches: [] };
  }
  const requested = [...new Set(modules)];
  const tableMeta = rules?.moduleTables?.[platform];
  let scopedModules;
  if (tableMeta != null) {
    if (!Array.isArray(tableMeta.moduleOrder)) {
      return metadataError('module-order-missing', { platform });
    }
    const orderSet = new Set(tableMeta.moduleOrder);
    const incomplete = requested.filter((module) => platformTable[module] && !orderSet.has(module));
    if (incomplete.length) {
      return metadataError('module-order-incomplete', { platform, modules: incomplete });
    }
    scopedModules = [...new Set(tableMeta.moduleOrder.filter((module) => requested.includes(module)))];
  } else {
    scopedModules = requested.filter((module) => Array.isArray(platformTable[module]));
  }
  const scoped = identityRuleRecords(rules, platform, scopedModules);
  if (!scoped.length) {
    return {
      status: 'not-applicable',
      reason: 'no-scope-records',
      matches: [],
    };
  }
  const responsesByCommand = responseMap(responses);
  const responseProblems = [];
  const skippedRecords = [];
  const skippedRules = [];
  for (const item of scoped) {
    if (!item.record) return metadataError('record-unparsed', { recordRef: item.recordRef });
    if (!Array.isArray(item.record.selectors)) {
      return metadataError('selectors-missing', { recordRef: item.recordRef });
    }
    if (!Array.isArray(item.record.variants)) {
      return metadataError('variants-missing', { recordRef: item.recordRef });
    }
    for (const selector of item.record.selectors) {
      const sid = Number(selector?.sid);
      if (!SUPPORTED_SELECTOR_SIDS.has(sid)) {
        return metadataError('unsupported-selector-sid', {
          recordRef: item.recordRef,
          sid: Number.isInteger(sid) ? `0x${sid.toString(16).toUpperCase()}` : selector?.sid,
        });
      }
      const did = Number(selector?.did);
      if (!Number.isInteger(did) || did < 0 || did > 0xffff) {
        return metadataError('invalid-selector-did', { recordRef: item.recordRef });
      }
      if (!Number.isInteger(Number(selector?.byteOffset)) || Number(selector.byteOffset) < 0
          || !Number.isInteger(Number(selector?.bitOffset ?? 0))
          || Number(selector.bitOffset ?? 0) < 0 || Number(selector.bitOffset ?? 0) > 7) {
        return metadataError('invalid-selector-layout', { recordRef: item.recordRef });
      }
    }

    const vector = [];
    let selectorFailure = null;
    for (let selectorIndex = 0; selectorIndex < item.record.selectors.length; selectorIndex += 1) {
      const selector = item.record.selectors[selectorIndex];
      const command = selectorCommand(selector);
      if (!command || !responsesByCommand.has(command)) {
        responseProblems.push({
          module: item.module,
          recordRef: item.recordRef,
          selectorIndex,
          request: command || null,
          reason: 'missing-response',
        });
        selectorFailure = { kind: 'response', selectorIndex };
        break;
      }
      const formula = formulaFor(rules, selector);
      if (!formula) {
        skippedRecords.push({
          module: item.module,
          recordRef: item.recordRef,
          selectorIndex,
          request: command,
          formula: selector?.formula,
          reason: 'formula-missing',
        });
        selectorFailure = { kind: 'formula', selectorIndex };
        break;
      }
      if (!formulaSupported(formula)) {
        skippedRecords.push({
          module: item.module,
          recordRef: item.recordRef,
          selectorIndex,
          request: command,
          formula: selector?.formula,
          reason: 'formula-unsupported',
          detail: formula.codecUnsupportedReason || formula.reason || null,
        });
        selectorFailure = { kind: 'formula', selectorIndex };
        break;
      }
      const decoded = decodeSelectorValue(
        selector,
        responsesByCommand.get(command),
        formula,
        { runtimeCommands },
      );
      if (!decoded.ok) {
        if (decoded.isolate || String(decoded.reason || '').startsWith('formula-')) {
          skippedRecords.push({
            module: item.module,
            recordRef: item.recordRef,
            selectorIndex,
            request: command || null,
            formula: selector?.formula,
            reason: decoded.reason || 'formula-unavailable',
            detail: decoded.details || null,
          });
          selectorFailure = { kind: 'formula', selectorIndex };
          break;
        }
        if (decoded.metadata) {
          return metadataError(decoded.reason, {
            recordRef: item.recordRef,
            request: command || null,
          });
        }
        responseProblems.push({
          module: item.module,
          recordRef: item.recordRef,
          selectorIndex,
          request: command || null,
          reason: decoded.reason || 'invalid-response',
        });
        selectorFailure = { kind: 'response', selectorIndex };
        break;
      }
      vector.push(decoded.value);
    }

    for (const variant of item.record.variants) {
      if (!variant || typeof variant.name !== 'string' || !variant.name) {
        return metadataError('variant-name-missing', { recordRef: item.recordRef });
      }
      if (!Array.isArray(variant.rules)) {
        return metadataError('variant-rules-missing', {
          recordRef: item.recordRef,
          variant: variant.name,
        });
      }
      for (const rule of variant.rules) {
        if (typeof rule !== 'string') {
          return metadataError('rule-not-string', {
            recordRef: item.recordRef,
            variant: variant.name,
          });
        }
        const fields = splitRuleFields(rule);
        if (fields.length > vector.length) {
          if (selectorFailure?.kind === 'formula') {
            skippedRules.push({
              recordRef: item.recordRef,
              variant: variant.name,
              rule,
              selectorIndex: selectorFailure.selectorIndex,
              reason: 'formula-unavailable',
            });
          }
          continue;
        }
        if (ruleMatches(rule, vector)) {
          const match = {
            module: item.module,
            variant: variant.name,
            recordRef: item.recordRef,
            rule,
          };
          return {
            status: 'matched',
            reason: null,
            module: match.module,
            variant: match.variant,
            recordRef: match.recordRef,
            rule: match.rule,
            matches: [match],
            orderedMatches: [match],
            formulaComplete: skippedRecords.length === 0,
            ...(skippedRecords.length ? { skippedRecords: skippedRecords.slice() } : {}),
            ...(skippedRules.length ? { skippedRules: skippedRules.slice() } : {}),
          };
        }
      }
    }
  }

  if (skippedRecords.length) {
    return {
      status: 'unresolved',
      reason: 'formula-unavailable',
      matches: [],
      skippedRecords,
      ...(skippedRules.length ? { skippedRules } : {}),
      ...(responseProblems.length ? { missingResponses: responseProblems } : {}),
    };
  }
  if (responseProblems.length) {
    return {
      status: 'unresolved',
      reason: responseProblems.some((item) => item.reason !== 'missing-response')
        ? 'invalid-response'
        : 'missing-response',
      matches: [],
      missingResponses: responseProblems,
    };
  }
  return {
    status: 'unresolved',
    reason: 'no-match',
    matches: [],
    orderedMatches: [],
  };
}
