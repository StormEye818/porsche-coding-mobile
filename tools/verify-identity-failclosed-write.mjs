#!/usr/bin/env node
/**
 * verify-identity-failclosed-write.mjs — 身份裁决 fail-closed 写闸门（2026-12-09）。
 *
 * 背景：独立 QA 审计发现 `state.identityVerdict` **只写不读**（死状态），
 * 导致读 VIN → 进模块 → 读写编码链路上存在四处 fail-closed 旁路：
 *
 *   ① `identityAdjudicate` 抛错被 catch 吞成 `unknown`，但 `identityUnresolved`
 *      仍为 `false` → 继续加载编码块、**写入也未阻断**（catch 注释只承诺「不阻断只读」）。
 *   ② 识别串 `mismatch` / `truncated` 时，变体名一旦由 `autoPickVariant` 落定即可写入
 *      —— 写闸门只查 `identityUnresolved`，从不校验裁决结果。
 *   ③ 变体未确认**且映射不一致**时，`autoPickVariant(mi0, '')` 传**空识别串** →
 *      `how='无识别文本，用默认变体'` → 直接落定默认变体**放行写入**；
 *      注释称「参考诊断仪 同款」但阶段0 §2.3.1 已确证 431 包内无通配/默认身份条目。
 *   ④ 零件号多候选时构造 `how='零件号多候选（…）——按首候选落定'`，该文案不含
 *      「未识别/无识别文本」关键词 → 不触发 fail-closed，静默取首候选放行。
 *
 * 修复依据：阶段0 §2.3.1「431 包内无通配/默认身份条目」+ §2.5「不应在身份未匹配时
 * 自创默认变体兜底」；§4.2 Q3-4「431 在不匹配时走 fail-closed / 落默认 / 继续」
 * 静态不可证，故不替 431 假定任何兜底动作。
 *
 * 逃生舱（保留）：用户显式设置 `state.selectedVariant[p.module]` 时放行——
 * fail-closed 只拦**自动兜底**，不拦人工裁决。
 *
 * 跑法：node tools/verify-identity-failclosed-write.mjs
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const APP = readFileSync(new URL('../src/app.js', import.meta.url), 'utf8');

const results = [];
const ok = (name, cond, detail = '') => {
  results.push({ name, ok: !!cond, detail });
  console.log(`  ${cond ? 'ok  ' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
};

/** 剥离块注释与行首注释 —— 结构断言只看真实代码，不看注释里对历史实现的描述。 */
const stripComments = (s) => s
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/^\s*\/\/.*$/gm, '');
const APP_CLEAN = stripComments(APP);

// ─────────────────────────────────────────────────────────────────
// 1. 结构断言：状态定义 / 进模块重置 / 阻断集合
// ─────────────────────────────────────────────────────────────────
ok('state 初始化含 identityVerdict: null（此前是动态属性、无初始值）',
  /identityVerdict:\s*null/.test(APP));

ok('进模块时重置 identityVerdict（不继承上一模块裁决，否则上一模块 mismatch 会误拒本模块）',
  /state\.identityVerdict\s*=\s*null;/.test(APP));

const idvDef = APP.match(/const IDV_BLOCKING = new Set\(\[([^\]]*)\]\);/);
const IDV_BLOCKING = new Set(idvDef
  ? idvDef[1].split(',').map((s) => s.trim().replace(/^['"]|['"]$/g, '')).filter(Boolean)
  : []);
ok('IDV_BLOCKING 定义存在且含 mismatch / truncated / unknown',
  IDV_BLOCKING.has('mismatch') && IDV_BLOCKING.has('truncated') && IDV_BLOCKING.has('unknown'),
  `actual=[${[...IDV_BLOCKING].join(',')}]`);

ok('IDV_BLOCKING 不含 match / twin-match（命中与孪生组须放行）',
  !IDV_BLOCKING.has('match') && !IDV_BLOCKING.has('twin-match'),
  `actual=[${[...IDV_BLOCKING].join(',')}]`);

// ─────────────────────────────────────────────────────────────────
// 2. 实跑写闸门（提取 doWrite 闸门片段，真执行而非正则）
// ─────────────────────────────────────────────────────────────────
const gStart = APP.indexOf('if (state.identityUnresolved && !state.selectedVariant?.[p.module]) {');
const gEnd = gStart >= 0 ? APP.indexOf('// 地址证据闸门', gStart) : -1;
const gateSrc = gStart >= 0 && gEnd > gStart ? APP.slice(gStart, gEnd) : '';
ok('写闸门片段可提取（identityUnresolved 段 + IDV_BLOCKING 段）',
  gateSrc.length > 0 && /IDV_BLOCKING\.has\(idvVerdict\)/.test(gateSrc),
  `src=${gateSrc.length}B`);

const runGate = (st, p, blocking = IDV_BLOCKING) => {
  const notes = [];
  const fn = new Function('state', 'p', 'toast', 'IDV_BLOCKING',
    `return (() => { ${gateSrc} return 'ALLOWED'; })();`);
  let r;
  try { r = fn(st, p, (...a) => notes.push(a.join('|')), blocking); } catch (e) { r = `THROW:${e.message}`; }
  return { r, notes };
};

const P = { module: 'BCM_hinten', name: '测试项' };
const denied = (st, blocking) => {
  const { r, notes } = runGate(st, P, blocking);
  return r !== 'ALLOWED' && notes.some((n) => n.includes('拒绝写入'));
};

// ② mismatch / truncated / unknown 必须拒写（修复前全部放行）
for (const v of ['mismatch', 'truncated', 'unknown']) {
  ok(`身份裁决 ${v} → 拒写（修复前放行）`,
    denied({ identityUnresolved: false, identityVerdict: { verdict: v }, selectedVariant: {} }),
    `verdict=${v}`);
}

// match / twin-match / null（本次未走裁决）→ 放行
for (const v of ['match', 'twin-match', null]) {
  ok(`身份裁决 ${v === null ? 'null（未裁决）' : v} → 放行`,
    runGate({ identityUnresolved: false, identityVerdict: v === null ? null : { verdict: v }, selectedVariant: {} }).r === 'ALLOWED');
}

// 逃生舱：用户显式选变体时，即便 mismatch / unresolved 也放行
ok('逃生舱：mismatch + 用户显式 selectedVariant → 放行（fail-closed 只拦自动兜底）',
  runGate({ identityUnresolved: false, identityVerdict: { verdict: 'mismatch' }, selectedVariant: { BCM_hinten: '手动变体' } }, P).r === 'ALLOWED');

ok('逃生舱：identityUnresolved + 用户显式 selectedVariant → 放行',
  runGate({ identityUnresolved: true, identityVerdict: null, selectedVariant: { BCM_hinten: '手动变体' } }, P).r === 'ALLOWED');

// 原有 identityUnresolved 闸门仍生效
ok('identityUnresolved=true 且无显式变体 → 拒写（原有闸门未回归）',
  denied({ identityUnresolved: true, identityVerdict: null, selectedVariant: {} }));

// ─────────────────────────────────────────────────────────────────
// 3. 结构断言：③ 映射不一致不得落定默认变体
// ─────────────────────────────────────────────────────────────────
const sameStart = APP.indexOf('const same = await variantMapsIdentical(p.module);');
const sameEnd = sameStart >= 0 ? APP.indexOf('// canWrite 总闸', sameStart) : -1;
const sameBlock = sameStart >= 0 && sameEnd > sameStart ? APP.slice(sameStart, sameEnd) : '';
const sameElse = sameBlock.includes('} else {')
  ? sameBlock.slice(sameBlock.indexOf('} else {')) : '';

ok('③ 映射不一致分支（same=false）可提取', sameElse.length > 0, `src=${sameElse.length}B`);

ok('③ 映射不一致分支**不落定** selectedVariant（修复前 state.selectedVariant[p.module] = def）',
  !/state\.selectedVariant\[p\.module\]\s*=/.test(stripComments(sameElse)));

ok('③ 映射不一致分支**拒写**（含 toast err + return）',
  /toast\('err'/.test(sameElse) && /\breturn;/.test(sameElse));

ok('③ 同构分支（same=true）仍解锁写入（未误伤）',
  /字节映射一致/.test(sameBlock) && !/toast\('err'/.test(sameBlock.slice(0, sameBlock.indexOf('} else {'))));

ok('③ 拒写文案点明「不猜默认变体」而非「回读校验兜底」',
  /不猜默认变体/.test(sameElse) && !/回读校验兜底/.test(sameElse));

// ─────────────────────────────────────────────────────────────────
// 4. 结构断言：④ 零件号多候选必须 fail-closed
// ─────────────────────────────────────────────────────────────────
const multiStart = APP_CLEAN.indexOf('} else if (picked) {');
const multiEnd = multiStart >= 0 ? APP_CLEAN.indexOf('} else {', multiStart) : -1;
const multiBlock = multiStart >= 0 && multiEnd > multiStart ? APP_CLEAN.slice(multiStart, multiEnd) : '';
ok('④ 零件号多候选走独立分支（else if (picked)）并置 identityUnresolved',
  multiBlock.length > 0 && /state\.identityUnresolved = true/.test(multiBlock),
  `src=${multiBlock.length}B`);

ok('④ 不再构造「按首候选落定」的放行文案（代码层，注释已剥离）',
  !/按首候选落定/.test(APP_CLEAN));

// ─────────────────────────────────────────────────────────────────
// 5. 结构断言：① catch 分支仍如实记 unknown（写闸门已覆盖，见 §2 实跑）
// ─────────────────────────────────────────────────────────────────
ok('① catch 分支仍记 verdict=unknown（由 §2 实跑断言其拒写）',
  /state\.identityVerdict = \{ verdict: 'unknown'/.test(APP));

// ─────────────────────────────────────────────────────────────────
// 6. 反例注入（真执行，必须转红）
// ─────────────────────────────────────────────────────────────────
console.log('\n  ── 反例注入 ──');

// 反例 A：把 IDV_BLOCKING 置空 → mismatch 必须重新放行 → 实跑断言必须转红
const emptyBlock = new Set([]);
const negA = runGate({ identityUnresolved: false, identityVerdict: { verdict: 'mismatch' }, selectedVariant: {} }, P, emptyBlock);
ok('反例A：IDV_BLOCKING 置空 → mismatch 放行（证明实跑断言依赖阻断集合，非恒真）',
  negA.r === 'ALLOWED', `r=${negA.r}`);

// 反例 B：把写闸门片段里的 IDV 检查摘掉 → mismatch 放行
const strippedSrc = gateSrc.replace(/if \(IDV_BLOCKING\.has\(idvVerdict\)[\s\S]*?\n  \}/, '');
const negB = (() => {
  const notes = [];
  const fn = new Function('state', 'p', 'toast', 'IDV_BLOCKING',
    `return (() => { ${strippedSrc} return 'ALLOWED'; })();`);
  return fn({ identityUnresolved: false, identityVerdict: { verdict: 'mismatch' }, selectedVariant: {} },
    P, (...a) => notes.push(a.join('|')), IDV_BLOCKING);
})();
ok('反例B：摘掉写闸门 IDV 段 → mismatch 放行（证明门禁确实盯着这一段）',
  negB === 'ALLOWED', `r=${negB}`);

// 反例 C：③ 分支恢复落定默认变体 → 结构断言必须转红
const negC = sameElse.replace(/toast\('err'/, 'state.selectedVariant[p.module] = def; toast(\'err\'');
ok('反例C：③ 分支恢复 state.selectedVariant[p.module] = def → 结构断言可判红',
  /state\.selectedVariant\[p\.module\]\s*=/.test(negC));

// ─────────────────────────────────────────────────────────────────
const failed = results.filter((r) => !r.ok).length;
console.log(failed
  ? `\nIDENTITY_FAILCLOSED_WRITE_FAIL failed=${failed} total=${results.length}`
  : `\nIDENTITY_FAILCLOSED_WRITE_PASS count=${results.length}`);
process.exit(failed ? 1 : 0);
