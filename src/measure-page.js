/**
 * Stable measurement pagination.
 *
 * Filtering is allowed to reduce the set, but pagination must never truncate
 * the filtered result. Each page keeps the original item and index so a
 * button addressed by stable package id always resolves to the same record.
 */

export const MEASURE_PAGE_SIZE = 30;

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
