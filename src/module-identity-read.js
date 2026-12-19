/**
 * Module identity facade.
 *
 * Protocol choice, exact response matching, scoped caching and bounded flow
 * control fallback all live in ProtocolResolver. This module only preserves
 * the public identity-read API, identifier parsing and human-readable errors.
 */

export function identityCommandFor(family) {
  return family === 'kwp' ? '1A9F' : '22F1A2';
}

export function extractIdentityText(body) {
  const bytes = Array.from(body || []);
  const payload = bytes[0] === 0x5a
    ? bytes.slice(2)
    : (bytes[0] === 0x62 ? bytes.slice(3) : bytes);
  return payload
    .filter((byte) => byte >= 0x20 && byte < 0x7f)
    .map((byte) => String.fromCharCode(byte))
    .join('')
    .trim();
}

function rememberIdentity(coder, identCmd, dsn) {
  if (!dsn) return;
  if (!coder.identByCmd) coder.identByCmd = {};
  coder.identByCmd[identCmd] = dsn;
  coder.lastIdent = dsn;
}

function normalizeHints(familyHint) {
  if (familyHint == null || familyHint === '') return null;
  if (typeof familyHint === 'string') return [familyHint];
  return familyHint;
}

/**
 * Resolve the current ECU through the Coder-owned ProtocolResolver, then
 * update identity caches only for an exact positive response with non-empty
 * identifier text.
 */
export async function readModuleIdentity(coder, familyHint = null, timeoutMs = 5000) {
  const result = await coder.getProtocolResolver().resolve({
    tx: coder.tx,
    rx: coder.rx,
    canProtocol: Number(coder.protocol),
    hints: normalizeHints(familyHint),
    timeoutMs,
  });
  if (result.identity?.status === 'ok' && result.identity.dsn) {
    rememberIdentity(coder, result.identity.identCmd, result.identity.dsn);
  }
  return result;
}

export function identityReadFailureMessage(result) {
  const identity = result?.identity || result || {};
  if (result?.status === 'unknown_family') {
    return '无法确定诊断协议族：1A9F 与 22F1A2 均未得到匹配正响应';
  }
  if (identity.status === 'empty') {
    return `身份读取未返回有效数据（${identity.identCmd || '未知识别帧'}）`;
  }
  if (identity.status === 'truncated') {
    return identity.error?.message
      || `身份应答被截断（${identity.identCmd || '未知识别帧'}）`;
  }
  return `身份读取失败（${identity.identCmd || '未知识别帧'}）：${identity.error?.message || '未知错误'}`;
}
