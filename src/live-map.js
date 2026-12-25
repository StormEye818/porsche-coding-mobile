/**
 * live-map.js — E0 证据包连接期 live map（E0 账本 E-01 / E-05 / E-07 / E-19 / E-20）。
 *
 * ★ 关键口径（禁止回归）：
 *   - 请求键来自包内 runtime bind-plan：完整键空间 `0x0030xxxx` / `0xFF60xxxx` /
 *     `0xFF00xxxx` / `0x0010xxxx`，以及显式声明的低 16 位补零行键；
 *     它们与 CAN 空间（11-bit 请求/应答 ID）是**两个键空间**，不可互取低 16 位。
 *   - 静态 CAN 表在 PORSCHE_SYS_DATA.BIN：cat=0x10 comm 表 <<5 编码（@0x5F49=0x7E0/0x7E8）
 *     + 全局路由表 u32 直存；请求键→CAN 的静态映射已证（旧「三次负扫描 0 命中」结论已撤销，
 *     当时候扫的是 DRIVELINKS.BIN 且按 raw CAN 搜，见深度取证总计划 §10）。
 *   - 绑定证明分两层：native `send(0x100359,A,2)` 的 `uxth==1` 回执，或
 *     OUR_DESIGN `adapter-request-key-roundtrip`（包内请求键行 + ATSH/ATCRA 成功
 *     + 实际 22 14 09 回帧 ID==rx）；两种来源不得互相冒充。
 *   - native 上报仍只登记原生观察结果；拿不到任何完整绑定证明 → fail-closed，
 *     不把未观察候选或静态 CAN 当已绑定。
 *   - 原厂 n==0 跳过探针循环后仍执行绑定；ELM/串口补做一次只读 roundtrip，
 *     并在结果里明确标 `adapter-request-key-roundtrip`。
 *
 * 本模块只描述「上报进来怎么存、查不到怎么失败」；候选行的静态选取在 sweep.js。
 */

/** 证据分级 / provable 标注（R 级：机制 S 可证，真值需车上应答）。 */
import { ownDesignActivation } from './own-design.js';

export const GRADE_R = 'R';
export const PROVABLE_RUNTIME = 'runtime';
export const LIVE_MAP_EVIDENCE_IDS = Object.freeze(['E-01', 'E-05', 'E-07', 'E-19', 'E-20']);

/** 参考诊断仪发现循环常量（E-01 / PE-01 / PE-02；不是 CAN 地址）。 */
export const PROBE_FRAME = '221409';
export const PROBE_REQUEST_ID = 0xff001409;
/** E0 原始绑定帧坐标：`movw #0x359` + `movt #0x10`（不是 0x100359）。 */
export const BIND_REQUEST_ID = 0x100359;
export const BIND_COMPLETE_FRAME = '221102';
export const BIND_UXTH_OK = 1;
export const BINDING_SOURCE_NATIVE = 'native-0x100359';
export const BINDING_SOURCE_ADAPTER = 'adapter-request-key-roundtrip';

/** 请求键空间标志（E-06）。 */
export const REQUEST_KEY_FLAG_PRIMARY = 0x00300000;
export const REQUEST_KEY_FLAG_ALT = 0xff600000;
/** 当前 runtime bind-plan 实际出现的完整请求键高位集合（按声明顺序归一）。 */
export const REQUEST_KEY_PACKAGE_FLAGS = Object.freeze([
  REQUEST_KEY_FLAG_PRIMARY,
  REQUEST_KEY_FLAG_ALT,
  0xff000000,
  0x00100000,
]);

/** fail-closed 文案锚点（T04 注入自检按这些名字 grep）。 */
export const FAIL_CLOSED_REASON = Object.freeze({
  NO_NATIVE_REPORT: 'LIVE_MAP_NO_NATIVE_REPORT',
  REQUEST_KEY_REQUIRED: 'LIVE_MAP_REQUEST_KEY_REQUIRED',
  PROBE_TRANSPORT_ERROR: 'LIVE_MAP_PROBE_TRANSPORT_ERROR',
  PROBE_UXTH_NOT_ONE: 'LIVE_MAP_PROBE_UXTH_NOT_ONE',
  BIND_CONFIRMATION_MISSING: 'LIVE_MAP_BIND_CONFIRMATION_MISSING',
  NATIVE_REPORT_MISSING: 'LIVE_MAP_NATIVE_REPORT_MISSING',
  NATIVE_REPORT_INVALID: 'LIVE_MAP_NATIVE_REPORT_INVALID',
  FRAME_ID_MISMATCH: 'LIVE_MAP_FRAME_ID_MISMATCH',
  ADAPTER_PROOF_INVALID: 'LIVE_MAP_ADAPTER_PROOF_INVALID',
  OWN_DESIGN_DISABLED: 'LIVE_MAP_OWN_DESIGN_DISABLED',
});
export const NEXT_CARRIER =
  '原生诊断上报接口未就绪（候选真应答选择：请求键→本次应答 CAN）；'
  + '静态 CAN 候选见 PORSCHE_SYS_DATA.BIN comm/routing 表；'
  + '请按 E-05 / E-19 / E-20 证据载体检查连接期上报';
export const SCAN_COMMAND =
  "grep -n 'E-05\\|E-19\\|E-20' docs/evidence/*linkmap*.md";

/** 模块级 live map：requestKey(canonical) → {tx, rx, frameId, ...}。 */
const bindings = new Map();

/**
 * 生成 fail-closed 结果。任何失败分支都必须经这里，绝不返回 ok:true。
 *
 * @param {string} code FAIL_CLOSED_REASON 中的具名原因
 * @param {object} [extra] 追加的机器可读字段（不改变 state/provable）
 * @returns {{ok:false, state:'fail-closed', provable:'runtime', grade:'R',
 *            reason:string, code:string, nextCarrier:string, scanCommand:string,
 *            evidenceIds:readonly string[]}}
 */
export function failClosed(code, extra = {}) {
  const reasonCode = FAIL_CLOSED_REASON[code] || String(code || 'LIVE_MAP_UNSPECIFIED');
  return {
    ok: false,
    state: 'fail-closed',
    provable: PROVABLE_RUNTIME,
    grade: GRADE_R,
    code: reasonCode,
    reason: `${reasonCode}：本模块无原生观察上报，请求键→已应答 CAN 的运行时绑定不成立`
      + '（静态 CAN 候选见 PORSCHE_SYS_DATA.BIN）；不臆造候选、不标 A、不执行全段枚举。',
    nextCarrier: NEXT_CARRIER,
    scanCommand: SCAN_COMMAND,
    evidenceIds: LIVE_MAP_EVIDENCE_IDS,
    ...extra,
  };
}

/**
 * 请求键归一：只认请求键空间或未省略标志的低 16 位请求键。
 *
 * 低 16 位形态必须显式声明 `kind:'request-key'`（或 `rk:` 前缀），
 * 这样「把 CAN 低 16 位当请求键」在入口即被拒绝——CAN 11-bit 最大 0x7FF，
 * 请求键低 16 位必须补足 4 位十六进制（如 0x06CC）。
 *
 * @param {number|string|{kind:string,value:number|string}} raw
 * @returns {string|null} canonical `0x0030xxxx` / `0xFF60xxxx`，非法返回 null
 */
export function canonicalRequestKey(raw) {
  let value = raw;
  let declared = false;
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    declared = String(raw.kind || '') === 'request-key';
    value = raw.value;
  }
  let text = typeof value === 'number' ? value : String(value ?? '').trim();
  if (typeof text === 'string' && text.toLowerCase().startsWith('rk:')) {
    declared = true;
    text = text.slice(3);
  }
  let n = NaN;
  if (typeof text === 'number') n = text;
  else if (/^0x[0-9a-fA-F]+$/.test(text)) n = Number.parseInt(text, 16);
  else if (/^[0-9a-fA-F]{4,8}$/.test(text)) n = Number.parseInt(text, 16);
  if (!Number.isFinite(n) || n < 0 || n > 0xffffffff) return null;

  const high = (n >>> 16) & 0xffff;
  // 包内已出现的完整请求键空间可直接识别（数值或字符串均可）。
  for (const flag of REQUEST_KEY_PACKAGE_FLAGS) {
    const flagEnd = (flag | 0xffff) >>> 0;
    if (n >= flag && n <= flagEnd) {
      return `0x${n.toString(16).toUpperCase().padStart(8, '0')}`;
    }
  }
  // 低 16 位请求键：必须显式声明 kind，且必须是 4–8 位十六进制字符串。
  // 包内 bind-plan 会保存为 `0x0000054A` 这种低 16 位补零形式；显式 kind 下
  // 只要高 16 位仍为 0，就归一为 `0x0030xxxx`。11-bit CAN（如 0x7E0）通常只有
  // 3 位，数值形态不可判；未显式声明的裸输入仍拒绝，使「CAN 当请求键」翻红。
  if (high !== 0 || !declared || typeof text !== 'string'
      || !(/^0x[0-9a-fA-F]{4,8}$/.test(text) || /^[0-9a-fA-F]{4,8}$/.test(text))) return null;
  return `0x${(REQUEST_KEY_FLAG_PRIMARY | n).toString(16).toUpperCase().padStart(8, '0')}`;
}

/** 只暴露只读快照，调用方不能绕过 reportNative 写表。 */
export function snapshot() {
  const out = new Map();
  for (const [key, rec] of bindings) out.set(key, Object.freeze({ ...rec }));
  return out;
}

/** 清空 live map（仅用于车型切换 / 自检重置）。 */
export function clear() {
  bindings.clear();
  return { ok: true, state: 'unavailable', provable: PROVABLE_RUNTIME, grade: GRADE_R, size: 0 };
}

/**
 * 原生发现上报入口。只有收到这条上报，请求键→CAN 的绑定才成立。
 *
 * @param {{requestKey:number|string|object, can:{tx:number,rx:number},
 *          frameId:number, source?:string}} report
 * @returns {object} LiveMapResult
 */
export function reportNative(report) {
  if (!report || typeof report !== 'object') return failClosed(FAIL_CLOSED_REASON.NATIVE_REPORT_MISSING);
  if (report.source != null && String(report.source) !== 'native') {
    return failClosed(FAIL_CLOSED_REASON.NATIVE_REPORT_INVALID, { source: String(report.source) });
  }
  const key = canonicalRequestKey(report.requestKey);
  if (!key) return failClosed(FAIL_CLOSED_REASON.REQUEST_KEY_REQUIRED,
    { requestKey: String(report.requestKey ?? '') });
  const can = report.can;
  const tx = Number(can?.tx);
  const rx = Number(can?.rx);
  const frameId = Number(report.frameId);
  // 11-bit 合法性检查只做结构校验，不生成任何地址；CAN 真值必须来自上报实参。
  if (!Number.isInteger(tx) || tx <= 0 || tx > 0x7ff
      || !Number.isInteger(rx) || rx <= 0 || rx > 0x7ff
      || !Number.isInteger(frameId) || frameId <= 0 || frameId > 0x7ff
      || frameId !== rx) {
    return failClosed(FAIL_CLOSED_REASON.NATIVE_REPORT_INVALID,
      { requestKey: key, tx, rx, frameId });
  }
  const rec = Object.freeze({
    tx,
    rx,
    frameId,
    requestKey: key,
    source: BINDING_SOURCE_NATIVE,
    bindingConfirmed: true,
    can: Object.freeze({ tx, rx, provable: PROVABLE_RUNTIME }),
  });
  bindings.set(key, rec);
  return {
    ok: true,
    state: 'bound',
    provable: PROVABLE_RUNTIME,
    grade: GRADE_R,
    map: snapshot(),
    binding: rec,
    evidenceIds: LIVE_MAP_EVIDENCE_IDS,
  };
}

/**
 * 按请求键查 live map。查不到（含上报缺失）一律 fail-closed。
 *
 * @param {number|string|object} requestKey 请求键（不是 CAN）
 * @returns {object} LiveMapResult
 */
export function lookup(requestKey) {
  const key = canonicalRequestKey(requestKey);
  if (!key) return failClosed(FAIL_CLOSED_REASON.REQUEST_KEY_REQUIRED,
    { requestKey: String(requestKey ?? '') });
  const binding = bindings.get(key);
  if (!binding) return failClosed(FAIL_CLOSED_REASON.NO_NATIVE_REPORT, { requestKey: key });
  return {
    ok: true,
    state: 'bound',
    provable: PROVABLE_RUNTIME,
    grade: GRADE_R,
    map: snapshot(),
    binding,
    evidenceIds: LIVE_MAP_EVIDENCE_IDS,
  };
}

/**
 * 每候选 1 帧探针 + 请求键绑定（E-01：send(0x100359, A, 2)，uxth==1 才绑）。
 *
 * `sendFn` 是原生链路边界：入参只有请求键与探针帧，返回值必须带
 * `uxth`（回执码）以及原生观察到的 `{can:{tx,rx}, frameId}`；
 * 缺任一项都不能绑（JS 不生成 CAN）。
 *
 * 成功路径内部调用 reportNative()，因此绑定记录与直接上报共用同一张表。
 *
 * @param {number|string|object} requestKey 请求键（低 16 位须显式声明）
 * @param {(ctx:object)=>Promise<object>|object} sendFn 原生发送函数
 * @returns {Promise<object>} LiveMapResult
 */
export async function bindByRequestKey(requestKey, sendFn) {
  const key = canonicalRequestKey(requestKey);
  if (!key) return failClosed(FAIL_CLOSED_REASON.REQUEST_KEY_REQUIRED,
    { requestKey: String(requestKey ?? '') });
  if (typeof sendFn !== 'function') return failClosed(FAIL_CLOSED_REASON.PROBE_TRANSPORT_ERROR,
    { requestKey: key });

  let res = null;
  try {
    // ★ 每候选恰好 1 帧；不重试、不补帧枚举、不发身份帧。
    res = await sendFn({
      requestKey: key,
      probeFrame: PROBE_FRAME,
      probeRequestId: PROBE_REQUEST_ID,
      bindRequestId: BIND_REQUEST_ID,
    });
  } catch (e) {
    return failClosed(FAIL_CLOSED_REASON.PROBE_TRANSPORT_ERROR,
      { requestKey: key, error: String(e?.message || e) });
  }
  if (!res || res.bindingUxth !== BIND_UXTH_OK
      || Number(res.bindRequestId) !== BIND_REQUEST_ID) {
    return failClosed(FAIL_CLOSED_REASON.PROBE_UXTH_NOT_ONE,
      { requestKey: key, uxth: res?.bindingUxth ?? null, bindRequestId: res?.bindRequestId ?? null });
  }
  const probe = res.probe;
  if (!probe || probe.observed !== true || probe.frame !== PROBE_FRAME) {
    return failClosed(FAIL_CLOSED_REASON.BIND_CONFIRMATION_MISSING,
      { requestKey: key });
  }
  const report = res.report || probe.report;
  if (!report || !report.can || report.frameId == null
      || (report.source != null && report.source !== 'native')) {
    return failClosed(FAIL_CLOSED_REASON.NATIVE_REPORT_MISSING, { requestKey: key });
  }
  const bound = reportNative({ ...report, requestKey: key, source: 'native' });
  if (!bound.ok) return bound;
  return {
    ...bound,
    bindingConfirmed: true,
    probe: Object.freeze({
      frame: PROBE_FRAME,
      bindRequestId: BIND_REQUEST_ID,
      bindingUxth: BIND_UXTH_OK,
    }),
  };
}

/**
 * ELM/serial adaptation: record that a candidate answered the probe without
 * claiming the native analyzer `send(0x100359,A,2)` acknowledgement. It never
 * writes the native live-map table.
 */
export async function observeProbeCandidate(requestKey, sendFn) {
  const key = canonicalRequestKey(requestKey);
  if (!key) return failClosed(FAIL_CLOSED_REASON.REQUEST_KEY_REQUIRED,
    { requestKey: String(requestKey ?? '') });
  if (typeof sendFn !== 'function') return failClosed(FAIL_CLOSED_REASON.PROBE_TRANSPORT_ERROR,
    { requestKey: key });
  let res = null;
  try {
    res = await sendFn({ requestKey: key, probeFrame: PROBE_FRAME, observeOnly: true });
  } catch (e) {
    return failClosed(FAIL_CLOSED_REASON.PROBE_TRANSPORT_ERROR,
      { requestKey: key, error: String(e?.message || e) });
  }
  const report = res?.report;
  if (!res || res.observed !== true || !report || report.frameId == null) {
    return failClosed(FAIL_CLOSED_REASON.NATIVE_REPORT_MISSING, { requestKey: key });
  }
  const tx = Number(report.can?.tx);
  const rx = Number(report.can?.rx);
  const frameId = Number(report.frameId);
  if (!Number.isInteger(tx) || tx <= 0 || tx > 0x7ff
      || !Number.isInteger(rx) || rx <= 0 || rx > 0x7ff
      || !Number.isInteger(frameId) || frameId !== rx) {
    return failClosed(FAIL_CLOSED_REASON.NATIVE_REPORT_INVALID,
      { requestKey: key, tx, rx, frameId });
  }
  return {
    ok: true,
    state: 'observed',
    provable: PROVABLE_RUNTIME,
    grade: GRADE_R,
    addressingOk: res.addressingOk === true,
    bindingConfirmed: false,
    requestKey: key,
    binding: Object.freeze({ tx, rx, frameId, requestKey: key, provable: PROVABLE_RUNTIME, bindingConfirmed: false }),
    probe: Object.freeze({ frame: PROBE_FRAME, observed: true }),
  };
}

/**
 * OUR_DESIGN adapter binding proof.
 *
 * ELM/serial cannot call the native analyzer's `send(0x100359,A,2)`. This
 * proof is accepted only as a separately named adapter roundtrip: the
 * request-key row must come from runtime bind-plan truth/commCat10 or the
 * cat=0x30 session-subrecord probe source, ATSH and
 * ATCRA must both acknowledge, the single 22 14 09 probe must be observed, and
 * its real frame ID must equal the row's rx. It never writes the native table.
 */
export function confirmAdapterRequestKey(rawRequestKey, evidence = {}) {
  const key = canonicalRequestKey(rawRequestKey);
  if (!key) return failClosed(FAIL_CLOSED_REASON.REQUEST_KEY_REQUIRED,
    { requestKey: String(rawRequestKey ?? '') });

  // This proof has no reference-package equivalent.  It is an explicit opt-in
  // from the adapter path; omitting the switch fails closed.
  if (!ownDesignActivation('adapter-request-key-roundtrip', evidence)) {
    return failClosed(FAIL_CLOSED_REASON.OWN_DESIGN_DISABLED, {
      requestKey: key,
      design: 'OUR_DESIGN',
      behaviorId: 'adapter-request-key-roundtrip',
      ownDesignEnabled: false,
    });
  }

  // 证据行本身来自包内 runtime bind-plan；低 16 位补零形式在这里显式声明为请求键。
  const rowKey = canonicalRequestKey({ kind: 'request-key', value: evidence.rowRequestKey });
  const planSource = String(evidence.planSource || '');
  const allowedPlanSources = ['truth', 'commCat10', 'commCat30-enterPair'];
  if (!rowKey || rowKey !== key || !allowedPlanSources.includes(planSource)
      || !String(evidence.e0Coord || '').trim()) {
    return failClosed(FAIL_CLOSED_REASON.REQUEST_KEY_REQUIRED,
      { requestKey: key, rowRequestKey: rowKey, planSource });
  }

  const plannedTx = Number(evidence.planned?.tx);
  const plannedRx = Number(evidence.planned?.rx);
  const observedTx = Number(evidence.observed?.tx);
  const observedRx = Number(evidence.observed?.rx);
  const frameId = Number(evidence.observed?.frameId);
  const idsOk = (n) => Number.isInteger(n) && n > 0 && n <= 0x7ff;
  const frameOk = idsOk(plannedTx) && idsOk(plannedRx)
    && plannedTx === observedTx && plannedRx === observedRx
    && idsOk(frameId) && frameId === observedRx;
  const probeOk = evidence.probeObserved === true
    && String(evidence.probeFrame || '').toUpperCase() === PROBE_FRAME;
  if (evidence.addressingOk !== true || !probeOk) {
    return failClosed(FAIL_CLOSED_REASON.BIND_CONFIRMATION_MISSING,
      { requestKey: key, addressingOk: evidence.addressingOk === true, probeOk });
  }
  if (!frameOk) {
    return failClosed(FAIL_CLOSED_REASON.ADAPTER_PROOF_INVALID,
      { requestKey: key, plannedTx, plannedRx, observedTx, observedRx, frameId });
  }

  const proof = Object.freeze({
    design: 'OUR_DESIGN',
    behaviorId: 'adapter-request-key-roundtrip',
    requestKey: key,
    rowRequestKey: rowKey,
    planSource,
    e0Coord: String(evidence.e0Coord),
    plannedCan: Object.freeze({ tx: plannedTx, rx: plannedRx }),
    observedCan: Object.freeze({ tx: observedTx, rx: observedRx }),
    frameId,
    addressingOk: true,
    probeFrame: PROBE_FRAME,
    probeObserved: true,
    ownDesignEnabled: true,
  });
  const binding = Object.freeze({
    tx: observedTx,
    rx: observedRx,
    frameId,
    requestKey: key,
    source: BINDING_SOURCE_ADAPTER,
    bindingConfirmed: true,
    provable: PROVABLE_RUNTIME,
    can: Object.freeze({ tx: observedTx, rx: observedRx, provable: PROVABLE_RUNTIME }),
    proof,
  });
  return {
    ok: true,
    state: 'bound',
    provable: PROVABLE_RUNTIME,
    grade: GRADE_R,
    bindingConfirmed: true,
    requestKey: key,
    binding,
    evidenceIds: LIVE_MAP_EVIDENCE_IDS,
  };
}

/** 供原生层安装的回调桥（只转发，不生成地址）。 */
export function nativeReporter() {
  return (report) => reportNative(report && typeof report === 'object'
    ? { ...report, source: 'native' } : report);
}
