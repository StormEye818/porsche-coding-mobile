#!/usr/bin/env node
/**
 * 模块身份读取离线回归。
 *
 * 复现 Issue #1：22F1A2 首帧声明 9B、实收 6B 时，身份读取必须返回结构化
 * truncated 状态，保留原始错误，并让 enterSystem 中止进入；不得落入
 * `identCmd is not defined`。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Coder } from '../src/coder.js';
import {
  readModuleIdentity,
  identityReadFailureMessage,
} from '../src/module-identity-read.js';

const APP_SRC = readFileSync(new URL('../src/app.js', import.meta.url), 'utf8');
let pass = 0;
const ok = (name, condition, detail = '') => {
  assert.ok(condition, `${name}${detail ? ` — ${detail}` : ''}`);
  pass++;
  console.log(`  ok   ${name}${detail ? ` — ${detail}` : ''}`);
};

const coderWithRaw = (raw) => new Coder({
  mock: false,
  calls: [],
  async cmd(hex) {
    this.calls.push(hex);
    return raw;
  },
}, { tx: 0x70D, rx: 0x777, ecuName: 'BCM_hinten' });

console.log('\n[1] 真实 Coder.uds 回放 22F1A2');
{
  const coder = coderWithRaw([
    '777 10 09 62 F1 A2 30 35 30',
    '777 21 30 31 38',
  ].join('\n'));
  const result = await readModuleIdentity(coder, 'uds', 5000);
  ok('完整多帧返回 ok', result.status === 'ok', JSON.stringify(result));
  ok('完整身份串精确为 050018', result.dsn === '050018', result.dsn);
  ok('完整身份同步写入 coder.identByCmd/lastIdent',
    coder.identByCmd['22F1A2'] === '050018' && coder.lastIdent === '050018');
  ok('只发送一次 22F1A2', coder.elm.calls.join(',') === '22F1A2', coder.elm.calls.join(','));
}
{
  const coder = coderWithRaw('777 10 09 62 F1 A2 30 35 30');
  const result = await readModuleIdentity(coder, 'uds', 5000);
  ok('Issue #1 首帧半包返回 truncated', result.status === 'truncated', JSON.stringify(result));
  ok('截断声明 9B / 实收 6B',
    result.error?.expected === 9 && result.error?.received === 6,
    JSON.stringify(result.error));
  ok('截断保留原始首帧', result.error?.raw === '777 10 09 62 F1 A2 30 35 30');
  ok('截断不伪造身份串，也不污染 coder 身份缓存',
    result.dsn === '' && !coder.lastIdent && Object.keys(coder.identByCmd).length === 0);
  const message = identityReadFailureMessage(result);
  ok('截断错误文案保留真实根因',
    /22F1A2/.test(message) && /多帧应答被截断/.test(message) && /声明 9/.test(message)
      && /实收 6/.test(message),
    message);
}
{
  const coder = coderWithRaw('NO DATA');
  const result = await readModuleIdentity(coder, 'uds', 5000);
  ok('空应答返回 empty', result.status === 'empty', JSON.stringify(result));
  ok('空应答不污染身份缓存',
    coder.identByCmd['22F1A2'] == null && !coder.lastIdent);
  ok('空应答文案不误报截断',
    /未返回有效数据/.test(identityReadFailureMessage(result))
      && !/多帧应答被截断/.test(identityReadFailureMessage(result)),
    identityReadFailureMessage(result));
}

console.log('\n[2] enterSystem 接线与失败即中止');
{
  ok('app.js 导入生产身份读取函数',
    /import\s*\{[^}]*readModuleIdentity[^}]*\}\s*from\s*'\.\/module-identity-read\.js'/.test(APP_SRC));
  ok('app.js 使用 enterFamily 调用生产身份读取函数',
    /readModuleIdentity\(coder,\s*enterFamily/.test(APP_SRC));
  ok('身份读取非 ok 时立即返回 false',
    /if\s*\(\s*identityRead\.status\s*!==\s*'ok'\s*\)\s*\{[\s\S]*?return false;/.test(APP_SRC));
  ok('旧块内 identCmd 越界引用已移除',
    !/const identCmd = enterFamily === 'kwp' \? '1A9F' : '22F1A2';/.test(APP_SRC)
      && !/未返回识别帧（\$\{identCmd\}）/.test(APP_SRC));
}

console.log(`\n===== result: ${pass} passed / 0 failed =====`);
