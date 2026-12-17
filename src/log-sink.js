const LEVEL_NAMES = Object.freeze({
  ok: 'INFO',
  info: 'INFO',
  warn: 'WARN',
  err: 'ERROR',
});

function contextValue(value) {
  const text = String(value ?? '').trim();
  return text || 'none';
}

/** Android Debug 构建才启用 Logcat sink；其余环境静默降级。 */
export function isAndroidDebugLogcat(capacitor = globalThis.Capacitor) {
  try {
    return capacitor?.getPlatform?.() === 'android' && capacitor?.DEBUG === true;
  } catch {
    return false;
  }
}

/** 统一单行业务日志格式；正文原文保留，不做敏感信息遮罩。 */
export function formatBusinessLog({
  level = 'info',
  model = 'none',
  module = 'none',
  traceId = 'none',
  message = '',
} = {}) {
  const severity = LEVEL_NAMES[level] || LEVEL_NAMES.info;
  return `[PC][${severity}]`
    + `[model=${contextValue(model)}]`
    + `[module=${contextValue(module)}]`
    + `[trace=${contextValue(traceId)}] `
    + String(message ?? '');
}

/** 业务事件输出为单行 JSON；领域字段保持原值，上下文只补日志身份。 */
export function formatStructuredLog({
  level = 'info',
  model = 'none',
  module = 'none',
  traceId = 'none',
  event = {},
} = {}) {
  return JSON.stringify({
    schemaVersion: 1,
    ...event,
    level: LEVEL_NAMES[level] || LEVEL_NAMES.info,
    model: contextValue(model),
    module: event?.module || contextValue(module),
    traceId: contextValue(traceId),
  });
}

/**
 * 可替换的日志 sink。
 * emit() 始终 best-effort：开关、上下文或底层 console 抛错都不得影响诊断流程。
 */
export function createConsoleLogcatSink({
  isEnabled = isAndroidDebugLogcat,
  output = globalThis.console,
  getContext = () => ({}),
} = {}) {
  return {
    emit(level, message) {
      try {
        if (!isEnabled()) return false;
        const line = formatBusinessLog({ ...getContext(), level, message });
        const severity = LEVEL_NAMES[level] || LEVEL_NAMES.info;
        const method = severity === 'ERROR' ? 'error'
          : severity === 'WARN' ? 'warn'
            : 'log';
        if (typeof output?.[method] !== 'function') return false;
        output[method](line);
        return true;
      } catch {
        return false;
      }
    },
    emitEvent(level, event) {
      try {
        if (!isEnabled()) return false;
        const line = formatStructuredLog({ ...getContext(), level, event });
        const severity = LEVEL_NAMES[level] || LEVEL_NAMES.info;
        const method = severity === 'ERROR' ? 'error'
          : severity === 'WARN' ? 'warn'
            : 'log';
        if (typeof output?.[method] !== 'function') return false;
        output[method](line);
        return true;
      } catch {
        return false;
      }
    },
  };
}

/** 为一次 Android 连接尝试生成短 Trace ID。 */
export function createTraceId(cryptoApi = globalThis.crypto) {
  try {
    const bytes = new Uint8Array(4);
    cryptoApi.getRandomValues(bytes);
    return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  } catch {
    return Math.floor(Math.random() * 0x100000000).toString(16).padStart(8, '0');
  }
}
