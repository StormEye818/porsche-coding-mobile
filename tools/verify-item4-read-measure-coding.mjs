#!/usr/bin/env node
/** Verify item-4 read, measurement and coding field ledgers against consumers. */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { Coder } from '../src/coder.js';
import { canWrite } from '../src/schema.js';
import { decodeRawValue, encodePhysicalValue } from '../src/value-codec.js';
import { validateCodingTarget } from '../src/coding-value.js';
import {
  decodeMeasureGroup, formatMeasureRequest, groupMeasuresByRead,
} from '../src/measure-page.js';
import { referencePath } from './reference-paths.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const read = (rel) => readFileSync(join(ROOT, rel));
const readJson = (rel) => JSON.parse(read(rel).toString('utf8'));
const sha = (buf) => createHash('sha256').update(buf).digest('hex');
const argv = process.argv.slice(2);
const domainArg = argv.includes('--all') ? 'all'
  : argv.includes('--domain') ? argv[argv.indexOf('--domain') + 1] : 'all';
assert.ok(['read', 'measure', 'coding', 'all'].includes(domainArg), `bad domain ${domainArg}`);

const evidence = readJson('docs/audits/2026-12-24-item4-read-measure-coding-evidence.json');
const measureIndex = readJson('data/measure/index.json');
const codingV2 = readJson('data/coding-v2.json');
const formulas = readJson('data/express-formulas.json').formulas;

let pass = 0;
const ok = (name, cond, detail = '') => {
  assert.ok(cond, `${name}${detail ? ` — ${detail}` : ''}`);
  pass += 1;
  console.log(`  ok   ${name}${detail ? ` — ${detail}` : ''}`);
};

/* Raw ALLDATA and GGP hashes are recomputed from package bytes. */
for (const [name, expected] of Object.entries(evidence.sourceArtifacts || {})) {
  if (name === 'PORSCHE_CN.GGP') continue;
  const decoded = readFileSync(referencePath('decoded', name));
  const raw = readFileSync(referencePath('porche-v24.58', 'V24.58', name));
  assert.equal(decoded.length, expected.decodedBytes, `${name} decoded size`);
  assert.equal(sha(decoded), expected.decodedSha256, `${name} decoded sha`);
  assert.equal(sha(raw), expected.rawSha256, `${name} raw sha`);
}
const ggp = readFileSync(referencePath('porche-v24.58', 'V24.58', 'PORSCHE_CN.GGP'));
ok('14 平台 ALLDATA 原始/解码哈希与公式源哈希可复算',
  Object.keys(evidence.sourceArtifacts).filter((x) => x.endsWith('_ALLDATA.BIN')).length === 14
    && evidence.sourceArtifacts['PORSCHE_CN.GGP'].sha256 === sha(ggp));

const sampleMatches = (raw, current) => {
  for (const key of ['platform', 'module', 'variant', 'readSid', 'pid', 'byte', 'bit',
    'formulaId', 'bitsize', 'codecSupported', 'name', 'nameId']) {
    assert.equal(current[key], raw[key], `${raw.platform}/${raw.module} ${key}`);
  }
  assert.equal(current.origin?.decodedOffset, raw.decodedOffset);
  assert.equal(current.origin?.rawOffset, raw.rawOffset);
};

const roundtripSamples = new Map();
const collectRoundtrip = (item) => {
  if (!roundtripSamples.has(item.formulaKind) && item.codecSupported === true
      && ['IDENTICAL', 'LINEAR', 'SCALE-LINEAR', 'TAB-INTP', 'TEXTTABLE'].includes(item.formulaKind)) {
    roundtripSamples.set(item.formulaKind, item);
  }
};

if (domainArg === 'all' || domainArg === 'measure') {
  const measure = evidence.summary.measure;
  ok('测量账本 14 平台/572514 记录与现测索引闭合',
    measure.platforms === 14 && measure.records === 572514
      && Object.keys(measureIndex.platforms).length === 14,
    `supported=${measure.codecSupported} compound=${measure.compoundExpanded}`);
  for (const [platform, ev] of Object.entries(evidence.measurePlatforms)) {
    const rel = platform === '9X1' ? 'data/measure.json' : `data/measure/${platform}.json`;
    const doc = readJson(rel);
    const idx = measureIndex.platforms[platform];
    assert.equal(doc.count, ev.count, `${platform} measure count`);
    assert.equal(doc.params.length, ev.count, `${platform} params length`);
    assert.equal(idx.count, ev.count, `${platform} index count`);
    assert.equal(idx.codecSupported, ev.codecSupported, `${platform} codec count`);
    assert.equal(idx.compoundExpanded, ev.compoundExpanded, `${platform} compound count`);
    const sample = doc.params.find((row) => row.origin?.decodedOffset === ev.sample.decodedOffset);
    assert.ok(sample, `${platform} sample missing`);
    sampleMatches(ev.sample, sample);
    for (const item of doc.params) collectRoundtrip(item);
  }
  ok('14 个测量文件逐平台计数、公式支持、复合展开和样本坐标一致',
    Object.keys(evidence.measurePlatforms).length === 14);

  const m9x1 = readJson('data/measure.json');
  const groups = groupMeasuresByRead(m9x1.params);
  const itemTotal = groups.reduce((n, g) => n + g.items.length, 0);
  ok('9X1 全量测量分组不截断且请求键与字段一致',
    itemTotal === m9x1.params.length && groups.length > 0
      && groups.every((g) => /^[0-9A-F]{2} [0-9A-F]{2,4}$/.test(formatMeasureRequest(g))),
    `groups=${groups.length} items=${itemTotal}`);
  const decodable = groups.find((g) => g.items.some((x) => formulas[x.formulaId]?.codecSupported === true));
  assert.ok(decodable, 'no formula-bearing measurement group');
  const raw = new Uint8Array(512);
  const values = decodeMeasureGroup(raw, decodable.items, { formulas });
  ok('真实测量分组消费者从同一响应缓冲区逐项解码',
    values.length === decodable.items.length && values.some((x) => x.decoded),
    `${decodable.module}/${decodable.variant} items=${values.length}`);
}

if (domainArg === 'all' || domainArg === 'coding' || domainArg === 'read') {
  const summary = evidence.summary.coding;
  const readSummary = evidence.summary.read;
  ok('读取/编码账本 818723 coding + 66197 identity、369057 唯一键',
    summary.codingRecords === 818723 && summary.identityRecords === 66197
      && summary.uniqueCodingKeys === 369057 && codingV2.count === 369057
      && readSummary.codingRecords === 818723 && readSummary.identityRecords === 66197,
    `readBlocks=${readSummary.readBlocks}`);

  const safeName = (value) => {
    let s = String(value).replace(/[^A-Za-z0-9_.-]+/g, '_').replace(/^[._]+|[._]+$/g, '');
    s = s.slice(0, 120);
    return s || 'unnamed';
  };
  let files = 0;
  let codingRows = 0;
  let identityRows = 0;
  let readBlocks = 0;
  for (const platform of Object.keys(evidence.sourceArtifacts).filter((x) => x.endsWith('_ALLDATA.BIN')).map((x) => x.replace('_ALLDATA.BIN', ''))) {
    const dir = join(ROOT, 'data', 'models', platform);
    for (const name of readdirSync(dir).filter((x) => x.endsWith('.json'))) {
      const doc = JSON.parse(readFileSync(join(dir, name), 'utf8'));
      files += 1;
      codingRows += doc.items.length;
      identityRows += doc.identityRecords.length;
      readBlocks += doc.readBlocks.length;
      for (const identity of doc.identityRecords) {
        assert.equal(identity.writable, false, `${platform}/${name} identity writable`);
        assert.equal(canWrite(identity), false, `${platform}/${name} canWrite(identity)`);
      }
      for (const item of doc.items) {
        assert.equal(canWrite(item), false, `${platform}/${name} static item must fail closed`);
        collectRoundtrip(item);
      }
    }
  }
  ok('4363 个真实模型文件逐条写资格 fail-closed',
    files === 4363 && codingRows === 818723 && identityRows === 66197 && readBlocks > 0,
    `files=${files} readBlocks=${readBlocks}`);
  ok('coding-v2 平台计数与重算一致',
    Object.entries(evidence.codingPlatforms).every(([platform, row]) => {
      const idx = codingV2.platforms[platform];
      return row.coding ? idx?.count === row.coding : !idx;
    }));

  for (const [platform, row] of Object.entries(evidence.codingPlatforms)) {
    const codingSample = row.codingSample;
    if (codingSample) {
      const file = join(ROOT, 'data', 'models', platform,
        `${safeName(codingSample.module)}__${safeName(codingSample.variant)}.json`);
      const doc = JSON.parse(readFileSync(file, 'utf8'));
      const current = doc.items.find((x) => x.origin?.rawOffset === codingSample.rawOffset);
      assert.ok(current, `${platform} coding sample missing`);
      assert.equal(current.chain, codingSample.chain);
      assert.equal(current.readSid, codingSample.readSid);
      assert.equal(current.lid, codingSample.lid);
      assert.equal(current.origin.decodedOffset, codingSample.recordOffset);
      assert.equal(current.origin.rawLength, codingSample.recordLength);
      assert.equal(current.origin.layout, codingSample.layout);
    }
    const identity = row.identitySample;
    if (identity) {
      const idFile = join(ROOT, 'data', 'models', platform,
        `${safeName(identity.module)}__${safeName(identity.variant)}.json`);
      const idDoc = JSON.parse(readFileSync(idFile, 'utf8'));
      const idRow = idDoc.identityRecords.find((x) => x.origin?.rawOffset === identity.rawOffset);
      assert.ok(idRow, `${platform} identity sample missing`);
      assert.equal(idRow.chain, identity.chain);
      assert.equal(idRow.lid, identity.lid);
      assert.equal(idRow.origin.layout, identity.layout);
    }
  }
  ok('14 平台代表记录的编码/身份原始偏移和布局逐字段一致',
    Object.keys(evidence.codingPlatforms).length === 14);

  /* Real Coder read framing for each platform's representative record. */
  let framed = 0;
  for (const [platform, row] of Object.entries(evidence.codingPlatforms)) {
    const sample = row.codingSample;
    if (!sample) continue;
    framed += 1;
    const calls = [];
    const elm = { mock: true, calls, async cmd(hex) { calls.push(hex); return /^AT/i.test(hex) ? 'OK' : 'NO DATA'; } };
    const coder = new Coder(elm, { tx: 0x7e0, rx: 0x7e8, ecuName: 'DME', verbose: false });
    try { await coder._readBlockImpl(sample.lid, sample.readSid); } catch { /* expected NO DATA */ }
    assert.ok(calls.includes(sample.requestHex), `${platform} read frame ${sample.requestHex} not emitted`);
  }
  ok('真实 Coder 对 13 个有 coding 池的平台代表记录生成与账本一致的读取帧', framed === 13);

  /* Supported formulas must decode and invert; unsupported formulas stay raw-only. */
  let roundtrips = 0;
  let nonInvertibleRejected = 0;
  for (const [kind, item] of roundtripSamples) {
    const formula = formulas[item.formulaId] || null;
    assert.ok(formula, `${kind} formula ${item.formulaId} missing`);
    let rawValue = 0;
    if (kind === 'TEXTTABLE' && formula.maps?.length) rawValue = Number(formula.maps[0].lower || 0);
    const desc = { ...item, formulaDef: formula };
    const decoded = decodeRawValue(rawValue, desc);
    assert.equal(decoded.ok, true, `${kind} decode ${item.formulaId}`);
    const encoded = encodePhysicalValue(decoded.value, desc);
    if (encoded.ok) {
      assert.equal(BigInt(encoded.rawValue), BigInt(rawValue), `${kind} roundtrip ${item.formulaId}`);
      roundtrips += 1;
    } else {
      assert.match(String(encoded.reason || ''), /not-invertible|roundtrip|invalid/,
        `${kind} unexpected encode failure ${encoded.reason}`);
      assert.equal(validateCodingTarget(item, rawValue).ok, false, `${kind} non-invertible write target`);
      nonInvertibleRejected += 1;
    }
  }
  ok('五种公式族经真实解码；可逆者往返，不可逆者被写边界拒绝',
    roundtripSamples.size === 5 && roundtrips + nonInvertibleRejected === 5,
    `roundtrip=${roundtrips} rejected=${nonInvertibleRejected}`);
  const unsupported = Object.values(formulas).find((f) => f.codecSupported === false);
  assert.ok(unsupported);
  const blocked = { formulaId: unsupported.idHex, formulaDef: unsupported, writeSid: 0x2e,
    lid: 1, codecSupported: false, byte: 0, bit: 0, bitsize: 8 };
  ok('未证公式保持 raw-only 且写资格拒绝',
    decodeRawValue(1, blocked).rawOnly === true && encodePhysicalValue(1, blocked).ok === false
      && canWrite(blocked) === false);
}

console.log(`\nITEM4_READ_MEASURE_CODING_PASS count=${pass} domain=${domainArg}`);
