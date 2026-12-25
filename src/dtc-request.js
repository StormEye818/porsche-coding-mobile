import { DTC_REQUEST_TABLE } from './dtc-request-table.js';

export class DtcRequestUnresolvedError extends Error {
  constructor(message) {
    super(message);
    this.name = 'DtcRequestUnresolvedError';
  }
}

const normSysId = (value) => {
  if (value == null || value === '') return '';
  const parsed = typeof value === 'number' ? value : Number.parseInt(String(value), 16);
  if (!Number.isInteger(parsed) || parsed < 0 || parsed > 0xffff) return '';
  return `0x${parsed.toString(16).padStart(4, '0')}`;
};

const DTC_FAMILY_EVIDENCE_SIDS = Object.freeze([0x18, 0x19, 0x1a, 0x21, 0x22]);

/**
 * Normalize request SIDs that received a matching positive response on the
 * current ECU. Failed, negative, and merely attempted requests are not input
 * to this function.
 */
export function normalizeObservedPositiveSids(values = []) {
  const seen = new Set();
  for (const value of Array.isArray(values) ? values : []) {
    const sid = Number(value);
    if (Number.isInteger(sid) && DTC_FAMILY_EVIDENCE_SIDS.includes(sid)) seen.add(sid);
  }
  return [...seen];
}

export function resolveDtcFamily({
  family = null,
  lastReadSid = null,
  observedPositiveSids = [],
} = {}) {
  const direct = String(family || '').toLowerCase();
  if (direct === 'kwp' || direct === 'uds') return direct;

  const observed = new Set(normalizeObservedPositiveSids(observedPositiveSids));
  // A positive response to the protocol-specific trouble-code service is
  // direct evidence for how this ECU expects DTC service.
  if (observed.has(0x19)) return 'uds';
  if (observed.has(0x18)) return 'kwp';

  // 1A/21 are KWP-only on this adapter boundary. 22 is accepted by both KWP
  // and UDS ECUs (the 981 DME positively answers 22 F1 9E), so it is only a
  // UDS fallback when no KWP-only positive response exists.
  if (observed.has(0x1a) || observed.has(0x21)) return 'kwp';
  if (observed.has(0x22)) return 'uds';

  // Compatibility for direct callers that only hold the last read SID. New
  // runtime callers pass the accumulated positive-response set above.
  if (lastReadSid === 0x18 || lastReadSid === 0x1a || lastReadSid === 0x21) return 'kwp';
  if (lastReadSid === 0x19 || lastReadSid === 0x22) return 'uds';
  return null;
}

export function selectDtcReadRequest({
  sysId = null,
  family = null,
  lastReadSid = null,
  observedPositiveSids = [],
} = {}) {
  const key = normSysId(sysId);
  const exact = key ? DTC_REQUEST_TABLE.bySysId[key]?.read || [] : [];
  if (exact.length > 1) {
    throw new DtcRequestUnresolvedError(
      `sysId ${key} 有多个包内 DTC 读请求候选 [${exact.join(', ')}]，拒绝挑选`);
  }
  if (exact.length === 1) {
    const hex = exact[0];
    const exactFamily = hex.startsWith('18') ? 'kwp' : 'uds';
    return { hex, family: exactFamily, source: 'sysdata-comm-exact', sysId: key || null };
  }
  const resolved = resolveDtcFamily({ family, lastReadSid, observedPositiveSids });
  if (!resolved) {
    throw new DtcRequestUnresolvedError(
      'DTC 读请求缺少协议族证据（family/lastReadSid 均未证明），拒绝猜测 18 或 19');
  }
  return {
    hex: DTC_REQUEST_TABLE.familyDefaults[resolved],
    family: resolved,
    source: 'gag-command-family-default',
    sysId: key || null,
  };
}

export function selectDtcClearRequest({
  sysId = null, family = null, lastReadSid = null, group = 0xff00,
  observedPositiveSids = [],
} = {}) {
  if (!Number.isFinite(group) || group < 0 || group > 0xffff) {
    throw new DtcRequestUnresolvedError(`清码组号 0x${Number(group).toString(16)} 超出 2 字节`);
  }
  const gval = group === 0xff ? 0xff00 : group;
  const hex = `14${gval.toString(16).toUpperCase().padStart(4, '0')}`;
  const key = normSysId(sysId);
  const exact = key ? DTC_REQUEST_TABLE.bySysId[key]?.clear || [] : [];
  if (exact.includes(hex)) {
    const exactFamily = resolveDtcFamily({ family, lastReadSid, observedPositiveSids });
    return { hex, family: exactFamily, source: 'sysdata-comm-exact', sysId: key || null };
  }
  const resolved = resolveDtcFamily({ family, lastReadSid, observedPositiveSids });
  if (!resolved) {
    throw new DtcRequestUnresolvedError('DTC 清码缺少协议族证据，拒绝发送 14 请求');
  }
  if (!DTC_REQUEST_TABLE.observedClear.includes(hex)) {
    throw new DtcRequestUnresolvedError(`清码请求 ${hex} 不在包内 GAG_COMMAND 观测帧中，拒绝发送`);
  }
  return {
    hex,
    family: resolved,
    source: 'gag-command-observed',
    sysId: key || null,
  };
}
