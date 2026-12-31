#!/usr/bin/env node
/**
 * Issue #39：蓝牙断连重连后旧模块页上下文失效处理与退出日志模块名一致性。
 *
 * - 重连新建 Coder 默认 ecuName='DME'，退出日志必须优先取当前模块页标题；
 * - 连接自检重建后旧模块页退回系统列表并提示重新进入，不自动重进、不发退出会话帧；
 * - 读/清故障码前必须校验模块上下文，失效时提示重新进入模块；
 * - 连接失效与既有 fail-closed 边界保持不变。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const app = readFileSync(join(ROOT, 'src/app.js'), 'utf8');

let passed = 0;
function ok(name, condition, detail = '') {
  assert.ok(condition, `${name}${detail ? ` — ${detail}` : ''}`);
  passed += 1;
  console.log(`  ok   ${name}${detail ? ` — ${detail}` : ''}`);
}

function slice(startMarker, endMarker) {
  const start = app.indexOf(startMarker);
  assert.ok(start >= 0, `找不到起始标记：${startMarker}`);
  if (!endMarker) return app.slice(start);
  const end = app.indexOf(endMarker, start + startMarker.length);
  assert.ok(end > start, `找不到结束标记：${endMarker}`);
  return app.slice(start, end);
}

function before(body, first, second) {
  const i = body.indexOf(first);
  const j = body.indexOf(second);
  return i >= 0 && j > i;
}

console.log('\n[1] 退出日志模块名优先取当前模块页，不依赖重建后的默认 coder.ecuName');
{
  const exitBody = slice('function exitSystem()', 'let currentBlocks = {};');
  ok('退出日志优先取栈顶当前模块页标题并保留模块显示名回退',
    /\[\.\.\.stack\]\.reverse\(\)\.find\(\(s\) => s\.level === 'sys'\)/.test(exitBody)
      && /const name = sysEntry\?\.title \|\| currentModuleLabel \|\| coder\?\.ecuName \|\| '模块'/.test(exitBody));
  ok('退出日志不再仅使用 coder.ecuName（重连默认 DME 会误报）',
    !/const name = coder\?\.ecuName \|\| '模块';/.test(exitBody));
  ok('进入模块记录当前模块显示名',
    /currentModuleLabel = sys\.label \|\| currentModuleReadName;/.test(app));
  const resetBody = slice('function resetModuleReadSessionState', 'function invalidateConnectionReadSession');
  ok('重置模块读取会话时清空模块显示名', /currentModuleLabel = '';/.test(resetBody));
}

console.log('\n[2] 重连后旧模块页退回系统列表并提示重新进入，不自动重进、不发帧');
{
  const helperBody = slice('function leaveStaleModulePageAfterReconnect()', '// ---------- ① 连接 ----------');
  ok('旧模块页从第一个 sys 层截断并重绘系统列表',
    /const idx = stack\.findIndex\(\(s\) => s\.level === 'sys'\)/.test(helperBody)
      && /stack = stack\.slice\(0, idx\)/.test(helperBody)
      && /renderNav\(\)/.test(helperBody));
  ok('提示用户重新进入模块',
    /请重新进入模块/.test(helperBody) && /连接已重建/.test(helperBody));
  ok('清理旧模块页不调用 exitSystem、不发退出会话帧、不自动重进模块',
    !/exitSystem\s*\(/.test(helperBody)
      && !/coder\.(uds|read|enter|setAddress)\s*\(/.test(helperBody)
      && !/enterSystem\s*\(/.test(helperBody));
  const doctorBody = slice("$('btnDoctor').onclick", '// ★ 系统扫描');
  ok('连接自检重建 Coder 后清理失效模块页',
    /if \(moduleReadInvalidated\) leaveStaleModulePageAfterReconnect\(\);/.test(doctorBody)
      && /moduleReadInvalidated/.test(doctorBody.slice(doctorBody.indexOf("$('btnDoctor').onclick") + 1)));
  ok('连接失效仍清空会话上下文并保持失效标记',
    /resetModuleReadSessionState\(\{ invalidate: hadModule \}\)/.test(slice('function invalidateConnectionReadSession()', 'function moduleReadContextValid()'))
      && /moduleReadInvalidated = Boolean\(invalidate\)/.test(app));
}

console.log('\n[3] 读/清故障码前校验模块上下文，失效时 fail-closed 并提示重新进入');
{
  const readBody = slice("$('xReadDtc').onclick", "$('xClearDtc').onclick");
  ok('读故障码在建立会话前校验模块上下文',
    before(readBody, 'if (!moduleReadContextValid())', "coder.enterSessionFor('ident')")
      && /请退出并重新进入模块后再读取故障码/.test(readBody));
  const clearBody = slice("$('xClearDtc').onclick", "} else if (kind === 'program')");
  ok('清故障码在写域检查与建立会话前校验模块上下文',
    before(clearBody, 'if (!moduleReadContextValid())', "coder.assertWriteRelease('清除故障码', null, WRITE_DOMAIN.SPECIAL)")
      && before(clearBody, 'if (!moduleReadContextValid())', "coder.enterSessionFor('ident')")
      && /请退出并重新进入模块后再清除故障码/.test(clearBody));
  ok('模块上下文有效性仍绑定 coder/epoch/model/module/tx/rx',
    /function moduleReadContextValid\(\)[\s\S]*?moduleReadContext\.coder === coder[\s\S]*?moduleReadContext\.epoch === connectionEpoch[\s\S]*?moduleReadContext\.model === currentModel[\s\S]*?moduleReadContext\.module === currentModuleReadName[\s\S]*?moduleReadContext\.tx === coder\.tx[\s\S]*?moduleReadContext\.rx === coder\.rx/.test(app));
}

console.log(`\n===== Issue #39 重连模块上下文：${passed} 通过 / 0 失败 =====`);
console.log('ISSUE39_RECONNECT_MODULE_CONTEXT_PASS');
