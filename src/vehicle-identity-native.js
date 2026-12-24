/**
 * Restricted state machine compiled from native identity replay profiles.
 * It never derives a request from a DID heuristic: every transition must be
 * present in the supplied profile, and unknown events fail closed.
 */

const transitionKey = (state, kind, value) => `${state}\u0000${kind}\u0000${value}`;

export function nativeIdentityUnproven(detail = '') {
  return Object.freeze({
    kind: 'stop',
    ok: false,
    reason: 'NATIVE_IDENTITY_UNPROVEN',
    detail: String(detail || ''),
  });
}

export function identityTransition(profile, event = {}) {
  const state = String(event.state ?? profile?.initialState ?? '');
  const kind = String(event.kind ?? '');
  const value = String(event.value ?? '');
  const row = profile?.transitions?.[transitionKey(state, kind, value)];
  if (!row) return nativeIdentityUnproven(`${state}:${kind}:${value}`);
  if (row.kind === 'request') {
    if (typeof row.request !== 'string' || !/^[0-9A-F]+$/.test(row.request) || row.request.length % 2)
      return nativeIdentityUnproven(`invalid request at ${state}`);
    return Object.freeze({
      kind: 'request',
      request: row.request,
      retain: row.retain === true,
      nextState: String(row.nextState ?? ''),
    });
  }
  if (row.kind === 'stop') {
    return Object.freeze({
      kind: 'stop',
      ok: row.ok === true,
      result: row.result ?? null,
      reason: row.reason || null,
      nextState: String(row.nextState ?? state),
    });
  }
  return nativeIdentityUnproven(`invalid transition kind at ${state}`);
}

export function classifyNativeIdentityResponse(response, error = null) {
  if (error) {
    const text = `${error.code || ''} ${error.message || error}`;
    return /TIMEOUT|NO_RESPONSE|NO DATA/i.test(text) ? 'timeout' : 'transport-error';
  }
  if (!response) return 'empty';
  const body = Array.isArray(response) ? response
    : Array.isArray(response.body) ? response.body
      : Array.isArray(response.raw) ? response.raw : [];
  if (!body.length) return 'empty';
  return body[0] === 0x7f ? 'negative' : 'positive';
}

export async function runIdentityNative(adapter, profile, initial = {}) {
  if (!adapter || typeof adapter.uds !== 'function') {
    return Object.freeze({ ok: false, reason: 'NATIVE_IDENTITY_ADAPTER_MISSING', steps: [] });
  }
  const traceLength = Number.isInteger(profile?.traceLength) ? profile.traceLength : 0;
  if (traceLength <= 0 || traceLength > 32) {
    return Object.freeze({ ok: false, reason: 'NATIVE_IDENTITY_PROFILE_INVALID', steps: [] });
  }
  let state = String(initial.state ?? profile.initialState ?? '');
  let event = { kind: 'start', value: String(initial.value ?? 'start') };
  const steps = [];
  for (let index = 0; index < traceLength; index += 1) {
    const action = identityTransition(profile, { ...event, state });
    if (action.kind !== 'request') {
      return Object.freeze({
        ok: action.ok === true,
        reason: action.reason || (action.ok ? null : 'NATIVE_IDENTITY_UNPROVEN'),
        result: action.result ?? null,
        state,
        steps: Object.freeze(steps),
      });
    }
    let response = null;
    let error = null;
    try {
      response = await adapter.uds(action.request, profile.timeoutMs || 5000,
        { allowEmpty: true });
    } catch (caught) {
      error = caught;
    }
    const responseKind = classifyNativeIdentityResponse(response, error);
    steps.push(Object.freeze({
      state,
      request: action.request,
      retain: action.retain,
      responseKind,
      body: response && Array.isArray(response.body) ? [...response.body] : [],
    }));
    state = action.nextState;
    event = { kind: 'response', value: responseKind };
  }
  return Object.freeze({
    ok: false,
    reason: 'NATIVE_IDENTITY_TRACE_OVERFLOW',
    state,
    steps: Object.freeze(steps),
  });
}

export function nativeRequestMap(wireDocument) {
  const map = new Map();
  for (const row of wireDocument?.vectors || []) {
    if (row.wireComplete !== true || !/^[0-9A-F]+$/.test(row.payloadHex || '')) continue;
    map.set(String(row.commandId).toLowerCase(), row.payloadHex);
  }
  return map;
}
