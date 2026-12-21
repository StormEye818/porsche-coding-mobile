/**
 * Address-binding evidence shared by the browser runtime and gates.
 *
 * Bind-plan candidates remain static until address discovery or measured
 * evidence proves the exact tx/rx pair.
 */
function validAddress(tx, rx) {
  return Number.isInteger(tx) && Number.isInteger(rx)
    && tx >= 0 && tx <= 0x7ff
    && rx >= 0 && rx <= 0x7ff;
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
