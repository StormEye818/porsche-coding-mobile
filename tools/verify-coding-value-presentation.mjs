#!/usr/bin/env node
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  validateCodingInput,
  validateCodingTarget,
  describeCodingValue,
} from '../src/coding-value.js';
import {
  describeDisplayUnit,
  describeParameterUnit,
} from '../src/value-presentation.js';
import {
  buildRuleBatchControl,
  collectRuleBatchChanges,
  renderCodingControl,
} from '../src/rule-batch-edit.js';
import { decodeValue } from '../src/schema.js';
import { Coder } from '../src/coder.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const readJson = (rel) => JSON.parse(readFileSync(join(ROOT, rel), 'utf8'));
let pass = 0;
const ok = (name, condition, detail = '') => {
  assert.ok(condition, `${name}${detail ? ` — ${detail}` : ''}`);
  pass += 1;
  console.log(`  ok   ${name}${detail ? ` — ${detail}` : ''}`);
};

const formulas = readJson('data/express-formulas.json').formulas || {};
const model = readJson('data/models/9X1/BCM_hinten__BCM_hinten_G1_GT4.json');
const withFormula = (name) => {
  const p = (model.items || []).find((row) => row.name === name);
  assert.ok(p, `缺少样本：${name}`);
  return { ...p, formulaDef: formulas[p.formulaId] || p.formulaDef || null };
};

const speed = withFormula('后刮水器极限速度');
const steps = withFormula('Sollposition Spoiler');
const minTime = withFormula('最小时间按钮');
const hall = withFormula('参考霍尔效应极性的极性，主驱动');
const missingRange = {
  ...speed,
  physicalMin: null,
  physicalMax: null,
  formulaDef: { ...speed.formulaDef, lower: null, upper: null },
};

{
  ok('明确同义单位规范显示而不换算数值',
    describeDisplayUnit('秒').unit === 's'
      && describeDisplayUnit('千米每小时').unit === 'km/h'
      && describeDisplayUnit('（单位：欧姆）').unit === 'Ω');
  ok('脏单位文本不冒充单位符号',
    describeDisplayUnit('最低').state === 'unrecognized'
      && describeDisplayUnit('编号').state === 'unrecognized'
      && describeDisplayUnit('泄漏诊断的有效参考电流测量可用').state === 'unrecognized'
      && describeDisplayUnit('0.5h').state === 'unrecognized'
      && describeDisplayUnit('HS').state === 'unrecognized'
      && describeDisplayUnit('NUM').state === 'unrecognized');
  ok('已审核的常用写法规范显示且保留美制英制区别',
    describeDisplayUnit('升/小时').unit === 'L/h'
      && describeDisplayUnit('ml').unit === 'mL'
      && describeDisplayUnit('l/100km').unit === 'L/100 km'
      && describeDisplayUnit('mpg（美制）').unit === 'mpg (US)'
      && describeDisplayUnit('mpg（英制）').unit === 'mpg (UK)'
      && describeDisplayUnit('us').unit === 'µs');
  const dimensionless = { ...speed, unitState: 'dimensionless', unit: '' };
  ok('明确无量纲不追加单位或单位缺失提示',
    describeParameterUnit(dimensionless).state === 'dimensionless');
}

{
  const view = describeCodingValue(speed, 60);
  ok('物理值显示常用单位与物理定义范围',
    view.display === '120 km/h'
      && view.range.text === '范围 0–200 km/h'
      && view.rawRange.text === '范围 0–255' && !view.rawRange.text.includes('待识别'),
    `${view.display}; ${view.range.text}; ${view.rawRange.text}`);
  ok('长单位文本不会因长度被静默丢弃',
    decodeValue({
      ...speed,
      unit: '（单位：欧姆）',
      formulaDef: { ...speed.formulaDef, unit: '（单位：欧姆）' },
    }, 60).endsWith('Ω'));
  ok('有公式定义边界时无需依赖预制字段即可展示范围',
    describeCodingValue({ ...speed, physicalMin: null, physicalMax: null }, 60).range.text
      === '范围 0–200 km/h');
  ok('步骤作为可证明单位保留',
    buildRuleBatchControl({ ...steps, currentValue: -4 }).unit === '步骤');
  const wideRaw = {
    name: '宽原始字段', kind: 'raw', bitsize: 64, min: 0,
    max: 18446744073709551615n,
  };
  const wideView = describeCodingValue(wideRaw, null);
  ok('大整数原始范围使用位宽紧凑显示',
    wideView.rawRange.text === '范围 0–2^64-1（8 字节）'
      && wideView.rawRange.text.length < 40);
}

{
  const view = describeCodingValue(missingRange, 60);
  ok('缺失物理范围明确提示且不拿原始范围冒充',
    view.range.text === '范围未提供' && view.rawRange.text === '范围 0–255');
  const missingControl = buildRuleBatchControl({ ...missingRange, currentValue: 60 });
  ok('物理范围缺失时原生 min/max 不回落为原始范围',
    missingControl.min === '' && missingControl.max === '');
  const unknown = { ...speed, unit: '最低' };
  unknown.formulaDef = { ...speed.formulaDef, unit: '最低' };
  ok('无法识别的单位状态不影响合法值写入',
    validateCodingInput(unknown, '120').ok
      && describeCodingValue(unknown, 60).display.includes('单位待识别'));
}

{
  const accepted = validateCodingInput(speed, '120');
  const tooHigh = validateCodingInput(speed, '201');
  ok('物理输入先按公式无损换算再检查定义范围',
    accepted.ok && accepted.rawValue === 60 && accepted.display === '120 km/h');
  ok('超出物理定义范围时返回带单位的统一拒绝',
    !tooHigh.ok && tooHigh.code === 'physical-range'
      && tooHigh.message.includes('范围 0–200 km/h')
      && tooHigh.message.includes('201 km/h'));
  ok('非数字输入返回 invalid-number',
    validateCodingInput(speed, 'abc').code === 'invalid-number');
  ok('缺少范围时合法物理输入仍可转换',
    validateCodingInput(missingRange, '250').ok);
}

{
  const target = validateCodingTarget(speed, 101);
  ok('底层原始目标值重新解码后同样按物理范围拒绝',
    !target.ok && target.code === 'physical-range'
      && target.message.includes('202 km/h'));
  ok('底层合法原始目标值通过回环与范围检查',
    validateCodingTarget(speed, 60).ok);
  const rawOnly = {
    name: '原始八位字段', kind: 'number', bitsize: 8, min: 0, max: 255,
    byte: 0, bit: 0,
  };
  ok('无公式字段只按原始范围校验',
    validateCodingTarget(rawOnly, 255).ok
      && validateCodingTarget(rawOnly, 256).code === 'raw-representability');
  const unsupported = {
    ...speed, name: '不支持公式字段', codecSupported: false,
  };
  ok('公式未闭合时返回 unsupported-codec',
    validateCodingInput(unsupported, '120').code === 'unsupported-codec');
}

{
  const probe = Object.create(Coder.prototype);
  probe.diagProfile = { verified: true };
  probe.resolveSession = () => ({});
  probe.assertWriteRelease = () => {};
  let enteredTransaction = 0;
  probe._say = () => { enteredTransaction += 1; };
  await assert.rejects(
    () => probe._applyChangeInner({ ...speed, ownershipRequired: false }, 101, { dryRun: false }),
    /超出物理定义范围.*0–200 km\/h/,
  );
  ok('Coder 在进入会话与发帧前拒绝越界物理目标', enteredTransaction === 0);
}

{
  const { changes, rejected } = collectRuleBatchChanges([
    { p: { ...speed, currentValue: 60 }, value: '202', touched: true },
    { p: speed, value: '120', touched: false },
  ]);
  ok('批量写入对已触碰越界行使用与单条相同的物理范围拒绝',
    changes.length === 0 && rejected.length === 1
      && rejected[0].includes('范围 0–200 km/h'));
  const enumCheck = validateCodingInput({ ...hall, kind: 'enum' }, '是');
  ok('TEXTTABLE 标签不套用数值物理范围',
    enumCheck.ok && enumCheck.rawValue === 1);
  const control = buildRuleBatchControl({ ...speed, currentValue: 60 });
  ok('批量控制模型提供规范化单位、范围和当前显示',
    control.unit === 'km/h' && control.rangeText === '范围 0–200 km/h'
      && control.currentDisplay === '120 km/h'
      && control.min === 0 && control.max === 200);

  const detailHtml = renderCodingControl(control, {
    id: 'pVal', groupClass: 'pdInputGroup', unitClass: 'pdUnit',
    unitId: 'pValUnit', describedBy: 'pValRange pValUnit',
    style: 'flex:1;min-width:0',
  });
  const inputEnd = detailHtml.indexOf('>');
  const unitStart = detailHtml.indexOf('<span id="pValUnit"');
  ok('共享控件把单位放在输入框外，并关联范围与单位描述',
    detailHtml.startsWith('<span class="pdInputGroup"><input id="pVal" class="codingControl"')
      && inputEnd > 0 && unitStart > inputEnd
      && detailHtml.includes('aria-describedby="pValRange pValUnit"')
      && detailHtml.includes('<span id="pValUnit" class="pdUnit">km/h</span>'));

  const hallFormula = formulas[hall.formulaId] || hall.formulaDef || null;
  const hallEnum = Object.fromEntries((hallFormula?.maps || [])
    .filter((m) => m?.label != null)
    .map((m) => [String(m.lower) === String(m.upper)
      ? String(m.lower) : `${m.lower}..${m.upper}`, String(m.label)]));
  const enumControl = buildRuleBatchControl({
    ...hall, kind: 'enum', currentValue: 0, formulaDef: hallFormula, enum: hallEnum,
  });
  const batchHtml = renderCodingControl(enumControl, {
    className: 'ruleVal', groupClass: 'ruleInput', ariaLabel: hall.name,
    describedBy: 'ruleValRange0', dataIdx: 0, dataTouched: true,
  });
  ok('共享控件为枚举生成相同的下拉选择器并保留批量元数据',
    batchHtml.startsWith('<span class="ruleInput"><select class="ruleVal codingControl"')
      && batchHtml.includes('class="ruleVal codingControl"')
      && batchHtml.includes('data-idx="0" data-touched="0"')
      && batchHtml.includes('aria-label=')
      && batchHtml.includes('aria-describedby="ruleValRange0"')
      && batchHtml.includes('<option value="否"'));
}

{
  const app = readFileSync(join(ROOT, 'src/app.js'), 'utf8');
  const css = readFileSync(join(ROOT, 'index.html'), 'utf8');
  const coder = readFileSync(join(ROOT, 'src/coder.js'), 'utf8');
  const syncScript = readFileSync(join(ROOT, 'scripts/sync.mjs'), 'utf8');
  const batch = app.slice(app.indexOf('function showRuleBatchEdit'),
    app.indexOf('\nasync function readBlocksForItems', app.indexOf('function showRuleBatchEdit')));
  const detailStart = app.indexOf('function renderParamDetail');
  const detail = app.slice(detailStart, app.indexOf('\nfunction showParam', detailStart));
  const legacy = app.slice(app.indexOf('function showParam'), app.indexOf('\nasync function doWrite'));
  const shared = readFileSync(join(ROOT, 'src/rule-batch-edit.js'), 'utf8');
  ok('批量行按标题、范围、输入框和右侧单位排版',
    batch.includes('class="ruleName"') && batch.includes('class="ruleRange"')
      && batch.includes('class="ruleControl"')
      && batch.indexOf('class="ruleRange"') < batch.indexOf('class="ruleControl"')
      && batch.includes("unitClass: 'ruleUnit'")
      && shared.includes("codingUnit"));
  ok('窄屏将范围移至下一行而不隐藏单位',
    /@media \(max-width:640px\)/.test(css)
      && css.includes('.ruleRange{grid-column:1 / -1;grid-row:2')
      && css.includes('.ruleUnit{'));
  ok('单条按钮、批量收集和 Coder 写入边界共用统一校验',
    app.includes('validateCodingInput(p, raw)')
      && readFileSync(join(ROOT, 'src/rule-batch-edit.js'), 'utf8')
        .includes('validateCodingInput(p, value)')
      && coder.includes('validateCodingTarget(p, value)'));
  ok('详情、批量与旧版详情共用同一控件模型和渲染器',
    detail.includes('buildCodingControl(p)') && detail.includes('renderCodingControl(control')
      && batch.includes('buildCodingControl(p)') && batch.includes('renderCodingControl(control')
      && legacy.includes('buildCodingControl(p)') && legacy.includes('renderCodingControl(control'));
  ok('共享渲染器统一处理无障碍关联、单位后缀与禁用状态',
    shared.includes('aria-describedby="${escapeHtml(describedBy)}"')
      && shared.includes("control.unitState === 'known'")
      && shared.includes("control.unitState === 'unrecognized'")
      && shared.includes("control.disabled ? 'disabled'"));
  ok('三项交互共用同一范围与单位来源',
    batch.includes('control.rangeText') && batch.includes("unitClass: 'ruleUnit'")
      && detail.includes("describedBy") && detail.includes("unitId: 'pValUnit'")
      && legacy.includes("unitId: 'legacyPValUnit'"));
  ok('产物同步清单包含新显示模型依赖',
    syncScript.includes("'value-presentation.js'")
      && syncScript.includes('VALUE_PRESENTATION_DST'));
}

console.log(`\n===== 编码物理值单位与范围: ${pass} passed / 0 failed =====`);
console.log('CODING_VALUE_PRESENTATION_PASS');

