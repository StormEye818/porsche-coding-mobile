/**
 * Scoped online protocol-family resolution.
 *
 * Static records may only suggest which online identity request to try first.
 * A final KWP/UDS decision must come from a complete, exact positive response
 * observed for the current connection, CAN protocol and tx/rx pair.
 */

export const PROTOCOL_PROBES = Object.freeze([
  Object.freeze({ family: 'kwp', command: '1A9F', response: [0x5A, 0x9F] }),
  Object.freeze({ family: 'uds', command: '22F1A2', response: [0x62, 0xF1, 0xA2] }),
]);

const FAMILY_ORDER = Object.freeze(['kwp', 'uds']);
const WRITE_CLASS_SID = /^(?:2E|2F|31|3B)/i;

function familyForReadSid(readSid) {
  return readSid === 0x22 ? 'uds'
    : (readSid === 0x21 || readSid === 0x1A) ? 'kwp' : null;
}

function itemFamilies(items) {
  const families = new Set();
  const list = Array.from(items || []);
  for (const item of list) {
    const family = familyForReadSid(item?.readSid);
    if (family) families.add(family);
  }
  if (!families.size) {
    for (const item of list) {
      if (item?.writeSid === 0x3B) families.add('kwp');
      else if (item?.writeSid === 0x2E) families.add('uds');
    }
  }
  return families;
}

function orderWithFirst(family) {
  return family === 'uds' ? ['uds', 'kwp'] : ['kwp', 'uds'];
}

/**
 * Convert static signals to probe-order hints. No returned hint is a final
 * family decision.
 */
export function protocolHints({
  readSid = null,
  items = null,
  modules = null,
  moduleFamily = null,
} = {}) {
  const hints = [];
  let mixed = false;
  let explicitFamily = null;

  const sidFamily = familyForReadSid(readSid);
  const recordFamilies = items
    ? itemFamilies(items)
    : new Set();
  const explicitFamilies = new Set(recordFamilies);
  if (sidFamily) explicitFamilies.add(sidFamily);

  if (explicitFamilies.size > 1) {
    mixed = true;
  } else if (explicitFamilies.size === 1) {
    explicitFamily = Array.from(explicitFamilies)[0];
    if (sidFamily) {
      hints.push({
        family: sidFamily,
        source: 'read-sid',
        confidence: 'hint',
        detail: `readSid 0x${Number(readSid).toString(16).toUpperCase()} 仅提示先试 ${sidFamily.toUpperCase()}`,
      });
    } else {
      hints.push({
        family: explicitFamily,
        source: 'items',
        confidence: 'hint',
        detail: `记录字段仅提示先试 ${explicitFamily.toUpperCase()}`,
      });
    }
  }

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
    if (!moduleKwp && !moduleUds) continue;
    const preference = moduleKwp === moduleUds
      ? null
      : (moduleKwp > moduleUds ? 'kwp' : 'uds');
    if (moduleKwp && moduleUds) mixed = true;
    if (!preference) mixed = true;
    perModule.push({
      module,
      kwp: moduleKwp,
      uds: moduleUds,
      preference,
      mixed: !!(moduleKwp && moduleUds),
    });
  }

  const modulePreferences = new Set(
    perModule.map((row) => row.preference).filter(Boolean),
  );
  if (modulePreferences.size > 1) mixed = true;

  const moduleHintAllowed = modulePreferences.size === 1 && !mixed;
  if (moduleHintAllowed && !explicitFamily) {
    const family = Array.from(modulePreferences)[0];
    hints.push({
      family,
      source: 'module-stats',
      confidence: 'hint',
      detail: `模块记录统计仅提示先试 ${family.toUpperCase()}`,
    });
  }

  const firstHint = hints[0]?.family || null;
  return {
    hints,
    order: firstHint ? orderWithFirst(firstHint) : [...FAMILY_ORDER],
    mixed,
    moduleStats: {
      kwp,
      uds,
      mixed,
      modules: perModule,
    },
  };
}

function activeProbe(command) {
  const normalized = String(command || '').replace(/[^0-9A-Fa-f]/g, '').toUpperCase();
  return PROTOCOL_PROBES.find((probe) => probe.command === normalized) || null;
}

/** Match only the exact leading positive response for a known identity probe. */
export function matchIdentityFamily(command, body) {
  const probe = activeProbe(command);
  const bytes = Array.from(body || [], (byte) => Number(byte) & 0xFF);
  if (!probe || bytes.length < probe.response.length) return null;
  return probe.response.every((byte, index) => bytes[index] === byte)
    ? probe.family
    : null;
}

function extractIdentityText(command, body) {
  const probe = activeProbe(command);
  if (!probe || matchIdentityFamily(command, body) !== probe.family) return '';
  return Array.from(body || [])
    .slice(probe.response.length)
    .filter((byte) => byte >= 0x20 && byte < 0x7F)
    .map((byte) => String.fromCharCode(byte))
    .join('')
    .trim();
}

function normalizedBody(response) {
  if (!response || !Array.isArray(response.body)) return [];
  return response.body.map((byte) => Number(byte) & 0xFF);
}

function emptyIdentity(identCmd = '') {
  return {
    status: 'empty',
    dsn: '',
    identCmd,
    body: [],
    error: null,
  };
}

function errorIdentity(command, error) {
  const message = String(error?.message || error || '未知错误');
  const status = error?.kind === 'truncated' || /多帧应答被截断|truncated/i.test(message)
    ? 'truncated'
    : 'error';
  return {
    status,
    dsn: '',
    identCmd: command,
    body: [],
    error: {
      kind: error?.kind || status,
      message,
      expected: Number.isFinite(error?.expected) ? error.expected : null,
      received: Number.isFinite(error?.received) ? error.received : null,
      raw: typeof error?.raw === 'string' ? error.raw : '',
    },
  };
}

function responseIdentity(command, response) {
  const body = normalizedBody(response);
  const dsn = extractIdentityText(command, body);
  return {
    status: dsn ? 'ok' : 'empty',
    dsn,
    identCmd: command,
    body,
    error: null,
  };
}

function combinedScopeKey(generation, canProtocol, tx, rx) {
  return [generation, canProtocol, tx, rx].join(':');
}

function parseRawBody(raw, canProtocol = 6) {
  for (const line of String(raw || '').split(/\r?\n/)) {
    const compact = line.replace(/[^0-9A-Fa-f]/g, '');
    if (compact.length < 4) continue;
    const headerChars = [7, 9].includes(Number(canProtocol)) ? 8 : 3;
    const bodyHex = compact.length > headerChars ? compact.slice(headerChars) : compact;
    if (!bodyHex || bodyHex.length % 2 !== 0) continue;
    const bytes = [];
    for (let index = 0; index < bodyHex.length; index += 2) {
      bytes.push(Number.parseInt(bodyHex.slice(index, index + 2), 16) & 0xFF);
    }
    if (bytes[0] > 0 && bytes[0] < 0x10) bytes.shift();
    return bytes;
  }
  return [];
}

function normalizedOrder(hints) {
  let requested = [];
  if (Array.isArray(hints)) {
    requested = hints.map((hint) => (typeof hint === 'string' ? hint : hint?.family));
  } else if (hints && Array.isArray(hints.order)) {
    requested = hints.order;
  } else if (hints && Array.isArray(hints.hints)) {
    requested = hints.hints.map((hint) => hint?.family);
  } else if (typeof hints === 'string') {
    requested = [hints];
  }
  const order = [];
  for (const family of [...requested, ...FAMILY_ORDER]) {
    if ((family === 'kwp' || family === 'uds') && !order.includes(family)) {
      order.push(family);
    }
  }
  return order;
}

function probeForFamily(family) {
  return PROTOCOL_PROBES.find((probe) => probe.family === family) || null;
}

/**
 * One resolver belongs to one live connection. Cache entries are scoped by
 * connection generation, CAN protocol and the exact physical address pair.
 */
export class ProtocolResolver {
  constructor(transport) {
    if (!transport || typeof transport.address !== 'function'
      || typeof transport.sendIdentity !== 'function') {
      throw new TypeError('ProtocolResolver 需要 address() 与 sendIdentity() 传输适配器');
    }
    this.transport = transport;
    this.cache = new Map();
    this._generation = 1;
    this._seedNotes = [];
  }

  resetConnection() {
    this.cache.clear();
    this._generation += 1;
    this._seedNotes = [];
  }

  _key({ tx, rx, canProtocol }) {
    return combinedScopeKey(this._generation, canProtocol, tx, rx);
  }

  _scopeMatches({ tx, rx, canProtocol }) {
    let live;
    try {
      live = this.transport.address() || {};
    } catch {
      return false;
    }
    return live.tx === tx && live.rx === rx
      && Number(live.canProtocol) === Number(canProtocol);
  }

  _seedAllowed(value) {
    return !['replay', 'raw-replay', 'non-isotp', 'unsupported']
      .includes(String(value || '').toLowerCase());
  }

  _flowPath() {
    try {
      return typeof this.transport.flowControlPath === 'function'
        ? this.transport.flowControlPath()
        : 'mode1';
    } catch {
      return 'unsupported';
    }
  }

  async _attempt(command, timeoutMs) {
    try {
      const response = await this.transport.sendIdentity(command, timeoutMs);
      return responseIdentity(command, response);
    } catch (error) {
      return errorIdentity(command, error);
    }
  }

  async _attemptWithFallback(command, timeoutMs, state, attempts, logs) {
    let identity = await this._attempt(command, timeoutMs);
    let matched = matchIdentityFamily(command, identity.body);
    attempts.push({
      command,
      family: activeProbe(command)?.family || null,
      status: identity.status,
      matched: matched !== null,
      retry: false,
      fallbackTried: false,
      fallbackRecovered: false,
    });
    logs.push(`${command} → ${identity.status}${matched ? `（${matched.toUpperCase()} 正响应）` : ''}`);

    if (identity.status !== 'truncated' || state.fallbackUsed) {
      return { identity, matched };
    }

    const path = String(this._flowPath() || '').toLowerCase();
    const canUseFallback = this._seedAllowed(path) && path !== 'pair'
      && Number(state.canProtocol) >= 6 && Number(state.canProtocol) <= 9
      && typeof this.transport.applyFlowControlPairFallback === 'function';
    if (!canUseFallback) {
      logs.push(`${command} → 截断但不执行流控地址对回落（path=${path || 'unknown'}）`);
      return { identity, matched };
    }

    state.fallbackUsed = true;
    let receipt;
    try {
      receipt = await this.transport.applyFlowControlPairFallback();
    } catch (error) {
      logs.push(`流控地址对回落失败：${String(error?.message || error)}`);
      return { identity, matched };
    }
    if (receipt?.unsupported) {
      logs.push('流控地址对回落未执行（传输适配器不支持）');
      return { identity, matched };
    }
    const recovered = receipt?.ok === true;
    logs.push(`流控地址对回落${recovered ? '成功' : '回执未确认'}：${command} 单次重试`);

    identity = await this._attempt(command, timeoutMs);
    matched = matchIdentityFamily(command, identity.body);
    attempts.push({
      command,
      family: activeProbe(command)?.family || null,
      status: identity.status,
      matched: matched !== null,
      retry: true,
      fallbackTried: true,
      fallbackRecovered: recovered && matched !== null,
    });
    logs.push(`${command} 重试 → ${identity.status}${matched ? `（${matched.toUpperCase()} 正响应）` : ''}`);
    return { identity, matched };
  }

  _result({
    family,
    evidenceType,
    attempts,
    cacheHit,
    identity,
    logs,
  }) {
    const status = family === null
      ? 'unknown_family'
      : (identity?.status || 'empty');
    if (family === null) {
      logs.push('两族均无完整精确正响应，结论 unknown_family（fail-closed）');
    }
    return {
      family,
      evidenceType,
      status,
      attempts,
      cacheHit,
      identity,
      logs,
    };
  }

  /**
   * Seed a family only from exact positive evidence already observed in this
   * connection/protocol/address scope (for example LinkDoctor's 1A9F result).
   */
  seed(evidence = {}) {
    const tx = evidence.tx;
    const rx = evidence.rx;
    const canProtocol = Number(evidence.canProtocol ?? evidence.protocol);
    if (!this._scopeMatches({ tx, rx, canProtocol })) return false;
    const command = String(evidence.command || '').replace(/[^0-9A-Fa-f]/g, '').toUpperCase();
    if (!activeProbe(command) || WRITE_CLASS_SID.test(command)) return false;
    const body = evidence.body
      ? Array.from(evidence.body)
      : parseRawBody(evidence.raw, canProtocol);
    const matched = matchIdentityFamily(command, body);
    if (!matched || (evidence.family && evidence.family !== matched)) return false;
    this.cache.set(this._key({ tx, rx, canProtocol }), matched);
    this._seedNotes.push(`seed ${matched.toUpperCase()} from ${command} @ ${tx.toString(16)}/${rx.toString(16)} CAN${canProtocol}`);
    return true;
  }

  async resolve({
    tx,
    rx,
    canProtocol,
    hints = null,
    timeoutMs,
  } = {}) {
    const attempts = [];
    const logs = [...this._seedNotes];
    const order = normalizedOrder(hints);
    logs.push(`静态提示顺序：${order.map((family) => family.toUpperCase()).join(' → ')}`);

    if (!this._scopeMatches({ tx, rx, canProtocol })) {
      logs.push(`作用域不一致：请求 ${tx}/${rx} CAN${canProtocol} 与当前传输地址不符，未发帧`);
      return this._result({
        family: null,
        evidenceType: 'unresolved',
        attempts,
        cacheHit: false,
        identity: emptyIdentity(''),
        logs,
      });
    }

    const key = this._key({ tx, rx, canProtocol });
    const state = { fallbackUsed: false, canProtocol };
    const cachedFamily = this.cache.get(key) || null;
    if (cachedFamily) {
      const probe = probeForFamily(cachedFamily);
      const { identity, matched } = await this._attemptWithFallback(
        probe.command,
        timeoutMs,
        state,
        attempts,
        logs,
      );
      const exactMatch = matched === cachedFamily;
      const shapeMismatch = identity.status === 'empty' && identity.body.length > 0;
      if (!exactMatch && shapeMismatch) {
        this.cache.delete(key);
        logs.push(`缓存命中 ${cachedFamily.toUpperCase()} @ ${key}，但当次响应形态失配，删除旧缓存`);
      } else if (!exactMatch) {
        logs.push(`缓存命中 ${cachedFamily.toUpperCase()} @ ${key}，但当次身份证据不完整，结论 fail-closed`);
      } else {
        logs.push(`缓存命中 ${cachedFamily.toUpperCase()} @ ${key}，当次精确正响应复核通过`);
      }
      return this._result({
        family: exactMatch ? cachedFamily : null,
        evidenceType: 'cache',
        attempts,
        cacheHit: true,
        identity,
        logs,
      });
    }

    let lastIdentity = emptyIdentity('');
    for (const family of order) {
      const probe = probeForFamily(family);
      if (!probe) continue;
      const { identity, matched } = await this._attemptWithFallback(
        probe.command,
        timeoutMs,
        state,
        attempts,
        logs,
      );
      lastIdentity = identity;
      if (matched === family) {
        this.cache.set(key, family);
        logs.push(`在线证据确定 ${family.toUpperCase()}，写入作用域缓存 ${key}`);
        return this._result({
          family,
          evidenceType: 'probe',
          attempts,
          cacheHit: false,
          identity,
          logs,
        });
      }
    }

    return this._result({
      family: null,
      evidenceType: 'unresolved',
      attempts,
      cacheHit: false,
      identity: lastIdentity,
      logs,
    });
  }
}

/**
 * Adapt one Coder to the resolver without creating an import cycle.
 * Identity commands are narrowly whitelisted so this transport cannot emit a
 * write or arbitrary diagnostic service.
 */
export function createCoderProtocolResolver(coder) {
  const transport = {
    address() {
      return {
        tx: coder.tx,
        rx: coder.rx,
        canProtocol: Number(coder.protocol),
      };
    },
    flowControlPath() {
      if (coder.elm?.replay || coder.elm?.port?.replay) return 'replay';
      if (![6, 7, 8, 9].includes(Number(coder.protocol))) return 'non-isotp';
      if (typeof coder.applyFlowControlPairFallback !== 'function') return 'unsupported';
      return coder.fcPath || 'mode1';
    },
    async sendIdentity(command, timeoutMs) {
      const normalized = String(command || '').replace(/[^0-9A-Fa-f]/g, '').toUpperCase();
      if (!activeProbe(normalized) || WRITE_CLASS_SID.test(normalized)) {
        const error = new Error(`身份读取拒绝非白名单命令：${normalized || '(空)'}`);
        error.kind = 'disallowed_command';
        throw error;
      }
      const response = await coder.uds(normalized, timeoutMs, { allowEmpty: true });
      return { body: Array.from(response?.body || []) };
    },
    async applyFlowControlPairFallback() {
      return coder.applyFlowControlPairFallback();
    },
  };
  const resolver = new ProtocolResolver(transport);
  if (coder.identityBootstrap) resolver.seed(coder.identityBootstrap);
  return resolver;
}
