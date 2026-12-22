#!/usr/bin/env node
/** #25: coding / special / programming write-release domains stay isolated. */
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { Coder, WRITE_DOMAIN } from '../src/coder.js';
import { Elm327 } from '../src/elm327.js';
import { MockAdapter } from '../src/mock-adapter.js';

let pass = 0;
function ok(name, condition, detail = '') {
  assert.ok(condition, `${name}${detail ? ` — ${detail}` : ''}`);
  pass += 1;
  console.log(`  ok   ${name}${detail ? ` — ${detail}` : ''}`);
}

const realElm = () => {
  const calls = [];
  return {
    mock: false,
    calls,
    async cmd(hex) {
      calls.push(hex);
      return /^AT/.test(hex) ? 'OK' : 'NO DATA';
    },
  };
};
const coder = (elm = realElm()) => new Coder(elm, {
  tx: 0x7e0, rx: 0x7e8, ecuName: '写域门禁', verbose: false,
});
const reset = (c) => {
  c.writeRelease = false;
  c.specialWriteRelease = false;
  c.programmingWriteRelease = false;
  return c;
};
const denied = (fn, pattern = /写发布闸/) => {
  let error = null;
  try { fn(); } catch (e) { error = e; }
  return error != null && pattern.test(String(error.message || error));
};
const frames = (elm) => elm.calls.filter((x) => !/^AT/i.test(x));

console.log('\n[1] 默认开关与兼容命名');
{
  const c = coder();
  ok('WRITE_DOMAIN 显式区分 coding / special / programming',
    WRITE_DOMAIN.CODING === 'coding' && WRITE_DOMAIN.SPECIAL === 'special'
      && WRITE_DOMAIN.PROGRAMMING === 'programming');
  ok('三个真实传输写发布开关默认全部 false',
    c.writeRelease === false && c.specialWriteRelease === false
      && c.programmingWriteRelease === false);
  const srcDir = new URL('../src/', import.meta.url);
  const offenders = readdirSync(srcDir)
    .filter((name) => name.endsWith('.js'))
    .filter((name) => /\.(?:writeRelease|specialWriteRelease|programmingWriteRelease)\s*=\s*true\b/.test(
      readFileSync(new URL(name, srcDir), 'utf8')));
  ok('产品 src/ 不自动打开任何写发布开关', offenders.length === 0, offenders.join(',') || '0 处');
}

console.log('\n[2] 分域矩阵与交叉拒绝');
{
  const c = reset(coder());
  c.writeRelease = true;
  ok('writeRelease=true 只放行 coding 写服务',
    !denied(() => c.assertWriteRelease('2E', 0x2e, WRITE_DOMAIN.CODING))
      && !denied(() => c.assertWriteRelease('3B', 0x3b, WRITE_DOMAIN.CODING))
      && !denied(() => c.assertWriteRelease('27', 0x27, WRITE_DOMAIN.CODING)));
  ok('writeRelease=true 不放行 special 的 2F/31/11/14',
    [0x2f, 0x31, 0x11, 0x14].every((sid) =>
      denied(() => c.assertWriteRelease('special', sid, WRITE_DOMAIN.SPECIAL))));
  ok('writeRelease=true 不放行 programming 的 34/36/37',
    [0x34, 0x36, 0x37].every((sid) =>
      denied(() => c.assertWriteRelease('programming', sid, WRITE_DOMAIN.PROGRAMMING))));
  ok('显式 coding 域时，会话和读帧也要先检查 coding 闸',
    !denied(() => c.assertWriteRelease('session', 0x10, WRITE_DOMAIN.CODING))
      && denied(() => c.assertWriteRelease('special-session', 0x10, WRITE_DOMAIN.SPECIAL)));

  reset(c);
  c.specialWriteRelease = true;
  ok('specialWriteRelease=true 只放行 special 域',
    [0x2f, 0x31, 0x11, 0x14].every((sid) =>
      !denied(() => c.assertWriteRelease('special', sid, WRITE_DOMAIN.SPECIAL)))
      && denied(() => c.assertWriteRelease('coding', 0x2e, WRITE_DOMAIN.CODING))
      && denied(() => c.assertWriteRelease('programming', 0x34, WRITE_DOMAIN.PROGRAMMING)));

  reset(c);
  c.programmingWriteRelease = true;
  ok('programmingWriteRelease=true 只放行 programming 域',
    [0x34, 0x36, 0x37].every((sid) =>
      !denied(() => c.assertWriteRelease('programming', sid, WRITE_DOMAIN.PROGRAMMING)))
      && denied(() => c.assertWriteRelease('coding', 0x2e, WRITE_DOMAIN.CODING))
      && denied(() => c.assertWriteRelease('special', 0x31, WRITE_DOMAIN.SPECIAL)));

  reset(c);
  c.writeRelease = true;
  c.specialWriteRelease = true;
  c.programmingWriteRelease = true;
  ok('即使三个开关全开，SID 与显式 domain 不一致仍拒绝跨域冒用',
    denied(() => c.assertWriteRelease('2E-as-special', 0x2e, WRITE_DOMAIN.SPECIAL), /跨域冒用/)
      && denied(() => c.assertWriteRelease('31-as-coding', 0x31, WRITE_DOMAIN.CODING), /跨域冒用/)
      && denied(() => c.assertWriteRelease('34-as-special', 0x34, WRITE_DOMAIN.SPECIAL), /跨域冒用/));
  ok('17/27 不传显式 domain 时始终拒绝，不再默认归 coding',
    [0x17, 0x27].every((sid) =>
      denied(() => c.assertWriteRelease('security', sid, null), /必须显式声明/))
      && denied(() => c.assertWriteRelease('unknown-domain', 0x27, 'bogus'), /未知写入域/));
}

console.log('\n[3] 真实传输发帧前阻断，Mock 仅离线隔离');
{
  const elm = realElm();
  const c = reset(coder(elm));
  c.writeRelease = true;
  const attempts = [
    ['security-special', () => c.securityAccessEx({ level: 0x09, kwp: false, domain: WRITE_DOMAIN.SPECIAL })],
    ['routine-control', () => c.routineControl(0x01, 0x1234)],
    ['run-routine', () => c.runRoutine(0x01, 0x1234)],
    ['poll-routine', () => c.pollRoutineResults(0x1234, { maxMs: 1 })],
    ['io-control', () => c.ioControl(0x1234)],
    ['clear-dtc', () => c.clearDtc()],
    ['raw-2F', () => c.uds('2F123403', 10)],
    ['raw-31', () => c.uds('31011234', 10)],
    ['raw-11', () => c.uds('1101', 10)],
    ['raw-14', () => c.uds('14FF00', 10)],
    ['raw-34', () => c.uds('3400', 10)],
    ['raw-36', () => c.uds('3600', 10)],
    ['raw-37', () => c.uds('3700', 10)],
    ['special-session', () => c.uds('1003', 10, { domain: WRITE_DOMAIN.SPECIAL })],
    ['raw-27-without-domain', () => c.uds('270900', 10)],
  ];
  let rejected = 0;
  for (const [name, run] of attempts) {
    try { await run(); } catch (e) {
      if (/写发布闸/.test(String(e.message || e))) rejected += 1;
      else console.error(`  unexpected ${name}: ${e.message}`);
    }
  }
  ok('coding 开关打开时 15 个 special/programming/跨域入口全部在发帧前拒绝',
    rejected === attempts.length && frames(elm).length === 0,
    `rejected=${rejected}/${attempts.length} frames=${frames(elm).length}`);

  const mockPort = new MockAdapter({ latencyMs: 0 });
  const mc = new Coder(new Elm327(mockPort, { timeoutMs: 50 }), {
    tx: 0x7e0, rx: 0x7e8, ecuName: '离线回放', verbose: false,
  });
  ok('MockAdapter 在三个开关仍 false 时可供离线回放',
    !denied(() => mc.assertWriteRelease('offline-special', 0x31, WRITE_DOMAIN.SPECIAL))
      && !denied(() => mc.assertWriteRelease('offline-programming', 0x34, WRITE_DOMAIN.PROGRAMMING)));
  ok('Mock 也不接受未知域或 SID/域错配',
    denied(() => mc.assertWriteRelease('mock-bogus', 0x31, 'bogus'), /未知写入域/)
      && denied(() => mc.assertWriteRelease('mock-mismatch', 0x31, WRITE_DOMAIN.CODING), /跨域冒用/));
}

console.log('\n[4] app 特殊入口先于会话/诊断帧检查 special 域');
{
  const app = readFileSync(new URL('../src/app.js', import.meta.url), 'utf8');
  const slice = (startText, endText) => {
    const start = app.indexOf(startText);
    const end = start >= 0 ? app.indexOf(endText, start + startText.length) : -1;
    return start >= 0 && end > start ? app.slice(start, end) : '';
  };
  const before = (body, first, second) => {
    const a = body.indexOf(first);
    const b = body.indexOf(second);
    return a >= 0 && b > a;
  };
  const menuRun = slice('function showSub(', 'async function doRead');
  ok('菜单例程在 enterSessionFor(routine) 前检查 special',
    before(menuRun, "coder.assertWriteRelease('菜单例程', null, WRITE_DOMAIN.SPECIAL)",
      "coder.enterSessionFor('routine')"));
  const execRoutine = slice('const execRoutine = async', 'const RISK_TIP');
  ok('execRoutine 在会话帧前检查 special',
    before(execRoutine, "coder.assertWriteRelease('例程执行', null, WRITE_DOMAIN.SPECIAL)",
      "coder.enterSessionFor('routine')"));
  const sequence = slice('const runSequence = async', "$('navList').querySelectorAll('.seqRun')");
  ok('runSequence 在 confirm/会话帧前检查 special',
    before(sequence, "coder.assertWriteRelease('功能序列', null, WRITE_DOMAIN.SPECIAL)", 'const ok = confirm(')
      && before(sequence, "coder.assertWriteRelease('功能序列', null, WRITE_DOMAIN.SPECIAL)",
        "coder.enterSessionFor('routine')"));
  ok('runSequence 的 raw 会话/读写/27 全部带 special 域',
    (sequence.match(/coder\.uds\(raw[\s\S]{0,180}domain: WRITE_DOMAIN\.SPECIAL/g) || []).length === 2
      && /securityAccessEx\(\{[\s\S]{0,160}domain: WRITE_DOMAIN\.SPECIAL/.test(sequence));
  const runAct = slice('const runAct = async', "$('navList').querySelectorAll('.actOn')");
  ok('执行器驱动/回位在 enterSessionFor(io) 前检查 special',
    before(runAct, "coder.assertWriteRelease('执行器控制', null, WRITE_DOMAIN.SPECIAL)",
      "coder.enterSessionFor('io')"));
  const actRun = slice("$('navList').querySelectorAll('.actRun')", "if (kind === 'identity')");
  ok('目录例程按钮在 enterSessionFor(routine) 前检查 special',
    before(actRun, "coder.assertWriteRelease('执行器例程', null, WRITE_DOMAIN.SPECIAL)",
      "coder.enterSessionFor('routine')"));
  const clear = slice("$('xClearDtc').onclick", "} else if (kind === 'program')");
  ok('清码按钮在 enterSessionFor(ident) 前检查 special',
    before(clear, "coder.assertWriteRelease('清除故障码', null, WRITE_DOMAIN.SPECIAL)",
      "coder.enterSessionFor('ident')"));
  ok('普通编码恢复/写块显式声明 coding 域',
    /assertWriteRelease\('恢复编码', null, WRITE_DOMAIN\.CODING\)/.test(app)
      && /assertWriteRelease\('写入编码块', null, WRITE_DOMAIN\.CODING\)/.test(app)
      && /securityAccess\(0x09, isKwp, \{ domain: WRITE_DOMAIN\.CODING \}\)/.test(app));
}

console.log(`\n===== 写发布分域门禁：${pass} 通过 / 0 失败 =====`);
