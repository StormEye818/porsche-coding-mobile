#!/usr/bin/env node
/**
 * P1-02/P1-06 menu-tree gate.
 *
 * The runtime menu tree is variant-neutral: it must not embed stale per-model
 * itemIds.  Coding rows are loaded once from the selected platform/variant
 * file after identity selection, so old 500/454/767 itemId counters are not
 * a second runtime truth.
 */
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

const ROOT = new URL('../', import.meta.url);
const mt = JSON.parse(readFileSync(new URL('data/menu-tree-v3.json', ROOT), 'utf8'));
const catalog = JSON.parse(readFileSync(new URL('data/models-catalog.json', ROOT), 'utf8'));
const lines = [];
let pass = 0;
let fail = 0;
const ok = (name, cond, detail = '') => {
  lines.push(`${cond ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
  if (cond) pass++; else fail++;
};

let embeddedNodes = 0;
let embeddedIds = 0;
let legacyBackfill = 0;
const walk = (value) => {
  if (Array.isArray(value)) {
    for (const x of value) walk(x);
    return;
  }
  if (!value || typeof value !== 'object') return;
  if (Array.isArray(value.itemIds)) {
    embeddedNodes++;
    embeddedIds += value.itemIds.length;
  }
  if (Object.prototype.hasOwnProperty.call(value, 'itemIdsBackfill')) legacyBackfill++;
  for (const x of Object.values(value)) walk(x);
};
walk(mt);

const verifiedModels = Object.values(catalog.models || {}).filter((m) => m.status === 'verified');
const ambiguousModels = Object.values(catalog.models || {}).filter((m) => m.status === 'modelAmbiguous');
const policy = mt.runtimeItemPolicy || {};

ok('MENU_TREE_ITEMIDS_VARIANT_NEUTRAL no embedded per-model itemIds',
  embeddedIds === 0 && policy.itemIdsEmbedded === false,
  `nodes=${embeddedNodes} ids=${embeddedIds}`);
ok('MENU_TREE_NO_TRUNCATION legacy 500/454/767 backfill removed',
  legacyBackfill === 0 && !Object.prototype.hasOwnProperty.call(mt, 'itemIdsBackfill'),
  `backfillFields=${legacyBackfill}`);
ok('MENU_TREE_POLICY removed stale IDs and resolves from selected variant',
  Number(policy.removedStaleItemIds) > 0
    && /platform\/variant/.test(String(policy.resolution || ''))
    && /identity/.test(String(policy.resolution || '')),
  `removedStaleItemIds=${policy.removedStaleItemIds}`);
ok('MENU_TREE_MODEL_BINDING catalog keeps platform-verified and model-ambiguous models separate',
  verifiedModels.length === 21 && ambiguousModels.length === 4
    && ambiguousModels.every((m) => m.platform == null),
  `verified=${verifiedModels.length} ambiguous=${ambiguousModels.length}`);

const text = lines.join('\n');
console.log(text);
console.log(`===== verify-menu-tree-no-truncation：${pass} PASS / ${fail} FAIL =====`);
console.log(`sha256=${createHash('sha256').update(text).digest('hex')}`);
process.exit(fail === 0 ? 0 : 1);
