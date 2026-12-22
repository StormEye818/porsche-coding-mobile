#!/usr/bin/env node
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { extractField } from '../src/schema.js';
import { decodePhysical, decodeRawValue } from '../src/value-codec.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const readJson = (rel) => JSON.parse(readFileSync(join(ROOT, rel), 'utf8'));
let pass = 0;
const ok = (name, condition, detail = '') => {
  assert.ok(condition, `${name}${detail ? ` — ${detail}` : ''}`);
  pass += 1;
  console.log(`  ok   ${name}${detail ? ` — ${detail}` : ''}`);
};

let batch;
try {
  batch = await import('../src/rule-batch-edit.js');
} catch (error) {
  assert.fail(`批量编辑行为模块不可用：${error.message}`);
}

const model = readJson('data/models/9X1/BCM_hinten__BCM_hinten_G1_GT4.json');
const formulas = readJson('data/express-formulas.json').formulas || {};
const itemNamed = (name) => {
  const p = (model.items || []).find((row) => row.lid === 0x04A1 && row.name === name);
  assert.ok(p, `缺少 0x4A1 样本：${name}`);
  const formulaDef = formulas[p.formulaId] || p.formulaDef || null;
  const formulaEnum = formulaDef?.kind === 'TEXTTABLE'
    ? Object.fromEntries((formulaDef.maps || [])
      .filter((m) => m?.label != null)
      .map((m) => [String(m.lower) === String(m.upper)
        ? String(m.lower) : `${m.lower}..${m.upper}`, String(m.label)]))
    : null;
  // This gate exercises physical-value parsing; ownership is covered by
  // verify-model-variant-relations, so keep the fixture at the parse layer.
  return { ...p, formulaDef, enum: p.enum || formulaEnum, ownershipRequired: false };
};
const withBytes = (name, bytes) => {
  const p = itemNamed(name);
  const block = new Array(p.byte + bytes.length).fill(0);
  for (let i = 0; i < bytes.length; i++) block[p.byte + i] = bytes[i];
  return { ...p, currentValue: extractField(block, p) };
};

{
  const angle = withBytes('SollPosDrehHallSp 2', [0x01, 0x68]);
  const speed120 = withBytes('GeschwSchwAusf 1', [0x00, 0x78]);
  const speed80 = withBytes('GeschwSchwAusf 1', [0x00, 0x50]);
  const little = {
    byte: 0, bit: 0, bitsize: 16, highLow: 0,
    formulaDef: {
      kind: 'IDENTICAL', baseDataType: 'A_UINT16', dataType: 'A_UINT16',
      highLow: 0, bitLength: 16, bitMask: 0, codecSupported: true,
    },
  };
  ok('#16 HighLow=1 多字节字段按大端解码 360/120/80，HighLow=0 保持小端',
    decodeRawValue(angle.currentValue, angle).value === 360
      && decodeRawValue(speed120.currentValue, speed120).value === 120
      && decodeRawValue(speed80.currentValue, speed80).value === 80
      && decodePhysical([0x34, 0x12], little).value === 0x1234);
}

{
  const spoiler = withBytes('Sollposition Spoiler', [0xFF, 0xFC]);
  const minTime = withBytes('最小时间按钮', [2]);
  const sportCount = withBytes('运动模式起动次数', [35]);
  const hall = withBytes('参考霍尔效应极性的极性，主驱动', [0]);
  const hallFlap = withBytes('参考霍尔效应极性的极性，活门驱动', [0]);

  const spoilerView = batch.buildRuleBatchControl(spoiler);
  const minTimeView = batch.buildRuleBatchControl(minTime);
  const sportView = batch.buildRuleBatchControl(sportCount);
  const hallView = batch.buildRuleBatchControl(hall);
  const hallFlapView = batch.buildRuleBatchControl(hallFlap);

  ok('#15 数值行按解码后的物理值预填并保留单位',
    spoilerView.kind === 'input' && spoilerView.value === '-4' && spoilerView.unit === '步骤'
      && minTimeView.value === '20' && minTimeView.unit === 'ms'
      && sportView.value === '3500' && sportView.unit === 'ms',
    `spoiler=${spoilerView.value} ${spoilerView.unit}, min=${minTimeView.value} ${minTimeView.unit}, sport=${sportView.value} ${sportView.unit}`);

  ok('#15 TEXTTABLE 下拉使用可逆标签而非数字 key，并按当前标签选中',
    hallView.kind === 'select'
      && JSON.stringify(hallView.options.map((o) => o.value)) === '["否","是"]'
      && hallView.options.find((o) => o.selected)?.value === '否'
      && hallFlapView.kind === 'select'
      && hallFlapView.options.find((o) => o.selected)?.value === '否');

  const changedFromCurrent = (value) => String(value) !== String(hallView.value);
  ok('#15 TEXTTABLE 改回当前标签后清除差异状态',
    hallView.value === '否'
      && changedFromCurrent('是')
      && !changedFromCurrent('否'),
    `current=${hallView.value}`);
}

{
  const spoiler = withBytes('Sollposition Spoiler', [0xFF, 0xFC]);
  const minTime = withBytes('最小时间按钮', [2]);
  const hall = withBytes('参考霍尔效应极性的极性，主驱动', [0]);

  const untouched = batch.collectRuleBatchChanges([
    { p: spoiler, value: '64767', touched: false },
    { p: minTime, value: '0.2', touched: false },
  ]);
  ok('#15 未触碰行不解析、不报值无效、不进入写入列表',
    untouched.changes.length === 0 && untouched.rejected.length === 0);

  const changes = batch.collectRuleBatchChanges([
    { p: spoiler, value: '-4', touched: true },
    { p: minTime, value: '30', touched: true },
    { p: hall, value: '是', touched: true },
  ]);
  ok('#15 触碰后的物理值与 TEXTTABLE 标签可解析为 raw，并与当前 raw 比较',
    changes.rejected.length === 0 && changes.changes.length === 2
      && changes.changes[0].p.name === '最小时间按钮' && changes.changes[0].newVal === 3
      && changes.changes[1].p.name === '参考霍尔效应极性的极性，主驱动'
      && changes.changes[1].newVal === 1);

  const rejected = batch.collectRuleBatchChanges([
    { p: minTime, value: '0.2', touched: true },
  ]);
  ok('#15 仅对已触碰且不可逆的输入报值无效',
    rejected.changes.length === 0 && rejected.rejected.length === 1
      && /值无效/.test(rejected.rejected[0]));
}

{
  const app = readFileSync(join(ROOT, 'src/app.js'), 'utf8');
  const start = app.indexOf('function showRuleBatchEdit');
  const end = app.indexOf('\nasync function readBlocksForItems', start);
  const body = start >= 0 && end > start ? app.slice(start, end) : '';
  ok('#15 批量编辑 UI 已接入共享控件模型与触碰筛选，不再直接预填 raw/校验未触碰行',
    body.includes('buildCodingControl(p)')
      && body.includes('renderCodingControl(control')
      && body.includes('collectRuleBatchChanges(entries)')
      && !body.includes('value="${p.currentValue ?? 0}"'));
}

console.log(`\n===== Issue #15/#16 regression: ${pass} passed / 0 failed =====`);
console.log('ISSUE_15_16_PASS');
