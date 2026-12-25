/**
 * 读块诊断模型：把一次模块读取整理成唯一读块、来源归属、结果分类和汇总事件。
 * 本模块不发送请求，也不决定地址、写入资格或协议重试。
 */

export const READ_SOURCE_CODING = 'codingItem';
export const READ_SOURCE_IDENTITY = 'identityRecord';
export const READ_SOURCE_UNKNOWN = 'unknown';

export const READ_SOURCE_LABELS = Object.freeze({
  [READ_SOURCE_CODING]: '编码块',
  [READ_SOURCE_IDENTITY]: '身份记录',
  [READ_SOURCE_UNKNOWN]: '来源未知读块',
});

/**
 * 读取失败的展示边界。这里只解释 NRC 能证明的事实，不推断装备或车辆配置。
 * NRC 数值本身继续由原始回包保留。
 */
export const READ_FAILURE_GUIDANCE = Object.freeze({
  0x22: Object.freeze({
    label: 'ECU 条件不满足，未读取',
    detail: '装备未装/条件限制无法仅凭 NRC 区分',
  }),
  0x33: Object.freeze({
    label: '受安全访问保护或条件拒绝',
    detail: '只读路径不自动解锁',
  }),
  0x72: Object.freeze({
    label: '通用编程失败/未读取',
    detail: '不能据此判定装备未装',
  }),
});

export function readFailureGuidance(nrc) {
  const code = integer(nrc);
  return code != null && READ_FAILURE_GUIDANCE[code] ? READ_FAILURE_GUIDANCE[code] : null;
}

/** 为读取摘要或日志生成稳定的 NRC 解释行。 */
export function formatNrcGuidanceLines(nrcCounts = {}) {
  return Object.entries(nrcCounts || []).flatMap(([code, count]) => {
    const parsed = Number.parseInt(String(code), 16);
    const guidance = readFailureGuidance(parsed);
    if (!guidance) return [];
    return [`NRC ${code} × ${count}：${guidance.label}；${guidance.detail}`];
  });
}

export const READ_OUTCOMES = Object.freeze([
  'ok',
  'rejected',
  'no_response',
  'timeout',
  'protocol_error',
  'local_validation',
  'unknown_error',
  'cancelled',
  'not_run',
]);

const FAILED_OUTCOMES = new Set([
  'rejected',
  'no_response',
  'timeout',
  'protocol_error',
  'local_validation',
  'unknown_error',
]);

const TRANSPORT_OUTCOMES = new Set(['no_response', 'timeout', 'protocol_error']);
const KNOWN_SOURCES = new Set([READ_SOURCE_CODING, READ_SOURCE_IDENTITY]);

function integer(value) {
  const n = Number(value);
  return Number.isInteger(n) && n >= 0 ? n : null;
}

function blockKey(sid, did) {
  return `${sid}:${did}`;
}

function result(outcome, details = {}) {
  return {
    outcome,
    nrc: null,
    reason: outcome,
    message: outcome,
    ...details,
  };
}

export function okReadOutcome() {
  return result('ok', { message: '读取成功' });
}

export function cancelledReadOutcome() {
  return result('cancelled', { message: '用户已取消，未执行' });
}

export function notRunReadOutcome() {
  return result('not_run', { message: '未执行' });
}

function serializedError(error) {
  if (!error || typeof error !== 'object') {
    return { name: 'Error', code: null, message: String(error ?? '') };
  }
  return {
    name: String(error.name || 'Error'),
    code: error.code ?? null,
    message: String(error.message || error),
  };
}

export function readFailureOutcome(error) {
  const failureKind = String(error?.failureKind || '');
  const nrc = integer(error?.nrc);
  const message = String(error?.message || error || '未知错误');
  const common = { message, error: serializedError(error) };

  if (failureKind === 'ecu_nrc' || (nrc != null && failureKind === '')) {
    return result('rejected', {
      ...common,
      nrc,
      reason: String(error?.reason || 'unknown_nrc'),
    });
  }
  if (failureKind === 'no_response') {
    return result('no_response', common);
  }
  if (failureKind === 'timeout' || failureKind === 'pending_timeout') {
    return result('timeout', common);
  }
  if (failureKind === 'protocol_error' || failureKind === 'truncated') {
    return result('protocol_error', common);
  }
  if (failureKind === 'local_validation') {
    return result('local_validation', common);
  }
  return result('unknown_error', common);
}

/** 从身份/版本记录提取通用子部件名；不按模块或 DID 写死。 */
export function identityComponentLabel(record) {
  const path = Array.isArray(record?.path)
    ? record.path.map((x) => String(x ?? '').trim()).filter(Boolean) : [];
  let label = '';
  if (path.length >= 2) {
    label = path[0] === '标识的 LIN 部件' ? path[1] : path[0];
  } else {
    label = String(record?.name || path[0] || '').trim();
  }
  const colon = label.search(/[：:]/);
  if (colon > 0) label = label.slice(0, colon).trim();
  const suffixes = [
    'Porsche 零件号', 'Porsche零件号', '保时捷零件号',
    '硬件版本', '软件版本', '序列号', '零件号', '版本',
  ];
  for (const suffix of suffixes) {
    if (label.endsWith(suffix)) {
      label = label.slice(0, -suffix.length).replace(/[，,、\s]+$/g, '').trim();
      break;
    }
  }
  return label || String(record?.name || '未分类').trim() || '未分类';
}

/** 编码项按顶层编码分组归类；不改写原分组名。 */
export function codingComponentLabel(record) {
  const path = Array.isArray(record?.path)
    ? record.path.map((x) => String(x ?? '').trim()).filter(Boolean) : [];
  return path[0] || String(record?.name || '未分类').trim() || '未分类';
}

function groupReferences(records, source) {
  const grouped = new Map();
  for (const record of records || []) {
    const sid = integer(record?.sid);
    const did = integer(record?.did);
    if (sid == null || did == null) continue;
    const key = blockKey(sid, did);
    if (!grouped.has(key)) {
      grouped.set(key, { sid, did, count: 0, names: new Set(), components: new Set() });
    }
    const row = grouped.get(key);
    row.count += 1;
    const name = String(record?.name || '').trim();
    if (name) row.names.add(name);
    const component = String(record?.component || '').trim();
    if (component) row.components.add(component);
    void source;
  }
  return grouped;
}

function declaredSources(rawSources, issues, key) {
  if (!Array.isArray(rawSources)) return [];
  const out = [];
  for (const value of rawSources) {
    if (!KNOWN_SOURCES.has(value)) {
      issues.push({ code: 'unknown_source_value', key, value: String(value) });
      continue;
    }
    if (!out.includes(value)) out.push(value);
  }
  return out;
}

function addUnique(list, value) {
  if (!list.includes(value)) list.push(value);
}

function sourcesOfBlock(raw, codingByKey, identityByKey) {
  const declared = Array.isArray(raw?.sources)
    ? raw.sources.filter((source) => KNOWN_SOURCES.has(source))
    : [];
  if (declared.length) return declared;
  const sid = integer(raw?.readSid ?? raw?.sid);
  const did = integer(raw?.did ?? raw?.lid);
  if (sid == null || did == null) return [];
  const key = blockKey(sid, did);
  const inferred = [];
  if (codingByKey.has(key)) inferred.push(READ_SOURCE_CODING);
  if (identityByKey.has(key)) inferred.push(READ_SOURCE_IDENTITY);
  return inferred;
}

/** 按记录来源拆分读块清单。共享块会同时出现在两个清单中，由同一缓存复用。 */
export function splitReadBlocksBySource({ blocks = [], codingRecords = [], identityRecords = [] } = {}) {
  const codingByKey = groupReferences(codingRecords, READ_SOURCE_CODING);
  const identityByKey = groupReferences(identityRecords, READ_SOURCE_IDENTITY);
  const manifest = Array.isArray(blocks) ? blocks : [];
  const codingReadBlocks = [];
  const identityReadBlocks = [];
  if (manifest.length) {
    for (const raw of manifest) {
      const sources = sourcesOfBlock(raw, codingByKey, identityByKey);
      if (sources.includes(READ_SOURCE_CODING)) codingReadBlocks.push({ ...raw });
      if (sources.includes(READ_SOURCE_IDENTITY)) identityReadBlocks.push({ ...raw });
    }
    return { codingReadBlocks, identityReadBlocks };
  }
  // 旧数据没有 readBlocks 清单：编码侧继续由 buildReadPlan 的 legacy 逻辑推导；
  // 身份侧由 identityRecords 显式派生，供版本信息页按需读取。
  for (const [key, row] of identityByKey) {
    void key;
    identityReadBlocks.push({
      readSid: row.sid,
      did: row.did,
      sources: [READ_SOURCE_IDENTITY],
      recordCount: row.count,
    });
  }
  return { codingReadBlocks, identityReadBlocks };
}

/** 返回当前计划中尚未命中缓存的读块条目，保持计划原始顺序。 */
export function pendingReadTargets(plan, isCached = () => false) {
  const out = [];
  (plan?.targets || []).forEach((target, index) => {
    if (!isCached(target)) out.push({ target, index });
  });
  return out;
}

function targetFromGroups(sid, did, sources, codingGroup, identityGroup, manifestRecordCount = null) {
  const key = blockKey(sid, did);
  const sourceRecordCounts = {
    [READ_SOURCE_CODING]: Number(codingGroup?.[key]?.count || 0),
    [READ_SOURCE_IDENTITY]: Number(identityGroup?.[key]?.count || 0),
  };
  if (sources.length === 1 && sources[0] !== READ_SOURCE_UNKNOWN
      && sourceRecordCounts[sources[0]] === 0
      && Number.isInteger(manifestRecordCount) && manifestRecordCount >= 0) {
    sourceRecordCounts[sources[0]] = manifestRecordCount;
  }
  const names = [];
  const components = [];
  const seenNames = new Set();
  const seenComponents = new Set();
  for (const source of sources) {
    const group = source === READ_SOURCE_CODING ? codingGroup?.[key]
      : source === READ_SOURCE_IDENTITY ? identityGroup?.[key] : null;
    for (const name of group?.names || []) {
      const marker = `${source}\u0000${name}`;
      if (seenNames.has(marker)) continue;
      seenNames.add(marker);
      names.push({ source, name });
    }
    for (const component of group?.components || []) {
      const marker = `${source}\u0000${component}`;
      if (seenComponents.has(marker)) continue;
      seenComponents.add(marker);
      components.push({ source, name: component });
    }
  }
  const computedRecords = Object.values(sourceRecordCounts).reduce((sum, n) => sum + n, 0);
  const recordCount = Number.isInteger(manifestRecordCount) && manifestRecordCount >= 0
    ? manifestRecordCount : computedRecords;
  return {
    key,
    sid,
    did,
    sources: [...sources],
    sourceRecordCounts,
    recordCount,
    names,
    components,
  };
}

/**
 * 建立读块计划。有 readBlocks 时按清单读取；缺少清单的旧数据继续只读取
 * codingItem 的目标集合，不从身份记录临时增加请求。
 */
export function buildReadPlan({
  blocks = [], codingRecords = [], identityRecords = [], scopeSources = null,
} = {}) {
  const coding = groupReferences(codingRecords, READ_SOURCE_CODING);
  const identity = groupReferences(identityRecords, READ_SOURCE_IDENTITY);
  const requestedScope = Array.isArray(scopeSources)
    ? [...new Set(scopeSources.filter((source) => KNOWN_SOURCES.has(source)))]
    : [];
  const scoped = requestedScope.length ? new Set(requestedScope) : null;
  const inScope = (source) => !scoped || scoped.has(source);
  const issues = [];
  const targets = [];
  const targetByKey = new Map();
  const manifest = Array.isArray(blocks) ? blocks : [];
  const legacy = manifest.length === 0;
  const codingByKey = Object.fromEntries(coding);
  const identityByKey = Object.fromEntries(identity);

  if (!legacy) {
    for (const raw of manifest) {
      const sid = integer(raw?.readSid ?? raw?.sid);
      const did = integer(raw?.did ?? raw?.lid);
      if (sid == null || did == null) {
        issues.push({ code: 'invalid_manifest_block', sid: raw?.readSid ?? raw?.sid, did: raw?.did ?? raw?.lid });
        continue;
      }
      const key = blockKey(sid, did);
      const declared = declaredSources(raw?.sources, issues, key);
      const actual = [];
      if (coding.get(key)?.count) actual.push(READ_SOURCE_CODING);
      if (identity.get(key)?.count) actual.push(READ_SOURCE_IDENTITY);

      const sources = [];
      for (const source of declared) addUnique(sources, source);
      for (const source of actual) addUnique(sources, source);
      if (scoped && !sources.some((source) => scoped.has(source))) continue;

      for (const source of actual) {
        if (declared.length && !declared.includes(source)) {
          issues.push({ code: 'source_mismatch', key, declared: [...declared], actual: [...actual] });
          break;
        }
      }
      if (declared.length && actual.length) {
        for (const source of declared) {
          if (!actual.includes(source)) {
            issues.push({ code: 'source_mismatch', key, declared: [...declared], actual: [...actual] });
            break;
          }
        }
      }

      if (!sources.length) {
        sources.push(READ_SOURCE_UNKNOWN);
        issues.push({ code: 'unknown_source', key });
      }
      const target = targetFromGroups(
        sid,
        did,
        sources,
        codingByKey,
        identityByKey,
        integer(raw?.recordCount),
      );
      if (targetByKey.has(key)) {
        issues.push({ code: 'duplicate_manifest_block', key });
        const existing = targetByKey.get(key);
        for (const source of target.sources) addUnique(existing.sources, source);
        for (const row of target.names) {
          if (!existing.names.some((item) => item.source === row.source && item.name === row.name)) {
            existing.names.push(row);
          }
        }
        existing.recordCount = Math.max(existing.recordCount, target.recordCount);
        continue;
      }
      targetByKey.set(key, target);
      targets.push(target);
    }

    for (const [source, grouped] of [
      [READ_SOURCE_CODING, coding],
      [READ_SOURCE_IDENTITY, identity],
    ]) {
      if (!inScope(source)) continue;
      for (const key of grouped.keys()) {
        if (!targetByKey.has(key)) {
          issues.push({ code: 'reference_not_in_manifest', key, source });
        }
      }
    }
  } else {
    if (inScope(READ_SOURCE_CODING)) for (const [key, row] of coding) {
      const sources = [READ_SOURCE_CODING];
      if (identity.get(key)?.count) sources.push(READ_SOURCE_IDENTITY);
      const target = targetFromGroups(
        row.sid,
        row.did,
        sources,
        codingByKey,
        identityByKey,
      );
      targetByKey.set(key, target);
      targets.push(target);
    }
  }

  const unplannedBySource = {
    [READ_SOURCE_CODING]: 0,
    [READ_SOURCE_IDENTITY]: 0,
  };
  for (const [source, grouped] of [
    [READ_SOURCE_CODING, coding],
    [READ_SOURCE_IDENTITY, identity],
  ]) {
    if (!inScope(source)) continue;
    for (const [key, row] of grouped) {
      if (!targetByKey.has(key)) unplannedBySource[source] += row.count;
    }
  }

  return {
    targets,
    uniqueBlocks: targets.length,
    sharedBlocks: targets.filter((target) => (
      target.sources.includes(READ_SOURCE_CODING)
      && target.sources.includes(READ_SOURCE_IDENTITY)
    )).length,
    issues,
    unplannedBySource,
    legacy,
    scopeSources: scoped ? [...scoped] : null,
  };
}

function targetDetails(target) {
  return {
    sid: target.sid,
    did: target.did,
    sources: [...target.sources],
    sourceRecordCounts: { ...target.sourceRecordCounts },
    recordCount: target.recordCount,
    names: target.names.map((row) => ({ ...row })),
  };
}

export function createReadBlockFailureEvent(module, target, outcome) {
  return {
    schemaVersion: 1,
    event: 'read_block.failed',
    module: String(module || 'none'),
    ...targetDetails(target),
    outcome: outcome.outcome,
    nrc: outcome.nrc == null ? null : Number(outcome.nrc),
    reason: outcome.reason,
    message: outcome.message,
    error: outcome.error || null,
  };
}

export function createRecordDecodeFailureEvent(module, target, source, name, message) {
  return {
    schemaVersion: 1,
    event: 'record.decode_failed',
    module: String(module || 'none'),
    sid: target.sid,
    did: target.did,
    source,
    name: String(name || ''),
    outcome: 'decode_failed',
    reason: 'field_decode_failed',
    message: String(message || '字段解码失败'),
  };
}

function sourceDisplay(source) {
  return READ_SOURCE_LABELS[source] || source;
}

function idText(sid, did) {
  const wide = sid === 0x22 || did > 0xff;
  return `0x${Number(did).toString(16).toUpperCase().padStart(wide ? 4 : 2, '0')}`;
}

function nameText(event) {
  const rows = Array.isArray(event.names) ? event.names : [];
  const names = [];
  for (const row of rows) {
    if (row?.name && !names.includes(row.name)) names.push(row.name);
  }
  if (!names.length) return '';
  return `（${names.slice(0, 2).join('、')}${names.length > 2 ? ' 等' : ''}）`;
}

export function formatReadBlockFailureEvent(event) {
  const sources = Array.isArray(event.sources) ? event.sources : [];
  const kind = sources.includes(READ_SOURCE_CODING) && sources.includes(READ_SOURCE_IDENTITY)
    ? '共享读块'
    : sources.length === 1 ? sourceDisplay(sources[0]) : '来源未知';
  const action = event.outcome === 'rejected' ? '读取被拒'
    : event.outcome === 'no_response' ? '无应答'
      : event.outcome === 'timeout' ? '读取超时'
        : event.outcome === 'protocol_error' ? '响应协议错误'
          : event.outcome === 'local_validation' ? '请求校验失败'
            : '读取失败';
  const guidance = readFailureGuidance(event.nrc);
  const boundary = guidance ? `；${guidance.label}：${guidance.detail}` : '';
  return `  ❌ ${kind} ${idText(event.sid, event.did)}${nameText(event)}${action}：${event.message}${boundary}`;
}

export function formatRecordDecodeFailureEvent(event) {
  const source = sourceDisplay(event.source);
  return `  ⚠ ${source} ${idText(event.sid, event.did)}${event.name ? `（${event.name}）` : ''}`
    + `读取成功，但记录不可用：${event.message}`;
}

function emptyOutcomeCounts() {
  return Object.fromEntries(READ_OUTCOMES.map((outcome) => [outcome, 0]));
}

function sortedNrcCounts(map) {
  const out = {};
  for (const nrc of [...map.keys()].sort((a, b) => a - b)) {
    out[`0x${nrc.toString(16).padStart(2, '0').toUpperCase()}`] = map.get(nrc);
  }
  return out;
}

function emptySourceSummary() {
  return {
    totalBlocks: 0,
    succeededBlocks: 0,
    failedBlocks: 0,
    cancelledBlocks: 0,
    notRunBlocks: 0,
    unavailableRecords: 0,
    decodeFailedRecords: 0,
    notPlannedRecords: 0,
    outcomes: emptyOutcomeCounts(),
    nrcCounts: {},
    rejectedComponents: [],
    status: 'not_read',
  };
}

/** 按 NRC 汇总负响应子部件；didCount 是该子部件涉及的不同读块数。 */
export function summarizeRejectedComponents({ targets = [], results = [], source = null } = {}) {
  const byNrc = new Map();
  const seenByNrc = new Map();
  (targets || []).forEach((target, index) => {
    const outcome = results[index];
    if (!outcome || outcome.outcome !== 'rejected' || outcome.nrc == null) return;
    if (source && !(target.sources || []).includes(source)) return;
    const key = target.key || `${target.sid}:${target.did}`;
    const componentRows = (target.components || [])
      .filter((row) => !source || row.source === source);
    const fallbackRows = (target.names || [])
      .filter((row) => !source || row.source === source);
    const fallbackAllowed = !source || source === READ_SOURCE_IDENTITY;
    const names = (componentRows.length ? componentRows : fallbackAllowed ? fallbackRows : [])
      .map((row) => String(row.name || '').trim()).filter(Boolean);
    const components = [...new Set(names.length ? names : ['未分类'])];
    if (!byNrc.has(outcome.nrc)) {
      byNrc.set(outcome.nrc, new Map());
      seenByNrc.set(outcome.nrc, new Set());
    }
    const componentMap = byNrc.get(outcome.nrc);
    seenByNrc.get(outcome.nrc).add(key);
    for (const component of components) {
      if (!componentMap.has(component)) componentMap.set(component, new Set());
      componentMap.get(component).add(key);
    }
  });
  return [...byNrc.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([nrc, componentMap]) => ({
      nrc,
      didCount: seenByNrc.get(nrc).size,
      components: [...componentMap.entries()]
        .map(([name, keys]) => ({ name, didCount: keys.size }))
        .sort((a, b) => b.didCount - a.didCount || a.name.localeCompare(b.name, 'zh-CN')),
    }));
}

/** 生成可直接写业务日志的负响应子部件汇总行。 */
export function formatRejectedComponentLines(groups = [], { label = '负响应子部件' } = {}) {
  return (groups || []).map((group) => {
    const nrc = `0x${Number(group.nrc).toString(16).padStart(2, '0').toUpperCase()}`;
    const parts = (group.components || [])
      .map((row) => `${row.name} ${row.didCount}`).join('、');
    return `${label}（NRC ${nrc}，${group.didCount} DID）：${parts || '未分类'}`;
  });
}

export function summarizeReadAttempt({
  module = 'none',
  plan,
  results = [],
  decodeFailures = [],
} = {}) {
  const targets = plan?.targets || [];
  const scopeSources = Array.isArray(plan?.scopeSources) && plan.scopeSources.length
    ? new Set(plan.scopeSources)
    : null;
  const inScope = (source) => !scopeSources || scopeSources.has(source);
  const normalizedResults = targets.map((_, index) => results[index] || notRunReadOutcome());
  const outcomes = emptyOutcomeCounts();
  const nrcCounts = new Map();
  const sourceStats = Object.fromEntries(
    [READ_SOURCE_CODING, READ_SOURCE_IDENTITY, READ_SOURCE_UNKNOWN]
      .map((source) => [source, emptySourceSummary()]),
  );
  const sourceNrcCounts = Object.fromEntries(
    [READ_SOURCE_CODING, READ_SOURCE_IDENTITY, READ_SOURCE_UNKNOWN]
      .map((source) => [source, new Map()]),
  );

  targets.forEach((target, index) => {
    const outcome = normalizedResults[index];
    outcomes[outcome.outcome] += 1;
    if (outcome.outcome === 'rejected' && outcome.nrc != null) {
      nrcCounts.set(outcome.nrc, (nrcCounts.get(outcome.nrc) || 0) + 1);
    }
    for (const source of target.sources) {
      if (!inScope(source)) continue;
      if (!sourceStats[source]) sourceStats[source] = emptySourceSummary();
      const stats = sourceStats[source];
      stats.totalBlocks += 1;
      stats.outcomes[outcome.outcome] += 1;
      if (outcome.outcome === 'ok') stats.succeededBlocks += 1;
      else if (outcome.outcome === 'cancelled') stats.cancelledBlocks += 1;
      else if (outcome.outcome === 'not_run') stats.notRunBlocks += 1;
      else {
        stats.failedBlocks += 1;
        stats.unavailableRecords += Number(target.sourceRecordCounts?.[source] || 0);
      }
      if (outcome.outcome === 'rejected' && outcome.nrc != null && sourceNrcCounts[source]) {
        const sourceNrc = sourceNrcCounts[source];
        sourceNrc.set(outcome.nrc, (sourceNrc.get(outcome.nrc) || 0) + 1);
      }
    }
  });
  for (const row of decodeFailures || []) {
    const source = row.source;
    if (!inScope(source)) continue;
    if (!sourceStats[source]) sourceStats[source] = emptySourceSummary();
    sourceStats[source].decodeFailedRecords += 1;
    sourceStats[source].unavailableRecords += 1;
  }

  const unplannedBySource = {
    [READ_SOURCE_CODING]: inScope(READ_SOURCE_CODING)
      ? Number(plan?.unplannedBySource?.[READ_SOURCE_CODING] || 0) : 0,
    [READ_SOURCE_IDENTITY]: inScope(READ_SOURCE_IDENTITY)
      ? Number(plan?.unplannedBySource?.[READ_SOURCE_IDENTITY] || 0) : 0,
  };
  for (const source of [READ_SOURCE_CODING, READ_SOURCE_IDENTITY]) {
    const stats = sourceStats[source];
    if (!inScope(source)) {
      stats.status = 'not_read';
      stats.nrcCounts = {};
      continue;
    }
    stats.notPlannedRecords = unplannedBySource[source];
    if (stats.totalBlocks === 0) {
      stats.status = stats.notPlannedRecords > 0 ? 'not_planned' : 'not_read';
    } else if (stats.cancelledBlocks + stats.notRunBlocks === stats.totalBlocks) {
      stats.status = 'not_read';
    } else if (
      stats.succeededBlocks === stats.totalBlocks
      && stats.decodeFailedRecords === 0
      && stats.notPlannedRecords === 0
    ) {
      stats.status = 'complete';
    } else {
      stats.status = 'incomplete';
    }
    stats.nrcCounts = sortedNrcCounts(sourceNrcCounts[source]);
  }

  for (const source of [READ_SOURCE_CODING, READ_SOURCE_IDENTITY, READ_SOURCE_UNKNOWN]) {
    sourceStats[source].rejectedComponents = inScope(source)
      ? summarizeRejectedComponents({ targets, results: normalizedResults, source })
      : [];
  }

  const succeeded = outcomes.ok;
  const failed = [...FAILED_OUTCOMES].reduce((sum, key) => sum + outcomes[key], 0);
  const cancelled = outcomes.cancelled;
  const notRun = outcomes.not_run;
  const completeAttempt = cancelled === 0 && notRun === 0;
  const moduleTransportFailed = Boolean(
    completeAttempt
    && targets.length >= 2
    && succeeded === 0
    && targets.every((_, index) => TRANSPORT_OUTCOMES.has(normalizedResults[index].outcome))
  );
  const totalUnplanned = unplannedBySource[READ_SOURCE_CODING]
    + unplannedBySource[READ_SOURCE_IDENTITY];

  return {
    schemaVersion: 1,
    event: 'read_summary',
    module: String(module || 'none'),
    legacy: Boolean(plan?.legacy),
    uniqueBlocks: targets.length,
    sharedBlocks: Number(plan?.sharedBlocks || 0),
    counts: {
      succeeded,
      failed,
      cancelled,
      notRun,
    },
    outcomes,
    nrcCounts: sortedNrcCounts(nrcCounts),
    sources: sourceStats,
    unplannedBySource,
    issues: (plan?.issues || []).map((issue) => ({ ...issue })),
    moduleTransportFailed,
    advice: moduleTransportFailed ? 'check_connection_address_module_session' : null,
    complete: targets.length > 0 && succeeded === targets.length
      && (decodeFailures || []).length === 0
      && (plan?.issues || []).length === 0
      && totalUnplanned === 0,
    canEnterModule: completeAttempt,
    scopeSources: scopeSources ? [...scopeSources] : null,
  };
}

export function sourceStatusText(status) {
  switch (status) {
    case 'complete': return '完整';
    case 'incomplete': return '不完整';
    case 'not_planned': return '未纳入旧读取清单';
    case 'not_read': return '未读取';
    default: return '未知';
  }
}

export function outcomeText(outcome) {
  switch (outcome) {
    case 'rejected': return 'ECU 拒绝';
    case 'no_response': return '无应答';
    case 'timeout': return '超时';
    case 'protocol_error': return '协议错误';
    case 'local_validation': return '请求校验失败';
    case 'unknown_error': return '未知错误';
    case 'cancelled': return '已取消';
    case 'not_run': return '未执行';
    default: return outcome;
  }
}
