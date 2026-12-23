/**
 * Machine-readable inventory for behavior that has no reference-package byte
 * coordinate.  These entries are safety adaptations owned by this project.
 *
 * They may be useful, but they are excluded from reference-package alignment
 * counts.  Enabling an entry never changes its design label into an OEM fact.
 */

export const OWN_DESIGN_INVENTORY_KIND = 'own-design-behavior-inventory';
export const OWN_DESIGN_LABEL = 'OUR_DESIGN';
export const OWN_DESIGN_DISABLED = 'LIVE_MAP_OWN_DESIGN_DISABLED';

const entry = (value) => Object.freeze({
  design: OWN_DESIGN_LABEL,
  oemByteCoordinate: null,
  includedInAlignmentStats: false,
  defaultEnabled: false,
  ...value,
});

/**
 * The source coordinates below are OUR implementation locations.  The null
 * oemByteCoordinate is deliberate: none of these branches is counted as a
 * reference-package behavior.
 */
export const OWN_DESIGN_BEHAVIORS = Object.freeze([
  entry({
    id: 'adapter-request-key-roundtrip',
    title: 'ELM/串口请求键到实际回帧 ID 的只读 roundtrip 证明',
    implementation: Object.freeze([
      'src/live-map.js:confirmAdapterRequestKey',
      'src/app.js:probeAddressFor',
    ]),
    defaultEnabled: false,
    enabledBy: '适配器无 native 0x100359 接口，调用方显式传 ownDesignEnabled:true，且请求键行、ATSH/ATCRA、221409、实际 frameId==rx 证据完整',
    disabledBy: '不传或传 ownDesignEnabled:false；confirmAdapterRequestKey 返回 OWN_DESIGN_DISABLED',
    runtimeField: 'adapterRoundtripProof',
    exclusionReason: 'native 0x100359 无 ELM/串口等价接口；该证明是适配器自有证据，不是原厂回执',
  }),
  entry({
    id: 'pending-keepalive-78',
    title: '收到 7F xx 78 后按固定节拍补 3E00',
    implementation: Object.freeze(['src/coder.js:Coder.uds', 'src/comm-timeouts.js:OUR_DESIGN.KEEPALIVE_MS']),
    enabledBy: 'Coder 实例 engineeringKeepalive===true，且 uds() 以 pendingWait:true 收到 7F78',
    disabledBy: 'engineeringKeepalive=false（构造器默认值）；收到首次 78 即按结果不明上浮',
    runtimeField: 'engineeringKeepalive',
    exclusionReason: '参考包内没有周期性 TesterPresent 故障恢复路径',
  }),
  entry({
    id: 'pending-keepalive-deadline',
    title: '78 保活循环的 60 秒总等待上限',
    implementation: Object.freeze(['src/coder.js:Coder.uds', 'src/comm-timeouts.js:OUR_DESIGN.MAX_PENDING_MS']),
    enabledBy: '仅随 pending-keepalive-78 启用；maxPendingMs 从首次 78 起计时',
    disabledBy: 'engineeringKeepalive=false；该上限不参与默认路径',
    runtimeField: 'engineeringKeepalive',
    exclusionReason: '60 秒上限是自有工程参数，参考包没有对应常量',
  }),
  entry({
    id: 'write-safety-range',
    title: '写值额外 min/max 策略',
    implementation: Object.freeze(['src/schema.js:SAFETY.range', 'src/schema.js:canWrite']),
    enabledBy: '显式 setSafety({range:true})',
    disabledBy: 'setSafety({range:false})；默认 false',
    runtimeField: 'safety.range',
    exclusionReason: '整数、非负、位宽可表示性始终生效；额外 min/max 不是原厂写政策',
  }),
  entry({
    id: 'write-safety-level',
    title: '写值 level / WRITE_ENABLED 严格门禁',
    implementation: Object.freeze(['src/schema.js:SAFETY.level', 'src/schema.js:canWrite']),
    enabledBy: '显式 setSafety({level:true})',
    disabledBy: 'setSafety({level:false})；默认 false',
    runtimeField: 'safety.level',
    exclusionReason: '参考包写包装没有额外 level 放行策略',
  }),
  entry({
    id: 'write-safety-addr-state',
    title: '写入前地址态拒写闸',
    implementation: Object.freeze(['src/schema.js:SAFETY.addrState', 'src/app.js:addrSafeForAction']),
    enabledBy: '显式 setSafety({addrState:true})',
    disabledBy: 'setSafety({addrState:false})；默认 false',
    runtimeField: 'safety.addrState',
    exclusionReason: '参考包没有该地址态前置拒写策略；结果由回帧 ID 与回读兜底',
  }),
  entry({
    id: 'write-safety-auto-restore',
    title: '回读不一致时自动恢复备份',
    implementation: Object.freeze(['src/schema.js:SAFETY.autoRestore', 'src/coder.js:Coder._applyChangeInner']),
    enabledBy: '显式 setSafety({autoRestore:true}) 且写入后回读不一致',
    disabledBy: 'setSafety({autoRestore:false})；默认 false，只记录失败并上浮',
    runtimeField: 'safety.autoRestore',
    exclusionReason: '参考包在回读不一致时记录失败，不自动回滚',
  }),
  entry({
    id: 'write-safety-span',
    title: '写后变更字节越出字段占用范围即中止',
    implementation: Object.freeze(['src/schema.js:SAFETY.span', 'src/coder.js:Coder._applyChangeInner']),
    enabledBy: '显式 setSafety({span:true})',
    disabledBy: 'setSafety({span:false})；默认 false',
    runtimeField: 'safety.span',
    exclusionReason: '额外变更扩散检查是自有增强，参考包没有该写前判定',
  }),
]);

const byId = new Map(OWN_DESIGN_BEHAVIORS.map((row) => [row.id, row]));

/** Return one immutable inventory row by id, or null for an unknown id. */
export function ownDesignBehavior(id) {
  return byId.get(String(id)) || null;
}

/**
 * Evaluate whether a declared exit switch was explicitly opened for this call.
 * Unknown ids always return false (fail closed).
 */
export function ownDesignActivation(id, runtime = {}) {
  const row = ownDesignBehavior(id);
  if (!row) return false;
  if (id === 'adapter-request-key-roundtrip') return runtime.ownDesignEnabled === true;
  if (id === 'pending-keepalive-78' || id === 'pending-keepalive-deadline') {
    return runtime.engineeringKeepalive === true;
  }
  const safetyKey = String(row.runtimeField || '').replace(/^safety\./, '');
  return runtime.safety?.[safetyKey] === true;
}

/** Machine-readable snapshot used by audit and boundary gates. */
export function ownDesignInventoryView(runtime = {}) {
  return OWN_DESIGN_BEHAVIORS.map((row) => Object.freeze({
    ...row,
    enabled: ownDesignActivation(row.id, runtime),
  }));
}
