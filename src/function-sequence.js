/**
 * Executable-gate for package function sequences.
 *
 * A sequence is executable only when the generator has proved the exact
 * control-flow trace and attached byte coordinates for every command. The
 * old keyword/scan extraction produced syntactically plausible frames such as
 * a bare `31 10`; those remain visible as quarantined records and are refused
 * here before any session or wire operation occurs.
 */

const HEX = /^(?:[0-9A-Fa-f]{2})+$/;

function hasProvenance(p) {
  return !!p
    && typeof p.artifactSha256 === 'string' && /^[0-9a-f]{64}$/i.test(p.artifactSha256)
    && typeof p.member === 'string' && p.member.length > 0
    && Number.isInteger(p.rawOffset) && p.rawOffset >= 0
    && Number.isInteger(p.rawLength) && p.rawLength > 0;
}

export function validateSequenceCommand(command) {
  const raw = String(command || '').replace(/\s+/g, '').toUpperCase();
  if (!HEX.test(raw)) return { ok: false, reason: 'non-hex command' };
  const bytes = raw.match(/../g) || [];
  if (!bytes.length) return { ok: false, reason: 'empty command' };
  if (bytes[0] === '31' && bytes.length < 4) {
    return { ok: false, reason: '31 command without 1-byte subfunction and 2-byte RID' };
  }
  return { ok: true, raw, bytes };
}

export function auditCommandSequence(record) {
  if (!record || typeof record !== 'object') return { ok: false, reason: 'sequence-missing' };
  if (record.executable !== true) {
    return { ok: false, reason: record.executableReason || 'CONTROL_FLOW_NOT_PROVEN' };
  }
  if (!hasProvenance(record.provenance)) {
    return { ok: false, reason: 'sequence-provenance-incomplete' };
  }
  if (!Array.isArray(record.cmds) || !record.cmds.length) {
    return { ok: false, reason: 'sequence-empty' };
  }
  const parsed = [];
  for (let i = 0; i < record.cmds.length; i++) {
    const check = validateSequenceCommand(record.cmds[i]);
    if (!check.ok) return { ok: false, reason: `cmd[${i}]:${check.reason}`, index: i };
    parsed.push({ raw: check.raw, bytes: check.bytes });
  }
  return { ok: true, commands: parsed };
}

export function sequenceExecutable(record) {
  return auditCommandSequence(record).ok;
}
