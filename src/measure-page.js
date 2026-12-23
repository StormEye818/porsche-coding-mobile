/**
 * Stable measurement pagination.
 *
 * Filtering is allowed to reduce the set, but pagination must never truncate
 * the filtered result. Each page keeps the original item and index so a
 * button addressed by stable package id always resolves to the same record.
 */

import { decodePhysical } from './value-codec.js';

export const MEASURE_PAGE_SIZE = 30;
export const MEASURE_GROUP_PAGE_SIZE = 12;
export const MEASURE_GROUP_ITEM_BUDGET = 120;

/** Project measurement rows to the current platform/module/variant identity. */
export function filterMeasuresForContext(items, {
  platform = '', modules = [], systemLabel = '', selectedVariants = {},
} = {}) {
  if (!platform) return [];
  const modNames = modules.map(String);
  const sysNorm = String(systemLabel || '').toLowerCase().replace(/[^a-z0-9一-鿿]/g, '');
  const platformRows = (items || []).filter((item) => {
    if (item.platform && item.platform !== platform) return false;
    const mn = String(item.module || '');
    if (modNames.includes(mn)) return true;
    const n2 = mn.toLowerCase().replace(/[^a-z0-9]/g, '');
    return Boolean(n2 && sysNorm && (n2.includes(sysNorm) || sysNorm.includes(n2)));
  });
  const variantsByModule = new Map();
  for (const item of platformRows) {
    if (!variantsByModule.has(item.module)) variantsByModule.set(item.module, new Set());
    variantsByModule.get(item.module).add(item.variant);
  }
  return platformRows.filter((item) => {
    const selected = selectedVariants?.[item.module];
    if (selected) return item.variant === selected;
    return (variantsByModule.get(item.module)?.size || 0) === 1;
  });
}

export function paginateMeasures(items, requestedPage = 0, pageSize = MEASURE_PAGE_SIZE) {
  const all = Array.isArray(items) ? items : [];
  const cap = Number.isInteger(pageSize) && pageSize > 0 ? pageSize : MEASURE_PAGE_SIZE;
  const pages = Math.max(1, Math.ceil(all.length / cap));
  const page = Math.max(0, Math.min(pages - 1, Number(requestedPage) || 0));
  const start = page * cap;
  const end = Math.min(all.length, start + cap);
  const rows = all.slice(start, end).map((item, offset) => ({
    item,
    index: start + offset,
    stableId: item?.id ?? String(start + offset),
  }));
  return {
    all,
    rows,
    total: all.length,
    page,
    pages,
    pageSize: cap,
    start,
    end,
    hasPrev: page > 0,
    hasNext: page + 1 < pages,
  };
}

/** Group definitions that are read by the same ECU request. */
export function groupMeasuresByRead(items) {
  const groups = new Map();
  for (const item of Array.isArray(items) ? items : []) {
    const readSid = Number(item?.readSid ?? 0x21);
    const pid = item?.pid ?? item?.lid ?? null;
    const key = JSON.stringify([
      item?.platform ?? '', item?.module ?? '', item?.variant ?? '', readSid, pid,
    ]);
    let group = groups.get(key);
    if (!group) {
      group = {
        id: key,
        platform: item?.platform ?? '',
        module: item?.module ?? '',
        variant: item?.variant ?? '',
        readSid,
        pid,
        items: [],
      };
      groups.set(key, group);
    }
    group.items.push(item);
  }
  return Array.from(groups.values());
}

/** Human-readable request key; identifier width follows Coder.readBlock. */
export function formatMeasureRequest(group) {
  const sid = Number(group?.readSid ?? 0x21);
  const sidHex = Number.isInteger(sid) ? sid.toString(16).toUpperCase().padStart(2, '0') : '?';
  if (group?.pid == null) return `${sidHex} · 标识符缺失`;
  const pid = Number(group.pid);
  if (!Number.isInteger(pid) || pid < 0) return `${sidHex} · 标识符无效`;
  const wide = sid === 0x22 || pid >= 0x100;
  return `${sidHex} ${pid.toString(16).toUpperCase().padStart(wide ? 4 : 2, '0')}`;
}

/**
 * Paginate whole request groups. A group is never split across pages, so one
 * response can update every related measurement currently on screen.
 */
export function paginateMeasureGroups(groups, requestedPage = 0, {
  maxGroups = MEASURE_GROUP_PAGE_SIZE,
  maxItems = MEASURE_GROUP_ITEM_BUDGET,
} = {}) {
  const all = Array.isArray(groups) ? groups : [];
  const groupCap = Number.isInteger(maxGroups) && maxGroups > 0 ? maxGroups : MEASURE_GROUP_PAGE_SIZE;
  const itemCap = Number.isInteger(maxItems) && maxItems > 0 ? maxItems : MEASURE_GROUP_ITEM_BUDGET;
  const packed = [];
  let current = [];
  let currentItems = 0;
  const flush = () => {
    if (!current.length) return;
    packed.push({ groups: current, itemCount: currentItems });
    current = [];
    currentItems = 0;
  };
  for (const group of all) {
    const count = Array.isArray(group?.items) ? group.items.length : 0;
    if (current.length && (current.length >= groupCap || currentItems + count > itemCap)) flush();
    current.push(group);
    currentItems += count;
  }
  flush();
  if (!packed.length) packed.push({ groups: [], itemCount: 0 });
  const pages = packed.length;
  const page = Math.max(0, Math.min(pages - 1, Number(requestedPage) || 0));
  const start = packed.slice(0, page).reduce((sum, entry) => sum + entry.groups.length, 0);
  const itemTotal = all.reduce((sum, group) => sum + (Array.isArray(group?.items) ? group.items.length : 0), 0);
  return {
    all,
    groups: packed[page].groups,
    total: all.length,
    itemTotal,
    page,
    pages,
    pageSize: groupCap,
    itemPageSize: itemCap,
    itemCount: packed[page].itemCount,
    start,
    end: start + packed[page].groups.length,
    hasPrev: page > 0,
    hasNext: page + 1 < pages,
  };
}

/** Decode every field definition in a group from the same response data area. */
export function decodeMeasureGroup(rawBytes, items, { formulas = {} } = {}) {
  const response = Array.from(rawBytes || []);
  return (Array.isArray(items) ? items : []).map((item, slot) => {
    const formulaDef = formulas?.[item.formulaId] || item.formulaDef || null;
    const decoded = formulaDef
      ? decodePhysical(response, { ...item, formulaDef })
      : decodePhysical(response, item);
    // Without a proved formula only raw bytes are shown; never attach a unit
    // to an unconverted integer.
    const display = decoded.ok
      ? `${decoded.display}${decoded.unit && String(decoded.unit).length < 5 ? ' ' + decoded.unit : ''}`
      : `原始字节: ${decoded.rawHex || response.map((x) => x.toString(16).padStart(2, '0')).join(' ')}`
        + `（${decoded.reason || '公式未证明'}）`;
    return { slot, item, decoded, display };
  });
}

/** One session check and one read request, followed by all group decodes. */
export async function readMeasureGroup(group, { enterSession, readBlock, formulas = {} } = {}) {
  if (group?.pid == null) throw new Error('该测量组缺 pid，无法读取');
  await enterSession();
  const raw = await readBlock(group.pid, group.readSid);
  if (!raw || !raw.length) throw new Error('空响应');
  return { raw, values: decodeMeasureGroup(raw, group.items, { formulas }) };
}
