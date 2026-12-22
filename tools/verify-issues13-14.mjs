#!/usr/bin/env node
/**
 * Issues #13/#14 regression gate.
 *
 * #13: bind-plan static candidates still require the original 221409 discovery.
 * #14: exact-address DME behavior uses the 431 OEM sequence, not a protocol
 *      preflight or static family vote.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sweepPlan } from '../src/sweep.js';
import { addressNeedsProbe, tableUniqueAddress } from '../src/routing-evidence.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const readJson = (rel) => JSON.parse(readFileSync(join(ROOT, rel), 'utf8'));
const appSource = readFileSync(join(ROOT, 'src/app.js'), 'utf8');
let passed = 0;

function ok(name, condition, detail = '') {
  assert.ok(condition, `${name}${detail ? ` — ${detail}` : ''}`);
  passed += 1;
  console.log(`  ok   ${name}${detail ? ` — ${detail}` : ''}`);
}

// ── #13: real 981 EPS data and address decision ─────────────────────────────
{
  const bindPlan = readJson('data/bind-plan.json');
  const plan = bindPlan.ecu['0x0e45'];
  const pair = plan?.pairs?.[0] || {};
  ok('#13 原始账本给出 0x0712/0x077C 静态候选及 requestKey',
    pair.tx === '0x0712' && pair.rx === '0x077C' && pair.provable === 'static'
      && plan.requestKeys?.includes('0x00300762'),
    JSON.stringify({ tx: pair.tx, rx: pair.rx, requestKeys: plan?.requestKeys }));
  ok('#13 bindDirect=false，唯一静态候选仍须探测',
    plan?.bindDirect === false && plan.cands?.length === 1 && plan.pairs?.length === 1);
  const rows = sweepPlan({ bindPlan, sysIds: ['0x0e45'] });
  ok('#13 运行时候选链取得 0x0712/0x077C + requestKey',
    rows.length === 1 && rows[0].tx === 0x0712 && rows[0].rx === 0x077C
      && rows[0].requestKey === '0x00300762', JSON.stringify(rows));
  const hardcoded = { tx: 0x0730, rx: 0x0738, state: 'candidate' };
  ok('#13 非直绑 bind-plan 覆盖旧硬编码候选',
    addressNeedsProbe({ address: hardcoded, shortlistCount: 0, plan }) === true);
  ok('#13 唯一表候选不会绕过 bindDirect=false',
    tableUniqueAddress({ tx: 0x0712, rx: 0x077C }, plan) === null);
  const probeFnAt = appSource.indexOf('function probeChainFor');
  const probeFn = probeFnAt >= 0 ? appSource.slice(probeFnAt, probeFnAt + 320) : '';
  const probeFrame = (/return \['([0-9A-F]+)'\]/.exec(probeFn) || [])[1] || '';
  const probeCallAt = appSource.indexOf('await probeAddressFor(');
  const probeCall = probeCallAt >= 0 ? appSource.slice(probeCallAt, probeCallAt + 420) : '';
  ok('#13 地址发现固定为原厂 221409，不消费静态协议提示',
    /function probeChainFor\s*\(\s*\)/.test(probeFn) && probeFrame === '221409'
      && !/family/.test(probeFn) && !/hints\s*:/.test(probeCall)
      && !/enterHints0/.test(appSource), JSON.stringify({ frame: probeFrame, probeCall }));
  const directPlan = { bindDirect: true, pairs: [{ tx: '0x0712', rx: '0x077C' }] };
  const directCandidate = { tx: 0x0712, rx: 0x077C, state: 'candidate' };
  ok('#13 bindDirect=true 只表唯一候选；真车入口仍必须取得请求键绑定证明',
    tableUniqueAddress(directCandidate, directPlan) === directCandidate
      && addressNeedsProbe({ address: directCandidate, shortlistCount: 1, plan: directPlan }) === false
      && /const needProbe = !simActive && addr\?\.bindingConfirmed !== true/.test(appSource));
  ok('#13 已实测地址优先于静态计划',
    addressNeedsProbe({ address: { tx: 0x0712, rx: 0x077C, state: 'measured' }, plan }) === false);
  ok('#13 app 不再猜 EPS 地址 0x730/0x738',
    !/'EPS\(电动助力转向系统\)':\s*\{\s*tx:\s*0x730,\s*rx:\s*0x738/.test(appSource));
  ok('#13 enterSystem 使用真实 bind-plan',
    /ensureBindPlan\(\)[\s\S]{0,1600}addressNeedsProbe\(/.test(appSource)
      && /tableUniqueAddress\(/.test(appSource));
}

// ── #14: 431 OEM sequence replaces online family preflight ──────────────────
{
  const enterAt = appSource.indexOf('async function enterSystem');
  const enterBody = enterAt >= 0 ? appSource.slice(enterAt) : '';
  ok('#14 enterSystem 不调用协议预探测或静态族提示',
    !/readModuleIdentity|getProtocolResolver|protocolHintsFor/.test(enterBody));
  ok('#14 enterSystem 直接设置 sysId 上下文并执行原厂序列',
    /setOemContext\(oemSid,\s*coder\.tx\)/.test(enterBody)
      && /enterSession\(undefined,\s*\{\s*family:\s*null,\s*oemSequence:\s*true\s*\}\)/.test(enterBody));
  const autoAt = appSource.indexOf('async function autoSearch');
  const autoEnd = appSource.indexOf('\n}\n', autoAt);
  const autoBody = autoAt >= 0 ? appSource.slice(autoAt, autoEnd) : '';
  ok('#14 自动搜索复用 DME 原厂序列',
    /setOemContext\(target\.sysId,\s*coder\.tx\)/.test(autoBody)
      && /enterSession\(undefined,\s*\{\s*family:\s*null,\s*oemSequence:\s*true\s*\}\)/.test(autoBody)
      && /dmeTargetForPlatform\(platform\)/.test(autoBody)
      && !/getProtocolResolver|readModuleIdentity|detectIdentityFamily/.test(autoBody));
}

console.log(`\n===== Issues #13/#14 regression: ${passed} passed / 0 failed =====`);
console.log('ISSUES_13_14_PASS');
