/**
 * Platform-domain ownership and runtime variant proof helpers (issue #24).
 *
 * A record is never writable merely because its platform is known.  Static
 * ownership proves model→platform and platform→module→variant→record.  The
 * exact variant still has to be selected by a package DSN rule for the ECU
 * that was actually entered; that proof is attached only to the in-memory
 * runtime record copy.
 */

export function relationKey(platform, module, variant) {
  return JSON.stringify([
    String(platform ?? ''),
    String(module ?? ''),
    String(variant ?? ''),
  ]);
}

/** Resolve and verify one model/platform/module/variant relation at runtime. */
export function verifyRuntimeRelation({
  relations,
  model,
  platform,
  module,
  variant,
  dsnRecordRef,
} = {}) {
  if (!relations || relations.schemaVersion !== 1) {
    return { ok: false, reason: '车型/变体关系表不可用' };
  }
  const modelRow = relations.models?.[model];
  if (!modelRow || modelRow.platformOwnership?.status !== 'verified'
      || modelRow.platform !== platform) {
    return { ok: false, reason: '车型→平台关系未证明' };
  }
  const platformRow = relations.platforms?.[platform];
  const variantRow = platformRow?.modules?.[module]?.variants?.[variant];
  if (!variantRow || variantRow.ownership?.platformModelStatus !== 'verified'
      || variantRow.ownership?.variantStatus !== 'runtime-required') {
    return { ok: false, reason: '平台→模块→变体关系未证明' };
  }
  const expectedKey = relationKey(platform, module, variant);
  if (variantRow.relationKey !== expectedKey
      || variantRow.ownership?.relationKey !== expectedKey) {
    return { ok: false, reason: '关系键不一致' };
  }
  if (!dsnRecordRef
      || !variantRow.runtimeSelectors?.dsn?.some(
        (row) => row?.recordRef === dsnRecordRef,
      )) {
    return { ok: false, reason: '当前 DSN 记录未关联该变体' };
  }
  return {
    ok: true,
    relationKey: expectedKey,
    relationRef: `data/model-variant-relations.json#${expectedKey}`,
  };
}

/**
 * Return null when the record carries a complete runtime variant proof, or an
 * explicit read-only reason.  Generated static records set ownershipRequired,
 * so deleting the ownership object cannot bypass this gate.
 */
export function runtimeVariantProofError(p) {
  if (p?.ownershipRequired !== true && p?.ownership == null) return null;
  const ownership = p?.ownership;
  if (!ownership || typeof ownership !== 'object') {
    return '缺少平台域归属关系';
  }
  if (ownership.scope !== 'platform-domain') {
    return '归属范围不是平台域';
  }
  if (ownership.platformModelStatus !== 'verified') {
    return '车型→平台归属未证明';
  }
  if (ownership.variantStatus !== 'runtime-required') {
    return '变体归属策略不是运行时身份证明';
  }
  if (!p.platform || !p.module || !p.variant
      || ownership.platform !== p.platform
      || ownership.relationKey !== relationKey(p.platform, p.module, p.variant)
      || typeof ownership.relationRef !== 'string'
      || !ownership.relationRef.startsWith('data/model-variant-relations.json#')) {
    return '记录与平台域关系不一致';
  }
  if (p.runtimeVariantVerified !== true) {
    return '运行时变体尚未由当前 ECU 的包内 DSN 规则确认';
  }
  const evidence = p.runtimeVariantEvidence;
  if (!evidence || evidence.source !== 'dsn-packaged'
      || evidence.platform !== p.platform
      || evidence.module !== p.module
      || evidence.variant !== p.variant
      || evidence.relationKey !== ownership.relationKey
      || typeof evidence.recordRef !== 'string' || !evidence.recordRef) {
    return '运行时变体证明与当前记录不一致';
  }
  return null;
}
