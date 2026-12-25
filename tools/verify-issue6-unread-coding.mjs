#!/usr/bin/env node
/** Issue #6：读取失败的编码字段必须保持未读且禁止基于默认值写入。 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildCodingControl, collectRuleBatchChanges, renderCodingControl,
} from '../src/rule-batch-edit.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
let passed = 0;
const ok = (name, condition, detail = '') => {
  assert.ok(condition, `${name}${detail ? ` — ${detail}` : ''}`);
  passed += 1;
  console.log(`  ok   ${name}${detail ? ` — ${detail}` : ''}`);
};

const enumField = {
  name: '国家代码', kind: 'enum', enum: { 0: '否', 1: '是' },
  byte: 0, bit: 0, bitsize: 1, min: 0, max: 1,
};
const unread = buildCodingControl({ ...enumField });
ok('未读取枚举不再默认选中第一个值',
  unread.kind === 'select' && unread.unread === true && unread.disabled === true
    && unread.value === '' && unread.options[0]?.label === '未读（不可用）'
    && unread.options.filter((x) => x.selected).length === 1
    && unread.options[0].selected === true
    && !unread.options.some((x) => x.label === '否' && x.selected),
  JSON.stringify(unread));

const unreadHtml = renderCodingControl(unread, {
  className: 'ruleVal', groupClass: 'ruleInput', dataIdx: 0, dataTouched: true,
});
ok('未读枚举渲染为禁用占位项而非“否”',
  unreadHtml.includes('<option value="" selected disabled>未读（不可用）</option>')
    && unreadHtml.includes('<select') && unreadHtml.includes(' disabled>')
    && !unreadHtml.includes('<option value="否" selected'), unreadHtml);

const read = buildCodingControl({ ...enumField, currentValue: 0 });
ok('成功读取的枚举保持原选项逻辑',
  read.unread === false && read.disabled === false
    && read.options.find((x) => x.selected)?.label === '否');

const numeric = { name: '车内灯调光限制值', kind: 'number', byte: 0, bit: 0, bitsize: 8, min: 0, max: 100 };
const unreadNumeric = buildCodingControl({ ...numeric });
const unreadNumericHtml = renderCodingControl(unreadNumeric, { className: 'ruleVal' });
ok('未读数值输入为空、禁用并带明确占位',
  unreadNumeric.unread === true && unreadNumeric.disabled === true
    && unreadNumeric.value === '' && unreadNumericHtml.includes('placeholder="未读（不可用）"')
    && unreadNumericHtml.includes('disabled'), unreadNumericHtml);

const { changes, rejected } = collectRuleBatchChanges([
  { p: { ...enumField }, value: '否', touched: true },
]);
ok('即使绕过禁用控件，未读字段也禁止写入',
  changes.length === 0 && rejected.length === 1
    && rejected[0].includes('当前值未读取/不可用，禁止基于默认值写入'),
  JSON.stringify({ changes, rejected }));

const app = readFileSync(join(ROOT, 'src/app.js'), 'utf8');
ok('按需读取失败会清空字段投影，并提供显式重试和整组不可用写入闸',
  app.includes("import { applyCodingFieldValues, readCodingBlocks } from './coding-read-session.js';")
    && app.includes('applyCodingFieldValues(items,')
    && app.includes("await readBlocksForItems(items, { retryMissing: true });")
    && app.includes('const unreadCount = controls.filter((control) => control.unread).length;')
    && app.includes("unreadCount === controls.length ? ' disabled' : ''"), 'app.js');

console.log(`\n===== Issue #6 unread coding controls: ${passed} passed / 0 failed =====`);
console.log('ISSUE6_UNREAD_CODING_PASS');
