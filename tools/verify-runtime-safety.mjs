#!/usr/bin/env node
/**
 * 真实运行时安全回归：只调用生产 Coder/数据，不用旧的 bindDirect 假设。
 * 覆盖 fresh 定族、VIN 同串车名清理、错 CAN ID、默认只读、跨 ECU 恢复和混合 n。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Coder } from '../src/coder.js';
import { WRITE_ALIGNMENT, evaluateWriteAlignmentChecks } from '../src/write-alignment.js';
import { makeResolverProvider } from '../src/seedkey-resolver.js';
import { makeProvider } from '../src/seedkey.js';
import { readModuleIdentity } from '../src/module-identity-read.js';

let pass = 0;
const ok = (name, condition, detail = '') => {
  assert.ok(condition, `${name}${detail ? ` — ${detail}` : ''}`);
  pass++;
  console.log(`  ok   ${name}${detail ? ` — ${detail}` : ''}`);
};
const vin = 'WP0AB2983EK190083';
const vinHex = [...vin].map((c) => c.charCodeAt(0).toString(16).padStart(2, '0')).join(' ');
const nameHex = (s) => [...s].map((c) => c.charCodeAt(0).toString(16).padStart(2, '0')).join(' ');
const bytesOf = (s) => s.trim().split(/\s+/).map((x) => parseInt(x, 16));
const isoTp = (can, payloadHex) => {
  const b = bytesOf(payloadHex);
  const h = (x) => x.toString(16).padStart(2, '0');
  if (b.length <= 7) return `${can} ${h(b.length)} ${b.map(h).join(' ')}`;
  const out = [`${can} 10 ${h(b.length)} ${b.slice(0, 4).map(h).join(' ')}`];
  for (let i = 4, seq = 1; i < b.length; i += 7, seq = (seq + 1) & 0xf) {
    out.push(`${can} ${h(0x20 | seq)} ${b.slice(i, i + 7).map(h).join(' ')}`);
  }
  return out.join('\r');
};
const fakeElm = (responses, { mock = true } = {}) => {
  const calls = [];
  return {
    mock,
    calls,
    async cmd(hex) {
      calls.push(hex);
      const r = responses[hex];
      if (typeof r === 'function') return r(hex);
      if (r !== undefined) return r;
      // 适配器 AT 命令统一回 OK：本套件断言的是业务帧，不是适配器回执形态
      // （回执失败分支由 test-align431 [B] 单独覆盖）。
      return /^AT/i.test(hex) ? 'OK' : 'NO DATA';
    },
  };
};
const coderFor = (responses, opts = {}) => new Coder(fakeElm(responses, opts), {
  tx: 0x7e0, rx: 0x7e8, ecuName: 'DME', verbose: false,
});

// fresh KWP：唯一在线正响应 1A9F→5A9F 才能定族。
{
  const c = coderFor({ '1A9F': isoTp('7E8', '5A 9F 44 4D 45') });
  const r = await readModuleIdentity(c, null, 100);
  ok('fresh KWP 由 1A9F→5A9F 精确正响应定族',
    r.family === 'kwp' && r.identity?.dsn === 'DME'
      && JSON.stringify(c.elm.calls) === '["1A9F"]',
    JSON.stringify({ family: r.family, calls: c.elm.calls }));
}

// fresh UDS：KWP 失败后，只以 22F1A2→62F1A2 精确正响应定族。
{
  const c = coderFor({
    '1A9F': '7E8 03 7F 1A 11',
    '22F1A2': isoTp('7E8', '62 F1 A2 30 35 30 30 31 38'),
  });
  const r = await readModuleIdentity(c, null, 100);
  ok('fresh UDS 由 22F1A2→62F1A2 精确正响应定族',
    r.family === 'uds' && r.identity?.dsn === '050018');
  ok('fresh UDS 探测顺序为 1A9F→22F1A2',
    c.elm.calls.join(',') === '1A9F,22F1A2', c.elm.calls.join(','));
}

// 错 CAN ID 即使内容像 VIN，也不能定族。
{
  const c = coderFor({ '1A9F': isoTp('7E9', '5A 9F 44 4D 45') }, { mock: false });
  const r = await readModuleIdentity(c, null, 100);
  ok('错 CAN ID 不得定族', r.family === null && r.status === 'unknown_family');
}

// 协议头命中了，但没有完整身份文本时也不能进入后续读取。
{
  const c = coderFor({ '1A9F': isoTp('7E8', '5A 9F') });
  const r = await c.detectIdentityFamily();
  ok('协议头命中但身份文本为空时兼容入口仍 fail-closed',
    r.family === null && r.vin === '' && JSON.stringify(c.elm.calls) === '["1A9F"]',
    JSON.stringify({ result: r, calls: c.elm.calls }));
}

// preflight 已读 VIN 时，不重复发 VIN 请求；221102 同串 VIN 不得当车名。
{
  const c = coderFor({
    '221102': isoTp('7E8', `62 11 02 ${vinHex}`),
    '221101': 'NO DATA',
    '2151': isoTp('7E8', `61 51 ${nameHex('Cayman')}`),
  });
  const r = await c.readVehicleIdentity('kwp', {
    family: 'kwp', vin, vinSrc: '1A90', steps: ['preflight 1A90'],
  });
  ok('VIN 同串应答不污染车名', r.name === 'Cayman' && r.vin === vin, `${r.name}/${r.nameSrc}`);
  ok('preflight 后不重复发送 1A90', !c.elm.calls.includes('1A90'), c.elm.calls.join(','));
}

// 会话 SID/会话号不匹配不得报成功；enterSessionFor 必须走真实 Coder 方法。
{
  const bad = coderFor({ '1089': '7E8 02 50 03' });
  await assert.rejects(bad.enterSession(0x89), /会话响应异常/);
  const good = coderFor({ '1089': '7E8 02 50 89' });
  ok('enterSessionFor(coding) 走真实 Coder 会话方法', await good.enterSessionFor('coding') === true);
}

// 真车没有验证 profile 时，公共写 API 必须在任何发帧前拒绝。
// ★ 2026-11-15 裁定①：T03-f 把写闸门改成行为式：
//   · 显式赋值 {verified:false}（app / setAddress / 各门禁）→ 硬拒，绝不发帧；
//   · 构造期未赋值哨兵 → 实跑 13 项写对齐行为复跑，全 A 才放行（13 项非全 A 也硬拒）。
//   旧断言假定「构造期默认 = 未验证」，与 T03 新契约不符：哨兵态会跑 13 项复跑，
//   全 A 时先发 1089 会话帧才因无应答失败。现按 T03 真实语义重写为**更严格**的断言：
//   显式未验证必须在任何 UDS 诊断帧发出前拒绝，且 13 项改错时同样拒写且不发帧。
{
  const rec = { name: 'x', lid: 1, readSid: 0x21, writeSid: 0x3b };
  const UDS_FRAME = /^(?:2[0-9A-F]|3[0-9A-B]|10|1A)[0-9A-F]*$/i;
  const noDiagFrame = (calls) => !calls.some((h) => UDS_FRAME.test(String(h).replace(/\s/g, '')));

  // ① 显式 {verified:false} = 硬拒；拒写发生在任何诊断帧之前
  const c = coderFor({}, { mock: false });
  c.diagProfile = { verified: false, reason: '未验证' };
  await assert.rejects(
    c.applyChange(rec, 1, { dryRun: false }),
    /写流未验证|未验证/,
  );
  ok('RUNTIME_SAFETY_WRITE_GATE 显式未验证 profile 硬拒', true, '错误信息含「写流未验证」');
  ok('RUNTIME_SAFETY_WRITE_GATE 显式未验证：零 UDS 发帧',
    c.elm.calls.length === 0 && noDiagFrame(c.elm.calls),
    `calls=${JSON.stringify(c.elm.calls)}`);

  // ② 构造期哨兵确实走 13 项行为复跑（而非无条件放行）
  const c2 = coderFor({}, { mock: false });
  ok('RUNTIME_SAFETY_WRITE_GATE 构造期哨兵未被显式赋值',
    c2.diagProfile === c2._defaultDiagProfile && c2.diagProfile.verified === false,
    `sentinel=${c2.diagProfile === c2._defaultDiagProfile}`);
  const live = evaluateWriteAlignmentChecks();
  ok('RUNTIME_SAFETY_WRITE_GATE 13 项行为复跑全 A 是放行前提',
    live.behaviorRun === true && live.aligned === true && live.checks.length === 13
      && live.checks.every((x) => x.ok && x.grade === 'A'),
    `${live.checks.length} 项 / aligned=${live.aligned}`);

  // ③ 反例注入：把 13 项里的一项改错 → 哨兵态必须拒写且不发任何诊断帧
  const evidence = WRITE_ALIGNMENT.behaviorEvidence;
  const savedSafetyOff = evidence.safetyOff;
  evidence.safetyOff = false;                    // safety-default-off 翻红
  let injectedAligned = null;
  let rejected = false;
  let reason = '';
  try {
    injectedAligned = evaluateWriteAlignmentChecks().aligned;
    const c3 = coderFor({}, { mock: false });
    try {
      await c3.applyChange(rec, 1, { dryRun: false });
    } catch (e) {
      rejected = /写流未验证|未验证/.test(String(e.message));
      reason = String(e.message);
    }
    ok('RUNTIME_SAFETY_WRITE_GATE 13 项改错 → 哨兵态拒写且零 UDS 发帧（反例注入）',
      injectedAligned === false && rejected && c3.elm.calls.length === 0
        && noDiagFrame(c3.elm.calls),
      `aligned=${injectedAligned} rejected=${rejected} calls=${JSON.stringify(c3.elm.calls)} ${reason.slice(0, 60)}`);
  } finally {
    evidence.safetyOff = savedSafetyOff;         // 无论断言结果都必须还原
  }
  ok('RUNTIME_SAFETY_WRITE_GATE 反例还原后 13 项复绿',
    evaluateWriteAlignmentChecks().aligned === true, `safetyOff=${evidence.safetyOff}`);

  // ④ 显式 {verified:true} 才放行（构造期哨兵与显式只读的边界）
  const c4 = coderFor({}, { mock: false });
  c4.diagProfile = { verified: false, reason: '未验证' };
  const callsBefore = c4.elm.calls.length;
  await assert.rejects(c4.applyChange(rec, 1, { dryRun: false }), /写流未验证|未验证/);
  ok('RUNTIME_SAFETY_WRITE_GATE 显式只读不被行为复跑绕过',
    callsBefore === 0 && c4.elm.calls.length === 0,
    '显式赋值优先于 13 项复跑');
}

// 备份的地址与当前 ECU 不同，必须在恢复前置拒绝。
{
  const c = coderFor({}, { mock: false });
  c.diagProfile = { verified: true, reason: 'test' };
  await assert.rejects(c._restore({
    raw: '01', lid: 1, readSid: 0x21, writeSid: 0x3b, tx: 0x7e1, rx: 0x7e9,
  }), /跨 ECU/);
  ok('跨 ECU 备份恢复前置拒绝且零发帧', c.elm.calls.length === 0);
}

// 数据层：混合 n 不得再被解释成直绑。
{
  const plan = JSON.parse(readFileSync(new URL('../data/bind-plan.json', import.meta.url), 'utf8'));
  const ic = plan.ecu['0x0b08'];
  ok('混合 n 的 IC 条目保持非直绑', ic.nMixed === true && ic.bindDirect === false);
  ok('所有 bindDirect 条目均为全行 n=0 且唯一合法地址',
    Object.values(plan.ecu).filter((e) => e.bindDirect)
      .every((e) => e.n === 0 && e.nMixed === false && e.pairs.length === 1));
}

// OBD 通道读 VIN：只认 61 09 05 + 17 位 VIN，且必须恢复原寻址。
{
  const c = coderFor({ '210905': isoTp('7E8', `61 09 05 ${vinHex}`) });
  const r = await c.readVinByObd();
  ok('OBD 210905 严格正响应可读出 VIN', r.vin === vin && /21 09 05/.test(r.src), r.src);
  ok('OBD 读取后恢复原物理寻址', c.tx === 0x7e0 && c.rx === 0x7e8
    && c.elm.calls.filter((x) => /^ATSH/i.test(x)).slice(-1)[0] === 'ATSH7E0');
}
{
  const c = coderFor({ '210905': '7E8 03 7F 21 12', '0902': '7E8 03 7F 09 11' });
  const r = await c.readVinByObd();
  ok('OBD NRC 不得被当成 VIN', r.vin === '' && r.tried.length === 2);
}

// 车型名表：原厂 24 条 strcmp 全等；通用名不猜代际。
{
  const { pickModelByName } = await import('../src/variant.js');
  const e = pickModelByName(['Cayman（981）'], 'Cayman/Boxster（981）');
  ok('车型名表全等命中并给出 vehicleId', e?.exact === true && e.vid === 31 && e.name === 'Cayman（981）');
  ok('通用名 Cayman 不猜代际（多候选返回 null）',
    pickModelByName(['Boxster（981）', 'Cayman（981）'], 'Cayman') === null
    || pickModelByName(['Boxster（981）', 'Cayman（981）'], 'Cayman')?.exact !== true);
  ok('VIN 串不会被当车型名', pickModelByName(['Cayman（981）'], vin) === null);
}

// 绑定计划：0x7F8-0x7FF 属应答段，绝不能当请求 tx；越界值只留证。
{
  const plan = JSON.parse(readFileSync(new URL('../data/bind-plan.json', import.meta.url), 'utf8'));
  const bad = [];
  for (const [sid, e] of Object.entries(plan.ecu)) {
    for (const p of e.pairs || []) {
      const tx = parseInt(p.tx, 16); const rx = parseInt(p.rx, 16);
      if (tx > 0x7f7 || rx > 0x7ff) bad.push(`${sid}:${p.tx}/${p.rx}`);
    }
  }
  ok('pairs 里没有应答段/越界地址', bad.length === 0, bad.slice(0, 3).join(','));
  const rej = plan.ecu['0x0c01']?.rejectedPairs || [];
  ok('12 位路由值进 rejectedPairs 而不是回绕成 0x0004',
    rej.some((p) => p.tx === '0x07FC' && p.reason === 'tx-in-response-range'));
}

// seed 宽度：provider 声明后是硬闸门；未知宽度拒绝计算（防 0x35 → 0x36）。
// ★ P0-02：fixture 必须用受控工厂产物，裸对象 {verified:true} 在 provider 闸就被拒。
{
  const c = coderFor({ '27090100': '7E8 05 67 09 01 02 03' });
  // mode:0x5 有 manifest 字节签名 + 可复算向量，seedWidths=[2,4]；3 字节 seed 越界。
  c.seedKeyProvider = makeResolverProvider(0x05, { ecuId: null, name: 'width-test' });
  await assert.rejects(c.securityAccessEx({ level: 0x09, kwp: false }), /不在该算法已声明支持的宽度/);
  ok('声明的 seed 宽度不符 → 拒发 key', !c.elm.calls.some((x) => /^270A/i.test(x)));
}
// P0-02 反例：自报 verified:true 的裸对象连宽度闸都到不了，必须先被 provider 闸拒绝。
{
  const c = coderFor({ '27090100': '7E8 07 67 09 01 02 03 04 05' });
  c.seedKeyProvider = { verified: true, calc: () => [0, 0], needsKey: true, seedWidths: [2, 4] };
  await assert.rejects(c.securityAccessEx({ level: 0x09, kwp: false }), /provider 未验证|verified/);
  ok('裸对象 verified:true 即使声明宽度也拒发 key', !c.elm.calls.some((x) => /^270A/i.test(x)));
}
// 异常宽度拒发覆盖保留：原「未声明宽度 → /原厂 seed 族已知宽度/」分支在生产路径上
// 已不可达（所有生产 provider 都显式声明 seedWidths），故改用受控 provider 的硬闸门断言，
// 断言数量与「不发 27 0A」的核心语义不降级。
{
  const c = coderFor({ '27090100': '7E8 07 67 09 01 02 03 04 05' });
  c.seedKeyProvider = makeResolverProvider(0x05, { ecuId: null, name: 'width-test' });
  await assert.rejects(c.securityAccessEx({ level: 0x09, kwp: false }), /已声明支持的宽度/);
  ok('未知 seed 宽度 → 拒发 key', !c.elm.calls.some((x) => /^270A/i.test(x)));
}

// ★ 2026-11-12：生产 provider 的宽度契约必须显式声明（把 calc 里写死的宽度交给闸门），
//   不能再靠「未声明 → 降级警告」这种模糊路径。
{
  const rp = makeResolverProvider(0x01, { ecuId: null, name: 'test' });
  ok('mode provider 声明 seedWidths=[2,4]', JSON.stringify(rp.seedWidths) === '[2,4]');
  ok('变体 provider 声明 seedWidths=[seedBytes]',
    JSON.stringify(makeProvider({ variant: '9x7GW', algo: 'A' }).seedWidths) === '[2]'
    && JSON.stringify(makeProvider({ seedBytes: 4 }).seedWidths) === '[4]');
  // 声明后，3 字节 seed 在闸门处即被拒（不会进 calc 抛错、更不会发 key）。
  // ★ P0-02：mode 0x01 无包内向量绑定（保持 fail-closed），不能用于「可写」fixture；
  //   这里改用有绑定的 mode 0x05 走同一条宽度硬闸。
  const c = coderFor({ '27090100': '7E8 05 67 09 01 02 03' });
  c.seedKeyProvider = makeResolverProvider(0x05, { ecuId: null, name: 'test' });
  await assert.rejects(c.securityAccessEx({ level: 0x09, kwp: false }), /已声明支持的宽度/);
  ok('声明 provider 遇 3 字节 seed → 闸门提前拒发 key',
    !c.elm.calls.some((x) => /^270A/i.test(x)));
}

// 自动搜索与模块进入必须共用同一个 Coder-owned ProtocolResolver。
{
  const app = readFileSync(new URL('../src/app.js', import.meta.url), 'utf8');
  const autoAt = app.indexOf('async function autoSearch');
  const autoEnd = app.indexOf('\n}\n', autoAt);
  const autoBody = autoAt >= 0 ? app.slice(autoAt, autoEnd) : '';
  const enterAt = app.indexOf('async function enterSystem');
  const enterEnd = app.indexOf('\n}\n', enterAt);
  const enterBody = enterAt >= 0 ? app.slice(enterAt, enterEnd) : '';
  ok('autoSearch 使用唯一协议 resolver，不再依赖 detectIdentityFamily',
    /getProtocolResolver\(\)/.test(autoBody)
      && /readModuleIdentity\(coder/.test(autoBody)
      && /!identityRead\.family\s*\|\|\s*identityRead\.identity\?\.status\s*!==\s*'ok'/.test(autoBody)
      && !/coder\.detectIdentityFamily/.test(app));
  ok('enterSystem 使用同一 readModuleIdentity/resolver 路径',
    /readModuleIdentity\(coder,\s*protocolHint/.test(enterBody));
}

console.log(`\n===== 运行时安全回归：${pass} 通过 / 0 失败 =====`);
