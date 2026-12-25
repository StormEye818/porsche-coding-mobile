const readProofs = new WeakMap();
const READ_SERVICES = new Set([0x1a, 0x21, 0x22]);
const WRITE_SERVICES = new Set([0x2e, 0x3b]);

function snapshot(backup) {
  return JSON.stringify([
    String(backup.raw).toUpperCase(), backup.lid, backup.did ?? null,
    backup.readSid, backup.writeSid, backup.tx ?? null, backup.rx ?? null,
    backup.platform ?? null, backup.session ?? null, backup.sessionless === true,
  ]);
}

/**
 * 只在整块读取成功后调用。成功读取凭据留在当前 JS 进程内，不随导出 JSON 持久化；
 * 因而页面或内存里注入、复制或改写的备份不能进入写回路径。
 */
export function attestBackupRead(backup) {
  if (!backup || typeof backup !== 'object') throw new TypeError('备份记录必须是对象');
  readProofs.set(backup, snapshot(backup));
  return backup;
}

/** 返回备份不能用于恢复的原因；空字符串表示结构与成功读取凭据均有效。 */
export function backupRestoreRejection(backup, { tx, rx } = {}) {
  if (!backup || typeof backup !== 'object') return '备份记录为空';
  if (typeof backup.raw !== 'string' || !backup.raw.length
      || backup.raw.length % 2 || !/^[0-9a-fA-F]+$/.test(backup.raw)) {
    return '备份原始块为空或不是偶数位十六进制，无法恢复';
  }
  if (!Number.isInteger(backup.lid) || backup.lid < 0) return '备份缺合法 LID/DID，拒绝恢复';
  if (!WRITE_SERVICES.has(Number(backup.writeSid))) return '备份无 3B/2E 写服务，拒绝恢复';
  if (!READ_SERVICES.has(Number(backup.readSid))) return '备份无实际读服务，拒绝恢复';
  if (backup.tx != null && backup.rx != null
      && ((tx != null && backup.tx !== tx) || (rx != null && backup.rx !== rx))) {
    return `备份属于其他地址 0x${backup.tx.toString(16)}/0x${backup.rx.toString(16)}，拒绝跨 ECU 恢复`;
  }
  if (Number(backup.writeSid) === 0x3b && !backup.platform
      && (backup.lid === 0x0a || backup.lid >= 0x100)) {
    return '旧备份缺平台证据，无法判定 9X7 特殊 0x3B LID 编码；拒绝恢复';
  }
  const proof = readProofs.get(backup);
  if (!proof) return '备份没有当前会话成功读取凭据，拒绝恢复';
  if (proof !== snapshot(backup)) return '备份在成功读取后被修改，拒绝恢复';
  return '';
}

/** 恢复页与恢复执行共用的筛选结果；被拒绝项保留原因，供业务日志解释。 */
export function selectRestorableBackups(backups, { tx, rx, model, sysLabel } = {}) {
  const restorable = [];
  const rejected = [];
  for (const backup of backups || []) {
    if (!backup || typeof backup !== 'object') {
      rejected.push({ backup, reason: '备份记录为空' });
      continue;
    }
    if (!Number.isInteger(backup.tx) || !Number.isInteger(backup.rx)
        || backup.tx !== tx || backup.rx !== rx
        || (backup.model && backup.model !== model)
        || (sysLabel && backup.sysLabel !== sysLabel)) {
      rejected.push({ backup, reason: '其他车型/模块/地址的备份，禁止跨 ECU 恢复' });
      continue;
    }
    const reason = backupRestoreRejection(backup, { tx, rx });
    if (reason) rejected.push({ backup, reason });
    else restorable.push(backup);
  }
  return { restorable, rejected };
}
