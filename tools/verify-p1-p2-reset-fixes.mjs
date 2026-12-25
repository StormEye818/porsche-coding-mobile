#!/usr/bin/env node
/**
 * Consolidated regression for the 2026-12-15 P1/P2 reset fixes.
 *
 * This gate deliberately mixes raw package bytes, generated artifacts and
 * executable consumers so a data-only rewrite cannot turn it green.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  decodePhysical, decodeRawValue, encodePhysicalValue, mergeMaskedRaw, rawFieldBytes,
} from '../src/value-codec.js';
import { canWrite, extractField, injectField } from '../src/schema.js';
import { auditCommandSequence } from '../src/function-sequence.js';
import { parseDtcPayload } from '../src/dtc.js';
import { descriptorFromTable, selectDtcDescriptor } from '../src/dtc-descriptor.js';
import {
  MEASURE_PAGE_SIZE, groupMeasuresByRead, paginateMeasureGroups, paginateMeasures,
} from '../src/measure-page.js';
import { referenceFile } from './reference-paths.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const readJson = (rel) => JSON.parse(readFileSync(join(ROOT, rel), 'utf8'));
const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');
let pass = 0;
const ok = (name, cond, detail = '') => {
  assert.ok(cond, `${name}${detail ? ` — ${detail}` : ''}`);
  pass += 1;
  console.log(`  ok   ${name}${detail ? ` — ${detail}` : ''}`);
};

// P1-01 — formula/type/byte-order/encoding round-trips and fail-closed cases.
const desc = (formula, layout = {}) => ({
  byte: 0,
  bit: 0,
  bitsize: formula.bitLength ?? formula.effectiveBitLength,
  highLow: formula.highLow ?? 1,
  formulaDef: formula,
  ...layout,
});
{
  const idLittle = desc({
    kind: 'IDENTICAL', baseDataType: 'A_UINT16', dataType: 'A_UINT16',
    highLow: 0, bitLength: 16, bitMask: 0, codecSupported: true,
  });
  const idBig = desc({ ...idLittle.formulaDef, highLow: 1 });
  const dLittle = decodePhysical([0x34, 0x12], idLittle);
  const dBig = decodePhysical([0x12, 0x34], idBig);
  const littleField = { byte: 0, bit: 0, bitsize: 16, highLow: 0 };
  const bigField = { byte: 0, bit: 0, bitsize: 16, highLow: 1 };
  ok('P1-01 HighLow 字节序：#16 口径为 1=大端、0=小端，可逆写回同一线上字节',
    dLittle.ok && dLittle.value === 0x1234 && dBig.ok && dBig.value === 0x1234
      && JSON.stringify(rawFieldBytes(0x1234, idLittle)) === '[52,18]'
      && JSON.stringify(rawFieldBytes(0x1234, idBig)) === '[18,52]'
      && extractField([0x34, 0x12], littleField) === 0x1234
      && extractField([0x12, 0x34], bigField) === 0x1234
      && JSON.stringify(injectField([0, 0], bigField, 0x1234)) === '[18,52]');

  const spoiler = desc({
    kind: 'IDENTICAL', baseDataType: 'A_INT32', dataType: 'A_INT32',
    highLow: 1, bitLength: 16, bitMask: 0, codecSupported: true,
  });
  const speed = desc({
    kind: 'LINEAR', baseDataType: 'A_UINT32', dataType: 'A_UINT32',
    highLow: 1, bitLength: 16, bitMask: 0, codecSupported: true,
    xa: 0, xb: 1, xc: 1, unit: 'km/h',
  });
  const spoilerField = { byte: 0, bit: 0, bitsize: 16, highLow: 1 };
  const spoilerRaw = extractField([0xFF, 0xFC], spoilerField);
  ok('P1-01 #16 0x4A1 实车字节：HighLow=1 大端得到 360/-4、120/80 km/h，位域不回归',
    decodePhysical([0x01, 0x68], idBig).value === 360
      && decodePhysical([0xFF, 0xFC], spoiler).value === -4
      && decodeRawValue(spoilerRaw, spoiler).value === -4
      && JSON.stringify(injectField([0, 0], spoilerField, spoilerRaw)) === '[255,252]'
      && decodePhysical([0x00, 0x78], speed).value === 120
      && decodePhysical([0x00, 0x50], speed).value === 80
      && extractField([0x02], { byte: 0, bit: 1, bitsize: 1, highLow: 1 }) === 1);

  const linear = desc({
    kind: 'LINEAR', baseDataType: 'A_UINT32', dataType: 'A_FLOAT64',
    highLow: 1, bitLength: 16, bitMask: 0, codecSupported: true,
    xa: 10, xb: 2, xc: 1, precision: 1, unit: '°C',
  });
  const ld = decodePhysical([0x00, 0x10], linear);
  const le = encodePhysicalValue(3, linear);
  ok('P1-01 LINEAR：BaseDataType 原始值与 DataType 物理值分离并可逆',
    ld.ok && ld.value === 3 && ld.baseDataType === 'A_UINT32'
      && ld.dataType === 'A_FLOAT64' && le.ok && le.rawValue === 16);

  const piece = (kind) => desc({
    kind, baseDataType: 'A_UINT32', dataType: 'A_FLOAT64',
    highLow: 1, bitLength: 16, bitMask: 0, codecSupported: true,
    segments: [
      { lower: 0, upper: 10, xa: 0, xb: 1, xc: 2 },
      { lower: 11, upper: 20, xa: 0, xb: 1, xc: 4 },
    ],
  });
  const sd = decodePhysical([0x00, 0x04], piece('SCALE-LINEAR'));
  const se = encodePhysicalValue(8, piece('SCALE-LINEAR'));
  const td = decodePhysical([0x00, 0x04], piece('TAB-INTP'));
  const te = encodePhysicalValue(8, piece('TAB-INTP'));
  ok('P1-01 SCALE-LINEAR / TAB-INTP 分段公式按原始范围求逆',
    sd.ok && sd.value === 8 && se.ok && se.rawValue === 4
      && td.ok && td.value === 8 && te.ok && te.rawValue === 4);

  const table = {
    kind: 'TEXTTABLE', baseDataType: 'A_UINT32', dataType: 'A_UINT32',
    highLow: 1, bitLength: 8, bitMask: 0, codecSupported: true,
    maps: [
      { lower: '0', upper: '0', label: 'Off' },
      { lower: '1', upper: '1', label: 'On' },
    ],
  };
  const t = decodePhysical([1], desc(table));
  const te2 = encodePhysicalValue('On', desc(table));
  const unmapped = decodePhysical([2], desc(table));
  ok('P1-01 TEXTTABLE：映射内 round-trip，映射外 raw-only',
    t.ok && t.value === 'On' && te2.ok && te2.rawValue === 1
      && unmapped.ok === false && unmapped.rawOnly === true
      && unmapped.reason === 'texttable-unmapped');

  const ambiguousTable = desc({
    ...table,
    maps: [
      { lower: '0', upper: '0', label: 'On' },
      { lower: '1', upper: '1', label: 'On' },
    ],
  });
  const ambiguous = encodePhysicalValue('On', ambiguousTable);
  ok('P1-01 同一显示文本对应多个 raw 码时拒绝猜测，raw-only',
    ambiguous.ok === false && ambiguous.reason === 'formula-not-invertible');

  const mask = desc({
    kind: 'IDENTICAL', baseDataType: 'A_UINT32', dataType: 'A_UINT32',
    highLow: 1, bitLength: 8, bitMask: '15', codecSupported: true,
  });
  const me = encodePhysicalValue(5, mask);
  const merged = mergeMaskedRaw(0xA3, me.rawValue, mask);
  ok('P1-01 BitMask 写入只改 mask 位，未屏蔽位保留',
    me.ok && me.bitMask === 15 && me.rawValue === 5 && merged === 0xA5,
    `merged=0x${merged?.toString(16)}`);

  const ascii = desc({
    kind: 'IDENTICAL', baseDataType: 'A_ASCIISTRING', dataType: 'A_UNICODE2STRING',
    highLow: 1, bitLength: 24, encoding: 'ISO-8859-2', termination: 'ZERO',
    maxLength: 3, codecSupported: true,
  });
  const as = decodePhysical([0x41, 0x42, 0x00], ascii);
  const ae = encodePhysicalValue('AB', ascii);
  const bytes = desc({
    kind: 'IDENTICAL', baseDataType: 'A_BYTEFIELD', dataType: 'A_BYTEFIELD',
    highLow: 1, bitLength: 16, codecSupported: true,
  });
  const bd = decodePhysical([0x12, 0x34], bytes);
  const be = encodePhysicalValue([0x12, 0x34], bytes);
  ok('P1-01 ASCII→UNICODE2 与 bytefield 按线上字节类型解码并无损逆写',
    as.ok && as.value === 'AB' && ae.ok
      && JSON.stringify(rawFieldBytes(ae.rawValue, ascii)) === '[65,66,0]'
      && bd.ok && JSON.stringify(bd.value) === '[18,52]'
      && be.ok && JSON.stringify(rawFieldBytes(be.rawValue, bytes)) === '[18,52]');

  const unsupported = desc({
    kind: 'COMPUCODE', baseDataType: 'A_UINT32', dataType: 'A_UINT32',
    highLow: 1, bitLength: 8, codecSupported: false,
  });
  ok('P1-01 包内标记不支持的公式拒绝解析/逆写',
    decodeRawValue(1, unsupported).rawOnly === true
      && encodePhysicalValue(1, unsupported).ok === false
      && canWrite({
        writeSid: 0x2e, lid: 1, formulaId: '0x1', codecSupported: false,
        sidPairOk: true,
      }) === false);
}

// P1-02/F-11 — platform ownership is explicit; runtime variant proof is still
// required before a generated record can become writable.
{
  const all = readJson('data/all-model-sysids.json');
  const modelRoot = join(ROOT, 'data/models');
  const dirs = readdirSync(modelRoot).filter((d) => statSync(join(modelRoot, d)).isDirectory()).sort();
  const platforms = Object.keys(all.platforms || {}).sort();
  let files = 0, items = 0, identity = 0, badOwnership = 0, writable = 0;
  for (const dir of dirs) {
    for (const file of readdirSync(join(modelRoot, dir)).filter((f) => f.endsWith('.json'))) {
      const j = JSON.parse(readFileSync(join(modelRoot, dir, file), 'utf8'));
      files += 1;
      if (j.platform !== dir || j.modelOwnership !== 'platform-domain'
          || j.ownershipRequired !== true
          || Object.prototype.hasOwnProperty.call(j, 'modelAmbiguous')
          || j.ownership?.relationKey !== JSON.stringify([dir, j.module, j.variant])) badOwnership += 1;
      for (const it of j.items || []) {
        items += 1;
        if (it.ownershipRequired !== true
            || Object.prototype.hasOwnProperty.call(it, 'modelAmbiguous')) badOwnership += 1;
        if (canWrite(it)) writable += 1;
      }
      for (const rec of j.identityRecords || []) {
        identity += 1;
        if (rec.writable !== false || canWrite(rec)) writable += 1;
      }
    }
  }
  ok('P1-02/F-11 平台 canonical 目录集合 = 14；4363 变体 / 818723 codingItem + 66197 identityRecord 全不可写',
    JSON.stringify(dirs) === JSON.stringify(platforms) && files === 4363
      && items === 818723 && identity === 66197 && badOwnership === 0 && writable === 0,
    `dirs=${dirs.length} files=${files} items=${items} identity=${identity} writable=${writable}`);
  const key = JSON.stringify(['9X1', 'Steering_Control_Unit', 'EPS_A2_3']);
  const runtime = {
    writeSid: 0x2e, lid: 1, codecSupported: true, sidPairOk: true,
    platform: '9X1', module: 'Steering_Control_Unit', variant: 'EPS_A2_3',
    ownershipRequired: true,
    ownership: {
      scope: 'platform-domain', platform: '9X1',
      platformModelStatus: 'verified', variantStatus: 'runtime-required', relationKey: key,
      relationRef: `data/model-variant-relations.json#${key}`,
    },
    runtimeVariantVerified: true,
    runtimeVariantEvidence: {
      source: 'dsn-packaged', platform: '9X1', module: 'Steering_Control_Unit',
      variant: 'EPS_A2_3', recordRef: '0x21FC3', relationKey: key,
    },
  };
  ok('P1-02/F-11 静态记录缺运行时证明拒写，完整 DSN 证明才放行',
    canWrite({ writeSid: 0x2e, lid: 1, codecSupported: true, sidPairOk: true, ownershipRequired: true }) === false
      && canWrite(runtime) === true);
}

// P1-03 — static/default split is physical, not a renamed provenance tag.
{
  const plan = readJson('data/bind-plan.json');
  const derived = readJson('data/bind-plan-derived.json');
  const pairs = Object.values(plan.ecu || {}).flatMap((e) => e.pairs || []);
  const prov = Object.values(plan.ecu || {}).flatMap((e) => e.provenance || []);
  const runtimeSources = ['commCat10', 'commCat30-enterPair'];
  ok('P1-03 runtime bind-plan 仅含记录级 static pair；derived 独立 notForRuntime',
    derived.notForRuntime === true
      && pairs.length > 0 && pairs.every((p) => p.provable === 'static' && runtimeSources.includes(p.rxSource))
      && prov.every((p) => p.prov === undefined && runtimeSources.includes(p.provenance))
      && Object.values(derived.ecu || {}).every((e) => e.kind === 'engineering-derived'
        && e.notForRuntime === true && !(e.provable === 'static')),
    `runtimePairs=${pairs.length} derivedRows=${Object.keys(derived.ecu || {}).length}`);
}

// P1-04 — quarantined symbol inventory and pre-session execution gate.
{
  const seq = readJson('data/function-sequences.json');
  const map = readJson('data/special-function-map.json');
  const valid = {
    executable: true,
    provenance: { artifactSha256: 'a'.repeat(64), member: 'x.so', rawOffset: 0, rawLength: 4 },
    cmds: ['2101'],
  };
  ok('P1-04 1595 符号零 executable / 全菜单零实现；带证据合成序列才可通过校验',
    seq.kind === 'function-sequences' && seq.count === 1595 && seq.executable === 0
      && seq.functions.every((f) => f.executable === false && f.cmds.length === 0)
      && map.mapped === 0
      && map.maps.every((m) => (m.impls || []).every((i) => i.cmdCount === 0))
      && auditCommandSequence(seq.functions[0]).ok === false
      && auditCommandSequence(valid).ok === true
      && auditCommandSequence({ ...valid, cmds: ['3110'] }).ok === false);
  const app = readFileSync(join(ROOT, 'src/app.js'), 'utf8');
  ok('P1-04 app 在 needLink/会话前调用 auditCommandSequence，拒绝未证明序列',
    /const gate = auditCommandSequence\(f\)/.test(app)
      && app.indexOf('const gate = auditCommandSequence') < app.indexOf('if (!needLink())', app.indexOf('const runSequence')));
}

// P1-05 — descriptor records/counts are byte-driven; code/status stays raw-only.
{
  const dtc = readJson('data/dtc.json');
  const descriptors = readJson('data/dtc-descriptors.json');
  const defaults = Object.values(descriptors.bySysId || {}).filter((e) => e.default);
  const descs = Object.values(descriptors.bySysId || {}).flatMap((e) => [
    ...(e.default ? [e.default] : []), ...Object.values(e.byVariant || {}),
  ]);
  const body = [0x59, 0x02, 0x08, 0x12, 0x34, 0x56, 0x78, 0x9A, 0xBC];
  const parsed = parseDtcPayload(body, { entryLen: 3, headerLen: 3, format: 2, count: 2 });
  const truncated = parseDtcPayload(body, { entryLen: 3, headerLen: 3, format: 2, count: 3 });
  const missing = parseDtcPayload(body);
  ok('P1-05 DTC 表为 50870 条 TCODE_CN 原文；descriptor 为真实 8B 头并按 entryLen/headerLen/count 切记录',
    dtc.codes.length === 50870
      && dtc.codes.every((r) => r.origin?.artifactSha256 && Number.isInteger(r.origin?.rawOffset)
        && Number.isInteger(r.origin?.decodedOffset))
      && Object.keys(descriptors.bySysId || {}).length === 643
      && defaults.length === 597
      && descs.every((d) => Number.isInteger(d.entryLen) && d.entryLen > 0
        && Number.isInteger(d.headerLen) && d.headerLen >= 0
        && d.format >= 1 && d.format <= 12
        && d.rawHeaderHex?.trim().split(/\s+/).length === 8)
      && selectDtcDescriptor(descriptors, '0x0b04')?.entryLen > 0
      && descriptorFromTable(descriptors, '0x0b04', ['Airbag_BaseSys'])?.format === 2);
  ok('P1-05 DTC 解析只按 descriptor 切边界；无 descriptor/未建独立向量时不猜 code+status',
    parsed.protocol === 'uds' && parsed.descriptorUsed === true && parsed.decoded === false
      && parsed.dtcs.length === 0 && parsed.records.length === 2
      && parsed.records[0].hex === '12 34 56' && parsed.truncated === false
      && truncated.records.length === 2 && truncated.truncated === true
      && missing.protocol === 'unknown' && missing.reason === 'descriptor-missing');
}

// P1-06 — package provenance rehydrates through the exact YZJM transform.
{
  const sampleRel = 'data/models/9X1/DME_BDE_Continental__DME_BDE_Continental_BaseSys.json';
  const sample = readJson(sampleRel);
  const py = `
import json, sys
from pathlib import Path
sys.path.insert(0, "tools")
from package_container import verify_yzjm_file
from reference_paths import reference_file
out = {}
for name in ("PORSCHE_SYS_DATA.BIN", "9X1_ALLDATA.BIN", "ALL_ACTINFO.BIN"):
    raw = Path(reference_file("porche-v24.58", "V24.58", name))
    dec = Path(reference_file("decoded", name))
    r = verify_yzjm_file(raw, dec)
    assert r["verified"] is True
    out[name] = {"rawSha256": r["rawSha256"], "decodedSha256": r["decodedSha256"]}
print(json.dumps(out, sort_keys=True))
`;
  const run = spawnSync('python3', ['-c', py], { cwd: ROOT, encoding: 'utf8', timeout: 120000 });
  assert.equal(run.status, 0, run.stderr || run.stdout);
  const hashes = JSON.parse(run.stdout);
  const codingV2 = readJson('data/coding-v2.json');
  const indexed = Object.values(codingV2.platforms || {}).reduce((n, p) => n + Number(p.count || 0), 0);
  ok('P1-06 三份代表容器由 keygen@0x70D4/andr_memfread@0x7758 全量重建逐字节一致',
    Object.values(hashes).every((h) => /^[0-9a-f]{64}$/.test(h.decodedSha256))
      && sample.provenance.containerVerified === true
      && sample.provenance.decodedSha256 === hashes['9X1_ALLDATA.BIN'].decodedSha256
      && sample.provenance.artifactSha256 === hashes['9X1_ALLDATA.BIN'].rawSha256
      && sample.provenance.deviceIdArtifactSha256 === sha256(readFileSync(
        referenceFile('porche-v24.58', 'V24.58', 'libDEVICEID.so'))),
    `9X1=${sample.provenance.decodedSha256.slice(0, 12)}…`);
  ok('P1-02/P1-06 coding-v2 只存平台索引，正文单份在 data/models，条目数闭合',
    codingV2.kind === 'coding-index' && codingV2.params.length === 0
      && indexed === 818723 && codingV2.count === 369057
      && codingV2.count < indexed
      && sample.items.every((it) => Number.isInteger(it.origin.rawOffset)
        && Number.isInteger(it.origin.rawLength) && it.origin.rawLength > 0
        && Number.isInteger(it.origin.decodedOffset)
        && it.origin.member === '9X1_ALLDATA.BIN'),
    `platformRows=${indexed} uniqueKeys=${codingV2.count}`);
}

// P2-01 / P2-02 — default 78 is fail-closed; measure pages never truncate.
{
  const keep = spawnSync(process.execPath, ['tools/verify-keepalive-78.mjs'], {
    cwd: ROOT, encoding: 'utf8', timeout: 120000,
  });
  const keepOutput = `${keep.stdout || ''}\n${keep.stderr || ''}`.trim();
  const keepOk = keep.status === 0
    && /KEEPALIVE_78_DEFAULT_OFF/.test(keep.stdout)
    && /5 passed \/ 0 failed/.test(keep.stdout);
  ok('P2-01 默认 7F78：原帧 1 次、3E00=0；仅显式工程开关允许 OUR_DESIGN 续等',
    keepOk,
    keepOk ? '' : `status=${keep.status} signal=${keep.signal || ''} error=${keep.error?.message || ''} output=${keepOutput.slice(-500)}`);

  const sample = Array.from({ length: 65 }, (_, i) => ({ id: `id-${i}`, n: i }));
  const pages = Array.from({ length: Math.ceil(sample.length / MEASURE_PAGE_SIZE) },
    (_, i) => paginateMeasures(sample, i, MEASURE_PAGE_SIZE));
  const seen = new Set();
  for (const pg of pages) for (const row of pg.rows) seen.add(row.stableId);
  const actual = readJson('data/measure.json');
  const pActual = paginateMeasures(actual.params, 0, MEASURE_PAGE_SIZE);
  ok('P2-02 过滤结果按 30 条稳定分页，全量 73344 条无截断/无 ID 丢失',
    MEASURE_PAGE_SIZE === 30 && pages.map((p) => p.rows.length).join(',') === '30,30,5'
      && seen.size === 65 && pActual.total === 73344
      && pActual.pages === Math.ceil(73344 / 30)
      && pActual.rows.every((r) => r.stableId === r.item.id));
  const grouped = paginateMeasureGroups(groupMeasuresByRead(actual.params), 0);
  const app = readFileSync(join(ROOT, 'src/app.js'), 'utf8');
  ok('P2-02 测量页真实接线按请求整组分页，数据层 view.groupCap 截断保持移除',
    app.includes('const groups = groupMeasuresByRead(measures)')
      && app.includes('paginateMeasureGroups(groups, measurePage')
      && grouped.total < grouped.itemTotal && grouped.itemTotal === actual.params.length
      && actual.view.groupCap === 0 && actual.view.pages.length === 0);
}

console.log(`\n===== P1/P2 reset regression: ${pass} passed / 0 failed =====`);
console.log('P1_P2_RESET_FIXES_PASS');
