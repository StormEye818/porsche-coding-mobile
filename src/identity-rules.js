/**
 * Module-scoped DSN identity-rule evaluation (issue #13).
 *
 * Rules are intentionally deterministic and fail closed: every selector,
 * formula and value set in the active scope must be available, and exactly one
 * (module, variant) result may match.
 */
import { decodePhysical } from './value-codec.js';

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

function metadataError(reason, details = {}) {
  return {
    status: 'metadata-error',
    reason,
    hasHashRules: true,
    matches: [],
    ...details,
  };
}

/** Split a rule while preserving leading, trailing and repeated empty fields. */
export function splitRuleFields(rule) {
  if (typeof rule !== 'string' || rule.length === 0) return [];
  return rule.split('#');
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
  for (const module of modules) {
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
export function decodeSelectorValue(selector, responseBody, formula) {
  const sid = Number(selector?.sid);
  const did = Number(selector?.did);
  if (!SUPPORTED_SELECTOR_SIDS.has(sid)) {
    return { ok: false, reason: 'unsupported-selector-sid', metadata: true };
  }
  if (!Number.isInteger(did) || did < 0 || did > 0xffff) {
    return { ok: false, reason: 'invalid-selector-did', metadata: true };
  }
  if (!formula || typeof formula !== 'object' || formula.ok === false
      || formula.codecSupported === false) {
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
  let effectiveFormula = formula;
  const storageType = String(
    formula.baseDataType || formula.fields?.BaseDataType || '',
  ).trim().toUpperCase();
  if (/STRING$/.test(storageType)
      && (formula.lengthInfo || formula.minLength != null || formula.maxLength != null
        || formula.termination)) {
    const tail = body.slice(1 + byteOffset);
    const termination = String(formula.termination || '').trim().toUpperCase();
    const zeroAt = termination === 'ZERO' ? tail.indexOf(0) : -1;
    const rawLength = zeroAt >= 0 ? zeroAt + 1 : tail.length;
    const minLength = Number.isFinite(Number(formula.minLength))
      ? Number(formula.minLength) : null;
    const maxLength = Number.isFinite(Number(formula.maxLength))
      ? Number(formula.maxLength) : null;
    const length = maxLength == null ? rawLength : Math.min(rawLength, maxLength);
    if (!length || (minLength != null && length < minLength)) {
      return { ok: false, reason: 'field-out-of-response' };
    }
    effectiveFormula = {
      ...formula,
      bitLength: length * 8,
      effectiveBitLength: length * 8,
    };
  }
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

function moduleCompatibleWithObservedFamily(module, observedFamily, moduleFamily) {
  if (observedFamily !== 'kwp' && observedFamily !== 'uds') return true;
  const stat = moduleFamily?.[module];
  if (!stat) return true;
  const kwp = Number(stat.kwp) || 0;
  const uds = Number(stat.uds) || 0;
  if (!kwp && !uds) return true;
  return observedFamily === 'kwp' ? kwp > 0 : uds > 0;
}

/**
 * Evaluate all target modules in the current platform. When no scoped rule
 * contains `#`, the result is `not-applicable` so the legacy simple-token path
 * remains available. Once a `#` rule exists, any incomplete evidence fails
 * closed and prevents that fallback.
 */
export function evaluateIdentityRules({
  rules,
  platform,
  modules,
  responses,
  observedFamily = null,
  moduleFamily = null,
} = {}) {
  if (!rules || typeof rules !== 'object' || !Array.isArray(modules)) {
    return metadataError('rules-unavailable');
  }
  const scopedModules = modules.filter((module) =>
    moduleCompatibleWithObservedFamily(module, observedFamily, moduleFamily));
  const scoped = identityRuleRecords(rules, platform, scopedModules);
  if (!scoped.length) {
    return {
      status: 'not-applicable',
      reason: 'no-scope-records',
      hasHashRules: false,
      matches: [],
    };
  }

  for (const item of scoped) {
    if (!item.record) return metadataError('record-unparsed', { recordRef: item.recordRef });
    if (!Array.isArray(item.record.variants)) {
      return metadataError('variants-missing', { recordRef: item.recordRef });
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
      }
    }
  }

  const hasHashRules = scoped.some((item) => item.record.variants.some((variant) =>
    variant.rules.some((rule) => rule.includes('#'))));
  if (!hasHashRules) {
    return {
      status: 'not-applicable',
      reason: 'no-hash-rules',
      hasHashRules: false,
      matches: [],
    };
  }

  for (const item of scoped) {
    if (!Array.isArray(item.record.selectors)) {
      return metadataError('selectors-missing', { recordRef: item.recordRef });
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
      const formula = formulaFor(rules, selector);
      if (!formula || formula.ok !== true) {
        return metadataError('formula-missing', {
          recordRef: item.recordRef,
          formula: selector?.formula,
        });
      }
      if (formula.codecSupported !== true) {
        return metadataError('formula-unsupported', {
          recordRef: item.recordRef,
          formula: selector?.formula,
        });
      }
    }
  }

  const responsesByCommand = responseMap(responses);
  const responseProblems = [];
  const rawMatches = [];
  for (const item of scoped) {
    const vector = [];
    let unavailable = false;
    for (const selector of item.record.selectors) {
      const command = selectorCommand(selector);
      if (!command || !responsesByCommand.has(command)) {
        responseProblems.push({
          module: item.module,
          recordRef: item.recordRef,
          request: command || null,
          reason: 'missing-response',
        });
        unavailable = true;
        break;
      }
      const decoded = decodeSelectorValue(
        selector,
        responsesByCommand.get(command),
        formulaFor(rules, selector),
      );
      if (!decoded.ok) {
        if (decoded.metadata) {
          return metadataError(decoded.reason, {
            recordRef: item.recordRef,
            request: command || null,
          });
        }
        responseProblems.push({
          module: item.module,
          recordRef: item.recordRef,
          request: command || null,
          reason: decoded.reason || 'invalid-response',
        });
        unavailable = true;
        break;
      }
      vector.push(decoded.value);
    }
    if (unavailable) continue;

    for (const variant of item.record.variants) {
      let hit = false;
      for (const rule of variant.rules) {
        const fields = splitRuleFields(rule);
        for (let index = 0; index < fields.length; index += 1) {
          if (fields[index] === '' && index >= vector.length) {
            return metadataError('empty-field-without-selector', {
              recordRef: item.recordRef,
              variant: variant.name,
              rule,
            });
          }
        }
        if (ruleMatches(rule, vector)) hit = true;
      }
      if (hit) {
        rawMatches.push({
          module: item.module,
          recordRef: item.recordRef,
          variant: variant.name,
        });
      }
    }
  }

  if (responseProblems.length) {
    return {
      status: 'unresolved',
      reason: responseProblems.some((item) => item.reason !== 'missing-response')
        ? 'invalid-response'
        : 'missing-response',
      hasHashRules: true,
      matches: [],
      missingResponses: responseProblems,
    };
  }

  const grouped = new Map();
  for (const match of rawMatches) {
    const key = `${match.module}\u0000${match.variant}`;
    if (!grouped.has(key)) {
      grouped.set(key, { module: match.module, variant: match.variant, hits: [] });
    }
    grouped.get(key).hits.push({
      recordRef: match.recordRef,
    });
  }
  const matches = [...grouped.values()];
  if (matches.length === 1) {
    return {
      status: 'matched',
      reason: null,
      hasHashRules: true,
      module: matches[0].module,
      variant: matches[0].variant,
      matches,
    };
  }
  if (matches.length === 0) {
    return {
      status: 'unresolved',
      reason: 'no-match',
      hasHashRules: true,
      matches: [],
    };
  }
  return {
    status: 'unresolved',
    reason: 'ambiguous',
    hasHashRules: true,
    matches,
  };
}
