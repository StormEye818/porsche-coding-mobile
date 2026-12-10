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
import { Elm327 } from '../src/elm327.js';
import { MockAdapter } from '../src/mock-adapter.js';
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

console.log('\n[1b] 流控生效判定与地址对回落（ADR-0004）');
{
  const IDENT_BLOCK = Uint8Array.from([0x30, 0x35, 0x30, 0x30, 0x31, 0x38]); // "050018"
  const make = (opts, tx = 0x70D, rx = 0x777) => {
    const m = new MockAdapter({ latencyMs: 0, blocks: { 0xF1A2: IDENT_BLOCK }, ...opts });
    const e = new Elm327(m, { timeoutMs: 1000 });
    const coder = new Coder(e, { tx, rx, ecuName: 'BCM_hinten' });
    return { m, e, coder };
  };
  {
    // 模式 1 被忽略、自定义地址对可用（OBDLink 形态）
    const { m, e, coder } = make({ fcCapability: 'pair' });
    await e.prepareLink();
    await coder.setAddress(0x70D, 0x777, 'BCM_hinten', { family: 'uds' });
    const result = await readModuleIdentity(coder, 'uds', 1000);
    ok('模式1未生效 → 地址对回落收齐身份',
      result.status === 'ok' && result.dsn === '050018', JSON.stringify(result));
    ok('回落标记与回执', result.fallbackTried === true && result.fallbackReceipts?.ok === true);
    ok('会话路径切到 pair', coder.fcPath === 'pair', coder.fcPath);
    const sends = m.txLog.map((s) => String(s).toUpperCase());
    ok('物理寻址下发模式1', sends.includes('ATFCSH70D') && sends.includes('ATFCSM1'));
    ok('STN 适配器先探 STI 再下发模式1',
      sends.indexOf('STI') >= 0 && sends.indexOf('STI') < sends.indexOf('ATFCSM1'));
    ok('回落先清后建地址对',
      sends.includes('STCFCPC') && sends.includes('STCFCPA 70D,777'));
    ok('回落切回模式0让地址对生效',
      sends.lastIndexOf('ATFCSM0') > sends.indexOf('STCFCPA 70D,777'));
    ok('身份读只重试一次', sends.filter((s) => s === '22F1A2').length === 2,
      String(sends.filter((s) => s === '22F1A2').length));
  }
  {
    // 两条路径都不可用、无 ST 扩展：明确归因为适配器能力
    const { m: m2, e, coder } = make({ fcCapability: 'none', stExt: false });
    await e.prepareLink();
    await coder.setAddress(0x70D, 0x777, 'BCM_hinten', { family: 'uds' });
    const result = await readModuleIdentity(coder, 'uds', 1000);
    ok('两条路径都失败返回 truncated', result.status === 'truncated', JSON.stringify(result));
    ok('失败标记回落已尝试', result.fallbackTried === true);
    ok('错误文案归因适配器能力',
      /适配器可能不支持自定义流控/.test(identityReadFailureMessage(result)),
      identityReadFailureMessage(result));
    ok('ST 回执失败不误记 pair 路径', coder.fcPath === 'mode1', coder.fcPath);
    // ★ 适配器门控：非 STN/OBDLink 不得主动下发模式 1（模式 1 只在 OBDLink MX+ 有实车证据）
    const nonStnSends = m2.txLog.map((x) => String(x).toUpperCase());
    ok('非 STN 适配器不下发模式1',
      !nonStnSends.includes('ATFCSM1') && !nonStnSends.some((x) => x.startsWith('ATFCSH')),
      JSON.stringify(nonStnSends.filter((x) => x.startsWith('ATFCS'))));
    ok('非 STN 适配器仍探测 STI', nonStnSends.includes('STI'));
  }
  {
    // 标准 +8 地址：非自定义适配器靠模式0自动规则仍可完整接收
    const { m, e, coder } = make({ fcCapability: 'none', stExt: false }, 0x7E0, 0x7E8);
    await e.prepareLink();
    await coder.setAddress(0x7E0, 0x7E8, 'DME', { family: 'uds' });
    const result = await readModuleIdentity(coder, 'uds', 1000);
    ok('标准地址无回落也能收齐', result.status === 'ok' && result.dsn === '050018');
    ok('标准地址不触发回落',
      !result.fallbackTried
      && m.txLog.filter((s) => String(s).toUpperCase() === '22F1A2').length === 1);
  }
  {
    // 地址对会话中读 VIN：先切模式0，结束后恢复地址对
    const { m, e, coder } = make({ fcCapability: 'pair' });
    await e.prepareLink();
    await coder.setAddress(0x70D, 0x777, 'BCM_hinten', { family: 'uds' });
    coder.fcPath = 'pair';
    const before = m.txLog.length;
    await coder.readVinByObd({ timeoutMs: 120 });
    const after = m.txLog.slice(before).map((s) => String(s).toUpperCase());
    const iClear = after.indexOf('STCFCPC');
    const iMode0 = after.indexOf('ATFCSM0');
    const iVin = after.indexOf('210905');
    ok('功能寻址前切模式0', iClear >= 0 && iMode0 > iClear && iVin > iMode0,
      after.slice(0, 12).join(' | '));
    ok('VIN 后恢复地址对配置', after.slice(Math.max(iVin, 0)).includes('STCFCPA 70D,777'));
  }
}

console.log('\n[2] enterSystem 接线与失败即中止');{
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
