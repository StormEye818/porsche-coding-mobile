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

async function attemptIdentity(coder, identCmd, timeoutMs) {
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

/**
 * 读模块身份；ISO-TP 下首次截断时做“流控生效判定”并回落地址对（ADR-0004）。
 *
 * 只对截断触发：NO DATA / NRC / 错地址仍按原分类返回，不归因于流控。
 * 回落只重试一次，使用与首次相同的超时；仍失败时保留结构化错误。
 */
export async function readModuleIdentity(coder, family, timeoutMs) {
  const identCmd = identityCommandFor(family);
  const first = await attemptIdentity(coder, identCmd, timeoutMs);
  if (first.status !== 'truncated') return first;

  // 历史日志重放不是活适配器：截断是脚本事实，不能触发在线回落，
  // 否则会往日志里补造观测样本中不存在的帧。
  const isRawReplay = !!(coder?.elm?.replay || coder?.elm?.port?.replay);
  const canFallback = !isRawReplay
    && coder
    && [6, 7, 8, 9].includes(Number(coder.protocol))
    && coder.fcPath !== 'pair'
    && typeof coder.applyFlowControlPairFallback === 'function';
  if (!canFallback) return { ...first, fallbackTried: false };

  let fallbackReceipts = null;
  try {
    fallbackReceipts = await coder.applyFlowControlPairFallback();
  } catch (error) {
    return { ...first, fallbackTried: true, fallbackError: String(error?.message || error) };
  }
  // 适配器层没有 ST 地址对能力（老桩/非 Elm327 端口）：回落并未真正执行，不冒充“已尝试”。
  if (fallbackReceipts?.unsupported) return { ...first, fallbackTried: false };
  const second = await attemptIdentity(coder, identCmd, timeoutMs);
  if (second.status === 'ok') {
    coder.fcPath = 'pair';
    if (typeof coder._say === 'function') {
      coder._say(`  流控生效判定 → 地址对回落成功（${identCmd} 收齐多帧）`);
    }
  }
  return { ...second, fallbackTried: true, fallbackReceipts };
}

export function identityReadFailureMessage(result) {
  if (result?.status === 'empty') {
    return `身份读取未返回有效数据（${result.identCmd || '未知识别帧'}）`;
  }
  if (result?.status === 'truncated') {
    const base = result.error?.message || `身份应答被截断（${result.identCmd || '未知识别帧'}）`;
    return result.fallbackTried
      ? `${base}（已尝试自定义流控地址对仍截断 —— 适配器可能不支持自定义流控）`
      : base;
  }
  return `身份读取失败（${result?.identCmd || '未知识别帧'}）：${result?.error?.message || '未知错误'}`;
}
