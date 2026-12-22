#!/usr/bin/env node
/** F-15 / #27: package-bound programming IR, five exports and offline state machine. */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  deriveDownloadChunks,
  runProgrammingStateMachine,
  validateProgrammingIr,
} from '../src/programming-ir.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..');
let pass = 0;
function ok(name, condition, detail = '') {
  assert.ok(condition, `${name}${detail ? ` — ${detail}` : ''}`);
  pass += 1;
  console.log(`  ok   ${name}${detail ? ` — ${detail}` : ''}`);
}
const sha256 = (data) => crypto.createHash('sha256').update(data).digest('hex');

function referenceRoot() {
  const candidates = [
    process.env.PORSCHE_REF_ROOT,
    process.env.E0_ROOT,
    path.join(REPO, 'ref'),
    path.resolve(REPO, '..', '02-431-original'),
  ].filter(Boolean);
  return candidates.find((dir) => fs.existsSync(path.join(dir, 'decoded'))
    && fs.existsSync(path.join(dir, 'analysis'))
    && fs.existsSync(path.join(dir, 'porche-v24.58', 'V24.58'))) || null;
}

const ir = JSON.parse(fs.readFileSync(path.join(REPO, 'data', 'programming-ir.json'), 'utf8'));

console.log('\n[1] IR 覆盖与隔离');
{
  const check = validateProgrammingIr(ir);
  ok('IR 结构与模板 CRC 自洽', check.ok, check.errors.join('; '));
  ok('11 平台 / 1526 成员 / 1522 解析 / 4 隔离',
    ir.artifacts.length === 11 && ir.summary.members === 1526
      && ir.summary.parsed === 1522 && ir.summary.quarantined === 4,
    JSON.stringify(ir.summary));
  ok('3089 FlashRule / 1409 Action / 28378 DiagService 全部入 IR',
    ir.summary.rules === 3089 && ir.summary.actions === 1409
      && ir.summary.diagServices === 28378
      && ir.summary.controlPrimitives === 741,
    JSON.stringify(ir.summary));
  ok('每个平台成员表连续覆盖原文件', ir.artifacts.every((a) => {
    const members = a.members;
    return members.length === a.container.memberCount
      && members[0].origin.rawOffset === a.container.dataStart
      && members.at(-1).origin.rawOffset + members.at(-1).origin.rawLength === a.size;
  }));
  const quarantined = ir.artifacts.flatMap((a) => a.members
    .filter((m) => m.state === 'quarantined')
    .map((m) => `${a.platform}:${m.index}:${m.fileName}:${m.parseError}`));
  ok('4 个 XML 隔离项均精确保留成员与行号', quarantined.length === 4
    && quarantined.every((x) => x.includes('A6542EC238630DB9D90DFE17EECB4E71.BIN'))
    && quarantined.every((x) => x.includes('line 775, column 50')),
  quarantined.join(' | '));
  ok('FlashRule 集覆盖 11 平台并区分无规则/仅规则/规则+动作',
    ir.flashRuleSets.length === 11
      && ir.flashRuleSets.find((x) => x.platform === 'G3')?.state === 'no_rules'
      && ir.flashRuleSets.filter((x) => x.state === 'rules_and_actions').length === 4,
    ir.flashRuleSets.map((x) => `${x.platform}:${x.state}`).join(','));
}

console.log('\n[2] 编程 SO 导出与帧模板字节');
{
  const so = ir.programmingSo;
  ok('so SHA-256 与 #27 基线一致',
    so.sha256 === 'd8d7404b411de07fbb2129adfb1616fca239fd5311eabc237073d5a2a22550d6');
  const expectedExports = {
    PorscheProgrammingFunc: ['0x1DBE8', 0xB4],
    PorschePreProgramming: ['0x1DDEC', 0x224],
    PorscheDoProgramming: ['0x1E010', 0xC],
    PorschePostProgramming: ['0x1E01C', 0xFC],
    PorscheEraseAndFlashBlock: ['0x1E48C', 0x380],
  };
  ok('五个导出入口 VA/size 全闭合', so.exports.length === 5
    && so.exports.every((e) => expectedExports[e.name]?.[0] === e.va
      && expectedExports[e.name]?.[1] === e.size),
  so.exports.map((x) => `${x.name}@${x.va}/${x.size}`).join(' '));

  const expectedTemplates = {
    'pre.query1': '03021001',
    'pre.query2': '03021003',
    'pre.query3': '050431010203',
    'pre.query4': '06058502ffffff',
    'pre.query5': '0403280101',
    'pre.query6': '03021002',
    'pre.final': '0d0c2ef15a000000000000000911',
    'post.gate': '01043101ff01',
    'post.query': '03021101',
    'doPost.query1': '00021083',
    'doPost.query2': '00058581ffffff',
    'doPost.query3': '0003288001',
    'doPost.query4': '00021081',
    'erase.header': '01063101ff000100',
    'flash.header': '0108340041000000092400000000',
    'download.header': '01023601',
    'download.ack': '010137',
    'security.header': '011831010202',
  };
  const templates = new Map(so.templates.map((t) => [t.id, t]));
  ok('18 个命令/头模板逐字节匹配 SO 字节', Object.entries(expectedTemplates)
    .every(([id, hex]) => templates.get(id)?.bytesHex === hex));
  ok('关键分支/调用/立即数指令坐标齐备',
    so.instructionEvidence.length >= 25
      && so.instructionEvidence.some((x) => x.va === '0x1DC32' && x.bytesHex === '94f83d06')
      && so.instructionEvidence.some((x) => x.va === '0x1E3FE' && x.bytesHex === 'fdf760ed')
      && so.instructionEvidence.some((x) => x.va === '0x1EC32' && x.bytesHex === '8df82b94'));
  ok('真实编程执行与传输层在 IR 中硬关闭',
    so.stateMachine.ourDesign.realExecutionEnabled === false
      && so.stateMachine.ourDesign.transportAttached === false);

  const ref = referenceRoot();
  if (!ref) {
    ok('本次无可重算 431 源包（数据 IR 门禁仍通过）',
      process.env.ALIGN431_REQUIRE_LOCAL_ASSETS !== '1', '仅 test:full 要求源字节重算');
  } else {
    const native = path.join(ref, 'porche-v24.58', 'V24.58');
    const soBytes = fs.readFileSync(path.join(native, 'libPORSCHE_PROGRAMMING.so'));
    ok('SO 原始字节 SHA 可复算', sha256(soBytes) === so.sha256);
    ok('11 份 FLASHCMDS 原始字节 SHA 全部可复算', ir.artifacts.every((a) =>
      sha256(fs.readFileSync(path.join(native, a.file))) === a.sha256));
    const generated = spawnSync('python3', [path.join(HERE, 'build-programming-ir.py'), '--check'], {
      cwd: REPO, encoding: 'utf8', env: { ...process.env, PORSCHE_REF_ROOT: ref },
    });
    ok('IR 等于从当前 431 包零基线重算结果',
      generated.status === 0 && generated.stdout.includes('PROGRAMMING_IR_CHECK_PASS'),
      (generated.stderr || generated.stdout).trim().slice(0, 240));
  }
}

console.log('\n[3] 离线状态机：正例、清理与负向边界');
{
  const calls = [];
  const responses = {
    'pre.query3': '0000000000',
    'flash.header': '00000600', // bytes[1..2] = 6 -> chunk window = 4
    'security.header': '00000000', // byte[3] = 0
  };
  const positive = await runProgrammingStateMachine(ir, {
    tokenByte: 0x10,
    preflightValue24: 0x123456,
    blocks: [
      { type: 'ERASE' },
      {
        type: 'DRIVER',
        dataHex: 'aabbccddeeff',
        segments: [{ sourceStart: 0x41, compressedSize: 6 }],
        security: [{ fwSignatureHex: '10203040' }],
      },
    ],
  }, {
    mode: 'offline-replay',
    exchange: async (req) => {
      calls.push(req.templateId);
      return responses[req.templateId] ?? '00';
    },
  });
  ok('UDS 令牌正例完整经过 Pre → Erase/Flash → Post',
    positive.ok && positive.phases.includes('preprogramming_complete')
      && positive.phases.includes('flashBlocks_complete')
      && positive.phases.includes('postprogramming_complete'),
  positive.phases.join(' > '));
  const byTemplate = (id) => positive.frames.filter((x) => x.templateId === id);
  ok('Pre 7 帧顺序与 final 24-bit 参数补丁一致',
    calls.slice(0, 7).join(',') === 'pre.query1,pre.query2,pre.query3,pre.query4,pre.query5,pre.query6,pre.final'
      && byTemplate('pre.final')[0].rawHex === '0d0c2ef15a123456000000000911');
  ok('ERASE 只发 8 字节擦除帧',
    byTemplate('erase.header')[0].rawHex === '01063101ff000100');
  ok('Flash 14 字节头写入 start/24-bit size',
    byTemplate('flash.header')[0].rawHex === '0108340041410000000600000000');
  ok('6 字节数据按 response window=4 分为 4+2 两帧',
    byTemplate('download.header').map((x) => x.rawHex).join('|')
      === '01063601aabbccdd|01043602eeff');
  ok('每个下载帧后逐帧发送 01 01 37',
    byTemplate('download.ack').length === 2
      && byTemplate('download.ack').every((x) => x.rawHex === '010137'));
  ok('26 字节 security 帧由 6B 头 + 20B FW-SIGNATURE 填充组成',
    byTemplate('security.header')[0].rawHex.length === 52
      && byTemplate('security.header')[0].rawHex.startsWith('01183101020210203040'));
  ok('Post 按 gate/query/sleep/五次 Pre 子查询/四次 doPost 顺序执行',
    positive.phases.includes('post_sleep_observed:1000000us')
      && calls.slice(-11).join(',') === [
      'post.gate', 'post.query', 'pre.query1', 'pre.query2', 'pre.query4',
      'pre.query5', 'pre.query6', 'doPost.query1', 'doPost.query2',
      'doPost.query3', 'doPost.query4',
    ].join(','));

  const nonUds = await runProgrammingStateMachine(ir, { tokenByte: 0x0f }, {
    mode: 'offline-replay', exchange: async () => { throw new Error('must not exchange'); },
  });
  ok('非 UDS token 0x0f 在首帧前失败', !nonUds.ok && nonUds.failure === 'TOKEN_DISPATCH_NOT_UDS'
    && nonUds.frames.length === 0);

  const unknownType = await runProgrammingStateMachine(ir, {
    tokenByte: 0x10, preflightValue24: 0, blocks: [{ type: 'UNKNOWN' }],
  }, { mode: 'offline-replay', exchange: async () => '00' });
  ok('未知 DATABLOCK TYPE 在首帧前 fail-closed',
    !unknownType.ok && unknownType.failure === 'BLOCK_PREFLIGHT_FAILED'
      && unknownType.frames.length === 0);

  const missingSecurity = await runProgrammingStateMachine(ir, {
    tokenByte: 0x10, preflightValue24: 0,
    blocks: [{
      type: 'DRIVER', dataHex: 'aabb', segments: [{ sourceStart: 0, compressedSize: 2 }],
    }],
  }, { mode: 'offline-replay', exchange: async () => '00' });
  ok('缺 SECURITY 在首帧前拒绝', !missingSecurity.ok && missingSecurity.frames.length === 0);

  const preFail = await runProgrammingStateMachine(ir, {
    tokenByte: 0x10, preflightValue24: 0, blocks: [],
  }, {
    mode: 'offline-replay',
    exchange: async (req) => (req.templateId === 'pre.query2' ? '' : '00'),
  });
  ok('Pre 响应门失败后不进入 Flash/Post',
    !preFail.ok && preFail.failure === 'PRE_RESPONSE_GATE:pre.query2'
      && !preFail.frames.some((x) => x.phase !== 'preprogramming'));

  const flashFail = await runProgrammingStateMachine(ir, {
    tokenByte: 0x10, preflightValue24: 0, blocks: [{ type: 'ERASE' }],
  }, {
    mode: 'offline-replay',
    exchange: async (req) => (req.templateId === 'erase.header' ? '' : '00'),
  });
  ok('Flash 失败后仍执行 431 Post 清理',
    !flashFail.ok && flashFail.failure === 'ERASE_RESPONSE_GATE:0'
      && flashFail.postRan && flashFail.postCompleted);

  const postFail = await runProgrammingStateMachine(ir, {
    tokenByte: 0x10, preflightValue24: 0, blocks: [],
  }, {
    mode: 'offline-replay',
    exchange: async (req) => (req.templateId === 'post.gate' ? '' : '00'),
  });
  ok('Post gate 失败即止，doPost 四帧不发送',
    !postFail.ok && postFail.failure === 'POST_RESPONSE_GATE:post.gate'
      && !postFail.frames.some((x) => x.templateId.startsWith('doPost.')));

  ok('PorscheDoDownload 整除边界保留零长度尾帧',
    deriveDownloadChunks(8, 4).at(-1).zeroRemainder === true
      && deriveDownloadChunks(8, 4).at(-1).length === 0);
  const zeroBoundary = await runProgrammingStateMachine(ir, {
    tokenByte: 0x10,
    preflightValue24: 0,
    blocks: [{
      type: 'DRIVER',
      dataHex: 'aabbccddeeff0011',
      segments: [{ sourceStart: 0x41, compressedSize: 8 }],
      security: [{ fwSignatureHex: '10' }],
    }],
  }, {
    mode: 'offline-replay',
    exchange: async (req) => (req.templateId === 'flash.header' ? '00000600' : '00'),
  });
  ok('零长度尾帧在发送前被 OUR_DESIGN 隔离',
    !zeroBoundary.ok && zeroBoundary.failure?.startsWith('ZERO_REMAINDER_DOWNLOAD_QUARANTINED'));

  let realRejected = false;
  try {
    await runProgrammingStateMachine(ir, {}, { mode: 'real', exchange: async () => '00' });
  } catch (e) {
    realRejected = /真实编程执行已禁用/.test(String(e.message));
  }
  ok('状态机只接受 offline-replay，真实传输调用被拒', realRejected);

  const mutated = structuredClone(ir);
  const tpl = mutated.programmingSo.templates.find((x) => x.id === 'erase.header');
  tpl.bytesHex = `00${tpl.bytesHex.slice(2)}`;
  ok('模板字节变异且 CRC 不复算 → IR 校验转红',
    validateProgrammingIr(mutated).errors.some((x) => x.includes('crc32 mismatch')));
}

console.log('\n[4] 总闸与 UI 边界');
{
  const coder = fs.readFileSync(path.join(REPO, 'src', 'coder.js'), 'utf8');
  const stateMachineSource = fs.readFileSync(path.join(REPO, 'src', 'programming-ir.js'), 'utf8');
  const app = fs.readFileSync(path.join(REPO, 'src', 'app.js'), 'utf8');
  ok('Coder.writeRelease 仍默认为 false', /this\.writeRelease = false/.test(coder));
  ok('状态机模块零 transport/Coder 依赖',
    !/from ['"].*(coder|elm327|mock-adapter|port-channel|mfi-port|bt-port)/.test(stateMachineSource)
      && !/\.uds\(|\.cmd\(|new Coder/.test(stateMachineSource));
  ok('app 未接入编程写执行，编程页保持只读提示',
    !/from ['"]\.\/programming-ir/.test(app)
      && /编程\/刷写.*未发布/.test(app));
}

console.log(`\n===== 编程 IR / 状态机门禁：${pass} 通过 / 0 失败 =====`);
