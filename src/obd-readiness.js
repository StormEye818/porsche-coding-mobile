/**
 * OBD 初始化就绪状态（Issue #28）。
 *
 * 真车只有连接自检的必需层 L1-L4 全部通过后才允许自动搜索和手动选择车型。
 * `coder != null` 只表示对象已创建，可能是部分初始化失败后的残留，不能作为就绪证据。
 * 模拟模式在 MockAdapter 建立完成后直接允许离线选择。
 */

export const REQUIRED_OBD_LAYERS = Object.freeze(['L1', 'L2', 'L3', 'L4']);

export const OBD_READINESS = Object.freeze({
  IDLE: 'idle',
  INITIALIZING: 'initializing',
  READY: 'ready',
  FAILED: 'failed',
  SIMULATION: 'simulation',
});

/** 所有必需初始化层均有 ok 记录且整体无失败，才证明真车 OBD 初始化完成。 */
export function requiredObdInitializationPassed(result) {
  if (!result || result.fail !== 0 || !Array.isArray(result.steps)) return false;
  return REQUIRED_OBD_LAYERS.every((id) =>
    result.steps.some((step) => step && step.id === id && step.ok === true));
}

export function createObdReadiness() {
  let phase = OBD_READINESS.IDLE;

  const snapshot = () => Object.freeze({
    phase,
    trueCarReady: phase === OBD_READINESS.READY,
    simulationReady: phase === OBD_READINESS.SIMULATION,
    canSelectModel: phase === OBD_READINESS.READY || phase === OBD_READINESS.SIMULATION,
  });

  return {
    snapshot,
    /** 连接自检一开始立即失效旧就绪状态。 */
    beginSelfTest() {
      phase = OBD_READINESS.INITIALIZING;
      return snapshot();
    },
    /** 只有 L1-L4 全部成功才进入 READY；其他结果一律记 FAILED。 */
    completeSelfTest(result) {
      phase = requiredObdInitializationPassed(result)
        ? OBD_READINESS.READY : OBD_READINESS.FAILED;
      return snapshot();
    },
    /** MockAdapter + Coder 建立后，模拟模式立即允许选择车型。 */
    enterSimulation() {
      phase = OBD_READINESS.SIMULATION;
      return snapshot();
    },
    /** 断开、退出模拟、失败清理或切换真车时清除旧状态。 */
    invalidate() {
      phase = OBD_READINESS.IDLE;
      return snapshot();
    },
    /** 业务入口使用的统一拒绝理由；null 表示允许。 */
    modelSelectionBlockReason() {
      if (phase === OBD_READINESS.READY || phase === OBD_READINESS.SIMULATION) return null;
      if (phase === OBD_READINESS.INITIALIZING) {
        return 'OBD 正在初始化，请等待「连接自检」完成';
      }
      if (phase === OBD_READINESS.FAILED) {
        return '最近一次「连接自检」未完成必需层，请重新完成「连接自检」，或选择「模拟模式」';
      }
      return '请先完成「连接自检」，或选择「模拟模式」';
    },
  };
}
