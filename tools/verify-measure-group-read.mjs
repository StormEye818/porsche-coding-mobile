#!/usr/bin/env node
/**
 * Measurement groups are request-scoped: one read returns one data area, and
 * every definition in the group decodes its own field from that same area.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  MEASURE_GROUP_ITEM_BUDGET,
  MEASURE_GROUP_PAGE_SIZE,
  decodeMeasureGroup,
  formatMeasureRequest,
  groupMeasuresByRead,
  paginateMeasureGroups,
  readMeasureGroup,
} from '../src/measure-page.js';

const root = new URL('..', import.meta.url);
const readJson = (rel) => JSON.parse(readFileSync(new URL(rel, root), 'utf8'));
let passed = 0;
const ok = (name, condition, detail = '') => {
  assert.ok(condition, `${name}${detail ? ` — ${detail}` : ''}`);
  passed += 1;
  console.log(`  ok   ${name}${detail ? ` — ${detail}` : ''}`);
};

console.log('\n[1] grouping uses the full request identity');
{
  const item = (name, changes = {}) => ({
    id: name, name, platform: 'P', module: 'M', variant: 'V1', readSid: 0x22, pid: 0x1467, ...changes,
  });
  const rows = [
    item('a'), item('b'),
    item('other-sid', { readSid: 0x21 }),
    item('other-variant', { variant: 'V2' }),
    item('other-pid', { pid: 0x1468 }),
    item('other-module', { module: 'M2' }),
    item('default-sid', { readSid: undefined, pid: 0x0b }),
  ];
  const groups = groupMeasuresByRead(rows);
  ok('same platform/module/variant/SID/PID share a group and keep source order',
    groups.length === 6 && groups[0].items.map((x) => x.name).join(',') === 'a,b'
      && groups[0].readSid === 0x22 && groups[0].pid === 0x1467);
  ok('SID, PID, variant or module difference cannot share one response',
    new Set(groups.map((g) => g.id)).size === groups.length
      && groups.at(-1).readSid === 0x21 && groups.at(-1).items[0].name === 'default-sid');
  ok('request labels preserve identifier width',
    formatMeasureRequest(groups[0]) === '22 1467'
      && formatMeasureRequest({ readSid: 0x21, pid: 0x0b }) === '21 0B'
      && formatMeasureRequest({ readSid: 0x21, pid: 0x123 }) === '21 0123'
      && formatMeasureRequest({ readSid: 0x1a, pid: 0x0b }) === '1A 0B');
  ok('empty input is an empty grouping', groupMeasuresByRead([]).length === 0
    && groupMeasuresByRead(null).length === 0);
}

console.log('\n[2] real 992 definitions share one response and decode different fields');
{
  const params = readJson('data/measure/992.json').params;
  const formulas = readJson('data/express-formulas.json').formulas;
  const allGroups = groupMeasuresByRead(params);
  const group = allGroups.find((g) => g.module === 'BV_CentrElectUDS'
    && g.variant === 'EV_BCM1BOSCHAU651_015' && g.readSid === 0x22 && g.pid === 0x1467);
  ok('992 package rows form a multi-field 22 1467 group',
    group?.items.length === 14 && allGroups.length < params.length,
    `rows=${params.length} groups=${allGroups.length} target=${group?.items.length}`);

  // Synthetic response layout for exercising the package formulas. These bytes
  // are test input, not a vehicle capture.
  const response = [
    0, 0, 0, 120, // +110 C duration
    0, 0, 0, 60,  // +90 C duration
    0, 0, 0, 30,  // +70 C duration
    0, 0, 0, 20,  // +50 C duration
    0, 0, 0, 10,  // +30 C duration
    0, 0, 0, 5,   // below 30 C duration
    0, 250,       // current temperature raw value
  ];
  let sessions = 0;
  const reads = [];
  const result = await readMeasureGroup(group, {
    enterSession: async () => { sessions += 1; },
    readBlock: async (pid, sid) => { reads.push([pid, sid]); return response; },
    formulas,
  });
  ok('one group read checks the session once and sends the request once',
    sessions === 1 && reads.length === 1 && reads[0][0] === 0x1467 && reads[0][1] === 0x22,
    `sessions=${sessions} reads=${reads.length}`);
  const byOffset = new Map(result.values.map((v) => [v.item.byte, v]));
  ok('different offsets decode different physical values from the same buffer',
    result.values.length === 14 && result.raw === response
      && byOffset.get(0).decoded.value === 120 && byOffset.get(4).decoded.value === 60
      && byOffset.get(8).decoded.value === 30 && byOffset.get(12).decoded.value === 20
      && byOffset.get(16).decoded.value === 10 && byOffset.get(20).decoded.value === 5
      && byOffset.get(24).decoded.value === 210,
    [0, 4, 8, 12, 16, 20, 24].map((b) => byOffset.get(b).display).join(' / '));
  ok('all duplicate definitions are refreshed with their decoded display',
    result.values.every((v, i) => v.slot === i && v.display === result.values[i % 7].display)
      && byOffset.get(24).display === '210 °C' && byOffset.get(0).display === '120 s');

  const failedField = decodeMeasureGroup([0x12, 0x34], [
    { byte: 1, bit: 0, bitsize: 8, formulaKind: 'IDENTICAL', baseDataType: 'A_UINT8',
      dataType: 'A_UINT8', highLow: 1, formulaDef: { kind: 'IDENTICAL', codecSupported: true, bitLength: 8 } },
    { byte: 3, bit: 0, bitsize: 8, formulaKind: 'IDENTICAL', baseDataType: 'A_UINT8',
      dataType: 'A_UINT8', highLow: 1, formulaDef: { kind: 'IDENTICAL', codecSupported: true, bitLength: 8 } },
  ]);
  ok('a field outside the response shows raw bytes without discarding valid siblings',
    failedField[0].decoded.ok && failedField[0].display === '52'
      && !failedField[1].decoded.ok && failedField[1].decoded.reason === 'field-out-of-response'
      && failedField[1].display.includes('12 34') && failedField[1].display.includes('field-out-of-response'));

  let enteredMissing = false;
  await assert.rejects(() => readMeasureGroup({ pid: null, readSid: 0x22, items: [] }, {
    enterSession: async () => { enteredMissing = true; },
    readBlock: async () => response,
  }), /缺 pid/);
  ok('missing pid fails before opening a session or sending a request', !enteredMissing);
}

console.log('\n[3] pages contain whole request groups only');
{
  const sizes = [5, 8, 2, 1, 15, 3, 7];
  const groups = sizes.map((n, i) => ({ id: `g${i}`, items: Array.from({ length: n }, (_, j) => ({ id: `${i}:${j}` })) }));
  const options = { maxGroups: 3, maxItems: 10 };
  const first = paginateMeasureGroups(groups, 0, options);
  const seen = [];
  const pageSizes = [];
  const pageItems = [];
  for (let page = 0; page < first.pages; page += 1) {
    const view = paginateMeasureGroups(groups, page, options);
    pageSizes.push(view.groups.length);
    pageItems.push(view.itemCount);
    for (const g of view.groups) seen.push(g.id);
  }
  ok('a group larger than the item budget stays whole on one page',
    first.pages === 5 && pageSizes.join(',') === '1,2,1,1,2'
      && pageItems.join(',') === '5,10,1,15,10', `pages=${pageSizes} items=${pageItems}`);
  ok('packing neither drops nor duplicates a definition',
    seen.join(',') === groups.map((g) => g.id).join(',')
      && first.total === groups.length && first.itemTotal === sizes.reduce((a, b) => a + b, 0));
  ok('requested page is clamped and navigation flags follow the packed pages',
    paginateMeasureGroups(groups, 999, options).page === first.pages - 1
      && paginateMeasureGroups(groups, -3, options).page === 0
      && first.hasPrev === false && first.hasNext === true
      && paginateMeasureGroups(groups, first.pages - 1, options).hasNext === false);
  const empty = paginateMeasureGroups([], 8, options);
  ok('empty results still render one empty page',
    empty.page === 0 && empty.pages === 1 && empty.groups.length === 0 && empty.itemTotal === 0);
  ok('default budgets keep groups small without splitting a large group',
    MEASURE_GROUP_PAGE_SIZE === 12 && MEASURE_GROUP_ITEM_BUDGET === 120
      && paginateMeasureGroups(groups, 0).pages >= 1);
}

console.log('\n[4] measurement page is wired to grouped reads');
{
  const app = readFileSync(new URL('src/app.js', root), 'utf8');
  const measure = readFileSync(new URL('src/measure-page.js', root), 'utf8');
  ok('UI groups filtered measures and paginates whole groups',
    app.includes('const groups = groupMeasuresByRead(measures)')
      && app.includes('paginateMeasureGroups(groups, measurePage')
      && app.includes("querySelectorAll('.meReadGroup')") && !app.includes("querySelectorAll('.meRead')"));
  ok('each group button performs one grouped read and updates every member slot',
    app.includes('const { values } = await readMeasureGroup(group, {')
      && app.includes('for (const value of values)')
      && app.includes('meVal${groupIndex}_${value.slot}')
      && (app.match(/await readMeasureGroup\(group/g) || []).length === 1);
  ok('group helper awaits one readBlock only after session admission',
    measure.indexOf('await enterSession()') < measure.indexOf('const raw = await readBlock(group.pid, group.readSid)')
      && (measure.match(/await readBlock\(/g) || []).length === 1);
  const html = readFileSync(new URL('index.html', root), 'utf8');
  ok('group and per-field value presentation styles are present',
    html.includes('.measureGroupHead') && html.includes('.measureRow') && html.includes('.measureValue'));
}

console.log(`\n===== measurement group reads: ${passed} passed / 0 failed =====`);
console.log('MEASURE_GROUP_READ_PASS');
