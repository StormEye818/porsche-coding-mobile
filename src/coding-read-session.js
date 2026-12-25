import { okReadOutcome, readFailureOutcome } from './read-diagnostics.js';

/**
 * 执行一份编码读块计划。成功块与失败结果由调用方保存在当前模块会话内；
 * 默认复用失败缓存，只有显式重试才再次调用 readBlock。
 */
export async function readCodingBlocks({
  targets = [],
  readBlock,
  getBlock,
  setBlock,
  getFailure,
  setFailure,
  clearFailure,
  retryMissing = false,
  onAttempt,
} = {}) {
  if (typeof readBlock !== 'function') throw new TypeError('readBlock 必须是函数');
  if (typeof getBlock !== 'function' || typeof setBlock !== 'function') {
    throw new TypeError('编码读块缓存缺少读取或写入函数');
  }
  if (retryMissing && (typeof setFailure !== 'function' || typeof clearFailure !== 'function')) {
    throw new TypeError('编码读块重试缺少失败缓存函数');
  }
  const results = new Array(targets.length);
  const pending = [];
  targets.forEach((target, index) => {
    if (getBlock(target) != null) {
      results[index] = okReadOutcome();
      return;
    }
    const cachedFailure = typeof getFailure === 'function' ? getFailure(target) : undefined;
    if (!retryMissing && cachedFailure) {
      results[index] = cachedFailure;
      return;
    }
    pending.push({ target, index });
  });

  let attemptNumber = 0;
  for (const { target, index } of pending) {
    attemptNumber += 1;
    if (typeof onAttempt === 'function') {
      onAttempt({ target, index, attempt: attemptNumber, total: pending.length });
    }
    try {
      const block = await readBlock(target.did, target.sid);
      setBlock(target, block);
      if (typeof clearFailure === 'function') clearFailure(target);
      results[index] = okReadOutcome();
    } catch (error) {
      const outcome = readFailureOutcome(error);
      if (typeof setFailure === 'function') setFailure(target, outcome);
      results[index] = outcome;
    }
  }
  return {
    results,
    attemptedTargets: pending.map(({ target, index }) => ({ target, index })),
    pendingCount: pending.length,
    attemptedCount: pending.length,
    reusedFailureCount: results.filter((outcome) => outcome.outcome !== 'ok').length
      - pending.filter(({ index }) => results[index].outcome !== 'ok').length,
  };
}

/** 用当前成功块重建字段值；没有成功块时先清空旧值，避免沿用上次结果。 */
export function applyCodingFieldValues(items = [], { blockFor, extract } = {}) {
  if (typeof blockFor !== 'function' || typeof extract !== 'function') {
    throw new TypeError('字段投影缺少读块或解码函数');
  }
  for (const p of items || []) {
    p.currentValue = undefined;
    const block = blockFor(p);
    if (!block) continue;
    try {
      const value = extract(block, p);
      if (value !== undefined && value !== null) p.currentValue = value;
    } catch {
      p.currentValue = undefined;
    }
  }
}
