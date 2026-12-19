/**
 * Address/protocol routing evidence shared by the browser runtime and gates.
 *
 * Keep these decisions pure: static bind-plan candidates are not online
 * bindings, and module-family totals never outrank evidence from the exact
 * tx/rx currently being addressed.
 */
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
