/**
 * Stable measurement pagination.
 *
 * Filtering is allowed to reduce the set, but pagination must never truncate
 * the filtered result. Each page keeps the original item and index so a
 * button addressed by stable package id always resolves to the same record.
 */

export const MEASURE_PAGE_SIZE = 30;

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
