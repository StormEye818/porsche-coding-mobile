#!/usr/bin/env node
/**
 * 2026-10-15 全量修复冒烟测试 —— 只验本次改动的代码路径。
 * 跑法: node smoke-fixes.mjs
 */
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { Elm327 } from './src/elm327.js';
import { Coder, parseResp, parseRespCaf1, CodingError } from './src/coder.js';
import { resolveKey, resolveKeyByName, makeResolverProvider } from './src/seedkey-resolver.js';
import { mintBoundProvider } from './src/seedkey.js';
import { computeVariantKey, INLINE_OTHER_PENDING } from './src/seedkey-registry.js';
import { pswCalc } from './src/seedkey-pswcalc.js';
import { parseDtcPayload } from './src/dtc.js';
import { parseAddrPair, overrideFor } from './src/addr.js';
import { LinkDoctor } from './src/link-doctor.js';
import { parseFieldInput, fieldInRange, extractField, injectField, featureFramesFor } from './src/schema.js';
import { MEASURE_PAGE_SIZE, paginateMeasures } from './src/measure-page.js';
import { autoPickVariant, pickModelByName } from './src/variant.js';
import { familyCandidates, identMatch } from './src/probe.js';
import { specialFunctionsFor, FEATURE_DATA_SOURCES } from './src/special-catalog.js';
import { MockAdapter } from './src/mock-adapter.js';

let pass = 0, fail = 0, skip = 0;
const ok = (name, cond, extra = '') => {
  if (cond) { pass++; console.log(`  ok  ${name}${extra ? ' -- ' + extra : ''}`); }
  else { fail++; console.log(`  FAIL ${name}${extra ? ' -- ' + extra : ''}`); }
};

// ── 本地资产缺失的降级（2026-11-17）─────────────────────────────────
// `tools/vectors/` 里的三份 seed/key 真值表**随仓库提供**（2026-11-17 已入库）。
// 所以「表不在」不再等于「干净 clone 的正常状态」，而只可能是 **checkout 不完整**
// （稀疏检出、打包漏文件、有人手工删过）—— 这条降级路径要留着，正是为了：
// ① 让坏 checkout 跑出可见的 SKIP 而不是崩栈；② 严格模式把它升级成 FAIL 抓出来。
//
// 规矩（照 `tools/verify-comm-timeouts.mjs` 已建立的惯例，不新发明）：
//   · 缺资产 ⇒ 打印 `SKIP` 并计入 skipped —— **禁止 try/catch 静默吞**，
//     吞掉就成了「永远绿」的假断言（禁令见 verify-comm-timeouts.mjs:26）；
//   · 真实失败数请以 `N passed / M failed / K skipped` 汇总行为准，不要拿日志里的关键词行数反推。
//   · `ALIGN431_REQUIRE_LOCAL_ASSETS=1` ⇒ 缺资产由 SKIP 升级为 FAIL（验收链用这个）。
const REQUIRE_LOCAL_ASSETS = /^(1|true|yes)$/i.test(String(process.env.ALIGN431_REQUIRE_LOCAL_ASSETS || ''));
const VECTORS_PEND = './tools/vectors/pend-samples.json';
const VECTORS_MODE = './tools/vectors/mode-samples.json';
const LOCAL_ASSET_WHY = 'tools/vectors/ 真值表随仓库提供（已入库）；此处缺失 = checkout 不完整';
/**
 * 读本地向量表；不存在返回 null（**不抛错、不静默返回空表**）。
 * 返回空表会让 `for (const r of rows)` 一个点都不比、然后打出「0 点全过」的假绿，
 * 所以这里必须用 null 把「没有表」和「表是空的」分开，调用点据此走 SKIP。
 */
const loadVectors = (name) => {
  const p = `./tools/vectors/${name}`;
  if (!existsSync(p)) return null;
  return JSON.parse(readFileSync(p, 'utf8'));
};
/**
 * @param {string} name 断言名（或断言组名）
 * @param {string} why  为什么没跑
 * @param {number} n    这一次跳过覆盖了几条断言（默认 1）——
 *   一个向量表驱动的循环只打一行 SKIP，但它替代的可能是 3 条断言，
 *   所以计数要按**断言数**记，否则「通过数 + 跳过数」对不上总数。
 */
let skippedGroupsFailed = 0;   // 严格模式下被升级为 FAIL 的**断言组**数
let skippedAssertsFailed = 0;  // 严格模式下被升级为 FAIL 的**断言条数**
const skipped = (name, why, n = 1) => {
  // 一行 SKIP/FAIL 只对应一个**断言组**，而汇总按**断言条数**计 ——
  // 两个口径必须各自讲清，但用词不能共用：
  //   FAIL：`（本组 N 条断言）`      —— 补条数，否则「汇总 13 / 日志 9 行」像 bug
  //   SKIP：`（本组 N 条断言未跑）`  —— 「未跑」是这三个字里唯一防误读的字，
  //                                    不能因为要统一格式就删掉（删掉就成了「验过」的口吻）
  if (REQUIRE_LOCAL_ASSETS) {
    fail += n;
    skippedGroupsFailed += 1;
    skippedAssertsFailed += n;
    console.log(`  FAIL ${name} -- 严格模式 ALIGN431_REQUIRE_LOCAL_ASSETS=1：${why}`
      + (n > 1 ? `（本组 ${n} 条断言）` : ''));
    return;
  }
  skip += n;
  console.log(`  SKIP ${name} -- ${why}` + (n > 1 ? `（本组 ${n} 条断言未跑）` : ''));
};

// ── vectors 白名单的可见断言（2026-11-17）─────────────────────────────
// `.gitignore` 现在用 `tools/vectors/*` + `!tools/vectors/*.json` 放行真值表，
// 于是**新丢进目录的 `.tsv`/`.bin`/`.py` 会被静默忽略、测试照绿** —— 注释不是断言，
// 这里对**实际存在**的条目逐个验形态：白名单外的文件一律 FAIL 并报名字。
// 注意判的是「存在的条目」，不是「必须有 decompiled.txt」：它只在本地有，clone 上没有。
{
  const dir = './tools/vectors';
  const entries = existsSync(dir)
    ? readdirSync(dir, { withFileTypes: true }).filter((e) => e.isFile()).map((e) => e.name).sort()
    : [];
  const unexpected = entries.filter((n) => !n.endsWith('.json') && n !== 'decompiled.txt');
  const extra = `实存 ${entries.length} 项 [${entries.join(', ') || '目录不存在（交给缺表 SKIP/FAIL 处理）'}]`
    + (unexpected.length
      ? ` ｜ 越界 ${unexpected.join(', ')} —— 新资产被 .gitignore 白名单挡住，请显式登记`
      : '');
  ok('tools/vectors/ 实际条目全部落在白名单内（*.json / decompiled.txt）', unexpected.length === 0, extra);
}

class FakePort {
  constructor() { this.sent = []; this.handlers = new Map(); }
  write(s) { this.sent.push(String(s)); }
  on(evt, cb) {
    const list = this.handlers.get(evt) || [];
    list.push(cb);
    this.handlers.set(evt, list);
  }
  emit(text) { for (const h of this.handlers.get('data') || []) h(new TextEncoder().encode(text)); }
}

// ===== 1. AT layer =====
console.log('\n[1] Elm327 AT layer');
{
  const p = new FakePort();
  const e = new Elm327(p, { timeoutMs: 500 });
  // 自动应答器：每条命令回一个 '>'，init 里命令条数会随实现变，别写死
  const auto = setInterval(() => {
    if (p.sent.length > p.replied) {
      p.replied = p.sent.length;
      const n = p.replied;
      const body = n === 3 ? 'ELM327 v2.3' : n === 4 ? '12.6V' : n === 5 ? 'A6'
        : n === 6 ? 'ISO 15765-4 CAN (11 bit ID, 500 kbit/s)' : 'OK';
      p.emit(body + '\r>');
    }
  }, 5);
  p.replied = 0;
  await e.init({ protocol: 6 }).catch((err) => { console.log('  (init threw: ' + err.message + ')'); });
  clearInterval(auto);
  const sent = p.sent.map((s) => s.replace(/\r/g, ''));
  ok('no invented ATFC0', !sent.includes('ATFC0'), sent.filter((s) => s.startsWith('ATFC')).join(','));
  ok('no ATSP0 (auto-detect always fails)', !sent.some((s) => s.startsWith('ATSP0')));
  ok('default protocol ATSP6', sent.includes('ATSP6'));
  ok('explicit ATCAF1 (ELM327 auto ISO-TP PCI on tx/rx)', sent.includes('ATCAF1') && !sent.includes('ATCAF0'));
  ok('flow control ATCFC1', sent.includes('ATCFC1'));
  ok('flow control recipe ATFCSD', sent.some((s) => s.startsWith('ATFCSD')));
  ok('flow control mode ATFCSM0', sent.includes('ATFCSM0'));
}

// ===== 2. request() serialization =====
console.log('\n[2] request() serial lock');
{
  const p = new FakePort();
  const e = new Elm327(p, { timeoutMs: 300 });
  const order = [];
  const r1 = e.request(new Uint8Array([0x22, 0x20, 0x23])).then(() => order.push('a'), () => order.push('a'));
  const r2 = e.request(new Uint8Array([0x22, 0x40, 0xa1])).then(() => order.push('b'), () => order.push('b'));
  const r3 = e.request(new Uint8Array([0x22, 0x40, 0xa2])).then(() => order.push('c'), () => order.push('c'));
  await Promise.all([r1, r2, r3]);
  ok('concurrent requests complete in submit order', order.join('') === 'abc', 'got ' + order.join(''));
  ok('reqChain lock present', typeof e.reqChain?.then === 'function');
}

// ===== 3. Coder addressing =====
console.log('\n[3] Coder address / session');
{
  const p = new FakePort();
  const e = new Elm327(p, { timeoutMs: 200 });
  const c = new Coder(e, { tx: 0x7E0, rx: 0x7E8, ecuName: 'DME' });
  // address() 现在会先发 ATSP<协议>（2026-10-17 真车修：不依赖 L4 留下的协议状态）。
  // ⚠️ 别用固定 setTimeout 喂 prompt —— reqChain 串行 + 每条 settle 120ms，
  //    固定时刻的 prompt 会被前面的命令吃光，后面的就超时（ATFCSH 写不出去）。
  //    改成按 `sent` 增长自适应回 prompt（和测试 [1] 同款）。
  p.replied = 0;
  const auto = setInterval(() => {
    if (p.sent.length > p.replied) {
      const last = String(p.sent[p.replied]).replace(/\r/g, '').toUpperCase();
      p.replied = p.sent.length;
      // ★ 模式 1 物理流控只对 STN/OBDLink 下发（2026-12-10 适配器门控，STI 探型号）。
      //   本段要验的是「模式 1 生效时 ATFCSH 用模块地址」，所以 mock 必须报 STN 型号；
      //   只回 OK 会被门控正确判为非 STN（山寨固件对任何命令都回 OK）。
      //   非 STN 走模式 0 的路径由 tools/verify-isotp-truncation.mjs 专门断言。
      p.emit(/^STI/.test(last) ? 'STN1170 v5.6.2\r>' : 'OK\r>');
    }
  }, 5);
  const ap = c.address().catch(() => {});
  await ap;
  clearInterval(auto);
  const sent = p.sent.map((s) => s.replace(/\r/g, ''));
  ok('ATSH uses module address', sent.includes('ATSH7E0'));
  ok('ATCRA uses module address', sent.includes('ATCRA7E8'));
  ok('ATFCSH follows module address', sent.includes('ATFCSH7E0'));
  ok('protocol pinned to ATSP6 before addressing', sent.includes('ATSP6'));
}

// ===== 4. VIN helpers =====
console.log('\n[4] VIN validate / year / model');
{
  const src = readFileSync('./src/app.js', 'utf8');
  const grab = (name) => {
    const m = src.match(new RegExp('function ' + name + '\\([^)]*\\) \\{[\\s\\S]*?\\n\\}'));
    return m ? m[0] : '';
  };
  const code = grab('isValidVin') + '\n' + grab('decodeVinYear') + '\n' + grab('guessModelFromVin');
  ok('three VIN helpers present', code.split('function').length >= 4);
  const fn = new Function('tree', code + '\nreturn {isValidVin, decodeVinYear, guessModelFromVin};');
  const { isValidVin, decodeVinYear, guessModelFromVin } = fn(null);

  ok('valid VIN accepted', isValidVin('WP0AA2A99FS123456') === true);
  ok('VIN with I/O/Q rejected', isValidVin('WP0AA2A9IFS123456') === false);
  ok('short VIN rejected', isValidVin('WP0AA2A99FS1234') === false);
  ok('binary garbage rejected', isValidVin('xWP0AA2A99FS123') === false);

  // ★ 2026-11-11 原厂对齐：年款表按 modelId 三档基数（RE-MODELADDR §1.2 逐指令表）
  ok('year F -> 2015（modelId>10，字母档 2001+idx）', decodeVinYear('WP0AA2A99FS123456', 13) === 2015);
  ok('year A -> 2010（modelId>10，字母档）', decodeVinYear('WP0AA2A99AS123456', 13) === 2010);
  ok('year 1 -> 2031（modelId>10，数字档=下轮）', decodeVinYear('WP0AA2A991S123456', 13) === 2031);
  ok('year 1 -> 2001（modelId≤10，数字档）', decodeVinYear('WP0AA2A991S123456', 5) === 2001);
  ok('year E -> 2014（modelId=13，981 真机口径）', decodeVinYear('WP0AB2983EK190083', 13) === 2014);
  ok('modelId 未知 -> null（不猜）', decodeVinYear('WP0AA2A99FS123456', null) === null);

  // 2026-11-05：断言改为 参考诊断仪 `PorscheGetYearAndModel` 分派行为（旧手写码表=自创，已废弃）
  const g1 = guessModelFromVin('WP0AB2983EK190083', 2014);
  ok('真机 981 VIN → 分派 id=13（DSN 9x1）', g1 && g1.modelId === 13, g1 && g1.how);
  ok('9X1 平台含 Boxster（981）', g1 && g1.models.includes('Boxster（981）'), g1 && JSON.stringify(g1.models));
  const g2 = guessModelFromVin('WP0ZZZ970GL000001', 2016);
  ok('970 VIN → 分派 id=12（G1/970 件）→ Panamera-970', g2 && g2.modelId === 12 && g2.models.includes('Panamera-970（至2016年款止）'), g2 && g2.how);
  const g3b = guessModelFromVin('WP0ZZZ9877S7000001', 2016);
  const g3 = guessModelFromVin('WP0ZZZ991GS000001', 2016);
  ok('987 分派支路（c7=8,c11=7）→ id=6（9x7）→ 987 系', g3b && g3b.modelId === 6 && g3b.models.includes('Cayman（987）'), g3b && g3b.how);
  const g4 = guessModelFromVin('WP0ZZZ95BBL000001', 2016);
  ok('Macan 95B VIN → 分派 id=15（cajun）→ Macan', g4 && g4.modelId === 15 && g4.models.includes('Macan'), g4 && g4.how);
  const g6 = guessModelFromVin('WP0ZZZ992GS2000001', 2016);
  ok('992 分派支路（c7=9,c11=2）→ id=20（992）→ 911（992）', g6 && g6.modelId === 20 && g6.models.includes('911（992）'), g6 && g6.how);
  const g7 = guessModelFromVin('WP0ZZZ991GS000001', 2016);
  ok('裸 VIN 第 12 字节不吻合车型码位 → null 兜底（不猜）', g7 === null, g7 && g7.how);
  const g5 = guessModelFromVin('WP0ZZZ99999000001', 2016);
  ok('unknown model code does not false-match', g5 === null, g5 && g5.modelId);
}

// ===== 4b. 模拟车 VIN / 车名 / 车型自洽（2026-11-13 回归：718 名串 × 991 VIN）=====
console.log('\n[4b] 模拟车身份四元组自洽');
{
  // 走真链路：MockAdapter → Elm327 → Coder.readVehicleIdentity（不是手工拼串）
  const port = new MockAdapter({ latencyMs: 0 });
  const elm = new Elm327(port, { timeoutMs: 1000 });
  const c = new Coder(elm, { tx: 0x7E0, rx: 0x7E8, verbose: false });
  await c.setAddress(0x7E0, 0x7E8);
  const idn = await c.readVehicleIdentity('kwp');
  const src = readFileSync('./src/app.js', 'utf8');
  const m = src.match(/function guessModelFromVin\([\s\S]*?\n\}/);
  const { guessModelFromVin } = new Function('tree', (m ? m[0] : '')
    + '\nreturn {guessModelFromVin};')(null);
  const g = guessModelFromVin(idn.vin);
  const byName = g && pickModelByName(g.models, idn.name);
  // 回归抓手：旧 mock 回「718 Boxster T」(982 商品名) 配 991 VIN → byName=null，
  // autoSearch 落到「应答名未命中候选」分支，显示「已选 718」却按 VIN 进了 911（991）。
  ok('模拟车 VIN 与 22 11 02 车名同源：应答名命中 VIN 分派候选（不再 718/911 打架）',
    !!idn.vin && !!idn.name && !!g && !!byName && g.models.includes(byName.name),
    `vin=${idn.vin} name=${idn.name} models=${g && JSON.stringify(g.models)} pick=${byName && byName.name}`);
  // 「已选」主标题必须写实际落定车型；yy款+应答名只作副标题（真车同名串未命中时同理）
  ok('已选 toast 主标题写实际落定车型 label（应答显示名只作副标题）',
    src.includes('`已选 ${label}`') && !src.includes('`已选 ${desig || label}`'));
}

// ===== 5. ECU address table =====
console.log('\n[5] ECU address table');
{
  const src = readFileSync('./src/app.js', 'utf8');
  const m = src.match(/const ECU_ADDR = \{[\s\S]*?\n\};/);
  const tbl = new Function(m[0] + '\nreturn ECU_ADDR;')();
  // ★ 任务清单②（2026-11-08 零特判）：IC 不给内置猜测对（旧 7E4/0x7E8、721 硬编码均退役），
  //   候选由寻址表链解析（R1 代际合并 + R2 KWP 代缺口补 join）。
  ok('IC 无内置猜测对（寻址表链解析）', tbl['IC(仪表)'].tx == null && tbl['IC(仪表)'].state === 'unknown');
  ok('PASM 用 PORSCHE_SYS_DATA 1CB→7D0', tbl['水平高度控制/PASM'].tx === 0x7D0);
  ok('后端电子设备 1C6→74F', tbl['后端电子设备'].tx === 0x74F);
  {
    const ea = JSON.parse(readFileSync(new URL('./data/ecu-addresses.json', import.meta.url), 'utf8'));
    ok('CAN 地址证据表含 PASM/后端/前端/PDC/Gateway',
      ea.entries.length >= 5 && ea.entries.some((e) => e.system === 'PASM' && e.tx === '0x7D0'));
    // ★ 2026-11-09 RE-ICADDR：低字节 join 已被真车证伪（0x721/722/723 NO DATA）——
    //   近似 join 禁用；KWP IC internal 0x02F9 无精确表A 行 = joinState:unresolved。
    const ic = ea.entries.find((e) => e.sysId.toLowerCase() === '0x0b08');
    const txs = (ic.cands || []).map((c) => parseInt(c.tx, 16));
    ok('IC 低字节 join 退役：候选不含 0x721/722/723（真车证伪族）',
      ![0x721, 0x722, 0x723].some((t) => txs.includes(t)), txs.map((t) => t.toString(16)).join(','));
    ok('IC 无任何 -lowbyte 近似 join 残留',
      !ea.entries.some((e) => (e.cands || []).some((c) => /lowbyte/.test(c.src || ''))));
    ok('KWP IC internal 0x02F9 标 joinState 未决/partial（含表B 行证据）',
      ['unresolved', 'partial'].includes(ic.joinState) && (ic.joinUnresolved || []).some(
        (u) => u.internal === '0x02F9' && (u.tabBRows || []).length > 0),
      JSON.stringify(ic.joinUnresolved));
    ok('IC 旧 0x0117 UDS 簇短名单已删', !txs.includes(0x77a));
    ok('R1 代际同名组（Kombiinstrument_BaseSys 两代对）', JSON.stringify(ic.genSiblings) === '["0x0c08"]');
    // ★ 通用候选族（DRIVELINKS 14B 记录族）：任何模块可生成，带记录偏移证据
    const th = ea.entries.filter((e) => (e.family || []).length > 0);
    ok('14B 记录族通用生成（含记录偏移证据；码像候选标 code-image 未证）',
      th.length > 0 && th.every((e) => e.family.every((f) =>
        /dec\.bin:0x/.test(f.recOff || '') || /^code-image:/.test(f.recOff || ''))),
      `${th.length} 个 sysId 带族`);
    // ★ 链路绑定段转写断言（2026-11-09(2)）：TransCanCalcID 同式 + 锚点反证（internal≠连接码）
    {
      const { tcCodeToCan } = await import('./src/probe.js').catch(() => ({}));
      const coderSrc2 = readFileSync('./src/coder.js', 'utf8');
      ok('calcLinkCode=TransCanCalcID 同源（参考诊断仪 64B 本体转写）',
        /_TC_T1 = \[0x05, 0x07, 0x03, 0x02, 0x04, 0x06, 0x01, 0x00\]/.test(coderSrc2)
        && /_TC_T2 = \[0x46, 0x75, 0x63, 0x6b, 0x55, 0x53, 0x41, 0x2e\]/.test(coderSrc2));
    }
  }
  ok('座椅/摄像头/前照灯地址已补',
    tbl['驾驶员侧座椅存储器'].tx === 0x7D9 &&
    tbl['乘客侧座椅存储器'].tx === 0x7DA &&
    tbl['前摄像头'].tx === 0x7E2 &&
    tbl['左侧前照灯'].tx === 0x719);
  ok('前端电子设备 1C7→7D1', tbl['前端电子设备'].tx === 0x7D1);
  ok('DME still measured', tbl['ECM/DME(发动机控制模块)'].state === 'measured');
  ok('gateway 710/77A kept (rx != tx+8)', tbl['网关'].tx === 0x710 && tbl['网关'].rx === 0x77A);
  const used = new Map();
  for (const [k, v] of Object.entries(tbl)) {
    if (v.state !== 'measured') continue;
    used.set(v.tx, k); used.set(v.rx, k);
  }
  const clash = [];
  for (const [k, v] of Object.entries(tbl)) {
    if (v.state === 'unknown' || v.tx == null) continue;
    // 自己与自己不算冲突
    const hitTx = used.get(v.tx), hitRx = used.get(v.rx);
    if ((hitTx && hitTx !== k) || (hitRx && hitRx !== k)) clash.push(k);
  }
  ok('candidates do not clash with measured ids', clash.length === 0, clash.join(','));
}

// ===== 5b. 识别串原语（参考诊断仪 GetSubSysDataAddr 语义：strcmp/前缀≥4/strstr≥4）=====
// ★ 2026-11-11 参考诊断仪对齐：原 probeDecision（「NRC 不算候选」旧模型）已删除 ——
//   参考诊断仪 DriveLinksMode_1001 只看「有没有回来」（含 NRC），身份在进模块后读帧裁决。
//   这里只保留仍被生产代码使用的 identMatch 原语断言。
console.log('\n[5b] identMatch 识别串原语（参考诊断仪语义）');
{
  ok('全等命中（strcmp）', identMatch('Kombiinstrument_A2_2', ['Kombiinstrument']));
  ok('前缀 ≥4 命中（memcmp）', identMatch('Kombi_IC_9x1', ['Kombiinstrument']));
  ok('strstr ≥4 命中', identMatch('XX_Kombiinstrument_YY', ['Kombiinstrument']));
  ok('无公共前缀/包含 → 不命中', !identMatch('BCM_vorne_9x1_Basis', ['Kombiinstrument']));
  ok('短键（<4）只接受全等', !identMatch('TRAFIC_LIGHT', ['IC']) && identMatch('IC', ['IC']));
  // ★ 候选族生成（通用 DRIVELINKS tx 表族规则）：app.js 已改传空 globalFamilies（参考诊断仪无全库并集）
  const entry = { joinState: 'unresolved', family: [{ tx: 0x722, rx: 0x72A, recOff: 'dec.bin:0xF2DA' }] };
  const fam = familyCandidates(entry, [{ tx: 0x371, rx: 0x379 }, { tx: 0x722, rx: 0x72A }, { tx: 0x50, rx: 0x58 }]);
  ok('未决模块族=自身族∪全库族并集（去重、过滤域外）',
    fam.map((f) => f.tx.toString(16)).join(',') === '722,371', fam.map((f) => f.tx.toString(16)).join(','));
  const fam0 = familyCandidates(entry, []);
  ok('app.js 实际调用（globalFamilies=[]）→ 只用自身族（参考诊断仪无全库并集）',
    fam0.map((f) => f.tx.toString(16)).join(',') === '722', fam0.map((f) => f.tx.toString(16)).join(','));
  const fam2 = familyCandidates({ family: [{ tx: 0x742 }] }, [{ tx: 0x371 }]);
  ok('join 无未决模块族=自身族（不扫全库，探测轻量）',
    fam2.map((f) => f.tx.toString(16)).join(',') === '742', fam2.map((f) => f.tx.toString(16)).join(','));
  const fam3 = familyCandidates({ joinState: 'partial', joinUnresolved: [{ internal: '0x02F9' }],
    family: [{ tx: 0x722 }] }, [{ tx: 0x371 }, { tx: 0x722 }]);
  ok('join 有未决（如 KWP IC 0x02F9）→ 族=自身∪全库并集（判据=join 证据，非模块特判）',
    fam3.map((f) => f.tx.toString(16)).join(',') === '722,371', fam3.map((f) => f.tx.toString(16)).join(','));
}

// ===== 6. parseResp ISO-TP =====
console.log('\n[6] parseResp ISO-TP');
{
  const r = parseResp('7E8 03 62 F1 90');
  ok('single frame', r.kind === 'ok' && r.body[0] === 0x62, r.body.map((b) => b.toString(16)).join(' '));
  // 首帧带 6 字节，每条连续帧带 7 字节 → 6+7+7 = 20
  const m = parseResp('7E8 10 14 62 F1 90 57 50 30\n7E8 21 41 41 32 41 39 46 53\n7E8 22 31 32 33 34 35 36 37');
  ok('multi-frame reassembly', m.kind === 'ok' && m.body.length === 20, 'len=' + m.body.length);
  const n = parseResp('7E8 03 7F 22 31');
  ok('NRC detected', n.kind === 'nrc' && n.code === 0x31, 'code=' + n.code);
  const tr = parseResp('7E8 05 5A 9F');
  ok('单帧声明 5 字节、实收 2 字节 → truncated（不能当成功）',
     tr.kind === 'truncated' && tr.expected === 5 && tr.received === 2,
     `kind=${tr.kind} expected=${tr.expected} received=${tr.received}`);
  // 单帧前的连续帧：没有首帧，不能拼进 body
  const orphan = parseResp('7E8 21 06 07 08 09');
  ok('孤立连续帧被忽略（无首帧）', orphan.kind === 'empty' && orphan.body.length === 0,
     `kind=${orphan.kind} len=${orphan.body.length}`);
  // 单帧后再来连续帧：不能把两段不相关载荷拼接
  const sfThenCf = parseResp('7E8 03 62 F1 90\r7E8 21 11 22 33 44');
  ok('单帧后的连续帧被忽略（不拼接）', sfThenCf.kind === 'ok' && sfThenCf.body.length === 3,
     `kind=${sfThenCf.kind} len=${sfThenCf.body.length}`);
}

// ===== 7. 非 ASAP1A seed/key（真值对拍 真值对拍）=====
console.log('\n[7] 非 ASAP1A seed/key —— 真值对拍 真值');
{
  const { computeNonAsapKey, nonAsapForName, nonAsapForModule, platformForModel, MODEL_PLATFORM, MODEL_PLATFORM_STATUS, NON_ASAP_BY_MODULE }
    = await import('./src/seedkey-nonasap.js');
  const { resolveKeyByName } = await import('./src/seedkey-resolver.js');
  const { variantForName } = await import('./src/seedkey-name-map.js');

  // ⚠️ 期望值全部来自 仿真 真值对拍 实跑（原厂口令算法库），
  //    **不是** JS 自己算出来再抄回去 —— 否则实现错了也照样「通过」。
  //    PSM8 那条尤其要看大小写：C 是 sprintf("%02X") 大写。
  const CASES = [
    // [函数名, seed 字节, 期望 key 字节]
    ['SecurityAccess_9x7_ALLRAD', [0x12, 0x34], [0x00, 0x10]],
    ['SecurityAccess_9x7_ALLRAD', [0xff, 0xff], [0x00, 0x00]],
    ['SecurityAccess_9x7_ALLRAD', [0x80, 0x00], [0x00, 0x00]],
    ['SecurityAccess_9x7_ALLRAD', [0x01, 0x02], [0x01, 0x02]],
    ['SecM_9x7_PCMKey',           [0x12, 0x34], [0x26, 0x26]],
    ['SecM_9x7_PCMKey',           [0xff, 0xff], [0xff, 0xff]],
    ['SecM_9x7_PCMKey',           [0x80, 0x00], [0x88, 0x00]],
    ['SecM_9x7_PCMKey',           [0x01, 0x02], [0x02, 0x04]],
    // PSM8 输出是 ASCII 大写 hex —— ffffffff → "FFFF" 是唯一能区分大小写的点
    ['SeedAndKeyPag_9x7_SK_PSM8', [0x12, 0x34], [...'0004'].map((c) => c.charCodeAt(0))],
    ['SeedAndKeyPag_9x7_SK_PSM8', [0xff, 0xff], [...'FFFF'].map((c) => c.charCodeAt(0))],
    ['SeedAndKeyPag_9x7_SK_PSM8', [0x80, 0x00], [...'8000'].map((c) => c.charCodeAt(0))],
    ['SeedAndKeyPag_9x7_SK_PSM8', [0x01, 0x02], [...'2112'].map((c) => c.charCodeAt(0))],
    ['ASAM_seedkey_Airbag_Upload_CONFIDENTIAL', [0x12, 0x34, 0x56, 0x78], [0x14, 0x07, 0x79, 0xb7]],
    ['ASAM_seedkey_Airbag_Upload_CONFIDENTIAL', [0xff, 0xff, 0xff, 0xff], [0x90, 0x4a, 0xfb, 0xde]],
    ['ASAM_seedkey_Airbag_Upload_CONFIDENTIAL', [0x80, 0x00, 0x00, 0x00], [0x2b, 0xc6, 0xba, 0xf4]],
    ['ASAM_seedkey_Airbag_Upload_CONFIDENTIAL', [0x01, 0x02, 0x03, 0x04], [0x2d, 0xab, 0x90, 0x2e]],
    // 992 SA2（50 字节内联程序，2026-10-17 抽表 + 真值对拍 4/4）
    ['SecurityAccess_BV_SteerAssisUDS_992', [0x12, 0x34, 0x56, 0x78], [0x31, 0x7a, 0x1a, 0x3d]],
    ['SecurityAccess_BV_SteerAssisUDS_992', [0xff, 0xff, 0xff, 0xff], [0x03, 0xbe, 0x78, 0xea]],
    ['SecurityAccess_BV_SteerAssisUDS_992', [0x80, 0x00, 0x00, 0x00], [0x18, 0xc2, 0xfc, 0x5c]],
    ['SecurityAccess_BV_SteerAssisUDS_992', [0x01, 0x02, 0x03, 0x04], [0x01, 0xd6, 0x20, 0x38]],
  ];
  const hex = (u8) => [...u8].map((b) => b.toString(16).padStart(2, '0')).join('');
  for (const [name, seed, want] of CASES) {
    let got = null, err = null;
    try { got = computeNonAsapKey(name, Uint8Array.from(seed)).key; } catch (e) { err = e.message; }
    ok(`${name} seed=${hex(seed)}`,
       got && hex(got) === hex(want),
       err ? 'ERR ' + err : `真值对拍=${hex(want)} got=${hex(got)}`);
  }

  // PSM8 大小写专项（回归：上一轮小写实现混过了对拍）
  ok('PSM8 输出是大写 hex', (() => {
    const k = computeNonAsapKey('SeedAndKeyPag_9x7_SK_PSM8', Uint8Array.of(0xff, 0xff)).key;
    return String.fromCharCode(...k) === 'FFFF';
  })());

  // seed 长度不符必须拒算，绝不截断
  ok('PSM8 seedLen=2 才算（3 字节拒算）', (() => {
    try { computeNonAsapKey('SeedAndKeyPag_9x7_SK_PSM8', Uint8Array.of(1, 2, 3)); return false; }
    catch (e) { return /长度/.test(e.message); }
  })());
  ok('Airbag 5 字节 seed 拒算', (() => {
    try { computeNonAsapKey('ASAM_seedkey_Airbag_Upload_CONFIDENTIAL', Uint8Array.of(1, 2, 3, 4, 5)); return false; }
    catch (e) { return /长度/.test(e.message); }
  })());

  // 992 那个 SA2 已抽表（50 字节内联程序）
  ok('992 SteerAssisUDS 已实现（SA2 50 字节程序）', (() => {
    const r = computeNonAsapKey('SecurityAccess_BV_SteerAssisUDS_992', Uint8Array.of(0x12, 0x34, 0x56, 0x78));
    return hex(r.key) === '317a1a3d';
  })());

  // 名字分发：精确函数名 + **平台限定**模块名
  ok('精确函数名命中非 ASAP1A', nonAsapForName('SecurityAccess_9x7_ALLRAD')?.seedLen === 2);
  ok('992 平台 BV_SteerAssisUDS 命中（SPECF 证据）',
     nonAsapForModule('992', 'BV_SteerAssisUDS')?.name === 'SecurityAccess_BV_SteerAssisUDS_992');
  // ⚠️ 同名模块跨平台必须分开 —— 不分平台会把 E3/G2 用上 992 算法
  ok('E3 平台 BV_SteerAssisUDS **不**命中 992 算法', nonAsapForModule('E3', 'BV_SteerAssisUDS') === null);
  ok('G2 平台 BV_SteerAssisUDS **不**命中 992 算法', nonAsapForModule('G2', 'BV_SteerAssisUDS') === null);
  ok('9X7 平台 _9x7_psm 命中 PSM8', nonAsapForModule('9X7', '_9x7_psm')?.name === 'SeedAndKeyPag_9x7_SK_PSM8');
  ok('9X7 平台 _9x7_pcm2_mmi 命中 PCMKey', nonAsapForModule('9X7', '_9x7_pcm2_mmi')?.name === 'SecM_9x7_PCMKey');
  ok('9X1 平台 _9x7_psm **不**命中（模块本就只在 9X7）', nonAsapForModule('9X1', '_9x7_psm') === null);
  // ⚠️ 堵住手误：查找时两侧都 .toUpperCase()，表里的 key 必须**已经是大写**，
  //    否则 `_9x7_pcm2_tel` 这种会静默查不到（2026-10-17 真踩过：TEL 那条写成了小写 x）
  ok('NON_ASAP_BY_MODULE 的 key 全是大写（查找是大小写不敏感的）',
     Object.keys(NON_ASAP_BY_MODULE).every((k) => k === k.toUpperCase()),
     Object.keys(NON_ASAP_BY_MODULE).filter((k) => k !== k.toUpperCase()).join(','));
  ok('9X7 六个 pcm2 子模块全部命中', ['AMP', 'CDC', 'GW', 'MMI', 'NAVI', 'TEL']
     .every((s) => nonAsapForModule('9X7', `_9x7_pcm2_${s.toLowerCase()}`)?.name === 'SecM_9x7_PCMKey'));

  // model → platform（对照车数据校验，数据变了测试会红）
  ok('911（992）→ 992', platformForModel('911（992）') === '992');
  ok('911（997）→ 9X7', platformForModel('911（997）') === '9X7');
  ok('未知车型 → null（不猜）', platformForModel('不存在的车') === null);
  {
    // P1-02：车型正文不再复制到 data/models；model→platform 的包内证据源是
    // data/model-bindings.json（MENU + SYSP + TEXT_CN 坐标），运行时表必须逐条一致。
    const bindings = JSON.parse(readFileSync('./data/model-bindings.json', 'utf8'));
    const rows = Object.entries(bindings.models || {});
    const bad = rows.filter(([model, row]) => platformForModel(model) !== row.platform
      || MODEL_PLATFORM_STATUS[model] !== row.status);
    ok(`model→platform 对照包内 MENU/SYSP 证据（${rows.length} 个车型）`,
      rows.length === 25 && bad.length === 0,
      bad.slice(0, 3).map(([m]) => m).join(' | '));
    ok('MODEL_PLATFORM 与 model-bindings 键集完全一致（无 isDefault/车型复制兜底）',
      JSON.stringify(Object.keys(MODEL_PLATFORM).sort()) === JSON.stringify(rows.map(([m]) => m).sort())
        && rows.filter(([, r]) => r.status === 'modelAmbiguous').length === 4
        && rows.filter(([, r]) => r.status === 'modelAmbiguous').every(([, r]) => r.platform === null),
      `verified=${rows.filter(([, r]) => r.status === 'verified').length}`
        + ` ambiguous=${rows.filter(([, r]) => r.status === 'modelAmbiguous').length}`);
  }
  // ⚠️ 这三个在 ASAP1A 表里已有正解，非 ASAP1A **绝不能抢**
  ok('Allrad 不被非 ASAP1A 抢走', nonAsapForName('Allrad') === null);
  ok('PSM 不被非 ASAP1A 抢走', nonAsapForName('PSM') === null);
  ok('Airbag 不被非 ASAP1A 抢走', nonAsapForName('Airbag') === null);
  ok('ASAM_seedkey_Airbag（ASAP1A）不被抢走', nonAsapForName('ASAM_seedkey_Airbag') === null
     && variantForName('ASAM_seedkey_Airbag') === 'B74881986F0C8ECE89CD36FB0EB54F84');

  // resolveKeyByName 端到端：2 字节 seed 不能丢字节
  ok('resolveKeyByName 2 字节 seed 不丢字节', (() => {
    const r = resolveKeyByName('SecurityAccess_9x7_ALLRAD', Uint8Array.of(0x12, 0x34));
    return hex(r.key) === '0010' && r.nonAsap === true;
  })());
  ok('resolveKeyByName 传 32 位也能算（回退路径）', (() => {
    const r = resolveKeyByName('SecurityAccess_9x7_ALLRAD', 0x12340000);
    return hex(r.key) === '0010';
  })());

  // —— 响应解析自适应（2026-11-04 实车总根因回归）——
  {
    const { parseRespAuto } = await import('./src/coder.js');
    // ① 裸 ISO-TP 多帧（vLinker 不认 ATCAF1 的实车原始输出）：PCI 必须剥干净
    const vin = parseRespAuto(
      '7E810135A9057503041\n7E8214232393833454B\n7E822313930303833AA', '1A90', 0x1A);
    const txtOf = (p) => (p.body || []).slice(2).filter((c) => c >= 0x20 && c < 0x7f)
      .map((c) => String.fromCharCode(c)).join('');
    ok('CAF0 多帧重组剥 PCI（1A 90 出完整 VIN）', txtOf(vin) === 'WP0AB2983EK190083');
    // ② 裸帧单帧 NRC：body[0] 必须是 7F（此前被 PCI 顶掉 → SID 回退/报错全失灵）
    const nrc = parseRespAuto('7E8037F2212', '220000', 0x22);
    ok('CAF0 单帧 NRC 识别（7F 22 12）', nrc.kind === 'nrc' && nrc.service === 0x22 && nrc.code === 0x12);
    // ③ 合规 CAF1 纯数据输出照常解析
    const caf = parseRespAuto('7E8 5A 9F 50 32 30 30', '1A9F', 0x1A);
    ok('CAF1 纯数据照常解析（识别串 P200）', txtOf(caf) === 'P200');
    // ④ 裸帧单帧识别串不得带 PCI 污染（'Z' 前缀即污染）
    const idn = parseRespAuto('7E8065A9F50323030', '1A9F', 0x1A);
    ok('CAF0 单帧识别串无污染（P200 不是 ZP200）', txtOf(idn) === 'P200');
  }

  // —— 参考诊断仪 探测协议 / 地址缓存自校验（2026-11-04 对齐）——
  {
    const appSrc = (await import('node:fs')).readFileSync('./src/app.js', 'utf8');
    const app = appSrc;
    // 2026-11-11：原厂 DriveLinksMode_1001 逐指令 —— **每候选只发 1 帧** 22 14 09；
    //   补帧 22 11 02 只发生在 n=0 链路绑定失败。已删除 2026-11-10 的多帧族链自创扩展。
    ok('A8 已撤回（不再按 blockKey 猜探针帧）',
       !/PROBE_CMDS_BY_BLOCKKEY/.test(app) && !/probeCmdsForEntry/.test(app));
    ok('地址发现固定为原厂单帧 221409（不再按协议族分叉）',
       /function probeChainFor\(\)\s*\{\s*return \['221409'\];/.test(app)
       && !/family === 'kwp'\) return \['1A9F'\]/.test(app));
    // 2026-11-10：flags 解析 / 表头裁剪两个函数**从未接线**（死代码），已删除。
    // 断言改为「确实删掉且不留假对齐」——不再要求源码里存在这两个名字。
    ok('探测 flags/裁剪死代码已退休（未接线 → 删除，不冒充已对齐）',
       !/probeFlagsFromResp/.test(app) && !/pruneRowsByFlags/.test(app));
    ok('地址缓存/手工兜底已退役（终审③，0 自创）',
       !/saveAddrOverride|loadAddrOverrides|ADDR_OVERRIDE_KEY/.test(app));
    ok('每次进模块新鲜解析（终审③）',
       /新鲜解析/.test(app) && !/addrKey\(/.test(app));
    ok('同构签名含值域/枚举（防同位置不同取值表误解锁）',
       /sigOf[\s\S]{0,400}enum/.test(app));
    ok('三级寻址落地（唯一候选免探测直进）',
       /addrTableUnique/.test(app) && /表唯一候选（免探测）/.test(app));
    ok('约束拟合不猜默认变体（零/多拟合保持未识别）',
       /variantFitsBlocks/.test(app)
       && /selectVariantAfterRead\(\{/.test(app)
       && /identityBlocked/.test(app)
       && !/state\.selectedVariant\[mod\] = def/.test(app));
    ok('模拟车同样受身份/变体 fail-closed',
       !/模拟车免检落定/.test(app) && /identityBlocked/.test(app));
  }

  // —— 内联 MULADD（32 点 真值对拍 合成 + 独立复核）——
  const { computeVariantKey, INLINE_MULADD, INLINE_OTHER_PENDING } = await import('./src/seedkey-registry.js');
  ok('INLINE_MULADD 已收编（当前 ' + Object.keys(INLINE_MULADD).length + '）', Object.keys(INLINE_MULADD).length >= 6);
  ok('INLINE_OTHER_PENDING 仍在收窄（当前 ' + INLINE_OTHER_PENDING.length + '）', INLINE_OTHER_PENDING.length < 38);
  {
    const { readFileSync } = await import('node:fs');
    // ★ 2026-11-04：/tmp 路径重启即丢（本机实测 npm test 挂），统一走仓库内向量
    // ★ 2026-11-17：干净 clone 上该文件不存在 —— 先探测再读，缺则可见 SKIP。
    if (!existsSync(VECTORS_PEND)) {
      skipped('MULADD 六变体 × 32 点 真值对拍', LOCAL_ASSET_WHY);
    } else {
      const samp = JSON.parse(readFileSync(VECTORS_PEND, 'utf8'));
      let okN = 0, badN = 0, bads = [];
      for (const id of Object.keys(INLINE_MULADD)) {
        for (const r of (samp[id] || [])) {
          const seed = Uint8Array.from(r.seed.match(/../g).map((x) => parseInt(x, 16)));
          const got = [...computeVariantKey(id, seed).key].map((b) => b.toString(16).padStart(2, '0')).join('').toUpperCase();
          if (got === r.key) okN++; else { badN++; bads.push(`${id.slice(0, 8)}:${r.seed}`); }
        }
      }
      ok(`MULADD 六变体 × 32 点 真值对拍（${okN} 点）`, badN === 0, bads.slice(0, 3).join(' '));
    }
  }
  // ⚠️ 高价值：`Allrad` / `KLSM` / `Dummy` 共用 CB4E06 —— 现在必须能算
  ok('Allrad（ASAM_seedkey_Allrad）现在能算 key', (() => {
    try {
      const r = resolveKeyByName('ASAM_seedkey_Allrad', Uint8Array.of(0x12, 0x34, 0x56, 0x78));
      return r.key?.length === 4 && r.algo === 'MULADD';
    } catch (e) { return false; }
  })());
  ok('CB4E06 与 C3E762 是同一算法（参数一致）',
     INLINE_MULADD['CB4E06CAEDC58D35B8055A240C1B1B89'].A === INLINE_MULADD['C3E7624220B63E3BE18878067DE4748C'].A
     && INLINE_MULADD['CB4E06CAEDC58D35B8055A240C1B1B89'].B === INLINE_MULADD['C3E7624220B63E3BE18878067DE4748C'].B);

  // —— mode 路径：0x48 = ~seed（mode 0x48  size=136 真函数）——
  {
    const { pswCalc, PENDING_MODES } = await import('./src/seedkey-pswcalc.js');
    ok('mode 0x48 已收编（不再 PENDING）', !(0x48 in PENDING_MODES));
    const { readFileSync } = await import('node:fs');
    // ★ 2026-11-17：同一份 mode 表下面 0x02 段也要用，所以在这里一次性读成 `MS`（缺失为 null），
    //   两个消费点各自判 —— 不能把 `MS` 声明在某个分支里，作用域会漏。
    const MS = existsSync(VECTORS_MODE) ? JSON.parse(readFileSync(VECTORS_MODE, 'utf8')) : null;
    if (!MS) {
      skipped('mode 0x48 = ~seed 对拍 真值对拍', LOCAL_ASSET_WHY);
    } else {
      const rows = (MS['0x48'] || []).filter((r) => r.key != null);
      let okN = 0, badN = 0;
      for (const r of rows) {
        const got = pswCalc(0x48, parseInt(r.seed, 16) >>> 0).key >>> 0;
        if (got === (parseInt(r.key, 16) >>> 0)) okN++; else badN++;
      }
      ok(`mode 0x48 = ~seed 对拍 真值对拍（${okN} 点）`, badN === 0);
    }
    // ★ 2026-11-12 第十阶段：mode 0x1D 已由静态分析解出（key = seed + state），不再是待逆项。
    //   红线：state 未装载时必须拒写，绝不把离线 identity 当正解发到真车。
    ok('mode 0x1d 已收编（不再 PENDING）', !(0x1d in PENDING_MODES));
    {
      const { pswCalc: pc } = await import('./src/seedkey-pswcalc.js');
      let rejected = false;
      try { pc(0x1d, 0x12345678); } catch { rejected = true; }
      ok('mode 0x1d 未装载 state 时主动拒写（防 NRC 0x35）', rejected);
      ok('mode 0x1d 装载 state 后 key = seed + state',
        pc(0x1d, 0x12345678, { state: 0x18bd }).key === (0x12345678 + 0x18bd) >>> 0);
      ok('mode 0x1d state=0 时与离线真值表 identity 一致',
        pc(0x1d, 0x12345678, { state: 0 }).key === 0x12345678);
    }
    // mode 0x02：rotate+combine **符号扩展**语义（n==0 保留完整 seed），32/32
    ok('mode 0x02 已收编', !(0x02 in PENDING_MODES));
    {
      if (!MS) {
        skipped('mode 0x02 对拍 真值对拍', LOCAL_ASSET_WHY);
      } else {
        const rows = (MS['0x02'] || []).filter((r) => r.key != null);
        let okN = 0, badN = 0;
        for (const r of rows) {
          const got = pswCalc(0x02, parseInt(r.seed, 16) >>> 0).key >>> 0;
          if (got === (parseInt(r.key, 16) >>> 0)) okN++; else badN++;
        }
        ok(`mode 0x02 对拍 真值对拍（${okN} 点）`, badN === 0);
      }
      // n==0 时保留完整 seed —— 用 0x80000000 这个点卡住（它 n=0）；不依赖真值表
      ok('mode 0x02 n==0 时保留完整 seed',
         pswCalc(0x02, 0x80000000).key >>> 0 === 0x80000000);
    }
  }
}

// ===== 8. 特殊功能：安全访问必须在 0x31 之前 =====
console.log('\n[8] 特殊功能安全访问');
{
  const src = readFileSync('./src/app.js', 'utf8');
  // 全链路审计 E0 基准：例程安全访问 27 03 ×356 : 27 09 ×2 → showSub 走 0x03（KWP 为 0x00）。
  // v0.8.4：旧断言写死 0x09 是错基准，按审计证据改为 kwpRoutine ? 0x00 : 0x03。
  const iSec = src.indexOf('securityAccessEx({ level: kwpRoutine ? 0x00 : 0x03');
  const iRout = src.indexOf('coder.runRoutine(sf, id');
  ok('特殊功能路径调用了 securityAccessEx(0x03/0x00)', iSec > 0);
  ok('securityAccessEx 在 runRoutine **之前**', iSec > 0 && iRout > 0 && iSec < iRout);
  // 2026-11-10 修：此前写死 kwp:false → KWP 模块被发 27 09（应为 17 00）。改为按读服务判族。
  ok('特殊功能按族选安全访问（UDS 27 / KWP 17）',
     /securityAccessEx\(\{\s*level:\s*kwpRoutine\s*\?\s*0x00\s*:\s*0x03,\s*kwp:\s*kwpRoutine/.test(src)
     && /kwpRoutine\s*=\s*coder\.lastReadSid\s*!=\s*null\s*&&\s*coder\.lastReadSid\s*!==\s*0x22/.test(src));
  // MES 定论（REAUDIT-20261017）：跟随服务轮询直到响应不是 21/23/24/78
  ok('例程走 runRoutine（含 31 03 跟随轮询）', iRout > 0);
  ok('轮询可被打断（shouldStop）', /shouldStop:\s*\(\)\s*=>\s*routineAbort/.test(src));

  const coderSrc = readFileSync('./src/coder.js', 'utf8');
  ok('securityAccessEx 默认不截断 key（keyBytes=null）',
     /keyBytes\s*=\s*null/.test(coderSrc) && /if \(keyBytes != null && keyBytes > 0\) kHex = kHex\.slice/.test(coderSrc));
  // ⚠️ 断言签名里的默认值，别用宽松正则 —— 注释里也有 `keyBytes=2` 字样（踩过）
  ok('截断只在显式传 keyBytes 时发生（签名默认 null）',
     /async function securityAccessEx\(\{[^}]*keyBytes\s*=\s*null/.test(coderSrc));
  // keyBytes=0 是 SEC_PROFILES 里 KWP 项的取值，语义是「由算法决定」，不能截成空 key
  ok('keyBytes=0 不截断（不是截成 0 字节）', /keyBytes\s*>\s*0/.test(coderSrc));
}


// ===== 9. 2026-10-18 收编 mode + 三处回归 =====
console.log('\n[9] 原语 mode 收编 / 解析器 / 空 seed');
{
  const samples = loadVectors('mode-samples.json');
  // 新收编的 19 个 mode：直接拿 仿真 采样对拍（不只挑几个点）
  const modes = [0x13, 0x15, 0x16, 0x19, 0x1b, 0x1f, 0x28, 0x29, 0x2d, 0x30,
                 0x35, 0x42, 0x47, 0x4f, 0x5b, 0x5c, 0x5d, 0x65, 0x68];
  if (!samples) {
    skipped('19 个原语 mode 全部进 resolveKey 并对拍 真值对拍', LOCAL_ASSET_WHY);
  } else {
    let bad = [];
    for (const m of modes) {
      const rows = samples['0x' + m.toString(16)];
      if (!rows) continue;
      for (const r of rows) {
        if (r.key == null) continue;
        let got;
        try { got = resolveKey(m, parseInt(r.seed, 16), {}).key >>> 0; } catch (e) { got = null; }
        if (got !== parseInt(r.key, 16)) { bad.push(`0x${m.toString(16)}/${r.seed}`); }
      }
    }
    ok('19 个原语 mode 全部进 resolveKey 并对拍 真值对拍', bad.length === 0,
       bad.slice(0, 4).join(','));
  }
  // resolver 早先不认识 RAW_MODE_FNS —— 这条专防「实现了但接不上」
  ok('resolveKey(0x13) 不再抛「待逆」', (() => {
    try { resolveKey(0x13, 0x12345678, {}); return true; } catch (e) { return false; }
  })());

  // ASAM 变体全家族分发：0xB7 指向 MULADD 族（C3E76242），早先被误判「尚未解出」
  ok('resolveKey(0xB7) 走 MULADD 变体不报错', (() => {
    try { return resolveKey(0xb7, 0x12345678, {}).key > 0; } catch (e) { return false; }
  })());

  // 名字路径也要覆盖 XOR_MULADD / RC32（早先白名单里没有这两个族）
  const n1 = resolveKeyByName('ASAM_seedkey_BCM_H', new Uint8Array([0x12, 0x34, 0x56, 0x78]), {});
  ok('名字→XOR_MULADD 变体能算 key', n1.key.length === 4 && n1.key.some((b) => b !== 0));
  const n2 = resolveKeyByName('ASAM_seedkey_BDE_CODING', new Uint8Array([0x12, 0x34, 0x56, 0x78]), {});
  ok('名字→RC32 变体能算 key', n2.key.length === 4 && n2.key.some((b) => b !== 0));

  // ISO-TP 流控帧：0x30 帧不能被当载荷拼进 body（旧代码里的判断是死代码）
  // 用**真实 ATH1 形态**（每行带 CAN ID）—— 无 ID 的连写行本来就靠长度启发式，
  // 18 字符会被当成「29 位 ID + 数据」，那种输入不是实车输出。
  const p1 = parseResp('7E8 10 0A 62 01 02 03 04 05\r7E8 30 00 00\r7E8 21 06 07 08 09\r');
  ok('parseResp 跳过流控帧（0x30）',
     p1.kind === 'ok' && p1.body.length === 10 && p1.body[0] === 0x62,
     `kind=${p1.kind} len=${p1.body.length}`);

  // 空 seed 绝不能当「无需解锁」
  const fakeElm = { cmd: async () => '' };
  const c = new Coder(fakeElm, { tx: 0x7e0, rx: 0x7e8, ecuName: 'T' });
  c.writeRelease = true;
  c.seedKeyProvider = makeResolverProvider(0x05, { ecuId: null, name: 'stub' });
  let threw = false;
  try { await c.securityAccessEx({ level: 0x09, domain: 'coding' }); } catch (e) { threw = /取 seed 返回空/.test(e.message); }
  ok('securityAccessEx 空 seed 报错（不再静默「无需解锁」）', threw);
}

// ===== 10. 2026-10-18 第二轮：变体家族收编 =====
console.log('\n[10] 变体家族收编（RC16 / RC16B / BYTELOOP / 移位反馈32 / RORADD26 / CRC24 / RC_VAR）');
{
  const S = loadVectors('pend-samples.json');
  const ids = ['E70BF466', 'C1CBA4AF', '2BF9206C', 'D2ACD9A3', '3EF21C75', 'C5A5A0A7',
               'CF204DC3', 'ED8C844E', '42FFC7E0', '76F77EB4', '9316E2B4',
               '1C6D5638', '0A8B1B4C', '11747BDA', '01A56221', '9E46569F',
               'E006B2FF', 'F7297A9C',
               // 2026-10-18 第六轮收编：CRC32（EPB_VR7/VR8）+ NOT_MULADD（9x1 BKE）
               '7F6DED18', '_NEW9x1BKE'];
  if (!S) {
    skipped('20 个变体 × 32 点全部对上 真值对拍', LOCAL_ASSET_WHY);
  } else {
    const bad = [];
    for (const pre of ids) {
      const full = Object.keys(S).find((k) => k.startsWith(pre));
      if (!full) { bad.push(pre + ':无采样'); continue; }
      for (const r of S[full]) {
        if (r.key == null) continue;
        const v = parseInt(r.seed, 16) >>> 0;
        const bytes = Uint8Array.of((v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255);
        let got;
        try { got = Array.from(computeVariantKey(full, bytes).key).map((x) => x.toString(16).padStart(2, '0')).join(''); }
        catch (e) { got = 'ERR'; }
        if (got.toLowerCase() !== r.key.toLowerCase()) { bad.push(`${pre}/${r.seed}`); break; }
      }
    }
    ok('20 个变体 × 32 点全部对上 真值对拍', bad.length === 0, bad.slice(0, 5).join(','));
  }

  // 位抽取里「数组顺序 ≠ 权重」是这次踩过的坑（E006B2FF 第一次就写反了）
  const e006 = computeVariantKey('E006B2FF19D9E1784A4B1E156444432B',
    Uint8Array.of(0x12, 0x34, 0x56, 0x78));
  ok('E006B2FF 位权重没写反（seed 12345678 → 7a36767e）',
     Array.from(e006.key).map((x) => x.toString(16).padStart(2, '0')).join('') === '7a36767e');

  // ✅ 2026-10-18 第六轮：最后两条待逆都收编了，INLINE_OTHER_PENDING 清空。
  //    现在断言反过来 —— **必须能算且等于 真值对拍**（不是「不抛错」就算过）。
  ok('INLINE_OTHER_PENDING 已清空（name-map 71/71 全可算）',
     INLINE_OTHER_PENDING.length === 0, `剩 ${INLINE_OTHER_PENDING.length} 条`);

  // 7F6DED18 —— 32 位位串行 CRC + 收尾半字节置换
  {
    const k = computeVariantKey('7F6DED184289B009A3EBCF9DB4EE46F7', Uint8Array.of(0x12, 0x34, 0x56, 0x78));
    const got = Array.from(k.key).map((x) => x.toString(16).padStart(2, '0')).join('');
    ok('7F6DED18 已收编（seed 12345678 → 70505f43）', got === '70505f43', `got=${got}`);
    // ⚠️ 反退化：判据必须是 m ^ bit。按「只看移出的位 m」建模会得到恒差 0x301A8951 的结果
    //    （差值恒定 = 数据/初值错，不是判据错），这条断言专治把判据改回去。
    const k0 = computeVariantKey('7F6DED184289B009A3EBCF9DB4EE46F7', Uint8Array.of(0, 0, 0, 0));
    ok('7F6DED18 seed 全 0 → 00bc842f（判据 m^bit 没被改回 m）',
       Array.from(k0.key).map((x) => x.toString(16).padStart(2, '0')).join('') === '00bc842f');
  }

  // _NEW9x1BKE —— NOT_MULADD(~s, 0xB548AD3E, 0x62A6FA29)，seed **必须是 4 字节**
  {
    const k = computeVariantKey('_NEW9x1BKE', Uint8Array.of(0x12, 0x34, 0x56, 0x78));
    const got = Array.from(k.key).map((x) => x.toString(16).padStart(2, '0')).join('');
    ok('_NEW9x1BKE 已收编（seed 12345678 → bc8243db）', got === 'bc8243db', `got=${got}`);
    let t2 = false;
    try { computeVariantKey('_NEW9x1BKE', Uint8Array.of(0x12, 0x34)); } catch (e) { t2 = true; }
    ok('_NEW9x1BKE 只读 4 字节 seed，2 字节一律拒算（C 里根本不看 param_2）', t2);
  }
  // 3D536546 现在要能算，且结果必须等于 真值对拍（不是「不抛错」就算过）
  {
    const k = computeVariantKey('3D5365460CB39FEFC14651DF5075A1B8', Uint8Array.of(0x12, 0x34, 0x56, 0x78));
    const got = Array.from(k.key).map((x) => x.toString(16).padStart(2, '0')).join('');
    const pend3d = loadVectors('pend-samples.json');
    if (!pend3d) {
      skipped('3D536546 已收编且对上 真值对拍', LOCAL_ASSET_WHY);
    } else {
      const want = (pend3d['3D5365460CB39FEFC14651DF5075A1B8']
        .find((r) => r.seed === '12345678') || {}).key || '';
      ok('3D536546 已收编且对上 真值对拍', got === want.toLowerCase(), `got=${got} want=${want}`);
    }
  }
}

// ===== 11. 例程跟随轮询（MES 定论：NRC 21/23/24/78 → 31 03 轮询到完成） =====
console.log('\n[11] 例程跟随服务轮询（NRC 0x78 → 31 03）');
{
  const mkCoder = (handler) => {
    const c = new Coder(new Elm327(new FakePort(), { timeoutMs: 1 }),
      { tx: 0x6C0, rx: 0x6C8, verbose: false });
    c.specialWriteRelease = true;   // 本段单独验证例程轮询，不重复测试写域闸门。
    c.uds = handler;
    return c;
  };

  // ① 31 01 回 0x78，31 03 先回 0x78 再回 0x21，第三次出正响应
  {
    let n3103 = 0;
    const seen = [];
    const c = mkCoder(async (hex) => {
      seen.push(hex);
      if (hex.startsWith('3101')) throw new CodingError('例程未完成', 0x78);
      n3103 += 1;
      if (n3103 === 1) throw new CodingError('响应挂起', 0x78);
      if (n3103 === 2) throw new CodingError('忙', 0x21);
      return { kind: 'ok', body: [0x71, 0x01, 0x02, 0x03] };
    });
    const { result, polled } = await c.runRoutine(0x01, 0x0203, '', { intervalMs: 1, maxMs: 5000 });
    ok('31 01 回 NRC 0x78 时不判失败，转 31 03 轮询', polled === 3, `polled=${polled}`);
    ok('轮询最终取到正响应 71', Array.from(result.body).join(',') === '113,1,2,3');
    ok('轮询只在「未完成」类 NRC 上继续', seen.filter((h) => h.startsWith('3103')).length === 3);
  }

  // ② 非「未完成」NRC 必须立刻抛，不许轮询（0x33 安全拒绝 → 轮询只会白吃尝试计数）
  {
    const c = mkCoder(async (hex) => {
      if (hex.startsWith('3101')) throw new CodingError('安全访问被拒', 0x33);
      throw new Error('不该走到 3103');
    });
    let threw = null;
    try { await c.runRoutine(0x01, 0x0203, '', { intervalMs: 1 }); } catch (e) { threw = e; }
    ok('NRC 0x33 立刻抛出，不转轮询', threw instanceof CodingError && threw.nrc === 0x33);
  }

  // ③ 轮询超时必须报错，且明确提示「不要重复点执行」
  {
    const c = mkCoder(async () => { throw new CodingError('忙', 0x21); });
    let threw = null;
    try { await c.runRoutine(0x01, 0x0203, '', { intervalMs: 1, maxMs: 30 }); } catch (e) { threw = e; }
    ok('轮询超时抛错而不是假成功',
       threw instanceof CodingError && /未完成/.test(threw.message), threw && threw.message);
    ok('超时提示禁止重复 startRoutine', threw && /不要重复点/.test(threw.message));
  }

  // ④ stopRoutine(0x02) 不轮询（「取消」等下去没意义）；查结果(0x03) 要轮询
  {
    let n = 0;
    const c = mkCoder(async (hex) => {
      n += 1;
      throw new CodingError('忙', 0x21);
    });
    let threw = null;
    try { await c.runRoutine(0x02, 0x0203, '', { intervalMs: 1 }); } catch (e) { threw = e; }
    ok('stopRoutine 不转轮询', threw instanceof CodingError && threw.nrc === 0x21 && n === 1, `n=${n}`);
  }
  {
    let n3103 = 0;
    const c = mkCoder(async (hex) => {
      // 第 1 次是 runRoutine 自己的 31 03，第 2 次是轮询第 1 圈，第 3 次才出结果
      if (hex.startsWith('3103') && ++n3103 >= 3) return { kind: 'ok', body: [0x71, 0x03, 0x00] };
      throw new CodingError('忙', 0x21);
    });
    const { polled } = await c.runRoutine(0x03, 0x0203, '', { intervalMs: 1, maxMs: 5000 });
    ok('查结果(0x03) 也转轮询', polled === 2, `polled=${polled}`);
  }

  // ⑤ 用户取消要能打断轮询（MES：取消后应发恢复命令）
  {
    let n = 0;
    const c = mkCoder(async () => { n += 1; throw new CodingError('忙', 0x21); });
    let threw = null;
    try {
      await c.runRoutine(0x01, 0x0203, '', { intervalMs: 1, maxMs: 5000, shouldStop: () => n >= 2 });
    } catch (e) { threw = e; }
    ok('shouldStop 能打断轮询', threw instanceof CodingError && /中止/.test(threw.message));
    ok('打断后不再继续敲 ECU', n === 2, `n=${n}`);
  }
}

// ===== 12. 原厂「无 case」mode 绝不能发出全零 key =====
console.log('\n[12] mode 无 case → 拒发 key（不得发 00 00 00 00）');
{
  const mkCoder = (resp) => {
    const c = new Coder(new Elm327(new FakePort(), { timeoutMs: 1 }),
      { tx: 0x6C0, rx: 0x6C8, verbose: false });
    c.writeRelease = true;
    c.elm.cmd = async () => resp;   // 固定应答
    return c;
  };
  // 真车 ATCAF1：适配器已剥 PCI，应答就是纯数据；当前绑定 provider 声明并证明
  // 4 字节 seed；用未列入 manifest 向量的 12 34 56 79 专测 needsKey:false 分支。
  // ⚠️ 2026-10-29：此前写成 `04 67 09 12 34`（CAF0 带 PCI），测的是旧解析口径，
  //    与真车不符 —— 换 CAF1 后 body[0] 会变成 0x04，直接误报「响应异常」。
  const SEED_SF = '67 09 12 34 56 79';

  // ★ P0-02：provider 品牌化后裸 {verified:true} 在 provider 闸即被拒。
  //   「无 case（needsKey:false）」语义改由受控工厂 mintBoundProvider 的 meta 表达：
  //   calc 对 manifest 向量照常复算（否则铸造直接抛错），仅对测试 seed 12 34 56 79 返回空 key
  //   —— 模拟原厂无 case 的 outLen=0 形态。
  const noCaseBound = () => {
    const base = makeResolverProvider(0x05, { ecuId: null, name: 'no-case' });
    return mintBoundProvider('mode:0x5', (seed, level) => (
      Array.from(seed).join(',') === '18,52,86,121' ? new Uint8Array(0) : base.calc(seed, level)
    ), { name: 'no-case-bound', needsKey: false });
  };

  // ① 无 case mode（0x83，DRIVELINKS 里 29 条）：必须拒写，且**一条 key 都不许发**
  {
    const c = mkCoder(SEED_SF);
    const sent = [];
    const realCmd = c.elm.cmd;
    c.elm.cmd = async (h, t) => { sent.push(h); return realCmd(h, t); };
    c.seedKeyProvider = noCaseBound();
    let threw = null;
    try { await c.securityAccessEx({ level: 0x09, kwp: false, domain: 'coding' }); } catch (e) { threw = e; }
    ok('无 case mode 拒写（不静默通过）', threw instanceof CodingError, threw && threw.message.slice(0, 40));
    ok('报错指向「模块/会话/寻址」而不是算法', threw && /没有对应的算法分支/.test(threw.message));
    // 只筛 UDS 请求（address() 还会发 ATSP6/ATSH/ATCRA/ATFCSH）
    const udsReq = sent.filter((h) => /^27/i.test(h));
    // UDS level 0x09 实测形态是 `27 09 01 00`（带 2 字节尾参）；securityAccessEx 必须对齐。
    ok('只发了取 seed 一条（27 09 01 00），没发 key',
       udsReq.length === 1 && udsReq[0] === '27090100', udsReq.join(','));
  }

  // ② 有算法 mode（0x05，manifest 有字节签名 + 可复算向量）仍要正常发 key
  //   ★ P0-02：0x59 无包内可复算向量 → makeResolverProvider 返回未绑定（verified:false），
  //     不能用于「可写」fixture；改用同一条受控工厂的有绑定 mode 0x05。
  {
    const c = mkCoder(SEED_SF);
    const sent = [];
    const realCmd = c.elm.cmd;
    c.elm.cmd = async (h, t) => { sent.push(h); return realCmd(h, t); };
    c.seedKeyProvider = makeResolverProvider(0x05, {});
    const okRun = await c.securityAccessEx({ level: 0x09, kwp: false, domain: 'coding' });
    ok('有算法 mode 正常解锁', okRun === true);
    const udsReq = sent.filter((h) => /^27/i.test(h));
    ok('发出的 key 非空且非全零',
       udsReq.length === 2 && /^270A/i.test(udsReq[1]) && !/^270A0+$/i.test(udsReq[1]),
       udsReq.join(','));
  }

  // ③ provider.calc 必须按 outlen 返回长度，不能一律 4 字节
  {
    const p0 = makeResolverProvider(0x83, {});
    ok('无 case → calc 返回 0 字节（不是 4 个 0）', p0.calc(new Uint8Array([1, 2, 3, 4])).length === 0);
    ok('provider 暴露 needsKey=false', p0.needsKey === false);
    const p1 = makeResolverProvider(0x59, {});
    ok('有算法 → calc 返回 4 字节', p1.calc(new Uint8Array([1, 2, 3, 4])).length === 4);
    ok('provider 暴露 needsKey=true', p1.needsKey === true);
  }

  // ④ 覆盖率口径：ZERO 假成功不能算「已收编」
  //    ★ 2026-11-09 mode 收口：按记录真值 mode 出表（旧 m=记录偏移低字节已废）。
  //    总数 980→1072：旧生成器目录扫 0x570 截断（174 ECU），真目录 209 ECU/1072 条目。
  //    ★ 2026-11-12 块边界修正（RE-GAPVERIFY §2）：1072→1070 —— 旧「recOff 越界 ×2」
  //      是幻影条目（0x0f41/0x0f51 块 count 多 1，邻块头被当记录），不是异文件引用。
  //      修解析边界后越界拒写归零（真 recOff 72413/72694/75265/75308 全在体内）。
  {
    const dl = JSON.parse(readFileSync('./data/drivelinks.json', 'utf8'));
    let real = 0, noAlgo = 0, threw = 0, tot = 0, nulls = 0;
    for (const [ecu, arr] of Object.entries(dl.ecu)) {
      for (const r of arr) {
        tot++;
        if (r.mode == null) { nulls++; threw++; continue; }
        try {
          const x = resolveKey(r.mode, 0x12345678);
          if (x.needsKey === false) noAlgo++; else real++;
        } catch (e) { threw++; }
      }
    }
    ok('DRIVELINKS 总数 1070（209 ECU 全目录 · 块边界修正后幻影行归零）', tot === 1070, `tot=${tot}`);
    ok('真·有算法 ≥ 600 条', real >= 600, `real=${real}`);
    ok('「原厂无 case」条目被单独计数，不混入已收编', noAlgo > 0 && noAlgo < tot, `noAlgo=${noAlgo}`);
    ok('明确拒写=mode 0x1d×4（记录越界拒写已按块边界修正归零）',
      threw === 4 && nulls === 0, `threw=${threw} nulls=${nulls}`);
    console.log(`       （口径：有算法 ${real} / 无 case ${noAlgo} / 拒写 ${threw}（含越界 ${nulls}） = ${tot}）`);
  }
}

// ── [13] 字长 VM（mode 0x6E–0x77 族）──────────────────────────────────────
// 真机 真值对拍 向量固化在 tools/vectors/wordvm-samples.json（9 mode × 32 点，
// 由 tools/sample-modes.py 跑 仿真 实跑 .so 采集）。
{
  console.log('\n[13] 字长 VM（64 位累加器解释器）');
  const { wordVmRun } = await import('./src/seedkey-wordvm.js');
  const { WORDVM_PROGRAMS, pswCalc } = await import('./src/seedkey-pswcalc.js');
  const v = loadVectors('wordvm-samples.json');
  const h2b = (h) => Uint8Array.from(h.match(/../g).map((x) => parseInt(x, 16)));

  if (!v) {
    // 这一组三条都靠同一张表：9 mode 覆盖、逐点对拍、以及「字节版会错」这个反例。
    skipped('字长 VM 向量覆盖 / 逐点对拍 / 0x73 字节版对照', LOCAL_ASSET_WHY, 3);
  } else {
    ok('向量覆盖 9 个 mode', Object.keys(v).length === 9, Object.keys(v).join(','));
    let tot = 0, bad = 0; const badModes = [];
    for (const [name, rows] of Object.entries(v)) {
      const mode = parseInt(name.slice(-2), 16);
      const p = h2b(WORDVM_PROGRAMS[mode]);
      let okN = 0;
      for (const r of rows) {
        tot++;
        const got = (wordVmRun(parseInt(r.seed, 16), p) >>> 0).toString(16).toUpperCase().padStart(8, '0');
        if (got === r.key.toUpperCase()) okN++; else bad++;
      }
      if (okN !== rows.length) badModes.push(`0x${mode.toString(16)}(${okN}/${rows.length})`);
    }
    ok(`字长 VM 对拍 ${tot} 点全过`, bad === 0, bad ? badModes.join(' ') : `${tot} 点`);

    // 0x73 是字长 VM 的「分水岭」：字节版 sa2Run 只能对 28/32，
    // 差在 SHR1 的 bit31 还要吃「SUB 借位留下的 hi」。这条断言防止退回字节版。
    const { sa2Run } = await import('./src/seedkey-sa2.js');
    const rows73 = v['mode_0x73'];
    const p73 = h2b(WORDVM_PROGRAMS[0x73]);
    let byteOk = 0;
    for (const r of rows73) {
      const got = (sa2Run(parseInt(r.seed, 16), p73) >>> 0).toString(16).toUpperCase().padStart(8, '0');
      if (got === r.key.toUpperCase()) byteOk++;
    }
    ok('0x73 字节版会错（证明必须用字长 VM）', byteOk < rows73.length, `${byteOk}/${rows73.length}`);
  }
  // 字长版对拍是常数自证，不依赖向量表 —— 缺资产时这条照样要跑
  ok('0x73 字长版全对', pswCalc(0x73, 0x3456789A).key === 0x7f5c8864,
     (pswCalc(0x73, 0x3456789A).key >>> 0).toString(16));

  // 分发器必须走 wordVmRun，不是 sa2Run
  ok('pswCalc 对 0x6E 报 WORDVM 算法名', /WORDVM/.test(pswCalc(0x6e, 1).algo), pswCalc(0x6e, 1).algo);
  ok('0x6E/0x73/0x75/0x76/0x77 都不再走 PENDING',
     [0x6e, 0x6f, 0x70, 0x71, 0x72, 0x73, 0x75, 0x76, 0x77]
       .every((m) => { try { pswCalc(m, 1); return true; } catch (e) { return false; } }));
}

// ── [14] 内联 VM 家族（解释器被编译器内联进变体函数体）──────────────────────
// 与 [13] 字长 VM、SA2 是**三套独立解释器**，语义相近但机制不同，不许合并。
// 向量来源 tools/vectors/pend-samples.json（真机 仿真 实跑 .so，32 点/变体）。
{
  console.log('\n[14] 内联 VM（40B 栈上程序 + do-while switch）');
  const { inlineVmRun } = await import('./src/seedkey-inlinevm.js');
  const { computeVariantKey, INLINE_VM_PROGRAMS, INLINE_OTHER_PENDING } =
    await import('./src/seedkey-registry.js');
  const { sa2Run } = await import('./src/seedkey-sa2.js');
  const pend = loadVectors('pend-samples.json');
  const h2b = (h) => Uint8Array.from(h.match(/../g).map((x) => parseInt(x, 16)));

  ok('登记 4 个内联 VM 变体', Object.keys(INLINE_VM_PROGRAMS).length === 4,
     String(Object.keys(INLINE_VM_PROGRAMS).length));

  if (!pend) {
    skipped('内联 VM 经 registry 对拍 128 点全过', LOCAL_ASSET_WHY);
  } else {
    let tot = 0, bad = 0; const badIds = [];
  for (const [id, hex] of Object.entries(INLINE_VM_PROGRAMS)) {
    const p = h2b(hex);
    const rows = pend[id];
    if (!rows) { badIds.push(id.slice(0, 8) + '(无向量)'); continue; }
    let okN = 0;
    for (const r of rows) {
      tot++;
      const seed = h2b(r.seed);
      const out = computeVariantKey(id, seed);
      const got = Array.from(out.key).map((x) => x.toString(16).padStart(2, '0')).join('').toUpperCase();
      if (got === r.key.toUpperCase()) okN++; else bad++;
    }
    if (okN !== rows.length) badIds.push(`${id.slice(0, 8)}(${okN}/${rows.length})`);
  }
  ok(`内联 VM 经 registry 对拍 ${tot} 点全过`, bad === 0 && tot === 128,
     bad ? badIds.join(' ') : `${tot} 点`);
  }   // ← 结束「pend 表存在」分支；块内缩进保持原样，避免整段重排把 diff 放大

  // 程序必须以 0x4c 结尾（提取器校验项；防止拷错 rodata 偏移）
  ok('4 段程序都以 0x4C(HALT) 结尾',
     Object.values(INLINE_VM_PROGRAMS).every((h) => h.slice(-2).toLowerCase() === '4c'));

  // 3D536546 = DRIVELINKS mode 0xb1 的落点，必须已移出 PENDING
  ok('3D536546 已移出 INLINE_OTHER_PENDING',
     !INLINE_OTHER_PENDING.some((p) => p.id === '3D5365460CB39FEFC14651DF5075A1B8'));
  ok('mode 0xb1 现在能算（拒写里不再有它）',
     (() => { try { return resolveKey(0xb1, 0x12345678) != null; } catch (e) { return false; } })());

  // ⚠️ 三套解释器必须保持独立：这一族 FOR 是「计数器栈 + 回跳」，
  //    sa2Run 是「递归 count 次」，count<=0 时行为分叉（sa2 把 x 归零 / 内联会转 256 圈）。
  //    现在 4 段程序两者结果相同（count>0 且无跨循环跳转），但语义不许合并。
  ok('内联 VM 是独立模块（不是复用 sa2）',
     readFileSync('./src/seedkey-inlinevm.js', 'utf8').includes('export function inlineVmRun'));
  ok('registry 显式 import 了内联 VM',
     readFileSync('./src/seedkey-registry.js', 'utf8').includes("from './seedkey-inlinevm.js'"));
  {
    // 构造一个 count=0 的 FOR 程序，验证两套语义确实不同（防合并的关键证据）
    const p = Uint8Array.from([0x68, 0x00, 0x81, 0x49, 0x4c]);   // FOR 0; ROL1; FOREND; HALT
    const inline = inlineVmRun(0x12345678, p);
    const sa = sa2Run(0x12345678, p);
    ok('count=0 时两套解释器结果不同（证明语义真有分歧）',
       inline !== sa, `内联=${(inline >>> 0).toString(16)} sa2=${(sa >>> 0).toString(16)}`);
  }
  // 未定义指令必须返回 null（拒绝猜测），不能返回 0
  ok('未定义指令返回 null（不猜）',
     inlineVmRun(0x12345678, Uint8Array.from([0x83, 0x4c])) === null &&
     inlineVmRun(0x12345678, Uint8Array.from([0x99, 0x4c])) === null);
}

// ===== 15. 特殊功能（0x31 例程）可用性 =====
// 背景：special-functions.json 那 67 个 routineId 是手工菜单索引（0x200–0x34E），
// 与实测基准 RID（参考诊断仪导出，79 个）交集只有 1 个 —— 不能拿去发 31 01。
// 这组断言锁死三件事：① 实测库在且合法 ② 假 ID 不许被标成已核实 ③ UI 不再有死按钮。
console.log('\n[15] 特殊功能 / 例程 0x31');
{
  const readJson = (p) => JSON.parse(readFileSync(p, 'utf8'));
  const ver = readJson('./data/routines-verified.json');
  const sf = readJson('./data/special-functions.json');

  ok('实测例程库存在且非空', ver.count > 0 && Array.isArray(ver.items) && ver.items.length === ver.count,
     `${ver.count} 个 RID / ${ver.requestCount} 次实测请求`);

  const badRid = ver.items.filter((r) => {
    const n = parseInt(String(r.routineId).replace(/^0x/i, ''), 16);
    return !Number.isFinite(n) || n < 0 || n > 0xffff || !(r.subFuncs || []).length;
  });
  ok('每个实测 RID 合法且至少有一个实测子功能', badRid.length === 0,
     badRid.slice(0, 3).map((r) => r.routineId).join(','));

  const hits = ver.items.reduce((s, r) => s + r.hits, 0);
  ok('hits 总和 + 无 RID 请求 = 0x31 请求总数（无重复计数）',
     hits + (ver.noRidCount ?? 0) === ver.requestCount,
     `${hits} + ${ver.noRidCount} = ${ver.requestCount}`);

  // ⛔ 核心防退化：不许有人为了「让按钮亮起来」把未核实的 ID 标成已核实
  const fns = sf.functions || [];
  ok('special-functions.json 的 67 条全部 routineIdVerified=false（不许假装已核实）',
     fns.length > 0 && fns.every((f) => f.routineIdVerified === false),
     `${fns.filter((f) => f.routineIdVerified !== false).length} 条被标成 true`);

  // 手工索引与实测 RID 的重叠必须极小 —— 若哪天变大，说明有人拿实测库回填了假表（同样不可信）
  const sfr = new Set(fns.map((f) => String(f.routineId).toLowerCase()));
  const overlap = ver.items.filter((r) => sfr.has(String(r.routineId).toLowerCase()));
  ok('手工索引与实测 RID 重叠 ≤ 1（证明两者确实不是一套）', overlap.length <= 1,
     `重叠 ${overlap.length} 个: ${overlap.map((r) => r.routineId).join(',')}`);

  // UI 不许再出现「已禁用」的死按钮 —— 用户装到手机上会以为功能坏了
  const appSrc = readFileSync('./src/app.js', 'utf8');
  ok('app.js 不再生成 disabled 的「执行（已禁用）」按钮',
     !appSrc.includes('执行（已禁用）'));
  ok('特殊功能页不再暴露原始 RID 池与手动输入（只留确认可执行的项）',
     !appSrc.includes('routines-verified.json') && !appSrc.includes('class="mRun"'));
  ok('参数详情有「读当前值」且 doRead 会回写 currentValue',
     appSrc.includes('id="pRead"') && appSrc.includes("$('pRead').onclick = () => doRead(p)")
     && appSrc.includes('p.currentValue = v;'));
  ok('编程页 handler 在 innerHTML 之后绑定（xProgRead 不会 null）',
     appSrc.indexOf("$('xProgRead').onclick") > appSrc.indexOf("$('paramBox').innerHTML"));
  ok('真机路径复用 Elm327.prepareLink（含 ATAL/流控）',
     readFileSync('./src/link-doctor.js', 'utf8').includes('prepareLink')
     && readFileSync('./src/elm327.js', 'utf8').includes('async prepareLink'));

  // 例程执行必须走 runRoutine（自动 31 03 轮询），不能发一次就判成败
  const spBlock = appSrc.slice(appSrc.indexOf('const execRoutine'), appSrc.indexOf('const RISK_TIP'));
  ok('例程执行统一走 coder.runRoutine（NRC 78 会转 31 03 轮询）',
     spBlock.includes('coder.runRoutine'));
  ok('例程执行前会做二次确认（危险操作）', spBlock.includes('confirm('));

  // ── 真实特殊功能目录（2026-10-20）：从诊断插件解析出来的 674 项 ──
  const real = readJson('./data/special-functions-real.json');
  ok('真实特殊功能目录存在且有内容', real.count > 500 && Object.keys(real.platforms || {}).length >= 10,
     `${real.count} 项 / ${Object.keys(real.platforms || {}).length} 平台`);
  ok('9X1（981/718）有模块目录', Object.keys(real.platforms?.['9X1'] || {}).length >= 15,
     `${Object.keys(real.platforms?.['9X1'] || {}).length} 模块`);
  ok('目录项带中文 label 与 action',
     Object.values(real.platforms || {}).some((mods) =>
       Object.values(mods).some((arr) => arr.every((f) => f.label && f.action))));
  ok('moduleAliases 存在（否则菜单树模块名匹配不上）',
     real.moduleAliases && Object.keys(real.moduleAliases).length > 10,
     `${Object.keys(real.moduleAliases || {}).length} 条`);
  const withRid = Object.values(real.platforms || {}).flatMap((mods) => Object.values(mods))
    .flat().filter((f) => (f.rids || []).length);
  ok('目录里有带真实 RID 的功能', withRid.length >= 15, `${withRid.length} 项带 RID`);
  ok('app.js 已改接特殊功能映射表 special-function-map.json',
     appSrc.includes('special-function-map.json'));
  ok('app.js 不再引用旧的 67 条手工索引（specialFunctionsFor）',
     !appSrc.includes('specialFunctionsFor('));
  ok('app.js 不再加载 674 项目录（只保留确认可执行的项）',
     !appSrc.includes('special-functions-real.json'));
  // 命令模板表：139 条 0x31 模板，是 RID 的来源
  const tmpl = readJson('./data/routine-templates.json');
  ok('命令模板表存在且含 0x31 例程', tmpl.items.length >= 100 && tmpl.uniqueRid >= 70,
     `${tmpl.items.length} 条模板 / ${tmpl.uniqueRid} RID`);

  // ── 完整命令序列（2026-10-20）──
  const seq = readJson('./data/function-sequences.json');
  ok('P1-04：1595 个符号全部进入隔离清单，0 executable / 0 cmds',
     seq.kind === 'function-sequences' && seq.count === 1595 && seq.functions.length === 1595
       && seq.executable === 0
       && seq.functions.every((f) => f.executable === false && Array.isArray(f.cmds) && f.cmds.length === 0),
     `${seq.functions.length} 个符号 / executable=${seq.executable}`);
  ok('P1-04：旧中文关键词候选已清空，不再由语义词猜命令',
     !Array.isArray(seq.zhMatches) || seq.zhMatches.length === 0,
     `zhMatches=${seq.zhMatches?.length ?? 0}`);
  ok('9X1 的 P9x1_* 符号保留为取证索引，但不可执行',
     seq.functions.some((f) => f.name.startsWith('P9x1_') && f.executable === false)
       && seq.functions.filter((f) => f.name.startsWith('P9x1_'))
         .every((f) => f.cmds.length === 0));
  // 序列里的 31 子功能必须合法（否则是数据被误判成命令）
  const OK_SUB = new Set([0x01, 0x02, 0x03, 0x04, 0x06, 0x0B, 0x0C, 0x0D, 0x10,
    0xB8, 0xB9, 0xBA, 0xBB]);
  const bad31 = [];
  for (const f of seq.functions) {
    for (const c of f.cmds || []) {
      const h = c.replace(/\s/g, '');
      if (h.startsWith('31') && !OK_SUB.has(parseInt(h.slice(2, 4), 16))) bad31.push(`${f.name}:${c}`);
    }
  }
  ok('序列里所有 31 子功能都合法', bad31.length === 0,
     bad31.slice(0, 3).join(' '));
  ok('app.js 有序列执行器（seqRun + runSequence）',
     appSrc.includes('class="seqRun"') && appSrc.includes('const runSequence'));
  ok('P1-04：runSequence 在会话/总线前调用 auditCommandSequence，未证明序列直接拒绝',
     /const gate = auditCommandSequence\(f\)/.test(appSrc)
       && /if \(!gate\.ok\)[\s\S]{0,220}return;/.test(appSrc)
       && appSrc.indexOf('const gate = auditCommandSequence') < appSrc.indexOf('if (!needLink())', appSrc.indexOf('const runSequence')));

  // ── 67 条菜单项 → 各平台实现（2026-10-20）──
  // 这张表决定「诊断仪有的功能，本 App 能不能做」。它是人工核对的，不是关键词猜的，
  // 所以要断言它没被改坏：条数、覆盖率、平台标注、以及几个已知的易错点。
  const map = readJson('./data/special-function-map.json');
  ok('菜单项映射表覆盖全部 67 条', map.count === 67 && map.maps.length === 67, `${map.count} 条`);
  const mappedOk = map.maps.filter((m) => m.status === 'ok');
  ok('P1-04：67 条菜单项零 executable 实现（仅 no-seq/no-impl 隔离态）',
     mappedOk.length === 0 && map.mapped === 0
       && map.maps.every((m) => ['no-seq', 'no-impl'].includes(m.status)
         && (m.impls || []).every((x) => x.cmdCount === 0 && (x.rids || []).length === 0)),
     `mapped=${map.mapped} statusOk=${mappedOk.length}`);
  ok('每条有实现的项都带平台与命令数',
     mappedOk.every((m) => m.impls.length && m.impls.every((x) => x.platforms.length && x.cmdCount > 0)));
  // 981 只能做 9X1 上真正实现过、且映射已确认的那些（67 条是跨平台并集：
  // 里面包含 Panamera/992 的 TME、天窗、软顶等，981 本来就没有对应 ECU）
  const visible = map.maps.filter((m) => m.status === 'ok' && m.verified !== false);
  const p9n = visible.filter((m) => m.impls
    .some((x) => x.platforms.includes('9X1') || x.platforms.includes('ALL'))).length;
  const g2n = visible.filter((m) => m.impls
    .some((x) => x.platforms.includes('G2') || x.platforms.includes('ALL'))).length;
  ok('P1-04：9X1/G2 均无自造可执行序列项', p9n === 0 && g2n === 0, `${p9n}/${g2n}`);
  // 语义对不上的映射不能进 app（否则按钮会做错事）
  const unverified = map.maps.filter((m) => m.verified === false);
  ok('未确认的映射都带原因，且 app 会过滤掉',
     unverified.length >= 4 && unverified.every((m) => m.unverifiedReason)
     && appSrc.includes('it.verified === false'),
     `${unverified.length} 条`);
  ok('systemAliases 存在（中文系统名 ↔ 菜单树模块名）',
     Object.keys(map.systemAliases || {}).length >= 20, `${Object.keys(map.systemAliases || {}).length} 条`);
  const seqNames = new Set(seq.functions.map((f) => f.name));
  // 只校验「有命令」的实现；cmdCount=0 的是「有符号但序列在运行时拼」（HUD），不在序列表里属正常
  const missingImpl = map.maps.flatMap((m) => m.impls)
    .filter((x) => x.cmdCount > 0 && !seqNames.has(x.name));
  ok('映射里的实现函数都能在序列表里找到', missingImpl.length === 0,
     missingImpl.slice(0, 3).map((x) => x.name).join(' '));
  const oilItem = map.maps.find((m) => m.menuId === '0x0301');
  ok('机油加注优先 Tiptronic 实现（不是 DME）',
     /TIP_Oil_Filling/.test(oilItem.impls[0].name), oilItem.impls[0].name);
  const keyItem = map.maps.find((m) => m.menuId === '0x0327');
  ok('钥匙匹配不会命中钥匙保持电磁阀',
     !keyItem.impls.some((x) => /Key_Retaining/.test(x.name)));
  ok('app.js 用映射表做平台闸门（跨平台只给查看、不给执行）',
     appSrc.includes('special-function-map.json') && appSrc.includes('const implFor'),
     'implFor 决定当前平台是否有实现');

  // —— 真发一帧：实测 RID 经 coder 必须拼出合法 31 帧，且 NRC 0x78 会转 31 03 轮询 ——
  const mkC = (handler) => {
    const c = new Coder(new Elm327(new FakePort(), { timeoutMs: 1 }),
      { tx: 0x6C0, rx: 0x6C8, verbose: false });
    c.specialWriteRelease = true;   // 本段单独验证例程帧与轮询。
    c.uds = handler;
    return c;
  };
  const top = ver.items.slice().sort((a, b) => b.hits - a.hits)[0];
  const ridInt = parseInt(String(top.routineId).replace(/^0x/i, ''), 16);
  const subInt = parseInt(String(top.subFuncs[0].sub).replace(/^0x/i, ''), 16);
  const hex4 = ridInt.toString(16).toUpperCase().padStart(4, '0');
  const subHx = subInt.toString(16).toUpperCase().padStart(2, '0');
  const seen = [];
  const c2 = mkC(async (hex) => {
    seen.push(hex);
    if (hex.startsWith(`31${subHx}${hex4}`)) throw new CodingError('响应挂起', 0x78);
    if (hex.startsWith('3103')) return { kind: 'ok', body: [0x71, 0x03, 0x00] };
    return { kind: 'ok', body: [0x71] };
  });
  const rr = await c2.runRoutine(subInt, ridInt, '', { maxMs: 1000, intervalMs: 10 });
  ok(`最高频实测 RID ${top.routineId} 拼出合法帧 31${subHx}${hex4}，且 NRC 78 转 31 03 轮询`,
     seen.some((h) => h === `31${subHx}${hex4}`) && seen.some((h) => h.startsWith('3103')) && rr.polled >= 1,
     `seen=${seen.join(',')}`);

  // 子功能不只有 1/2/3（GAG 实测有 0xB8/0xB9/0xBA/0xBB/0x10…），必须支持任意子功能
  const allSubs = new Set();
  for (const r of ver.items) for (const s of r.subFuncs) allSubs.add(parseInt(s.sub, 16));
  ok('实测子功能含厂商扩展（不只 1/2/3）', [...allSubs].some((s) => s > 0x03),
     `子功能: ${[...allSubs].sort((a, b) => a - b).map((s) => '0x' + s.toString(16)).join(' ')}`);
  ok('routineControl 支持任意子功能（不写死）',
     readFileSync('./src/coder.js', 'utf8').includes('async function routineControl(subFunc'));
}

// ── [16] 新增修复的防退化（2026-10-18 第三轮）────────────────────────────
console.log('\n[16] 0x79/0x7a/0x7b / DTC / CAN 地址 / LinkDoctor 真机配方');
{
  // ① 三个新收编 mode 的 32 点 真值对拍
  const vec = loadVectors('mode-samples.json');
  if (!vec) {
    skipped('0x79/0x7a/0x7b 32 点 真值对拍（新收编）', LOCAL_ASSET_WHY, 3);
  } else {
    for (const [hexv, mode] of [['0x79', 0x79], ['0x7a', 0x7a], ['0x7b', 0x7b]]) {
      const rows = vec[hexv] || [];
      let good = 0;
      for (const r of rows) {
        try {
          if ((pswCalc(mode, parseInt(r.seed, 16)).key >>> 0) === parseInt(r.key, 16)) good++;
        } catch { /* count as bad */ }
      }
      ok(`${hexv} 32 点 真值对拍（新收编）`, rows.length === 32 && good === 32, `${good}/${rows.length}`);
    }
  }
  ok('0x79/0x7a/0x7b 不再 PENDING',
     (await import('./src/seedkey-pswcalc.js')).PENDING_MODES[0x79] === undefined
     && (await import('./src/seedkey-pswcalc.js')).PENDING_MODES[0x7a] === undefined
     && (await import('./src/seedkey-pswcalc.js')).PENDING_MODES[0x7b] === undefined);

  // ② DTC 必须由包内 descriptor 给条长/头长；未给 descriptor 不再猜 3B code+status
  {
    const uds = parseDtcPayload([0x59, 0x02, 0x08, 0x01, 0x23, 0x45],
      { entryLen: 3, headerLen: 3, format: 12, count: 1 });
    ok('DTC UDS 59：按 descriptor 切成 1 条原始记录，不猜 code/status',
      uds.protocol === 'uds' && uds.descriptorUsed === true && uds.decoded === false
        && uds.dtcs.length === 0 && uds.records.length === 1
        && uds.records[0].hex === '01 23 45', JSON.stringify(uds.records));
    const kwp = parseDtcPayload([0x58, 0x01, 0x01, 0x23, 0x45],
      { entryLen: 3, headerLen: 2, format: 12, count: 1 });
    ok('DTC KWP 58：按 descriptor 跳过自身头长，不按 UDS 错位',
      kwp.protocol === 'kwp' && kwp.descriptorUsed === true && kwp.decoded === false
        && kwp.dtcs.length === 0 && kwp.records.length === 1
        && kwp.records[0].hex === '01 23 45', JSON.stringify(kwp.records));
    const unk = parseDtcPayload([0x62, 0x01]);
    ok('缺 descriptor → unknown/raw-only，不猜 3B', unk.protocol === 'unknown'
      && unk.dtcs.length === 0 && unk.reason === 'descriptor-missing');
  }

  // ③ 手工地址解析 / 覆盖
  {
    const a = parseAddrPair('7E0/7E8');
    ok('parseAddrPair 7E0/7E8', a && a.tx === 0x7e0 && a.rx === 0x7e8, JSON.stringify(a));
    const b = parseAddrPair('0x7E0 0x7E8');
    ok('parseAddrPair 0x7E0 0x7E8', b && b.tx === 0x7e0 && b.rx === 0x7e8);
    ok('非法地址一律 null（不猜）',
       parseAddrPair('') === null && parseAddrPair('7E0') === null
       && parseAddrPair('7E0/7E0') === null && parseAddrPair('ZZZ/7E8') === null
       && parseAddrPair('7E0/1') === null && parseAddrPair('7E0/0') === null);
    const o = overrideFor('DME', { DME: { tx: 0x7e0, rx: 0x7e8 } });
    ok('overrideFor 返回 manual 地址', o && o.tx === 0x7e0 && o.rx === 0x7e8 && o.state === 'manual');
    ok('overrideFor 非法条目不采用', overrideFor('DME', { DME: { tx: 0x7e0, rx: 0x7e0 } }) === null);
    ok('overrideFor 非法 rx 不采用', overrideFor('DME', { DME: { tx: 0x7e0, rx: 0x1 } }) === null);
  }

  // ③b 地址扫描必须覆盖 7CF / 74F（低 4 位 = F），且不扫 rx===tx
  {
    let cur = null;
    const fake = {
      cmd: async (line) => {
        const t = String(line || '').toUpperCase();
        if (t.startsWith('ATSH')) { cur = t.slice(4); return 'OK'; }
        if (t.startsWith('ATCRA')) return 'OK';
        if (t === '1A9F' && (cur === '7CF' || cur === '74F')) {
          // 真车 ATCAF1：只有 CAN ID + 纯数据，没有 `03` 这个 PCI 长度字节
          return `${cur === '7CF' ? '7D7' : '757'} 5A 9F 01`;
        }
        return '';
      },
    };
    const appSrc = readFileSync('./src/app.js', 'utf8');
    ok('系统扫描=参考诊断仪系统扫描法（按系统清单逐个解析，无地址盲扫）',
       /扫描中\.\.\./.test(appSrc) && /扫描已完成/.test(appSrc) && /未扫描到系统/.test(appSrc)
       && !/0x700–0x7F0|0x700-0x7F0/.test(appSrc));
    ok('地址盲扫已退役（scanEcuAddresses 空壳）',
       /return \[\];/.test(readFileSync('./src/link-doctor.js', 'utf8')));
  }

  // ④ BigInt 宽字段（>53 位）不能走 Number
  {
    const wide = { byte: 0, bit: 0, bitsize: 64, min: 0, max: null };
    const big = parseFieldInput(wide, '18446744073709551615');
    ok('64 位输入解析成 BigInt（不丢精度）', typeof big === 'bigint' && big === 18446744073709551615n,
       String(big));
    ok('fieldInRange 支持 BigInt', fieldInRange(wide, big) === true);
    const buf = new Uint8Array(8);
    const injected = injectField(buf, wide, big);
    const round = extractField(injected, wide);
    ok('64 位注入/提取往返一致', round === big, `${round}`);
    ok('窄字段仍返回 Number', typeof parseFieldInput({ bitsize: 8 }, '42') === 'number');
    ok('非法输入返回 null', parseFieldInput({ bitsize: 64 }, 'zzz') === null);
  }

  // ⑥ KWP 的 key 子功能必须是 0x40（不是 0x01）—— 实测 `17 40` / `17 40 00`
  {
    const c = new Coder(new Elm327(new FakePort(), { timeoutMs: 1 }),
      { tx: 0x6C0, rx: 0x6C8, verbose: false });
    c.writeRelease = true;
    c.address = async () => {};
    const sent = [];
    c.uds = async (h) => {
      sent.push(h);
      if (h === '170000') return { kind: 'ok', body: [0x57, 0x12, 0x34, 0x56, 0x79] };
      if (h.startsWith('1740')) return { kind: 'ok', body: [0x57] };
      throw new Error('unexpected ' + h);
    };
    // ★ P0-02：裸 {verified:true} 在 provider 闸被拒。改用受控工厂 mode 0x05
    //   （manifest 字节签名 + 可复算向量）。断言不硬编码 key 字节，按该 provider
    //   对 seed 12 34 的实际输出精确比对（仍是全字节等值，未放宽容错）。
    const kwpProv = makeResolverProvider(0x05, { ecuId: null, name: 't' });
    c.seedKeyProvider = kwpProv;
    const wantKey = Array.from(kwpProv.calc(Uint8Array.of(0x12, 0x34, 0x56, 0x79), 0x09))
      .map((b) => b.toString(16).padStart(2, '0')).join('').toUpperCase();
    const okKwp = await c.securityAccessEx({ level: 0x09, kwp: true, domain: 'coding' });
    ok('KWP 取 seed 发 17 00 00', okKwp === true && sent[0] === '170000', sent.join(','));
    ok('KWP 发 key 用 17 40（不是 17 01）', sent.some((h) => h === '1740' + wantKey), sent.join(','));
    ok('KWP 没有发 17 01', !sent.some((h) => h.startsWith('1701')), sent.join(','));
  }

  // ⑦ 0xA0 —— securityModel case 0xa0 递归到变体分发器（SWSG_Single_Seedkey）
  //    2026-10-19 REA 证实并实现；不能伪装成「原厂无 case」
  {
    let r = null, err = null;
    try { r = resolveKey(0xa0, 0x12345678, {}); } catch (e) { err = e; }
    ok('0xA0 已解析（VARIANT/SWSG_Single_Seedkey）', !!r && /SWSG_Single_Seedkey/.test(r.algo),
       err ? 'ERR ' + err.message.slice(0, 50) : r?.algo);
    ok('0xA0 needsKey=true（不是 NO_ALGO）', r?.needsKey === true);
  }
  // ⑦b mode 0x00 —— securityModel 无 case 0 → ASAM_SeedKey 无 case → 不发 key
  {
    const r = resolveKey(0x00, 0x12345678, {});
    ok('mode 0x00 归 NO_ALGO（参考诊断仪无 case 0，不发 key）', r.needsKey === false && r.outlen === 0);
  }

  // ⑧ 故障码请求形态对齐 参考诊断仪 GAG（不是 REA 的 190208）
  {
    const c = new Coder(new Elm327(new FakePort(), { timeoutMs: 1 }),
      { tx: 0x6C0, rx: 0x6C8, verbose: false });
    c.family = 'uds';
    c.address = async () => {};
    c.specialWriteRelease = true;   // 本段单独验证 GAG 清码帧选择。
    const sent = [];
    c.uds = async (h) => {
      sent.push(h);
      if (h.startsWith('1902')) return { kind: 'ok', body: [0x59, 0x02, 0x89, 0x01, 0x23, 0x45] };
      if (h.startsWith('14')) return { kind: 'ok', body: [0x54] };
      throw new Error('unexpected ' + h);
    };
    await c.readDtc();
    ok('参考诊断仪 GAG 读码用 19 02 89', sent[0] === '190289', sent.join(','));
    await c.clearDtc();
    ok('参考诊断仪 GAG 清码默认 14 FF 00（不是 14 FF FF）', sent.includes('14FF00'), sent.join(','));
  }

  // ⑤ LinkDoctor 真机路径必须与 init 同一套 CAN 配方（ATAL / 流控 / ATSTFF / ATAT0）
  {
    const d = new LinkDoctor();
    const sent = [];
    const fakeCmd = async (c) => { sent.push(String(c).replace(/\r/g, '')); return c === '1A9F' ? '7E8 05 5A 9F 00 00' : 'OK'; };
    d.elm = {
      cmd: fakeCmd,
      // LinkDoctor 现在走 Elm327.prepareLink() 这一套公共配方；fake 里按同样命令序列实现。
      prepareLink: async function () {
        for (const a of ['ATE0', 'ATL0', 'ATS0', 'ATAL', 'ATH1', 'ATCAF1', 'ATSTFF', 'ATAT0',
          'ATCFC1', 'ATFCSD 30 00 00', 'STCFCPC', 'ATFCSM0']) await this.cmd(a);
      },
    };
    await d.lockProtocol();
    const has = (x) => sent.some((s) => s.toUpperCase() === x.toUpperCase());
    ok('LinkDoctor 发 ATAL（长消息）', has('ATAL'));
    ok('LinkDoctor 发 ATSTFF（长超时）', has('ATSTFF'));
    ok('LinkDoctor 发 ATAT0（固定定时）', has('ATAT0'));
    ok('LinkDoctor 发流控三件套', has('ATCFC1') && has('ATFCSD 30 00 00') && has('STCFCPC') && has('ATFCSM0'));
    ok('LinkDoctor 探测后恢复 ATSP6/ATH1/ATS0',
       has('ATSP6') && has('ATH1') && has('ATS0'));
  }
}

// ===== 17. 自动选变体（参考诊断仪不弹窗） =====
console.log('\n[17] 自动选变体');
{
  const acc3 = {
    module: 'ACC3', variant: 'ACC3_BaseSys', default: 'ACC3_BaseSys.json',
    variants: [
      { name: 'ACC3_BaseSys', file: 'ACC3_BaseSys.json' },
      { name: 'ACC3_A2', file: 'ACC3_A2.json' },
      { name: 'ACC3_A4', file: 'ACC3_A4.json' },
    ],
  };
  ok('无识别文本 → 参考诊断仪默认变体',
    autoPickVariant(acc3, '').name === 'ACC3_BaseSys');
  ok('识别文本含完整变体名 → 精确命中',
    autoPickVariant(acc3, 'ACC3_A4').name === 'ACC3_A4');
  ok('识别文本只有模块名 → BaseSys',
    autoPickVariant(acc3, 'ACC3').name === 'ACC3_BaseSys');
  const kombi = {
    module: 'Kombiinstrument', variant: 'Kombiinstrument_BaseSys', default: 'Kombiinstrument_BaseSys.json',
    variants: [
      { name: 'Kombiinstrument_BaseSys', file: 'Kombiinstrument_BaseSys.json' },
      { name: 'Kombiinstrument_A2_10', file: 'Kombiinstrument_A2_10.json' },
    ],
  };
  ok('组合仪表识别串 → BaseSys（不选 A2_10）',
    autoPickVariant(kombi, 'Kombiinstrument').name === 'Kombiinstrument_BaseSys');
  ok('未知识别串 → 默认变体，不抛错',
    autoPickVariant(acc3, 'WP0ZZZ99ZGS123456').name === 'ACC3_BaseSys');
}

// ===== 18. 特殊功能目录过滤（参考诊断仪只显示当前系统） =====
console.log('\n[18] 特殊功能目录过滤');
{
  const fns = JSON.parse(readFileSync(new URL('./data/special-functions.json', import.meta.url), 'utf8')).functions;
  ok('SRS(安全气囊) → 2 项中文功能',
    specialFunctionsFor('SRS(安全气囊)', fns).map((f) => f.sub).join('|') === '安全气囊复位|RGS 复位');
  ok('TCM/PDK 别名 → Tiptronic 的 2 项',
    specialFunctionsFor('TCM/PDK(自动变速箱控制模块)', fns).length === 2);
  ok('IC(仪表) 别名 → 组合仪表 3 项',
    specialFunctionsFor('IC(仪表)', fns).length === 3);
  ok('空调 8 项，且全是中文子功能',
    specialFunctionsFor('AC(空调系统)', fns).length === 8 &&
    specialFunctionsFor('AC(空调系统)', fns).every((f) => /[\u4e00-\u9fff]/.test(f.sub)));
  ok('未知模块 → 0 项（不跨类别带出无关功能）',
    specialFunctionsFor('不存在的模块XYZ', fns).length === 0);
  // 981 基准：14 系统 / 27 子功能（0x0200–0x0314）
  ok('981 PCM 3 项（不混入新平台）',
    specialFunctionsFor('PCM/CDR（通信管理/CD、收音机）', fns, '9X1').length === 3);
  ok('981 PASM 4 项（水平高度别名）',
    specialFunctionsFor('水平高度控制/PASM', fns, '9X1').length === 4);
  ok('981 驻车制动器 5 项',
    specialFunctionsFor('驻车制动器', fns, '9X1').length === 5);
  ok('981 网关 1 项（0x0327 新平台项被过滤）',
    specialFunctionsFor('网关', fns, '9X1').length === 1);
  ok('981 Tiptronic 1 项（0x0333 新平台项被过滤）',
    specialFunctionsFor('Tiptronic 变速器控制', fns, '9X1').length === 1);
  ok('981 SRS/空调为 0（这两系统不在 981 特殊功能清单）',
    specialFunctionsFor('SRS(安全气囊)', fns, '9X1').length === 0 &&
    specialFunctionsFor('AC(空调系统)', fns, '9X1').length === 0);
  ok('981 后端电子设备 5 项（尾翼/后盖/后刮水器，0x0340–0x0344）',
    specialFunctionsFor('后端电子设备', fns, '9X1').length === 5 &&
    specialFunctionsFor('后端电子设备', fns, '9X1').some((f) => f.sub.includes('扰流器标准化')));
  ok('992 空调仍显示 8 项（新平台段 0x0320+）',
    specialFunctionsFor('AC(空调系统)', fns, '992').length === 8);
  // 981 硬基准：14 系统 / 27 子功能（按 981 菜单树的系统名逐项求和）
  {
    const tree = JSON.parse(readFileSync(new URL('./data/menu-tree-v3.json', import.meta.url), 'utf8'));
    const g = (tree.groups || []).find((x) => x.models?.some((m) => m.label === 'Boxster（981）'));
    const m = g?.models?.find((x) => x.label === 'Boxster（981）');
    const labels = new Set();
    for (const fn of m?.functions || []) for (const sy of fn.systems || []) labels.add(sy.label);
    let systems = 0, total = 0;
    for (const l of labels) {
      const a = specialFunctionsFor(l, fns, '9X1');
      if (a.length) { systems++; total += a.length; }
    }
    ok('981 特殊功能清单 = 18 系统 / 36 项（含后端尾翼 5 项）',
      systems === 18 && total === 36, `${systems} 系统/${total} 项`);
  // 新平台菜单里的泛称“辅助系统/车道变换辅助系统”不能整块为空
  ok('992 泛称辅助系统 → 左/右车道 2 项',
    specialFunctionsFor('辅助系统', fns, '992').length === 2);
  // Funcfg.so [SPECFUNC_CFG] 官方系统开关
  {
    const sf = JSON.parse(readFileSync(new URL('./data/special-systems.json', import.meta.url), 'utf8'));
    ok('Funcfg SF 标志 = 21 项（系统映射未确认）',
      sf.sf.length === 21 && sf.sf.includes(0x13) && sf.sf.includes(0x09) && sf.sf.includes(0x34),
      `${sf.sf.length} 项/未知 ${sf.unknown.length}`);
  }
  ok('Cayenne-92A 泛称车道变换 → 左/右 2 项',
    specialFunctionsFor('车道变换辅助系统', fns, 'G2').length === 2);
  ok('Macan 转向盘电子设备不再为空（通用 0x030D/0x030E）',
    specialFunctionsFor('转向盘电子设备', fns, 'CAJUN').length === 2);
  }
}

// ===== 19. 特殊功能显示守卫（2026-10-19 审计：防 hex 泄漏 + 英文内部名复发） =====
console.log('\n[19] 特殊功能显示守卫');
{
  const app = readFileSync('./src/app.js', 'utf8');
  // ① special-functions-ext.json（548 条英文内部名）绝不能被接入 UI
  const extRefs = (app.match(/special-functions-ext/g) || []).length;
  ok('special-functions-ext.json 未被 src/app.js 引用（防英文内部名复发）', extRefs === 0);
  const bundle = readFileSync('./www/app.bundle.js', 'utf8');
  ok('special-functions-ext.json 未进 bundle', (bundle.match(/special-functions-ext/g) || []).length === 0);
  // ② 特殊功能只有「执行 / 查看步骤」两个入口，不再按单条 RID 直接发
  ok('特殊功能项带执行与查看步骤入口（都带 label）',
     /class="seqRun"[^>]*data-label=/.test(app) && /class="seqView"[^>]*data-label=/.test(app));
  ok('不再按单条 RID 直接执行（无 spRun/spStop/spResult）',
     !/class="spRun"/.test(app) && !/class="spStop"/.test(app) && !/class="spResult"/.test(app));
  // ③ 成功 toast 不打原始响应字节
  ok('例程成功 toast 不直接打 body hex',
    !/toast\('ok', `\$\{verb\}成功`, body \+/.test(app));
  // ④ ecu-addresses.json 已打进 bundle（RE 寻址链路真机可用）
  ok('ecu-addresses.json 已进 bundle（RE 寻址可用）', bundle.includes('data/ecu-addresses.json'));
  // ⑤ addrFor 链含 RE 表
  ok('addrFor 走 ecuAddrFromTable', app.includes('ecuAddrFromTable'));
  // ⑥ RE 表在 loadAll 预取（不在 enterSystem 懒加载导致首点失败）
  ok('ecu-addresses.json 在 loadAll 预取', /loadAll[\s\S]*ecu-addresses\.json/.test(app));
}


// ===== 20. 真车链路回归（ATCAF1 / 寻址 / 协议分派 / 门禁） =====
console.log('\n[20] 真车链路：CAF1 多帧 / 寻址 / 协议分派');
{
  // ① CAF1：多行纯数据，首字节故意落在 0x10/0x20/0x30（旧解析器的三个坑）
  const rows = [
    '7E8 59 0A 01 02 03 04 05',
    '7E8 20 21 22 23 24 25 26',
    '7E8 10 11 12 13 14 15 16',
    '7E8 30 31 32 33 34 35 36',
  ].join('\r');
  const p1 = parseRespCaf1(rows);
  ok('CAF1：28 字节纯数据完整拼接（4 行 × 7）', p1.kind === 'ok' && p1.body.length === 28,
     `kind=${p1.kind} len=${p1.body.length}`);
  ok('CAF1：0x20 开头的行没被当连续帧丢弃', p1.body[7] === 0x20 && p1.body[8] === 0x21);
  ok('CAF1：0x10 开头的行没被当首帧截断', p1.body[14] === 0x10);
  ok('CAF1：0x30 开头的行没被当流控跳过', p1.body[21] === 0x30);
  const p0 = parseResp(rows);
  ok('CAF0 解析器对纯数据会错（两套口径不能混用）',
     p0.kind !== 'ok' || p0.body.length !== 28, `kind=${p0.kind} len=${p0.body.length}`);
  ok('CAF1：7F 判 NRC', parseRespCaf1('7E8 7F 22 12').kind === 'nrc');
  ok('CAF1：空应答', parseRespCaf1('').kind === 'empty');
  ok('CAF1：STOPPED 判截断', parseRespCaf1('7E8 59 0A\rSTOPPED').kind === 'truncated');

  // ② mock 按真车输出：32 字节块必须完整读回
  {
    const port = new MockAdapter({ latencyMs: 1 });
    const elm = new Elm327(port, { timeoutMs: 400 });
    const c = new Coder(elm, { tx: 0x7E0, rx: 0x7E8, verbose: false });
    await c.setAddress(0x7E0, 0x7E8);
    const blk = await c.readBlock(0x46, 0x21);   // KWP LID 是 1 字节
    ok('mock CAF1：32 字节编码块完整读回', blk.length === 32, `${blk.length}B`);
  }

  // ③ setAddress 必须真的下发 AT 命令（P0-2 的根因）
  {
    const port = new MockAdapter({ latencyMs: 1 });
    const elm = new Elm327(port, { timeoutMs: 400 });
    const c = new Coder(elm, { tx: 0x7E0, rx: 0x7E8, verbose: false });
    await c.setAddress(0x7E4, 0x7EC);
    const sent = port.txLog.join('|');
    ok('setAddress 立即下发 ATSP', /\|?ATSP6/.test(sent), sent.slice(-60));
    ok('setAddress 立即下发 ATSH7E4', /ATSH7E4/.test(sent));
    ok('setAddress 立即下发 ATCRA7EC', /ATCRA7EC/.test(sent));
    const r = await c.uds('1A9F', 800);
    ok('换址后请求落在新地址（mock 记录 tx）',
       port.address.tx === 0x7E4 && r.body[0] === 0x5a);
  }

  // ④ 严格拓扑：真车只有装了的 ECU 才应答；协议族不匹配回 NRC 0x11
  {
    const topo = new MockAdapter({
      latencyMs: 1, strictAddress: true, caf: 1,
      ecus: {
        0x7E0: { name: 'DME', dsn: 'P200', kwp: false },
        0x7E4: { name: 'IC', dsn: 'KOMBI981', kwp: true },
      },
    });
    const elm = new Elm327(topo, { timeoutMs: 400 });
    const c = new Coder(elm, { tx: 0x7E4, rx: 0x7EC, verbose: false });
    await c.setAddress(0x7E4, 0x7EC);
    const r = await c.uds('1A9F', 800);
    const txt = String.fromCharCode(...r.body.slice(2));
    ok('严格拓扑：0x7E4 回 IC 自己的 DSN', txt.includes('KOMBI981'), txt);
    let nrc = null;
    try { await c.uds('22F190', 800); } catch (e) { nrc = e.nrc; }
    ok('KWP 模块收到 22 → NRC 0x11', nrc === 0x11, String(nrc));

    const c2 = new Coder(elm, { tx: 0x7E1, rx: 0x7E9, verbose: false });
    await c2.setAddress(0x7E1, 0x7E9);
    let msg = '';
    try { await c2.uds('1A9F', 300); } catch (e) { msg = e.message; }
    ok('拓扑外的地址 → 无应答', /无应答/.test(msg), msg.slice(0, 30));

    const c3 = new Coder(elm, { tx: 0x7E4, rx: 0x7EC, verbose: false });
    await c3.setAddress(0x7E4, 0x7EC);
    await c3.enterSession(0x89);
    ok('enterSession 后 lastReadSid=0x1A（KWP 判定有依据）', c3.lastReadSid === 0x1A);
  }

  // ④b SID 0x12 换 SID 重试已删（2026-11-05 错误恢复定案：无参考诊断仪取证的自创恢复）
  {
    const seen = [];
    const port = new MockAdapter({
      latencyMs: 1, caf: 1,
      hooks: {
        uds: (cmd) => {
          const t = String(cmd).toUpperCase();
          seen.push(t);
          if (t.startsWith('22')) return '7E8 7F 22 12';     // 子功能不支持
          return undefined;
        },
      },
    });
    const elm = new Elm327(port, { timeoutMs: 400 });
    const c = new Coder(elm, { tx: 0x7E0, rx: 0x7E8, verbose: false });
    await c.setAddress(0x7E0, 0x7E8);
    let err = null;
    try { await c.readBlock(0x46, 0x22); } catch (e) { err = e; }
    ok('NRC 0x12 直接失败、不换 SID 重试（参考诊断仪 同款：记录 SID 发一次）',
       !!err && !seen.some((t) => t.startsWith('21')),
       `${err ? (err.nrc ?? err.message) : 'no-err'} / ${seen.join(',')}`);
  }

  // ⑤ 源码级断言：本轮修复的硬约束
  const app = readFileSync('./src/app.js', 'utf8');
  ok('地址门禁放行 verified/table/bound', /\['measured', 'probed', 'bound', 'manual', 'verified', 'table'\]/.test(app));
  ok('candidate 直接放行（无确认弹窗，回读兜底；未知仍拒）',
     /st === 'candidate'[\s\S]{0,600}return true/.test(app)
     && !/st === 'candidate'[\s\S]{0,600}return confirm/.test(app));
  ok('身份验证通过后提升 verified',
     /state\.currentAddr = \{ \.\.\.addr, state: 'verified'/.test(app));
  ok('F-01：探测命中必须取得 adapter 绑定证明，不再把 observed/识别串静默采纳',
     /confidence: 'adapter-bound', bindingConfirmed: true/.test(app)
     && /probed\.bindingConfirmed[\s\S]{0,160}adapter roundtrip/.test(app)
     && !/识别串匹配命中（静默采纳/.test(app));
  ok('探测候选序=表行序+可取消（终审①，无深度盲扫）',
     /probeAbort/.test(app) && !/深度扫描/.test(app) && /candsAux/.test(app));
  ok('探测挡掉 rx 溢出（probeList 同源）', /rx > 0x7FF/.test(app + readFileSync('./src/probe.js', 'utf8')));
  ok('无第三方工具字样（UI 与源码）', !app.includes('4' + '31'));

  const coderSrc = readFileSync('./src/coder.js', 'utf8');
  ok('setAddress 内部 await address()',
     /async setAddress\([\s\S]*?await this\.address\(\);/.test(coderSrc));
  // ★ 任务清单⑤：KWP 流 10 89 直接建会话（不发 10 03）
  ok('KWP 流直接建会话（enterSession 不发 10 03）',
     /family === 'kwp'/.test(coderSrc) && /readVehicleIdentity/.test(coderSrc));
  // ★ 2026-11-16：78 语义由「源码正则」升级为**行为断言**。
  //   旧断言 `/\(p\.code \|\| 0\) === 0x78/.test(coderSrc)` 只证明「源码里有这行字」，
  //   改个变量名/换个写法就骗过去了（自证）；而且它锁定的正是被推翻的「续等重发」实现。
  //   现在真发帧验铁律：默认不发送包外保活、原帧绝不重发；仅显式
  //   engineeringKeepalive=true 才进入 OUR_DESIGN 续等。
  {
    const ecu78 = new MockAdapter({ latencyMs: 0, delay78: { nrcTimes: 2, delayMs: 0 } });
    const elm78 = new Elm327(ecu78, { timeoutMs: 3000 });
    await elm78.init({ protocol: 6 });
    const c78 = new Coder(elm78, { tx: 0x7E0, rx: 0x7E8, verbose: false });
    await c78.setAddress(0x7E0, 0x7E8, '78校验ECU');
    const mark78 = ecu78.txLog.length;
    let e78 = null;
    await c78.uds('2E0102AABB', 8000, { pendingWait: true }).catch((e) => { e78 = e; });
    const after78 = ecu78.txLog.slice(mark78).map((x) => x.replace(/\s+/g, '').toUpperCase());
    const nWrite78 = after78.filter((f) => f === '2E0102AABB').length;
    const nKeep78 = after78.filter((f) => f === '3E00').length;
    ok('默认 NRC 7F 78：原帧只发 1 次、3E00=0、结果不明上浮',
      !!e78 && e78.nrc === 0x78 && nWrite78 === 1 && nKeep78 === 0,
      `写帧=${nWrite78} · 3E00=${nKeep78} · nrc=${e78?.nrc}`);
  }
  // ★ 任务清单④：件号 token 采集扩 1A 87/91/92/94（不只 1A84）
  ok('件号 token 采集（1A87/91/92/94 + 0x20 分词）', /lastPartTokens/.test(coderSrc));
  ok('识别循环连续 3 条无数据提前结束', /identMiss >= 3/.test(coderSrc));
  ok('coder 无裸工具字样', !coderSrc.includes('4' + '31'));

  const ld = readFileSync('./src/link-doctor.js', 'utf8');
  ok('L5 用 CAF1 解析', ld.includes('parseRespCaf1'));
  ok('L5 不再把任意 ok 当 alive', !/kind === 'ok' && body\.length\) \{\s*row\.alive/.test(ld));

  // ⑤b 流程分层：自检不探模块 / 进模块读全量
  ok('updateLoading 有定义（此前只有调用、无定义）',
     app.includes('function updateLoading('));
  ok('loading 用真实 DOM（headless fallback 没有 querySelector）',
     /function showLoading[\s\S]{0,160}document\.getElementById\('loadingMask'\)/.test(app)
     && /function updateLoading[\s\S]{0,160}document\.getElementById\('loadingMask'\)/.test(app));
  ok('只加载当前变体模块（不遍历全部候选模块）',
     app.includes('let active = entries.find') && app.includes('const got = await loadModuleItems(currentModel, mod)')
     && !app.includes('items = items.concat(got)'));
  ok('进入模块不预读编码块；具体编码分组按组读取唯一块',
     app.includes('编码块按需读取：进入具体设码分组/功能时再读')
     && app.includes('async function readBlocksForItems')
     && app.includes('currentCodingReadBlocks')
     && app.includes('scopeSources: [READ_SOURCE_CODING]')
     && app.includes('pendingReadTargets(plan'));
  ok('参数详情打开时按需补读该 LID',
     /function renderParamDetail[\s\S]{0,500}doRead\(p\)/.test(app));
  ok('规则编码入口/批量编辑存在（此前被删导致点击无反应）',
     ['showRuleCoding', 'showRuleBatchEdit', 'readBlocksForItems']
       .every((n) => new RegExp(`function ${n}\\(`).test(app)));
  {
    const sidebar = readFileSync('./ios/App/App/SidebarNav.swift', 'utf8');
    // ★ 2026-11-04 断言更新：旧设计（header 返回 + 底部动作栏）从未落地，且
    //   headerContentConfiguration/bottomBarView 是 sidebar 模式专属 API，
    //   竖栏（tab bar 面）不渲染。落地设计 = bar items 独立按钮 + 根级 tabs 双区
    //   （用户要求「三个按键独立、单独按键、在上方」）。
    ok('原生侧栏 action 不是 tab（UIBarButtonItem 独立按钮）',
       /UIBarButtonItem\(primaryAction:/.test(sidebar)
       && /makeActionItems/.test(sidebar)
       && !/UITab\(title: "返回"/.test(sidebar));
    ok('原生侧栏动作与页面分离（bar items 与 tabs 双区）',
       /rightBarButtonItems = makeActionItems\(\)/.test(sidebar)
       && /tabs = \[homeTab, selectTab\]/.test(sidebar)
       && !/\.sidebarActions =/.test(sidebar));
  }
  ok('自检不调用 probeModules（L1–L4 只验链路）',
     !ld.includes('await this.probeModules()'));

  // ⑤c 模块级状态必须有声明（ESM 严格模式：未声明赋值 = Can't find variable）
  {
    const decl = new Set(
      [...app.matchAll(/^(?:let|const|var|function|class|async function)\s+(.+)$/gm)]
        .flatMap((m) => m[1].split(',').map((x) => (x.match(/^\s*([A-Za-z_$][\w$]*)/) || [])[1]))
        .filter(Boolean),
    );
    const badAssign = [...app.matchAll(/^([A-Za-z_$][\w$]*)\s*=/gm)]
      .map((m) => m[1]).filter((n) => !decl.has(n));
    ok('顶层没有未声明赋值（严格模式下会抛 Can\'t find variable）',
       badAssign.length === 0, badAssign.join(','));
    for (const n of ['doctor', 'elm', 'coder', 'tree', 'coding', 'stack',
      'currentParam', 'simMode', 'modelsCatalog', 'currentModel', 'loadedVariants', 'state']) {
      ok(`状态变量已声明：${n}`, decl.has(n));
    }
  }

  // ⑥ 入口文件必须入库（P0-4）
  const idx = readFileSync('./index.html', 'utf8');
  ok('仓库根 index.html 存在且含安全区',
     idx.includes('id="safeTop"') && idx.includes('env(safe-area-inset-top'));
  const sync = readFileSync('./scripts/sync.mjs', 'utf8');
  ok('sync 从根 index.html 读入口', /readFileSync\(INDEX_SRC/.test(sync));

  // ⑦ 绑定期连接码换算（2026-11-06 代码级复刻 参考诊断仪 TransCanCalcID，锚点断言）
  {
    const coderSrc = readFileSync('./src/coder.js', 'utf8');
    const m = coderSrc.match(/const _TC_T1[\s\S]*?function calcLinkCode[\s\S]*?\n}/);
    ok('calcLinkCode 换算复刻存在', !!m);
    if (m) {
      const f = new Function(m[0] + '\nreturn calcLinkCode;')();
      ok('连接码换算：GW 0x710→0x003E', f(0x710) === 0x003E);
      ok('连接码换算：PASM 0x7D0→0x00FE', f(0x7D0) === 0x00FE);
      ok('连接码换算：DME 0x7E0→0x00CE', f(0x7E0) === 0x00CE);
      ok('连接码换算：IC 0x7C0→0x00EE', f(0x7C0) === 0x00EE);
    }
  }
}

// ─────────────────────────────────────────────────────────────────
// [15c] catalog 构帧字节（2026-11-13 缺陷回归闸）
//   旧 `featureFramesFor('actuator')` 对 2f 构 7 字节（丢 UDS 0x2F 的必需字节 controlOption），
//   对 31 构 4 字节（写死 sub=01、丢 params）。这里是最便宜的两条金丝雀；
//   全量逐字节校准在 tools/verify-catalog-frame-bytes.mjs（CATALOG_FRAME_BYTE_EQUAL_431）。
// ─────────────────────────────────────────────────────────────────
console.log('\n[15c] catalog 构帧字节（2F controlOption 必需 / 31 带 sub+params）');
{
  const actItems = JSON.parse(readFileSync('./data/actuator.json', 'utf8')).items || [];
  const a2f = actItems.find((x) => x.form === '2f' && Number.isInteger(x.did)
    && x.driveDisabled !== true && x.stateSrc === 'measured' && String(x.drive?.state || '').trim());
  const a2fFrame = (featureFramesFor('actuator', a2f) || [])[0] || '';
  const a2fDid = Number(a2f.did).toString(16).toUpperCase().padStart(4, '0');
  const a2fState = String(a2f.drive.state).replace(/[^0-9A-Fa-f]/g, '').toUpperCase();
  ok('2F 构帧 = 2F<DID><controlOption><state>（8 字节；controlOption 是 0x2F 必需字节）',
    a2fFrame === `2F${a2fDid}03${a2fState}` && a2fFrame.length === 16
      && (Number(a2f.did) !== 0x0101 || a2fFrame === '2F010103FF000000'),
    `frame=${a2fFrame}（${a2fFrame.length / 2} 字节）`);

  const a31 = actItems.find((x) => x.form === '31' && x.rid != null && String(x.params || '').trim());
  const a31Frame = (featureFramesFor('actuator', a31) || [])[0] || '';
  const a31Params = String(a31.params).replace(/[^0-9A-Fa-f]/g, '').toUpperCase();
  ok('31 构帧 = 31<sub><RID><params>（参数不丢，长度 4+params 字节）',
    a31Frame.startsWith(`31${Number(a31.sub).toString(16).toUpperCase().padStart(2, '0')}`
      + `${Number(a31.rid).toString(16).toUpperCase().padStart(4, '0')}`)
      && a31Frame.endsWith(a31Params)
      && a31Frame.length === 8 + a31Params.length,
    `${a31.name}=${a31Frame} params=${a31Params}`);
}

// ─────────────────────────────────────────────────────────────────
// [F14] T04-c 任务 3/4：零 fetch 数据同步可达 + D-2 三命名空间 + 反例可证伪
//   与 e2e 的 F13 互补：F13 验「UI 入口 → 实发帧」，F14 验「打包/命名空间/静态证据」。
// ─────────────────────────────────────────────────────────────────
console.log('\n[F14] 功能全集同步可达 / D-2 命名空间');
{
  const readD = (f) => JSON.parse(readFileSync(`./data/${f}`, 'utf8'));
  const syncSrc = readFileSync('./scripts/sync.mjs', 'utf8');
  const catalogSrc = readFileSync('./src/special-catalog.js', 'utf8');

  // 运行时可达清单：12 份数据逐份在 sync.mjs 声明、在 special-catalog.js 声明、文件实存。
  // 显式钉死 12：删掉任一数据源后不能靠「两边一起变小」自洽（反例注入实测过）。
  const declared = FEATURE_DATA_SOURCES.length === 12
    && FEATURE_DATA_SOURCES.every((f) => syncSrc.includes(`'${f}'`)
      && catalogSrc.includes(`'${f}'`) && existsSync(`./data/${f}`))
    && /RUNTIME_REACHABLE = Object\.freeze\(\[/.test(syncSrc);
  ok('F14 SYNC_DATA_CONSISTENT 12/12 份功能数据在 RUNTIME_REACHABLE 且真实存在',
    declared && /RUNTIME_REACHABLE/.test(syncSrc) && /fs\.rmSync/.test(syncSrc),
    `${FEATURE_DATA_SOURCES.length} 份 / safe-delete 护栏保留=${/fs\.rmSync/.test(syncSrc)}`);
  ok('F14 UI bootstrap 注入 www/index.html 且 feature-catalog.js 被真实引用',
    /__featureCatalogReady/.test(syncSrc) && /feature-catalog\.js/.test(syncSrc)
      && /copyFileSync\(CATALOG_SRC, CATALOG_DST\)/.test(syncSrc));
  // ★ 2026-11-16：这一条原来是 `ok('…', /SYNC_DATA_CONSISTENT/.test(syncSrc) && …)` ——
  //   断言的是「sync.mjs 源码里有几个字符串」：改文案就红、把 diff 改名就红，
  //   而「三桶算错了 / 新增数据文件没记账」它一点都抓不到。这与
  //   「sysdata-comm.json 只在注释里出现却被算成 fetch」是同一类错误（拿字符串包含冒充行为）。
  //   现在改成**真跑 `node scripts/sync.mjs --dry`**（该模式不写盘），解析末行字段断言。
  //   top 一律**独立复算**一遍，不信任 sync 自己打印的 top（否则是自证）。
  const countedTop = (() => {
    const src = readFileSync('./scripts/sync.mjs', 'utf8');
    const m = /const SKIP = new Set\(\[([\s\S]*?)\]\);/.exec(src);
    const skipNames = new Set([...(m ? m[1] : '').matchAll(/['"]([^'"\r\n]+)['"]/g)].map((x) => x[1]));
    const reM = /const skip = \(name\) => SKIP\.has\(name\) \|\| \/(.+?)\/\.test\(name\)/.exec(src);
    const skipRe = reM ? new RegExp(reM[1]) : null;
    const names = readdirSync('./data', { withFileTypes: true })
      .filter((e) => e.isFile() && e.name.endsWith('.json')).map((e) => e.name);
    const synced = names.filter((nm) => !(skipNames.has(nm) || (skipRe && skipRe.test(nm))));
    return { total: names.length, synced: synced.length, skipCount: skipNames.size };
  })();
  let dry = { ran: false, line: '', why: '' };
  try {
    const out = execFileSync(process.execPath, ['scripts/sync.mjs', '--dry'],
      { cwd: process.cwd(), encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    const lines = out.trim().split('\n');
    dry = { ran: true, line: (lines[lines.length - 1] || '').trim(), why: '' };
  } catch (err) {
    // ⚠️ 不是「吞掉」：--dry 退出码非 0（或抛错）在这里被记成一条 **FAIL**，
    //    并带上 exit code 与前几行 stderr，整轮仍是 exit 1。
    dry = {
      ran: false,
      line: '',
      why: `exit=${err.status} ${String(err.stderr || err.message || '').trim().split('\n').slice(0, 3).join(' | ')}`,
    };
  }
  const dryField = (k) => {
    const mm = new RegExp(`(?:^|\\s)${k}=(\\d+)`).exec(dry.line);
    return mm ? Number(mm[1]) : NaN;
  };
  const dryParsed = dry.ran && /^SYNC_DATA_CONSISTENT top=/.test(dry.line);
  // ★ 2026-11-17：`gitfacts=1` 是必断条件 —— 缺失项归类（入库文件 vs 本地产物）
  //   只由 git 回答；非 git 环境会降级成 `gitfacts=0` 并把缺失项记为「未判」。
  //   不断这一条，退化环境里的绿等于没验。
  // CI 上若 git 因 dubious ownership 无法执行 → gitfacts=0 → 本断言红。
  // 这是**可见降级**，不是静默放过：修 CI 的 git 配置，不要放宽本断言。
  ok('F14 SYNC_DATA_CONSISTENT 真跑 --dry：三桶闭合 + top 独立复算 + 未登记/幽灵/diff 全 0',
    dryParsed
      && dryField('top') === countedTop.synced
      && dryField('unregistered') === 0 && dryField('ghost') === 0 && dryField('diff') === 0
      && dryField('gitfacts') === 1
      && dryField('app') + dryField('catalog') + dryField('compiled') === dryField('top'),
    dryParsed
      ? `${dry.line} ｜ 独立复算 top=${countedTop.synced}`
        + `（data/ 顶层 ${countedTop.total} 个 json，SKIP ${countedTop.skipCount} 项）`
        + ` ｜ app+catalog+compiled=${dryField('app') + dryField('catalog') + dryField('compiled')}`
      : `--dry 未通过（不能说明差集归零）：${dry.why || '末行不是 SYNC_DATA_CONSISTENT top=…'}`);

  // D-2 三命名空间：67 menuId / 79 RID / 1595 隔离符号，无 sf∩rv 指标
  const sf = readD('special-functions.json');
  const rv = readD('routines-verified.json');
  const smap = readD('special-function-map.json');
  const seq = readD('function-sequences.json');
  ok('F14 D2_NAMESPACE_CLEAN 67 menuId / 79 RID / 1595 隔离符号三命名空间独立',
    sf.namespace?.canonicalField === 'menuId' && sf.functions.length === 67
      && rv.items.length === 79 && seq.functions.length === 1595
      && rv.namespaces?.menuId === 67 && rv.namespaces?.rid === 79
      && rv.namespaces?.functionSequence === 1595
      && seq.executable === 0,
    `67/79/1595 executable=${seq.executable}`
      + `；menuId 逐条等 map=${JSON.stringify(sf.functions.map((f) => f.menuId)) === JSON.stringify(smap.maps.map((m) => m.menuId))}`);
  ok('F14 D2_RID_79_79 79 个 RID 全带字节坐标 + noRid 16 单列',
    rv.items.every((x) => Array.isArray(x.byteCoords) && x.byteCoords.length
      && x.byteCoords.every((c) => c.idxOff && c.payloadOff && c.cmdId && c.body))
      && rv.noRidCount === 16 && rv.noRidEntries.length === 16,
    `indexOff=${rv.byteEvidence?.indexOff} records31=${rv.byteEvidence?.records31}`
      + ` vendorExtPseudoRids=${rv.vendorExtPseudoCount}`);
  ok('F14 D2 P1-04：菜单映射零 executable、全部实现 cmdCount=0，不再以关键词制造悬空实现',
    smap.mapped === 0
      && smap.maps.every((m) => ['no-seq', 'no-impl'].includes(m.status)
        && (m.impls || []).every((x) => x.cmdCount === 0 && (x.rids || []).length === 0)),
    `mapped=${smap.mapped} statuses=${JSON.stringify([...new Set(smap.maps.map((m) => m.status))])}`);
  const mView = readD('measure.json').view;
  const aView = readD('actuator.json').view;
  const measureParams = readD('measure.json').params;
  ok('F14 767 只保留为 actuator 的 MENU.BIN 证据；measure 已取消数据层分组上限',
    aView?.count431?.u16LE === 767 && aView.count431.bytes === 'FF 02'
      && /不是分页规则/.test(aView.count431.note)
      && mView?.groupCap === 0 && (mView.pages || []).length === 0
      && aView?.groupCap === 40 && aView.totalItems === 2505,
    `measure.groupCap=${mView?.groupCap} actuator=${aView?.groupCap}`
      + ` actuator.767=${aView?.count431?.u16LE}`);
  const mPage0 = paginateMeasures(measureParams, 0, MEASURE_PAGE_SIZE);
  ok('F14 P2-02 渲染分页：measure 全量稳定 30/页，actuator 每组 ≤40',
    MEASURE_PAGE_SIZE === 30 && mPage0.total === 73344 && mPage0.rows.length <= 30
      && mPage0.pages === Math.ceil(73344 / 30)
      && aView.pages.every((p) => p.count <= 40)
      && aView.groupsWithinCap === `${aView.pages.length}/${aView.pages.length}`,
    `measure=${mPage0.rows.length}/${mPage0.total} · ${mPage0.pages} 页`
      + ` / actuator ${aView.groupsWithinCap} 组 ≤40`);
  // ★ 裁定 B：枚举/构帧实现必须在 app.js 已 import 的 src/schema.js 里，
  //   且真的进 app.bundle.js；www/index.html bootstrap 真的调用 enumeratePages。
  const appImports = readFileSync('./src/app.js', 'utf8');
  const schemaSrc = readFileSync('./src/schema.js', 'utf8');
  const bundle = readFileSync('./www/app.bundle.js', 'utf8');
  const syncSrc2 = readFileSync('./scripts/sync.mjs', 'utf8');
  ok('F14 enumeratePages 在 app.js import 图内（src/schema.js + app.bundle.js）且 UI bootstrap 真调用',
    /from '\.\/schema\.js'/.test(appImports)
      && /export function enumeratePages\(/.test(schemaSrc)
      && bundle.includes('function enumeratePages(')
      && /enumeratePages\(catalog\.sources/.test(syncSrc2)
      && /__featureCatalogEnumerated/.test(syncSrc2),
    `app.js import schema.js=${/from '\.\/schema\.js'/.test(appImports)} / bundle 含 enumeratePages=${bundle.includes('function enumeratePages(')}`);
}

// ★ 严格模式下「9 行 FAIL / 13 failed」当场对上：不必让读者自己去数行。
//   只统计**因缺本地资产被升级**的失败，真实失败不在这一行的口径里（也不该混进来）。
if (skippedAssertsFailed) {
  console.log(`  ↑ ${skippedAssertsFailed} 条断言失败，分布在 ${skippedGroupsFailed} 个断言组`
    + '（缺 tools/vectors/ 真值表，随仓库提供；缺失 = checkout 不完整）'
    + ' —— 组内条数见各 FAIL 行末的「本组 N 条断言」');
}
console.log('\n===== result: ' + pass + ' passed / ' + fail + ' failed / ' + skip + ' skipped =====');
if (skip) {
  console.log('  跳过 ' + skip + ' 项：缺 tools/vectors/ 真值表（随仓库提供，缺失 = checkout 不完整）。'
    + '这些断言本轮**一次都没跑**，不要读成「全都验过了」；'
    + '要连它们一起验：`npm run test:full`（严格模式，缺资产即失败）。');
}
process.exit(fail ? 1 : 0);
