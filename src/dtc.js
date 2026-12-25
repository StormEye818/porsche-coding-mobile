/**
 * dtc.js — 故障码应答解析（UDS 0x59 / KWP 0x58）。
 *
 * 为什么单独抽出来：
 *   项目里同时存在 UDS（`19 02 89`）和 KWP（`18 00 40 00`）两条读码路径，
 *   两者的应答头不同。早先 `app.js` 只按 UDS 解析（`59 02 mask` 后每 3 字节一组），
 *   一旦 `readDtc()` 回退到 KWP，`58 ...` 会被整体错位，显示出一堆垃圾码。
 *   这里把两种格式分开解析，未知格式原样返回，绝不猜。
 *
 * 格式（实测 + ISO 14229 / KWP2000）：
 *   UDS: `59 <sub> <mask> [DTC_hi DTC_lo status]...`
 *   KWP: `58 <count> [DTC_hi DTC_lo status]...`（部分 ECU 的 count 不可靠，按长度兜底）
 *
 * ★ v0.8.4：参考诊断仪应答层条长是**运行时描述符**，不是写死的 3。
 *   取证（DTCF）：`PorscheReadDtc@0x15f7c` 用 `0x15f80 uxtb r8,r4` 取条长、
 *   `0x15f86 blx 0x14090` 做整数除法、`0x15fda add r1,r8` 按条长步进；
 *   `PorscheCalcDtcCount@0x17dfc` 同模式 `(长度-头长)/条长`。
 *   因此下面的 3B/条路径仅为兼容旧的 59/58 调用点（`descriptorUsed:false`），
 *   **不是参考诊断仪的做法**，不得据此声称已按其条长解析。
 */

/** 2 字节 DTC → `P/C/B/U` + 4 位十六进制（与 UDS 的 3 字节 DTC 前两字节同构） */
export function dtcCodeFromBytes(b1, b2) {
  const typeChar = ['P', 'C', 'B', 'U'][(b1 >> 6) & 3];
  const d1 = ((b1 >> 4) & 3).toString(16).toUpperCase();
  const d2 = (b1 & 0xf).toString(16).toUpperCase();
  const d3 = (b2 >> 4).toString(16).toUpperCase();
  const d4 = (b2 & 0xf).toString(16).toUpperCase();
  return `${typeChar}${d1}${d2}${d3}${d4}`;
}

/**
 * 把 1/2/3 字节 DTC 标识渲染成码。
 *   1 字节：高 2 位给 P/C/B/U、低 6 位给码 → `P00xx`；
 *   2 字节：沿用 `dtcCodeFromBytes` → `Pxxxx`；
 *   3 字节：前两字节给 5 位码，第三字节追加 2 位十六进制（failure type）→ `Pxxxxxx`。
 * @param {number[]} bytes DTC 标识字节（1–3 个）
 * @returns {string} DTC 码
 */
function dtcCodeFromWidth(bytes) {
  if (bytes.length === 1) {
    const b = bytes[0];
    const typeChar = ['P', 'C', 'B', 'U'][(b >> 6) & 3];
    return `${typeChar}00${(b & 0x3f).toString(16).toUpperCase().padStart(2, '0')}`;
  }
  if (bytes.length === 2) return dtcCodeFromBytes(bytes[0], bytes[1]);
  return `${dtcCodeFromBytes(bytes[0], bytes[1])}${bytes[2].toString(16).toUpperCase().padStart(2, '0')}`;
}

/** UDS 19 02 status byte 的标准位定义；只用于 UDS，不能套到 KWP status。 */
export const UDS_DTC_STATUS_BITS = Object.freeze([
  Object.freeze({ bit: 0, mask: 0x01, key: 'testFailed', label: '测试失败',
    textId: null, labelSource: 'protocol-standard' }),
  Object.freeze({ bit: 1, mask: 0x02, key: 'testFailedThisOperationCycle', label: '当前操作循环测试失败',
    textId: null, labelSource: 'protocol-standard' }),
  Object.freeze({ bit: 2, mask: 0x04, key: 'pendingDTC', label: '未决诊断故障码',
    textId: '0xF0004184', labelSource: 'package-text-cn' }),
  Object.freeze({ bit: 3, mask: 0x08, key: 'confirmedDTC', label: '已确认的 DTC',
    textId: '0xF0004185', labelSource: 'package-text-cn' }),
  Object.freeze({ bit: 4, mask: 0x10, key: 'testNotCompletedSinceLastClear', label: '最后一次清除后测试无法完成',
    textId: '0xF0004186', labelSource: 'package-text-cn' }),
  Object.freeze({ bit: 5, mask: 0x20, key: 'testFailedSinceLastClear', label: '最后一次清除后测试失败',
    textId: '0xF0004187', labelSource: 'package-text-cn' }),
  Object.freeze({ bit: 6, mask: 0x40, key: 'testNotCompletedThisOperationCycle', label: '当前操作循环测试未完成',
    textId: null, labelSource: 'protocol-standard' }),
  Object.freeze({ bit: 7, mask: 0x80, key: 'warningIndicatorRequested', label: '请求点亮警告指示灯',
    textId: null, labelSource: 'protocol-standard' }),
]);

// KWP2000 0x58 carries the same eight status-of-DTC flags.  Keep a separate
// table so callers can state which protocol definition was used.
export const KWP_DTC_STATUS_BITS = Object.freeze(
  UDS_DTC_STATUS_BITS.map((row) => Object.freeze({ ...row })),
);

function decodeDtcStatus(value, bitsDefinition, mapping) {
  const raw = Number(value);
  if (!Number.isInteger(raw) || raw < 0 || raw > 0xff) {
    return {
      raw: value, valid: false, bits: [], unknownBitsMask: 0,
      mapping, mappingKnown: false, reason: 'unknown-status-mapping',
    };
  }
  const bits = bitsDefinition.filter((x) => (raw & x.mask) !== 0);
  const knownMask = bitsDefinition.reduce((n, x) => n | x.mask, 0);
  return {
    raw, valid: true, bits, unknownBitsMask: raw & (~knownMask & 0xff),
    mapping, mappingKnown: true, reason: null,
  };
}

export function decodeUdsDtcStatus(value) {
  return decodeDtcStatus(value, UDS_DTC_STATUS_BITS, 'uds-standard-bits');
}

export function decodeKwpDtcStatus(value) {
  return decodeDtcStatus(value, KWP_DTC_STATUS_BITS, 'kwp-standard-bits');
}

/**
 * 把 data/dtc.json 的原文表和带有 descriptor 上下文的精确映射整理为索引。
 * 同一个原始码在不同映射块中可以指向不同文本，因此运行时必须携带当前
 * sysId 与 descriptor；不得退回全表首条或“全表唯一”的跨 ECU 猜测。
 */
export function buildDtcSemanticIndex(doc = null) {
  const byId = new Map();
  const exact = new Map();
  for (const it of doc?.codes || []) {
    const row = Object.freeze({ id: String(it.id || ''), desc: String(it.desc || '') });
    const numericId = Number.parseInt(String(it.id || ''), 16);
    if (Number.isFinite(numericId)) byId.set(numericId, row);
    const code = String(it?.code || '').trim().toUpperCase();
    if (!code) continue;
    const list = exact.get(code) || [];
    list.push(row);
    exact.set(code, list);
  }
  for (const list of exact.values()) Object.freeze(list);
  const routes = new Map();
  for (const [key, block] of Object.entries(doc?.semantics?.contextMaps?.routes || {})) {
    routes.set(String(key).toUpperCase(), String(block));
  }
  const blocks = new Map();
  for (const [id, row] of Object.entries(doc?.semantics?.contextMaps?.blocks || {})) {
    const entries = new Map();
    for (const [raw, textId] of Object.entries(row?.entries || {})) {
      const numericTextId = Number.parseInt(String(textId), 16);
      entries.set(String(raw).toUpperCase(), Object.freeze({
        textId: Number.isFinite(numericTextId)
          ? `0x${numericTextId.toString(16).toUpperCase().padStart(8, '0')}` : null,
      }));
    }
    blocks.set(String(id), Object.freeze({
      recordType: Number(row?.recordType || 0), entries,
    }));
  }
  const failureTypes = {};
  for (const [code, row] of Object.entries(doc?.semantics?.failureTypes || {})) {
    failureTypes[String(code).toUpperCase()] = Object.freeze({ ...row });
  }
  return Object.freeze({
    byId, exact, routes, blocks,
    failureTypes: Object.freeze(failureTypes),
  });
}

function semanticMapRoute(index, context) {
  const sysId = Number.parseInt(String(context?.sysId || '').replace(/^0x/i, ''), 16);
  const header = Array.from(String(context?.descriptor?.rawHeaderHex || '')
    .trim().matchAll(/[0-9A-Fa-f]{2}/g), (m) => Number.parseInt(m[0], 16));
  if (!Number.isFinite(sysId) || header.length < 5) return null;
  const root = (sysId >> 8) & 0xff;
  const key = header[4] & 0xff;
  const routeKey = `${root.toString(16).padStart(2, '0')}:${key.toString(16).padStart(2, '0')}`.toUpperCase();
  const blockId = index?.routes?.get?.(routeKey);
  const block = blockId ? index?.blocks?.get?.(blockId) : null;
  return block ? { routeKey, blockId, block } : null;
}

/**
 * 解析单条 DTC 的展示语义，保留原始码、故障类型和状态字节。
 * context 必须包含当前 sysId 和实际选中的 descriptor；没有上下文时保持
 * no-module-mapping，不跨模块取任一同名文本。
 */
export function resolveDtcSemantics(dtc, index, protocol = 'uds', context = null) {
  const rawCode = String(dtc?.rawCodeHex || '').toUpperCase();
  let description = '';
  let descriptionStatus = 'no-module-mapping';
  let textId = null;
  let descriptionSource = null;
  let candidates = 0;
  let routeKey = null;
  let mapBlock = null;
  const selected = rawCode ? semanticMapRoute(index, context) : null;
  if (selected) {
    routeKey = selected.routeKey;
    mapBlock = selected.blockId;
    const mapped = selected.block.entries.get(rawCode);
    if (mapped) {
      candidates = 1;
      textId = mapped.textId;
      descriptionSource = 'package-context-map';
      const numericId = Number.parseInt(textId, 16);
      const row = Number.isFinite(numericId) ? index?.byId?.get?.(numericId) : null;
      if (!row) {
        descriptionStatus = 'no-catalogue-entry';
      } else {
        description = String(row.desc || '');
        descriptionStatus = description.trim() ? 'resolved' : 'empty-description';
      }
    } else {
      descriptionStatus = 'no-catalogue-entry';
    }
  }

  let failureTypeDescription = '';
  let failureTypeStatus = 'not-applicable';
  const failureType = Number.isInteger(dtc?.failureType) ? dtc.failureType : null;
  if (failureType != null) {
    const key = failureType.toString(16).toUpperCase().padStart(2, '0');
    const hit = index?.failureTypes?.[key];
    if (hit) {
      failureTypeDescription = String(hit.desc || '');
      failureTypeStatus = failureTypeDescription.trim() ? 'resolved' : 'empty-description';
    } else {
      failureTypeStatus = 'not-in-catalogue';
    }
  }

  let status = null;
  if (protocol === 'uds') status = decodeUdsDtcStatus(dtc?.status);
  else if (protocol === 'kwp') status = decodeKwpDtcStatus(dtc?.status);
  else {
    status = {
      raw: dtc?.status, valid: false, bits: [], unknownBitsMask: 0,
      mapping: 'unknown-status-mapping', mappingKnown: false,
      reason: 'unknown-status-mapping',
    };
  }
  const rawSysId = String(context?.sysId || '');
  const normalizedSysId = rawSysId
    ? `0x${rawSysId.replace(/^0x/i, '').toUpperCase()}` : null;
  return {
    rawCodeHex: rawCode || null,
    displayCode: String(dtc?.code || ''),
    description,
    descriptionStatus,
    descriptionSource,
    textId,
    descriptionCandidates: candidates,
    semanticContext: context ? {
      sysId: normalizedSysId,
      variant: context.variant || null,
      descriptorMapKey: routeKey ? routeKey.split(':')[1] : null,
      routeKey, blockId: mapBlock,
      resolution: descriptionSource || descriptionStatus,
    } : null,
    failureType,
    failureTypeDescription,
    failureTypeStatus,
    status,
  };
}

/**
 * 解析故障码应答。参考诊断仪路径必须给包内真实 descriptor；不给时只返回
 * 原始字节，不再用固定 3B 猜测冒充“已按描述符解析”。
 *
 * descriptor 字段：
 *   - `entryLen`  : 每条字节数（正整数），按它步进（参考诊断仪 `add r1,r8`）；
 *   - `headerLen` : 应答头字节数（非负整数），按它跳头；
 *   - `format`    : 包内 descriptor 的 1..12 分派值。当前只按真实
 *                   entryLen/headerLen/count 分条并展示原始记录；12 个形状
 *                   尚未都有独立向量前，不把任何分支猜成 code+status。
 *   - `count`     : 优先采用的条数；null/缺省 = `floor(data.length / entryLen)`，
 *                   与参考诊断仪整数除法一致；给得超出可容纳条数时截断，不越界读。
 *
 * 未知 format / 非法 descriptor → `protocol:'unknown'` + 原始 hex，fail-closed，不猜。
 *
 * @param {number[]|Uint8Array} body 正响应 body（已剥掉 CAN 头/ISO-TP PCI）
 * @param {{entryLen:number, headerLen:number, format:1|2|3, count:number|null}|null} descriptor
 *        参考诊断仪应答层条长描述符；null = 旧 3B 兼容回退（`descriptorUsed:false`）
 * @returns {{protocol:'uds'|'kwp'|'descriptor'|'unknown',
 *            dtcs:Array<{code:string,status:number}>, raw:number[], descriptorUsed:boolean}}
 */
export function parseDtcPayload(body, descriptor = null, protocolHint = null) {
  const b = Array.from(body || []);
  const unknown = (descriptorUsed = false, reason = 'unknown-format') => ({
    protocol: 'unknown', dtcs: [], records: [], raw: b, descriptorUsed, reason,
  });
  if (!b.length) return unknown();

  // ★ 参考诊断仪描述符路径：条长/头长/count 全部来自调用点的显式参数，不再写死 3。
  if (descriptor !== null && descriptor !== undefined) {
    const d = descriptor;
    const entryLen = Number.isInteger(d.entryLen) && d.entryLen > 0 ? d.entryLen : 0;
    const headerLen = Number.isInteger(d.headerLen) && d.headerLen >= 0 ? d.headerLen : -1;
    const fmt = d.format;
    const hasCount = Number.isInteger(d.count) && d.count >= 0;
    if (!entryLen || headerLen < 0 || headerLen > b.length
        || !Number.isInteger(fmt) || fmt < 1 || fmt > 12) {
      return unknown(false, 'descriptor-invalid');
    }
    const data = b.slice(headerLen);
    const byLen = Math.floor(data.length / entryLen);
    const count = hasCount ? Math.min(d.count, byLen) : byLen;
    const records = [];
    for (let i = 0; i < count; i++) {
      const off = i * entryLen;
      const bytes = data.slice(off, off + entryLen);
      records.push({
        index: i,
        offset: headerLen + off,
        bytes,
        hex: bytes.map((x) => x.toString(16).toUpperCase().padStart(2, '0')).join(' '),
      });
    }
    const protocol = protocolHint || (b[0] === 0x58 ? 'kwp' : b[0] === 0x59 ? 'uds' : 'descriptor');
    // The package contains only format 1 (entryLen=3) and format 2
    // (entryLen=4).  Their packings are 2-byte DTC + status and 3-byte DTC +
    // status respectively.  Other format branches remain boundary-only until
    // they receive independent vectors.
    const codeBytes = fmt === 1 && entryLen === 3 ? 2 : fmt === 2 && entryLen === 4 ? 3 : 0;
    const dtcs = codeBytes
      ? records.map((record) => {
        const identifierBytes = record.bytes.slice(0, codeBytes);
        const identifierHex = identifierBytes
          .map((x) => x.toString(16).toUpperCase().padStart(2, '0')).join('');
        return {
          code: dtcCodeFromWidth(identifierBytes),
          rawCodeHex: identifierHex,
          identifierBytes,
          failureType: codeBytes === 3 ? identifierBytes[2] : null,
          status: record.bytes[codeBytes],
          offset: record.offset,
          bytes: record.bytes,
        };
      })
      : [];
    const decoded = codeBytes > 0;
    return {
      protocol, dtcs, records, raw: b, descriptorUsed: true,
      decoded, format: fmt, declaredCount: hasCount ? d.count : null,
      truncated: hasCount && d.count > byLen,
      reason: decoded ? null : `format-${fmt}-record-boundaries-only`,
    };
  }

  return unknown(false, 'descriptor-missing');
}

function invalidDtcResponse(protocol, wire, reason, parsed = null) {
  return {
    ...(parsed || { protocol: protocol === 'uds' || protocol === 'kwp' ? protocol : 'unknown' }),
    protocol: protocol === 'uds' || protocol === 'kwp' ? protocol : 'unknown',
    dtcs: [], records: parsed?.records || [], raw: wire, wireBody: wire,
    decoded: false, responseValid: false, reason,
  };
}

/**
 * 校验完整的 DTC 正响应并解码。与 parseDtcPayload 只接收已归一化记录不同，
 * 这里必须确认 59/58 协议头和 KWP 声明数量，才能把零条记录认作“明确无故障码”。
 * NRC、空响应、错协议头、声明数量与长度不符都保持失败，不猜无故障。
 */
export function decodeDtcResponse(body, descriptor = null, protocolHint = null) {
  const wire = Array.from(body || []);
  const requested = String(protocolHint || '').toLowerCase();
  const protocol = requested === 'uds' || requested === 'kwp'
    ? requested : (wire[0] === 0x59 ? 'uds' : wire[0] === 0x58 ? 'kwp' : 'unknown');
  if (!wire.length) return invalidDtcResponse(protocol, wire, 'empty-response');
  if (wire[0] === 0x7f) return invalidDtcResponse(protocol, wire, 'negative-response');

  if (protocol === 'uds') {
    if (wire.length < 3 || wire[0] !== 0x59 || wire[1] !== 0x02) {
      return invalidDtcResponse(protocol, wire, 'uds-header-invalid');
    }
    const normalized = wire.slice(3);
    if (!normalized.length) {
      return {
        protocol: 'uds', dtcs: [], records: [], raw: [], wireBody: wire,
        descriptorUsed: descriptor != null,
        decoded: true, responseValid: true, declaredCount: null, truncated: false,
        reason: null,
      };
    }
    const parsed = parseDtcPayload(normalized, descriptor, 'uds');
    const result = { ...parsed, wireBody: wire, responseValid: parsed.decoded };
    return parsed.decoded ? result : invalidDtcResponse('uds', wire, parsed.reason || 'uds-body-invalid', parsed);
  }

  if (protocol === 'kwp') {
    if (wire.length < 2 || wire[0] !== 0x58) {
      return invalidDtcResponse(protocol, wire, 'kwp-header-invalid');
    }
    const declaredCount = wire[1];
    const normalized = wire.slice(2);
    if (declaredCount === 0) {
      if (normalized.length) return invalidDtcResponse('kwp', wire, 'kwp-zero-count-with-records');
      return {
        protocol: 'kwp', dtcs: [], records: [], raw: [], wireBody: wire,
        descriptorUsed: descriptor != null,
        decoded: true, responseValid: true, declaredCount: 0, truncated: false,
        reason: null,
      };
    }
    const parsed = parseDtcPayload(normalized, descriptor, 'kwp');
    if (!parsed.decoded) {
      return invalidDtcResponse('kwp', wire, parsed.reason || 'kwp-body-invalid', parsed);
    }
    const entryLen = Number(descriptor?.entryLen || 0);
    if (!Number.isInteger(entryLen) || normalized.length !== declaredCount * entryLen
        || parsed.records.length !== declaredCount) {
      return invalidDtcResponse('kwp', wire, 'kwp-count-length-mismatch', parsed);
    }
    return {
      ...parsed, wireBody: wire, responseValid: true,
      declaredCount, truncated: false,
    };
  }

  return invalidDtcResponse('unknown', wire, 'protocol-unproven');
}
