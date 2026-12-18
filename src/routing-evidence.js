/**
 * Address/protocol routing evidence shared by the browser runtime and gates.
 *
 * Keep these decisions pure: static bind-plan candidates are not online
 * bindings, and module-family totals never outrank evidence from the exact
 * tx/rx currently being addressed.
 */
import { familyOfItems, familyOfReadSid } from './coder.js';

const VALID_FAMILIES = new Set(['kwp', 'uds']);

function validAddress(tx, rx) {
  return Number.isInteger(tx) && Number.isInteger(rx)
    && tx >= 0 && tx <= 0x7ff
    && rx >= 0 && rx <= 0x7ff;
}

/**
 * Return the connection self-test evidence only when it belongs to the exact
 * address pair being entered. Evidence for another ECU must never leak in.
 */
export function matchingIdentityBootstrap(tx, rx, bootstrap) {
  if (!bootstrap || !validAddress(tx, rx) || !validAddress(bootstrap.tx, bootstrap.rx)) return null;
  if (bootstrap.tx !== tx || bootstrap.rx !== rx) return null;
  if (!VALID_FAMILIES.has(bootstrap.family)) return null;
  return bootstrap;
}

/**
 * Aggregate candidate-module records without turning a mixed candidate set
 * into a majority vote. A mixed set is explicitly unresolved.
 */
export function summarizeModuleFamily(modules, moduleFamily) {
  let kwp = 0;
  let uds = 0;
  const perModule = [];
  for (const module of modules || []) {
    const stat = moduleFamily?.[module];
    if (!stat) continue;
    const moduleKwp = Number(stat.kwp) || 0;
    const moduleUds = Number(stat.uds) || 0;
    kwp += moduleKwp;
    uds += moduleUds;
    if (moduleKwp || moduleUds) {
      perModule.push(moduleKwp >= moduleUds ? 'kwp' : 'uds');
    }
  }
  const families = new Set(perModule);
  const mixed = families.size > 1;
  return {
    kwp,
    uds,
    mixed,
    family: mixed ? null : (perModule[0] || null),
  };
}

/**
 * Resolve protocol-family evidence in priority order:
 *   1. exact-address online identity evidence (identityBootstrap);
 *   2. explicit record SID/items;
 *   3. unambiguous module statistics; mixed statistics remain unresolved.
 *
 * Existing mixed-signal policy is retained: KWP wins when explicit signals
 * conflict, because the established KWP session path is shared by both flows.
 */
export function resolveDiagnosticFamily({
  tx = null,
  rx = null,
  bootstrap = null,
  readSid = null,
  items = null,
  modules = null,
  moduleFamily = null,
} = {}) {
  const matchedBootstrap = matchingIdentityBootstrap(tx, rx, bootstrap);
  if (matchedBootstrap) {
    return {
      family: matchedBootstrap.family,
      source: 'identity-bootstrap',
      bootstrap: matchedBootstrap,
      signals: [],
      moduleStats: { kwp: 0, uds: 0, mixed: false, family: null },
    };
  }

  const signals = [];
  if (readSid != null) {
    const family = familyOfReadSid(readSid);
    if (family) signals.push({ family, source: 'read-sid' });
  }
  if (items && items.length) {
    const family = familyOfItems(items);
    if (family) signals.push({ family, source: 'items' });
  }

  const moduleStats = summarizeModuleFamily(modules, moduleFamily);
  if (!signals.length && moduleStats.family) {
    signals.push({ family: moduleStats.family, source: 'module-stats' });
  }

  const kwp = signals.find((signal) => signal.family === 'kwp');
  if (kwp) {
    return {
      family: 'kwp',
      source: kwp.source,
      bootstrap: null,
      signals,
      moduleStats,
    };
  }
  const uds = signals.find((signal) => signal.family === 'uds');
  if (uds) {
    return {
      family: 'uds',
      source: uds.source,
      bootstrap: null,
      signals,
      moduleStats,
    };
  }
  return {
    family: null,
    source: moduleStats.mixed ? 'module-stats-mixed' : 'none',
    bootstrap: null,
    signals,
    moduleStats,
  };
}

/**
 * Resolve the family used while probing one concrete candidate. Exact online
 * evidence for that tx/rx must outrank a caller fallback derived before the
 * candidate address was known.
 */
export function resolveProbeFamily({
  tx = null,
  rx = null,
  bootstrap = null,
  callerFamily = null,
  readSid = null,
  items = null,
  modules = null,
  moduleFamily = null,
} = {}) {
  const resolved = resolveDiagnosticFamily({
    tx,
    rx,
    bootstrap,
    readSid,
    items,
    modules,
    moduleFamily,
  });
  if (resolved.bootstrap) return resolved;
  if (VALID_FAMILIES.has(callerFamily)) {
    return {
      ...resolved,
      family: callerFamily,
      source: 'caller',
      bootstrap: null,
    };
  }
  return resolved;
}

/**
 * A bind-plan candidate with bindDirect=false is explicitly a static
 * candidate, even when only one pair exists. Only measured/proven addresses
 * may bypass the probe; a non-direct plan always requires online resolution.
 */
export function addressNeedsProbe({ address, shortlistCount = 0, plan = null } = {}) {
  if (!address || !validAddress(address.tx, address.rx)) return true;
  if (address.state === 'measured') return false;
  if (address.state === 'candidate' && Number(shortlistCount) > 1) return true;
  if (plan && plan.bindDirect !== true) return true;
  return false;
}

/**
 * Guard the old "table unique → no probe" shortcut.
 */
export function tableUniqueAddress(candidate, plan = null) {
  if (!candidate || !validAddress(candidate.tx, candidate.rx)) return null;
  if (plan && plan.bindDirect !== true) return null;
  return candidate;
}
