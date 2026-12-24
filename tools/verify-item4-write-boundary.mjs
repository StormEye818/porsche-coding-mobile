#!/usr/bin/env node
/** Verify item-4 write, special-function and programming safety boundaries. */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { Coder } from '../src/coder.js';
import { canWrite, injectField, validateParam } from '../src/schema.js';
import { writeLidBytes } from '../src/schema.js';
import { OWN_DESIGN_BEHAVIORS } from '../src/own-design.js';
import { mintBoundProvider, seedKeyProviderVerified } from '../src/seedkey.js';
import { resolveKey } from '../src/seedkey-resolver.js';
import { specialFunctionsFor } from '../src/special-catalog.js';
import { validateProgrammingIr } from '../src/programming-ir.js';
import { nativeFile } from './reference-paths.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const read = (rel) => readFileSync(join(ROOT, rel));
const readJson = (rel) => JSON.parse(read(rel).toString('utf8'));
const sha = (buf) => createHash('sha256').update(buf).digest('hex');
const argv = process.argv.slice(2);
const domainArg = argv.includes('--all') ? 'all'
  : argv.includes('--domain') ? argv[argv.indexOf('--domain') + 1] : 'all';
assert.ok(['write', 'special', 'programming', 'all'].includes(domainArg), `bad domain ${domainArg}`);

const evidence = readJson('docs/audits/2026-12-24-item4-write-controlflow-evidence.json');
let pass = 0;
const ok = (name, cond, detail = '') => {
  assert.ok(cond, `${name}${detail ? ` — ${detail}` : ''}`);
  pass += 1;
  console.log(`  ok   ${name}${detail ? ` — ${detail}` : ''}`);
};

const rwPath = nativeFile('PORSCHE_READWRITE.so', { required: true });
const specfPath = nativeFile('PORSCHE_SPECF.so', { required: true });
ok('读写与特殊功能原生库哈希可复算',
  sha(readFileSync(rwPath)) === evidence.sourceArtifacts['libPORSCHE_READWRITE.so'].sha256
    && sha(readFileSync(specfPath)) === evidence.sourceArtifacts['libPORSCHE_SPECF.so'].sha256);
ok('REA 对照坐标覆盖高层入口、读写包装和底层发送',
  evidence.reaWriteEvidence.functions.SendUdsWriteSidPidCmd === '0x10ded4'
    && evidence.reaWriteEvidence.functions.SendUdsWriteSidPidCmdFor9x7 === '0x1184c4'
    && evidence.reaWriteEvidence.functions.PorscheWriteCodeEx === '0x108d4c'
    && evidence.reaWriteEvidence.observedCalls.PorscheWriteCodeEx.includes('memcmp')
    && evidence.reaWriteEvidence.conclusions.readBeforeWrite === 'oem-observed'
    && evidence.reaWriteEvidence.conclusions.postWriteReadback === 'not-observed-in-analyzed-wrappers');

const fakeElm = (responder = () => 'NO DATA') => {
  const calls = [];
  return { mock: true, calls, async cmd(hex) { calls.push(hex); return /^AT/i.test(hex) ? 'OK' : responder(hex); } };
};

if (domainArg === 'all' || domainArg === 'write') {
  const w = evidence.write.summary;
  ok('写账本覆盖 818674 条写记录，49 条仅读、44 条未证隔离',
    w.codingItems === 818723 && w.writeRecords === 818674 && w.readOnlyItems === 49
      && w['class:own-design'] === 818630 && w['class:unproven'] === 44,
    `digest=${w.ledgerDigest.slice(0, 12)}`);
  ok('写记录保留平台、sysId、会话、安全模式、读写帧与恢复策略',
    evidence.write.samples.length > 0 && evidence.write.samples.every((row) =>
      row.recordId && row.platform && row.variant && row.readFrame && row.writeFrameTemplate
        && Array.isArray(row.responseChecks) && row.restorePolicy.includes('autoRestore')));
  ok('八条自有增强单列且默认关闭、无参考字节坐标',
    OWN_DESIGN_BEHAVIORS.length === 8
      && OWN_DESIGN_BEHAVIORS.every((row) => row.design === 'OUR_DESIGN'
        && row.defaultEnabled === false && row.oemByteCoordinate === null
        && row.includedInAlignmentStats === false)
      && evidence.write.ownDesignIds.every((id) => OWN_DESIGN_BEHAVIORS.some((row) => row.id === id)));

  const elm = fakeElm();
  const coder = new Coder(elm, { tx: 0x7e0, rx: 0x7e8, ecuName: 'DME', verbose: false });
  ok('三个真实发布域开关默认全部关闭',
    coder.writeRelease === false && coder.specialWriteRelease === false
      && coder.programmingWriteRelease === false);
  await assert.rejects(() => coder.enterSessionFor('coding'), (e) => e.code === 'SESSION_EVIDENCE_MISSING');
  ok('缺会话证据零诊断帧拒绝', elm.calls.length === 0);

  const base = { id: 'x', module: 'DME', name: 'x', lid: 0x21, readSid: 0x22,
    writeSid: 0x2e, byte: 0, bit: 0, bitsize: 8, level: 'source-defined', risk: 'low' };
  ok('缺写服务、缺 LID、错位宽均不能写入',
    canWrite({ ...base, writeSid: 0 }) === false
      && canWrite({ ...base, lid: null }) === false
      && validateParam({ ...base, bitsize: 0 }).length > 0
      && injectField([0], { ...base, bitsize: 9 }, 1) === null);
  ok('未证公式保持只读',
    canWrite({ ...base, codecSupported: false, formulaId: '0x10000000' }) === false);

  const calc = (seed) => {
    const word = ((seed[0] << 24) | (seed[1] << 16) | (seed[2] << 8) | seed[3]) >>> 0;
    const k = resolveKey(5, word, {}).key >>> 0;
    return Uint8Array.of(k >>> 24, k >>> 16, k >>> 8, k & 0xff);
  };
  const provider = mintBoundProvider('mode:0x5', calc);
  assert.equal(seedKeyProviderVerified(provider), true);
  const secElm = fakeElm((hex) => hex === '27090100' ? '7E8 05 67 09 01 02 03' : 'NO DATA');
  const secCoder = new Coder(secElm, { tx: 0x7e0, rx: 0x7e8, ecuName: 'DME', verbose: false });
  secCoder.seedKeyProvider = provider;
  await assert.rejects(() => secCoder.securityAccessEx({ level: 0x09, domain: 'coding' }), /seed 宽度/);
  ok('错 seed 宽度在发送 key 前拒绝',
    secElm.calls.includes('27090100') && !secElm.calls.some((x) => /^270A/i.test(x)));

  ok('2E/3B/9X7 LID 写模板保持原厂规则',
    writeLidBytes(0x1234, 0x2e, '9X1').hex === '1234'
      && writeLidBytes(0x1234, 0x3b, '9X7').hex === '1234'
      && writeLidBytes(0x0a, 0x3b, '9X7').hex === '04'
      && writeLidBytes(0x1234, 0x3b, '9X1').hex === '34');
}

if (domainArg === 'all' || domainArg === 'special') {
  const s = evidence.special.summary;
  const fq = readJson('data/function-sequences.json');
  const smap = readJson('data/special-function-map.json');
  const routines = readJson('data/routines-verified.json');
  ok('特殊功能按 issue #25 延期，1595 符号全部不可执行',
    s.symbols === 1595 && s.executable === 0 && s.scope === 'product-scope-deferred-issue-25'
      && evidence.special.rows.length === 1595
      && evidence.special.rows.every((row) => row.executable === false
        && row.scope === 'product-scope-deferred-issue-25')
      && fq.count === 1595 && fq.executable === 0
      && fq.functions.every((row) => row.executable === false));
  ok('67 个菜单项 0 映射，79 个 RID 与 16 个 noRid 保持静态隔离',
    smap.count === 67 && smap.mapped === 0
      && smap.maps.every((row) => ['no-seq', 'no-impl'].includes(row.status)
        && (row.impls || []).every((impl) => impl.cmdCount === 0))
      && routines.count === 79 && routines.noRidCount === 16
      && s.specialMapItems === 67 && s.mapped === 0 && s.verifiedRoutineIds === 79);
  const projected = specialFunctionsFor('DME', fq.functions, '9X1');
  ok('运行时特殊功能投影不产生可执行项',
    Array.isArray(projected) && projected.every((row) => row.executable === false));
}

if (domainArg === 'all' || domainArg === 'programming') {
  const p = evidence.programming;
  const ir = readJson('data/programming-ir.json');
  const validation = validateProgrammingIr(ir);
  ok('编程 IR 11 平台/1526 成员/4 隔离与原始重算标记一致',
    p.checkMarker === 'PROGRAMMING_IR_CHECK_PASS'
      && p.summary.members === 1526 && p.summary.parsed === 1522 && p.summary.quarantined === 4
      && p.summary.rules === 3089 && p.summary.actions === 1409
      && validation.ok === true);
  ok('编程状态机只允许离线回放，真实传输与执行关闭',
    p.stateMachine?.ourDesign?.realExecutionEnabled === false
      && p.stateMachine?.ourDesign?.transportAttached === false
      && p.stateMachine?.tokenDispatch?.udsValue === '0x10'
      && p.stateMachine?.phases?.find((x) => x.id === 'postprogramming')?.runsAfterFlashFailure === true);
  const app = read('src/app.js').toString('utf8');
  ok('真实 App 未接入编程状态机执行入口',
    !app.includes('runProgrammingStateMachine'));
}

console.log(`\nITEM4_WRITE_BOUNDARY_PASS count=${pass} domain=${domainArg}`);
