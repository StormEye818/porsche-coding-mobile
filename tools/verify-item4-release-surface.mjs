#!/usr/bin/env node
/** Verify item-4 source mapping and real UI-to-frame release surface. */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  describeActuatorCard, featureFramesFor,
} from '../src/schema.js';
import {
  filterMeasuresForContext, formatMeasureRequest, groupMeasuresByRead, paginateMeasures,
} from '../src/measure-page.js';
import { filterActuatorsForContext } from '../src/actuator-context.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const read = (rel) => readFileSync(join(ROOT, rel));
const readJson = (rel) => JSON.parse(read(rel).toString('utf8'));
const sha = (buf) => createHash('sha256').update(buf).digest('hex');
const evidence = readJson('docs/audits/2026-12-24-item4-release-surface-evidence.json');

let pass = 0;
const ok = (name, cond, detail = '') => {
  assert.ok(cond, `${name}${detail ? ` — ${detail}` : ''}`);
  pass += 1;
  console.log(`  ok   ${name}${detail ? ` — ${detail}` : ''}`);
};

ok('同步脚本、App、功能目录和生成器契约哈希可复算',
  Object.entries(evidence.sourceArtifacts).every(([rel, digest]) => sha(read(rel)) === digest));

const s = evidence.summary;
// 账本口径 = 可发布面（git 跟踪的 data 或可由跟踪压缩源还原的 data）；
// 机器本地 ignored 离线产物（coverage-audit / module-disposition-252 等 2 项）
// 计入 localOnlyAbsent，不使快照随本机是否生成过离线中间件而漂移。
ok('顶层账本 47/19/8/20（本地产物未生成 2），未登记 0、幽灵 0',
  s.topJson === 47 && s.appFetched === 19 && s.viaCatalog === 8
    && s.compiledOrOffline === 20 && s.localOnlyAbsent === 2
    && s.unregistered === 0 && s.ghost === 0);
ok('data 与 www/data 的 4432 个 JSON 逐字节一致',
  s.syncFiles === 4432 && s.identical === 4432 && s.missing === 0
    && s.differing === 0 && s.extra === 0 && s.wwwFiles === 4432);
ok('每条运行时来源均有消费者、生成器/入库来源和双端相同哈希',
  evidence.sources.length === 47 && evidence.sources.every((row) =>
    row.byteIdentical === true && row.dataSha256 === row.wwwSha256
      && row.consumer && Array.isArray(row.generators) && row.generators.length > 0
      && row.uiDesignCountedAsReferenceBehavior === false));
ok('三个动态目录族覆盖测量、执行器与模型文件',
  evidence.dynamicSources.length === 3
    && evidence.dynamicSources.find((x) => x.id === 'measure-platform')?.count === 14
    && evidence.dynamicSources.find((x) => x.id === 'actuator-platform')?.count === 8
    && evidence.dynamicSources.find((x) => x.id === 'models')?.count === 4363
    && evidence.dynamicSources.every((x) => x.byteIdentical === true));
ok('UI 设计不计作参考行为，自有增强账本仍为 8 条',
  s.uiDesignCountedAsReferenceBehavior === 0 && s.ownDesignInventory === 8);

/* Real measurement page -> card -> final request frame. */
const measure = readJson('data/measure.json');
const mRows = filterMeasuresForContext(measure.params, {
  platform: '9X1', modules: ['ACC3'], selectedVariants: { ACC3: 'ACC3_BaseSys' },
});
assert.ok(mRows.length > 0);
const page = paginateMeasures(mRows, 0, 30);
const mGroup = groupMeasuresByRead([page.rows[0].item])[0];
const mFrame = featureFramesFor('measure', page.rows[0].item)[0];
ok('测量页真实记录可成卡并生成最终读取帧',
  page.rows.length > 0 && page.rows[0].item.id && page.rows[0].item.name
    && mFrame && mFrame === formatMeasureRequest(mGroup).replace(/\s+/g, ''),
  `${page.rows[0].item.name} → ${mFrame}`);

/* Real enabled actuator record -> context filter -> card -> final frame. */
const actuatorDoc = readJson('data/actuator.json');
const actuator = actuatorDoc.items.find((item) => item.driveDisabled !== true
  && Array.isArray(item.runtimeModules) && item.runtimeModules.length > 0
  && featureFramesFor('actuator', item).length > 0);
assert.ok(actuator);
const actuatorModule = String(actuator.runtimeModules[0]).split('/')[1];
const actuatorRows = filterActuatorsForContext(actuatorDoc.items, {
  documentPlatform: actuatorDoc.platform, platform: actuatorDoc.platform,
  modules: [actuatorModule], selectedVariants: [actuatorModule],
});
const actuatorFrame = featureFramesFor('actuator', actuator)[0];
const actuatorCard = describeActuatorCard(actuator);
ok('执行器页真实记录可成卡并生成最终 IO 帧',
  actuatorRows.includes(actuator) && /^2F|^31/.test(actuatorFrame)
    && actuatorCard && ['2F', '31'].includes(actuatorCard.form)
    && typeof actuatorCard.line === 'string' && actuatorCard.line.length > 0,
  `${actuator.name} → ${actuatorFrame}`);

/* Routine template can produce a static frame, but no special feature is executable. */
const routines = readJson('data/routine-templates.json');
const routine = routines.items.find((item) => item.params === ''
  && featureFramesFor('routine', item).length > 0);
assert.ok(routine);
const routineFrame = featureFramesFor('routine', routine)[0];
const specialMap = readJson('data/special-function-map.json');
ok('例程模板可显示并计算 31 帧，但特殊功能仍 0 可执行/0 映射',
  /^31/.test(routineFrame) && specialMap.mapped === 0
    && readJson('data/function-sequences.json').executable === 0,
  `${routine.routineId}/${routine.sub} → ${routineFrame}`);

console.log(`\nITEM4_RELEASE_SURFACE_PASS count=${pass}`);
