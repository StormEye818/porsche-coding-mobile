/**
 * 模块身份读取。
 *
 * 身份应答必须完整才能用于变体、seed/key 和写闸门裁决。这里把传输错误、
 * 空应答和多帧截断统一成结构化状态，避免 app 层误把半包当成“未返回”。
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
    .filter((c) => c >= 0x20 && c < 0x7f)
    .map((c) => String.fromCharCode(c))
    .join('')
    .trim();
}

export async function readModuleIdentity(coder, family, timeoutMs) {
  const identCmd = identityCommandFor(family);
  try {
    const response = await coder.uds(identCmd, timeoutMs, { allowEmpty: true });
    const dsn = extractIdentityText(response?.body);
    if (!dsn) {
      return { status: 'empty', dsn: '', identCmd, error: null };
    }
    if (coder.identByCmd) coder.identByCmd[identCmd] = dsn;
    coder.lastIdent = dsn;
    return { status: 'ok', dsn, identCmd, error: null };
  } catch (error) {
    const message = String(error?.message || error || '未知错误');
    const status = error?.kind === 'truncated' || /多帧应答被截断|truncated/i.test(message)
      ? 'truncated'
      : 'error';
    return {
      status,
      dsn: '',
      identCmd,
      error: {
        kind: error?.kind || status,
        message,
        expected: Number.isFinite(error?.expected) ? error.expected : null,
        received: Number.isFinite(error?.received) ? error.received : null,
        raw: typeof error?.raw === 'string' ? error.raw : '',
      },
    };
  }
}

export function identityReadFailureMessage(result) {
  if (result?.status === 'empty') {
    return `身份读取未返回有效数据（${result.identCmd || '未知识别帧'}）`;
  }
  if (result?.status === 'truncated') {
    return result.error?.message || `身份应答被截断（${result.identCmd || '未知识别帧'}）`;
  }
  return `身份读取失败（${result?.identCmd || '未知识别帧'}）：${result?.error?.message || '未知错误'}`;
}
