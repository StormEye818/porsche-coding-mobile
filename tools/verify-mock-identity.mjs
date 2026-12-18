#!/usr/bin/env node
/**
 * 模拟模式 UDS 身份回归。
 *
 * 981 模拟模块的 22F1A2 必须返回当前模拟模块的可裁决身份，
 * 不能落入通用编码块回退并产生伪身份乱码。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Coder } from '../src/coder.js';
import { Elm327 } from '../src/elm327.js';
import { MockAdapter } from '../src/mock-adapter.js';
import { identityAdjudicate, identityVerdict, twinKeysFor } from '../src/probe.js';
import { autoPickVariant } from '../src/variant.js';

const REG = JSON.parse(readFileSync(new URL('../data/ident-registry.json', import.meta.url), 'utf8'));
const CATALOG = JSON.parse(readFileSync(new URL('../data/models-catalog.json', import.meta.url), 'utf8'));
let pass = 0;
const ok = (name, condition, detail = '') => {
  assert.ok(condition, `${name}${detail ? ` — ${detail}` : ''}`);
  pass++;
  console.log(`  ok   ${name}${detail ? ` — ${detail}` : ''}`);
};

const ascii = (text) => [...text].map((c) => c.charCodeAt(0) & 0xff);
const isFakeBlock = (body) => body.length > 9
  && body.slice(3).some((b) => b < 0x20 || b >= 0x7f);

async function read22F1A2({ tx, rx, identText = '', ecus = null, strictAddress = false }) {
  const mock = new MockAdapter({
    latencyMs: 0,
    strictAddress,
    ...(ecus ? { ecus } : {}),
    ...(identText ? { identText } : {}),
  });
  mock.identTextTx = tx;
  const elm = new Elm327(mock, { timeoutMs: 1000 });
  await elm.prepareLink();
  const coder = new Coder(elm, { tx, rx, ecuName: '模拟模块', family: 'uds' });
  await coder.setAddress(tx, rx, '模拟模块', { family: 'uds' });
  const response = await coder.uds('22F1A2', 500);
  const body = Array.from(response.body || []);
  const text = body.slice(3)
    .filter((b) => b >= 0x20 && b < 0x7f)
    .map((b) => String.fromCharCode(b))
    .join('')
    .trim();
  return {
    mock,
    coder,
    raw: response.raw,
    body,
    text,
  };
}

console.log('\n[1] 配置了模块 DSN 的 BCM_hinten');
{
  const got = await read22F1A2({
    tx: 0x74F,
    rx: 0x777,
    strictAddress: true,
    ecus: {
      0x74F: { name: 'BCM_hinten', dsn: 'BCM_hinten_9x1' },
    },
  });
  ok('22F1A2 返回当前 ECU 的身份文本',
    got.text === 'BCM_hinten_9x1', JSON.stringify(got.text));
  ok('22F1A2 不再落入通用编码块',
    !isFakeBlock(got.body), got.body.map((b) => b.toString(16).padStart(2, '0')).join(' '));
  const idv = await identityAdjudicate(
    async (hex) => (hex === '22F1A2' ? got.raw : ''),
    { tx: 0x74F, rx: 0x777 },
    'uds',
    { keys: ['BCM_hinten'] },
    { frames: ['22F1A2'], moduleIdent: REG.moduleIdent, identToVariant: REG.identToVariant },
  );
  ok('身份裁决命中 BCM_hinten',
    idv.verdict === 'match' && /BCM_hinten/.test(idv.text), JSON.stringify(idv));
}

console.log('\n[2] 应用按当前模块喂入识别串的通用模拟路径');
{
  const got = await read22F1A2({
    tx: 0x712,
    rx: 0x77C,
    identText: 'PSM_BaseSys',
  });
  ok('22F1A2 使用当前地址的模拟模块识别串',
    got.text === 'PSM_BaseSys', JSON.stringify(got.text));
  ok('22F1A2 响应为正响应头 + ASCII 身份',
    got.body[0] === 0x62 && got.body[1] === 0xF1 && got.body[2] === 0xA2
      && JSON.stringify(got.body.slice(3)) === JSON.stringify(ascii('PSM_BaseSys')),
    got.body.map((b) => b.toString(16).padStart(2, '0')).join(' '));
  const idv = await identityAdjudicate(
    async (hex) => (hex === '22F1A2' ? got.raw : ''),
    { tx: 0x712, rx: 0x77C },
    'uds',
    { keys: ['PSM', 'PSM_BaseSys'] },
    { frames: ['22F1A2'], moduleIdent: REG.moduleIdent, identToVariant: REG.identToVariant },
  );
  ok('身份裁决命中 PSM',
    idv.verdict === 'match' && /PSM/.test(idv.text), JSON.stringify(idv));
}

console.log('\n[2b] 当前模块识别串优先于旧拓扑中的同地址名称');
{
  const got = await read22F1A2({
    tx: 0x74F,
    rx: 0x777,
    identText: 'Airbag_BaseSys',
    ecus: {
      0x74F: { name: 'BCM_hinten', dsn: 'BCM_hinten_9x1' },
    },
  });
  ok('跨车型共用地址时返回当前模块身份',
    got.text === 'Airbag_BaseSys', JSON.stringify(got.text));
}

console.log('\n[3] 无身份证据时不伪造身份');
{
  let failure = null;
  try {
    await read22F1A2({ tx: 0x700, rx: 0x778 });
  } catch (error) {
    failure = error;
  }
  ok('22F1A2 无证据时返回空应答而不是假块',
    !!failure && failure.failureKind === 'no_response' && /22F1A2/.test(failure.message),
    failure ? failure.message : '未抛出无应答');
}

console.log('\n[4] 981 全部模块的模拟识别串都能通过身份裁决');
{
  const modules = CATALOG.models['Cayman（981）']?.modules || [];
  const failed = [];
  for (const mi of modules) {
    const variant = autoPickVariant(mi, '').name;
    const expect = twinKeysFor([mi.module, variant]);
    const verdict = identityVerdict([variant], expect, REG.moduleIdent);
    if (!['match', 'twin-match'].includes(verdict.verdict)) {
      failed.push({ module: mi.module, variant, verdict: verdict.verdict });
    }
  }
  ok('48 个 981 模块全部可裁决',
    modules.length === 48 && failed.length === 0,
    `modules=${modules.length} failed=${JSON.stringify(failed)}`);
}

console.log(`\n===== result: ${pass} passed / 0 failed =====`);
