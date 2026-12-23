#!/usr/bin/env node
/** Prewarm the global F-05 runtime proof as soon as manual/auto model selection resolves a platform. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { platformForModel } from '../src/seedkey-nonasap.js';

const app = readFileSync(new URL('../src/app.js', import.meta.url), 'utf8');
let pass = 0;
function ok(name, condition, detail = '') {
  assert.ok(condition, `${name}${detail ? ` — ${detail}` : ''}`);
  pass += 1;
  console.log(`  ok   ${name}${detail ? ` — ${detail}` : ''}`);
}
function slice(startText, endText) {
  const start = app.indexOf(startText);
  const end = start >= 0 ? app.indexOf(endText, start + startText.length) : -1;
  return start >= 0 && end > start ? app.slice(start, end) : '';
}
function before(body, first, second) {
  const a = body.indexOf(first);
  const b = body.indexOf(second);
  return a >= 0 && b > a;
}

console.log('\n[1] 平台落定后的后台预热助手');
{
  const helper = slice('function prewarmRuntimeWriteProofForModel(', 'function writeProfileFor(');
  ok('助手先解析平台，无平台证据时不启动',
    helper.includes('const platform = platformForModel(modelLabel)')
      && helper.includes('if (!platform) return false'));
  ok('981 Cayman 能立即解析 9X1；无平台车型不触发',
    platformForModel('Cayman（981）') === '9X1'
      && platformForModel('不存在的车型') === null);
  ok('助手使用当前进程的唯一 Promise 且不持久化',
    helper.includes('if (!runtimeWriteProofPromise)')
      && !/localStorage|sessionStorage|indexedDB/i.test(helper));
  ok('助手 fire-and-forget 启动证明，不阻塞当前选择',
    helper.includes('void ensureRuntimeWriteProof()')
      && !/await ensureRuntimeWriteProof\(/.test(helper));
  ok('启动日志写明平台和后台性质',
    /平台 \$\{platform\} 已确定：后台启动写流运行证明/.test(helper));
}

console.log('\n[2] 手工选择与自动识别共用同一预热入口');
{
  const manual = slice("    case 'model':\n", "    case 'sys': {");
  ok('手工选择车型设置 currentModel 后立即预热',
    before(manual, 'currentModel = it.raw.label;', 'prewarmRuntimeWriteProofForModel(currentModel);')
      && manual.includes('prewarmRuntimeWriteProofForModel(currentModel);'));

  const auto = slice('function pushModel(m) {', "$('searchIn').oninput = renderNav;");
  ok('自动识别车型经 pushModel 落定后立即预热',
    before(auto, 'currentModel = m.label;', 'prewarmRuntimeWriteProofForModel(currentModel);')
      && auto.includes('prewarmRuntimeWriteProofForModel(currentModel);'));

  const loadAll = slice('async function loadAll() {', 'loadAll().then');
  ok('不把预热提前到 loadAll，避免争抢首屏加载',
    !/prewarmRuntimeWriteProofForModel|ensureRuntimeWriteProof\(/.test(loadAll));
}

console.log('\n[3] 写资格仍然 fail-closed');
{
  const enter = slice('async function enterSystem(sys) {', 'async function onSelect(it) {');
  ok('enterSystem 仍等待证明完成后才生成写资格 profile',
    before(enter, 'await ensureRuntimeWriteProof();',
      'coder.diagProfile = writeProfileFor(sys, currentModel, addr, familyOfItems(items));'));
  ok('预热不绕过真实连接/发布闸',
    helperContainsWriteReleaseOff(app)
      && !/prewarmRuntimeWriteProofForModel[\s\S]{0,500}writeRelease\s*=\s*true/.test(app));
}

function helperContainsWriteReleaseOff(src) {
  return /this\.writeRelease = false/.test(readFileSync(new URL('../src/coder.js', import.meta.url), 'utf8'))
    && /this\.specialWriteRelease = false/.test(readFileSync(new URL('../src/coder.js', import.meta.url), 'utf8'))
    && /this\.programmingWriteRelease = false/.test(readFileSync(new URL('../src/coder.js', import.meta.url), 'utf8'));
}

console.log(`\n===== 写流证明预热门禁：${pass} 通过 / 0 失败 =====`);
