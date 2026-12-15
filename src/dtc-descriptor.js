/**
 * Select a package DTC descriptor without guessing between variants.
 *
 * `data/dtc-descriptors.json` is generated from the sysData records in
 * PORSCHE_SYS_DATA.BIN. A sysId gets a `default` only when every variant in
 * all of its sysData blocks points at the same descriptor bytes; otherwise a
 * runtime-selected variant name must match exactly.
 */

export function selectDtcDescriptor(table, sysId, variant = '') {
  const key = String(sysId || '').toLowerCase();
  const entry = table?.bySysId?.[key] || table?.bySysId?.[String(sysId || '')];
  if (!entry) return null;
  const variantKey = String(variant || '').trim();
  if (variantKey && entry.byVariant?.[variantKey]) return entry.byVariant[variantKey];
  if (entry.default && typeof entry.default === 'object') return entry.default;
  return null;
}

export function descriptorFromTable(table, sysId, variants = []) {
  const names = Array.isArray(variants) ? variants.filter(Boolean) : [variants].filter(Boolean);
  if (!names.length) return selectDtcDescriptor(table, sysId, '');
  const hits = names.map((v) => selectDtcDescriptor(table, sysId, v)).filter(Boolean);
  if (!hits.length) return null;
  const sig = (d) => `${d.decodedOffset}:${d.entryLen}:${d.headerLen}:${d.format}:${d.count}`;
  const unique = new Map(hits.map((d) => [sig(d), d]));
  return unique.size === 1 ? [...unique.values()][0] : null;
}
