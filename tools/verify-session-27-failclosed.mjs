#!/usr/bin/env node
/**
 * verify-session-27-failclosed.mjs — 会话建立 / 安全访问失败不得吞掉（2026-12-09）。
 *
 * 取证结论（机器码级，已证）：
 *
 * A｜原厂把发送结果分**三态**，**没有「吞掉失败继续下发」这条路**：
 *   - 负（通讯失败 / 无应答 / 超时）→ 中止返回 -1
 *     MptSystemEnter@libPORSCHE_SYSP.so:0x3309a `cmp.w sl,#0` → 0x3309e `blt 0x3317e`
 *     → 0x3317e `mov.w r0,#-1`
 *   - 0（NRC，首字节 0x7f）→ 单次备选或跳下一候选，每步最多一次备选
 *     0x330a0 `beq 0x33166` → 0x3316e `adds r6,#1` → 0x33174 `cmp r6,r0` → 0x33176 `blt.w 0x33000`
 *     （候选切换在绑定层，不在进入序列内部）
 *   - 1（正响应）→ 续跑
 *   - wrapper 只判首字节 0x7F，**不比较 NRC 子功能码**（0x12/0x22/0x7E 在固件内无区分）
 *
 * B｜安全访问（27 xx / 17 xx）失败：
 *   - seed/key 失败与普通 NRC **同走首字节 0x7f 判定**
 *     libPORSCHE_COMM.so:0x12902 `cmp r1,#0x7f` → 0x12906 `moveq r5,#0`
 *   - 0x35 / 0x36 **无专用分支**：.text 段内 0x11/0x33/0x35/0x36 立即数比较 **0 命中**
 *     （3 处 0x35 命中经 `llvm-objdump -h` 核实均在 .text 段外）
 *   - SendSysSeedKey@libPORSCHE_READWRITE.so:0xf9dd2 `cmp r0,#0` → 0xf9dd4 `blt 0xf9df6`
 *     → 0xf9df6 `mov.w r0,#-1`；level 一次读自 `[r6+0x28]`、**无改写**
 *     → 原厂**不做换 level 重试**（重试错 key 会吃 0x35 直到 0x36 锁死）
 *
 * 我方修复前的问题：
 *   ① 会话建立用 `/无应答|NO DATA/` **正则匹配错误文案**二分 —— NRC 与超时落进
 *      「序列继续」（吞掉失败），且正则依赖文案本身脆弱；
 *   ② 序列内 `securityAccessEx(...).catch(() => {})` 静默吞掉解锁失败，后续命令仍下发，
 *      日志还打 `✅ done/cmds`（显示成功实际失败）。
 *
 * 边界（不谎称对齐）：MptSystemEnter 发帧走 vtable/GOT，其帧体是否含会话帧属**函数级**
 * 证据；序列驱动层的 abort/skip/continue 裁决仍属**未做**（待静态管线闭合）。
 *
 * 跑法：node tools/verify-session-27-failclosed.mjs
 */
import { readFileSync } from 'node:fs';
import { isTransportClosedError } from '../src/port-channel.js';

const APP = readFileSync(new URL('../src/app.js', import.meta.url), 'utf8');
const CODER = readFileSync(new URL('../src/coder.js', import.meta.url), 'utf8');

const results = [];
const ok = (name, cond, detail = '') => {
  results.push({ name, ok: !!cond, detail });
  console.log(`  ${cond ? 'ok  ' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
};
const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
const APP_CLEAN = stripComments(APP);
const WRITE_DOMAIN = Object.freeze({ SPECIAL: 'special' });

/** 与 app.js 同款的 CodingError 桩（实跑时需要 instanceof 判定） */
class CodingError extends Error {
  constructor(msg, nrc) { super(msg); this.nrc = nrc; }
}

// ─────────────────────────────────────────────────────────────────
// 1. 结构断言：会话建立
// ─────────────────────────────────────────────────────────────────
ok('会话建立不再用 /无应答|NO DATA/ 正则二分（正则依赖错误文案，脆弱且吞掉 NRC/超时）',
  !/无应答\|NO DATA/.test(APP_CLEAN));

ok('会话建立失败统一记 sessFail（不再用 sessDead 计数二分）',
  /let sessFail = null;/.test(APP_CLEAN) && !/let sessDead = 0;/.test(APP_CLEAN));

ok('会话建立失败分支按 nrc 有无分流（通讯失败 vs NRC 备选用尽）',
  /e instanceof CodingError \? e\.nrc : null/.test(APP_CLEAN));

ok('会话建立不再出现「序列继续」文案（那是吞掉失败的旧口径）',
  !/'序列继续'/.test(APP_CLEAN) && !/序列继续/.test(APP_CLEAN));

// ─────────────────────────────────────────────────────────────────
// 2. 实跑会话建立：任何失败都必须中止（return false）
// ─────────────────────────────────────────────────────────────────
const sStart = APP.indexOf('let sessFail = null;');
const sEnd = sStart >= 0 ? APP.indexOf('// ★ 2026-11-13 T03-b', sStart) : -1;
const sessSrc = sStart >= 0 && sEnd > sStart ? APP.slice(sStart, sEnd) : '';
ok('会话建立片段可提取', sessSrc.length > 0, `src=${sessSrc.length}B`);

const runSession = async (throwErr) => {
  const notes = [];
  const coder = { enterSession: async () => { if (throwErr) throw throwErr; return true; } };
  const fn = new Function('coder', 'log', 'toast', 'hideLoading', 'CodingError', 'enterFamily', 'sys',
    'isTransportClosedError',
    `return (async () => { ${sessSrc} return true; })();`);
  try {
    const r = await fn(coder, (s) => notes.push(String(s)), (...a) => notes.push(`TOAST:${a.join('|')}`),
      () => notes.push('HIDE'), CodingError, 'uds', { label: '测试模块' }, isTransportClosedError);
    return { r, notes, threw: false };
  } catch (e) { return { r: `THROW:${e.message}`, notes, threw: true }; }
};

const aborts = (res) => res.r === false && res.notes.some((n) => n.startsWith('TOAST:')) && res.notes.includes('HIDE');

// 负状态（通讯失败/无应答/超时）→ 中止
const neg = await runSession(new Error('服务 1003 无应答 —— ECU 未响应'));
ok('实跑：通讯失败（负状态）→ 中止并提示通讯失败', aborts(neg) && neg.notes.some((n) => /通讯失败/.test(n)),
  `r=${neg.r}`);

// NRC（备选已用尽）→ 中止
const nrcErr = new CodingError('服务 0x10 被拒（NRC 0x22）', 0x22);
const nrcRes = await runSession(nrcErr);
ok('实跑：NRC（备选已用尽）→ 中止并提示会话被拒', aborts(nrcRes) && nrcRes.notes.some((n) => /会话被拒/.test(n)),
  `r=${nrcRes.r}`);

// 0x12（coder 层已做单次备选，到此层即备选用尽）→ 仍中止
const nrc12 = await runSession(new CodingError('会话 10 89 回 7F 10 12：无下一模板号证据，fail-closed', 0x12));
ok('实跑：NRC 0x12 备选用尽 → 中止（不降级为无会话继续）', aborts(nrc12), `r=${nrc12.r}`);

// 成功 → 继续
const okRes = await runSession(null);
ok('实跑：会话建立成功 → 继续（return true）', okRes.r === true && !okRes.notes.some((n) => n.startsWith('TOAST:')),
  `r=${okRes.r}`);

// ─────────────────────────────────────────────────────────────────
// 3. 结构 + 实跑：安全访问失败不得吞掉
// ─────────────────────────────────────────────────────────────────
ok('序列内安全访问不再 .catch(() => {}) 吞错',
  !/securityAccessEx\([^)]*\)\s*\.catch\(\(\)\s*=>\s*\{\}\)/.test(APP_CLEAN)
  && /await coder\.securityAccessEx\(\{\s*level: lvl, kwp: sid === 0x17, domain: WRITE_DOMAIN\.SPECIAL,?\s*\}\);/.test(APP_CLEAN));

const saStart = APP.indexOf('} else if (sid === 0x27 || sid === 0x17) {');
const saEnd = saStart >= 0 ? APP.indexOf('} else {', saStart) : -1;
const saRaw = saStart >= 0 && saEnd > saStart ? APP.slice(saStart, saEnd) : '';
const saBody = saRaw.replace(/^[\s\S]*?\{/, '');
ok('安全访问分支片段可提取', saBody.length > 0 && /securityAccessEx/.test(saBody), `src=${saBody.length}B`);

const runSa = async (throwErr) => {
  const coder = { securityAccessEx: async () => { if (throwErr) throw throwErr; return true; } };
  const fn = new Function('coder', 'raw', 'sid', 'WRITE_DOMAIN', `return (async () => { ${saBody} })();`);
  try { await fn(coder, '2703', 0x27, WRITE_DOMAIN); return { threw: false }; }
  catch (e) { return { threw: true, msg: e.message }; }
};

const saFail = await runSa(new CodingError('安全访问被拒（NRC 0x35）', 0x35));
ok('实跑：securityAccessEx 抛错 → 异常逃出（不吞掉，交给外层 catch 中止序列）',
  saFail.threw && /0x35/.test(saFail.msg), `msg=${saFail.msg}`);

const saOk = await runSa(null);
ok('实跑：securityAccessEx 成功 → 正常返回', !saOk.threw);

ok('27/17 不在 isRead(/^(21|22|19|1A)/) 内 —— 失败不会被当「读」跳过',
  /const isRead = \(c\) => \/\^\(21\|22\|19\|1A\)\/i\.test/.test(APP_CLEAN));

ok('未对 0x35/0x36 做换 level 重试（原厂无此行为，重试错 key 会吃 0x35 直到 0x36 锁死）',
  !/securityAccessEx[\s\S]{0,200}?for\s*\(/.test(APP_CLEAN)
  && !/securityAccessEx[\s\S]{0,200}?retry/i.test(APP_CLEAN));

ok('coder 层 _switchSessionOnNrc12 仍是「0x12 换号一次、无下一模板即 fail-closed」（未被本轮改动破坏）',
  /async _switchSessionOnNrc12\(e, sess\)/.test(CODER)
  && /fail-closed；不重试同号、不无会话继续/.test(CODER));

// ─────────────────────────────────────────────────────────────────
// 4. 反例注入（真执行，必须转红）
// ─────────────────────────────────────────────────────────────────
console.log('\n  ── 反例注入 ──');

// 反例A：恢复 .catch(() => {}) → 异常被吞 → 实跑断言必须转红
const saBodySwallow = `${saBody.replace(/await coder\.securityAccessEx\(([\s\S]*?)\);/,
  'await coder.securityAccessEx($1).catch(() => {});')}`;
const negA = await (async () => {
  const coder = { securityAccessEx: async () => { throw new CodingError('安全访问被拒（NRC 0x35）', 0x35); } };
  const fn = new Function('coder', 'raw', 'sid', 'WRITE_DOMAIN', `return (async () => { ${saBodySwallow} })();`);
  try { await fn(coder, '2703', 0x27, WRITE_DOMAIN); return { threw: false }; } catch (e) { return { threw: true }; }
})();
ok('反例A：恢复 .catch(() => {}) → 异常被吞（证明实跑断言依赖「不吞错」）', !negA.threw);

// 反例B：会话建立恢复正则二分 → NRC 落进「序列继续」不中止
const sessSrcRegex = sessSrc
  .replace('let sessFail = null;', 'let sessDead = 0;')
  .replace('sessFail = e;', 'if (/无应答|NO DATA/i.test(String(e.message))) sessDead++;')
  .replace(/if \(sessFail\) \{/, 'if (sessDead) {');
const negB = await (async () => {
  const notes = [];
  const coder = { enterSession: async () => { throw new CodingError('服务 0x10 被拒（NRC 0x22）', 0x22); } };
  const fn = new Function('coder', 'log', 'toast', 'hideLoading', 'CodingError', 'enterFamily', 'sys',
    'isTransportClosedError',
    `return (async () => { ${sessSrcRegex} return true; })();`);
  try {
    const r = await fn(coder, (s) => notes.push(String(s)), (...a) => notes.push(`TOAST:${a.join('|')}`),
      () => notes.push('HIDE'), CodingError, 'uds', { label: '测试模块' }, isTransportClosedError);
    return { r, notes };
  } catch (e) { return { r: `THROW:${e.message}`, notes }; }
})();
ok('反例B：恢复正则二分 → NRC 不中止、继续往下走（证明实跑断言能判红）',
  negB.r === true && !negB.notes.some((n) => n.startsWith('TOAST:')), `r=${negB.r}`);

// ─────────────────────────────────────────────────────────────────
const failed = results.filter((r) => !r.ok).length;
console.log(failed
  ? `\nSESSION_27_FAILCLOSED_FAIL failed=${failed} total=${results.length}`
  : `\nSESSION_27_FAILCLOSED_PASS count=${results.length}`);
process.exit(failed ? 1 : 0);
