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
  Object.freeze({ bit: 0, mask: 0x01, key: 'testFailed', label: '测试失败' }),
  Object.freeze({ bit: 1, mask: 0x02, key: 'testFailedThisOperationCycle', label: '当前操作循环测试失败' }),
  Object.freeze({ bit: 2, mask: 0x04, key: 'pendingDTC', label: '待定 DTC' }),
  Object.freeze({ bit: 3, mask: 0x08, key: 'confirmedDTC', label: '已确认的 DTC' }),
  Object.freeze({ bit: 4, mask: 0x10, key: 'testNotCompletedSinceLastClear', label: '自最后一次清除后测试未完成' }),
  Object.freeze({ bit: 5, mask: 0x20, key: 'testFailedSinceLastClear', label: '最后一次清除后测试失败' }),
  Object.freeze({ bit: 6, mask: 0x40, key: 'testNotCompletedThisOperationCycle', label: '当前操作循环测试未完成' }),
  Object.freeze({ bit: 7, mask: 0x80, key: 'warningIndicatorRequested', label: '请求点亮警告指示灯' }),
]);

export function decodeUdsDtcStatus(value) {
  const raw = Number(value);
  if (!Number.isInteger(raw) || raw < 0 || raw > 0xff) {
    return { raw: value, valid: false, bits: [], unknownBitsMask: 0 };
  }
  const bits = UDS_DTC_STATUS_BITS.filter((x) => (raw & x.mask) !== 0);
  const knownMask = UDS_DTC_STATUS_BITS.reduce((n, x) => n | x.mask, 0);
  return { raw, valid: true, bits, unknownBitsMask: raw & (~knownMask & 0xff) };
}

/**
 * 把 data/dtc.json 的完整原文表和包内精确映射整理成运行时只读索引。
 * preferredRaw 用于解决同一原始码在 TCODE_CN 有多条文本的问题；没有精确
 * 映射时只接受全表唯一同名条目，重复条目保持 ambiguous，任取首条。
 */
export function buildDtcSemanticIndex(doc = null) {
  const exact = new Map();
  for (const it of doc?.codes || []) {
    const code = String(it?.code || '').trim().toUpperCase();
    if (!code) continue;
    const list = exact.get(code) || [];
    list.push(Object.freeze({
      id: String(it.id || ''), desc: String(it.desc || ''),
    }));
    exact.set(code, list);
  }
  for (const list of exact.values()) Object.freeze(list);
  const preferredRaw = {};
  for (const [code, row] of Object.entries(doc?.semantics?.preferredRaw || {})) {
    preferredRaw[String(code).toUpperCase()] = Object.freeze({ ...row });
  }
  const failureTypes = {};
  for (const [code, row] of Object.entries(doc?.semantics?.failureTypes || {})) {
    failureTypes[String(code).toUpperCase()] = Object.freeze({ ...row });
  }
  return Object.freeze({
    exact, preferredRaw: Object.freeze(preferredRaw),
    failureTypes: Object.freeze(failureTypes),
  });
}

/**
 * 解析单条 DTC 的展示语义，保留原始码、故障类型和状态字节。
 * 描述失败原因分开返回，调用方不得把 ambiguous/missing 合成“无描述”。
 */
export function resolveDtcSemantics(dtc, index, protocol = 'uds') {
  const rawCode = String(dtc?.rawCodeHex || '').toUpperCase();
  const preferred = rawCode ? index?.preferredRaw?.[rawCode] : null;
  let description = '';
  let descriptionStatus = 'no-catalogue-entry';
  let textId = null;
  let descriptionSource = null;
  let candidates = 0;
  if (preferred) {
    candidates = 1;
    textId = preferred.textId || null;
    descriptionSource = 'package-raw-code-map';
    description = String(preferred.desc || '');
    descriptionStatus = description.trim() ? 'resolved' : 'empty-description';
  } else if (rawCode) {
    const rows = index?.exact?.get?.(rawCode) || [];
    candidates = rows.length;
    if (rows.length === 1) {
      textId = rows[0].id;
      descriptionSource = 'catalogue-exact-unique';
      description = rows[0].desc;
      descriptionStatus = description.trim() ? 'resolved' : 'empty-description';
    } else if (rows.length > 1) {
      descriptionStatus = 'ambiguous-catalogue-entry';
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

  const status = protocol === 'uds' ? decodeUdsDtcStatus(dtc?.status) : null;
  return {
    rawCodeHex: rawCode || null,
    displayCode: String(dtc?.code || ''),
    description,
    descriptionStatus,
    descriptionSource,
    textId,
    descriptionCandidates: candidates,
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
