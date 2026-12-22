/**
 * Project the package actuator catalog onto the currently selected ECU context.
 *
 * `runtimeModules` is emitted from ALL_ACTINFO module records using the exact
 * `(SID, address, chain)` key.  Matching is exact after case folding: a platform
 * name or module-name substring is never enough to expose a drive button.
 */
const norm = (value) => String(value ?? '').trim().toLowerCase();

/**
 * @param {Array<object>} items actuator.json items
 * @param {{documentPlatform?:string, platform?:string, modules?:string[],
 *          selectedVariants?:Object<string,string>|string[]}} context
 * @returns {Array<object>}
 */
export function filterActuatorsForContext(items, {
  documentPlatform = '',
  platform = '',
  modules = [],
  selectedVariants = {},
} = {}) {
  const docPlatform = norm(documentPlatform);
  const currentPlatform = norm(platform);
  if (!docPlatform || !currentPlatform || docPlatform !== currentPlatform) return [];

  const variantValues = Array.isArray(selectedVariants)
    ? selectedVariants
    : Object.values(selectedVariants || {});
  const allowed = new Set([...(modules || []), ...variantValues].map(norm).filter(Boolean));
  if (!allowed.size) return [];

  return (items || []).filter((item) => {
    const tags = Array.isArray(item?.runtimeModules) ? item.runtimeModules : [];
    return tags.some((tag) => {
      const cut = String(tag).indexOf('/');
      if (cut <= 0) return false;
      const block = norm(String(tag).slice(0, cut));
      const moduleName = norm(String(tag).slice(cut + 1));
      return block === currentPlatform && allowed.has(moduleName);
    });
  });
}
