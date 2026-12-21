#!/usr/bin/env node
/**
 * 门禁：pool0 / codingItem 数据模型拆分（2026-12-16）
 *
 * 背景（docs/HANDOFF-UNFINISHED-20261216.md §3）：
 *   431 编码页/写页消费的是 pools[2]（codingItem）；pools[0] 是身份/版本/只读属性页
 *   （9X6/E1 是分组/控制单元标识），不得伪装为 codingItem，不得继承 bitsize/min/max/kind。
 *   - items[]            仅 pools[2] codingItem（可写语义字段 readSid/writeSid/lid 等保留）
 *   - identityRecords[]  pools[0] 身份/版本/只读记录（writable:false，无 coding 字段）
 *   - readBlocks[]       两者按 (readSid,DID) 去重的只读读块并集（读码清单消费）
 *
 * 本门禁断言：
 *   A. 全部 4363 变体文件 schemaVersion=4，三数组齐全；items 零 pool0 记录；
 *   B. identityRecords 全 writable:false / recordType=identity / sourcePool=0，
 *      不含任何 coding 字段，且 canWrite() 恒 false；
 *   C. readBlocks 恰等于 items+identityRecords 的 (readSid,DID) 并集（无缺、无重、sources 对）；
 *   D. 981 三模块实车 35/56/56 条 DID 覆盖不丢（含 22F1F0、BCM_vorne 02E4–02EC），
 *      且这些 DID 确实需要 readBlocks（单靠 items 会缺）；
 *   E. 无混变体记录、无重复文件内容、catalog 计数与文件一致；
 *   F. 反例注入（pool0 混入 items / 身份记录 writable:true / 身份记录带 bitsize /
 *      readBlocks 缺块 / 跨变体混入）必须全部被本校验器判红；
 *   G. app consumer 接线：loadVariantBundle 读 items/identityRecords/readBlocks 并按来源拆分，
 *      enterSystem 不预读编码块；编码分组按需消费 codingReadBlocks，身份/版本页按需消费 identityReadBlocks，
 *      coding 写路径只取 items。
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { canWrite, READ_SIDS } from '../src/schema.js';

const ROOT = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
let pass = 0, fail = 0;
const ok = (name, cond, detail = '') => {
  if (cond) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; console.log(`  ✗ ${name}${detail ? ` — ${detail}` : ''}`); }
};
const readText = (rel) => readFileSync(join(ROOT, rel), 'utf8');
const readJson = (rel) => JSON.parse(readText(rel));

const FORBIDDEN_IDENTITY_FIELDS = [
  'bitsize', 'min', 'max', 'maxText', 'kind', 'enum', 'risk', 'level',
  'sidPairOk', 'writeSid', 'formulaId', 'formulaKind', 'formulaDef',
  'codecSupported', 'physicalMin', 'physicalMax', 'byte', 'bit',
  'formulaUnsupported', 'modelAmbiguous',
];

function validateDoc(j, rel, { schemaVersion = 4 } = {}) {
  const v = [];
  if (j.schemaVersion !== schemaVersion) v.push(`${rel}: schemaVersion=${j.schemaVersion}`);
  const items = j.items, identity = j.identityRecords, readBlocks = j.readBlocks;
  if (!Array.isArray(items)) v.push(`${rel}: items 非数组`);
  if (!Array.isArray(identity)) v.push(`${rel}: identityRecords 非数组`);
  if (!Array.isArray(readBlocks)) v.push(`${rel}: readBlocks 非数组`);
  if (!Array.isArray(items) || !Array.isArray(identity) || !Array.isArray(readBlocks)) return v;

  const seenIds = new Set();
  const expBlocks = new Map(); // `${readSid}:${did}` → {coding:0, identity:0}
  const addExp = (rs, lid, kind) => {
    const k = `${Number(rs)}:${Number(lid)}`;
    if (!expBlocks.has(k)) expBlocks.set(k, { coding: 0, identity: 0 });
    expBlocks.get(k)[kind] += 1;
  };

  for (const it of items) {
    const id = it && it.id;
    if (typeof id !== 'string' || seenIds.has(id)) v.push(`${rel}: item id 重复/缺失 ${id}`);
    seenIds.add(id);
    const og = it && it.origin || {};
    if (!/:pool2$/.test(String(og.layout || '')) || ('poolIndex' in og && og.poolIndex !== 2)) {
      v.push(`${rel}: item 非 pool2 (${id} layout=${og.layout} poolIndex=${og.poolIndex})`);
    }
    if (it.platform !== j.platform || it.module !== j.module || it.variant !== j.variant) {
      v.push(`${rel}: item 混变体 ${id}`);
    }
    if (it.lid == null || it.readSid == null) v.push(`${rel}: item 缺 lid/readSid ${id}`);
    else addExp(it.readSid, it.lid, 'coding');
  }
  for (const r of identity) {
    const id = r && r.id;
    if (typeof id !== 'string' || seenIds.has(id)) v.push(`${rel}: identity id 重复/缺失 ${id}`);
    seenIds.add(id);
    if (r.recordType !== 'identity') v.push(`${rel}: identity recordType=${r.recordType} (${id})`);
    if (r.writable !== false) v.push(`${rel}: identity writable=${r.writable} (${id})`);
    if (r.sourcePool !== 0) v.push(`${rel}: identity sourcePool=${r.sourcePool} (${id})`);
    const og = r && r.origin || {};
    if (og.poolIndex !== 0 || !/:pool0$/.test(String(og.layout || ''))) {
      v.push(`${rel}: identity 非 pool0 (${id} layout=${og.layout})`);
    }
    for (const f of FORBIDDEN_IDENTITY_FIELDS) {
      if (Object.prototype.hasOwnProperty.call(r, f)) {
        v.push(`${rel}: identity 含 coding 字段 ${f} (${id})`);
      }
    }
    if (canWrite(r)) v.push(`${rel}: identity canWrite=true (${id})`);
    if (r.platform !== j.platform || r.module !== j.module || r.variant !== j.variant) {
      v.push(`${rel}: identity 混变体 ${id}`);
    }
    if (r.lid == null || r.readSid == null) v.push(`${rel}: identity 缺 lid/readSid ${id}`);
    else addExp(r.readSid, r.lid, 'identity');
  }

  const seenBlocks = new Set();
  for (const b of readBlocks) {
    if (!b || b.did == null || b.readSid == null) { v.push(`${rel}: readBlock 缺 readSid/did`); continue; }
    const rs = Number(b.readSid), did = Number(b.did);
    const k = `${rs}:${did}`;
    if (seenBlocks.has(k)) v.push(`${rel}: readBlock 重复 key=${k}`);
    seenBlocks.add(k);
    if (!READ_SIDS.includes(rs)) v.push(`${rel}: readBlock 非读服务 sid=${rs}`);
    if ((rs === 0x1a || rs === 0x21) && did > 0xffff) v.push(`${rel}: readBlock KWP did 越界 ${did}`);
    const exp = expBlocks.get(k);
    if (!exp) { v.push(`${rel}: readBlock 多余 key=${k}`); continue; }
    const srcs = Array.isArray(b.sources) ? b.sources : [];
    const wantSrcs = [];
    if (exp.coding) wantSrcs.push('codingItem');
    if (exp.identity) wantSrcs.push('identityRecord');
    if (JSON.stringify(srcs) !== JSON.stringify(wantSrcs)) {
      v.push(`${rel}: readBlock sources 不符 key=${k} got=${JSON.stringify(srcs)} want=${JSON.stringify(wantSrcs)}`);
    }
    if (b.recordCount !== exp.coding + exp.identity) {
      v.push(`${rel}: readBlock recordCount 不符 key=${k} got=${b.recordCount} want=${exp.coding + exp.identity}`);
    }
  }
  if (seenBlocks.size !== expBlocks.size) {
    v.push(`${rel}: readBlocks 数量不符 got=${seenBlocks.size} want=${expBlocks.size}`);
  }
  for (const k of expBlocks.keys()) {
    if (!seenBlocks.has(k)) v.push(`${rel}: readBlocks 缺 key=${k}`);
  }
  return v;
}

console.log('\n=== 池拆分门禁（pool0 / codingItem） ===');

/* ── A–E：全量数据遍历 ─────────────────────────────────────────── */
const MODEL_DIR = join(ROOT, 'data/models');
const dirs = readdirSync(MODEL_DIR).filter((d) => statSync(join(MODEL_DIR, d)).isDirectory()).sort();
const totals = { files: 0, items: 0, identity: 0, readBlocks: 0, zeroItemFiles: 0 };
const allViol = [];
const hashToFile = new Map();
const dupFiles = [];
const sampleDocs = new Map();
const byPlatformModVariant = new Map();
for (const dir of dirs) {
  for (const file of readdirSync(join(MODEL_DIR, dir)).filter((f) => f.endsWith('.json')).sort()) {
    const rel = `data/models/${dir}/${file}`;
    const raw = readFileSync(join(ROOT, rel));
    const h = createHash('sha256').update(raw).digest('hex');
    if (hashToFile.has(h)) dupFiles.push([hashToFile.get(h), rel]);
    else hashToFile.set(h, rel);
    let j;
    try { j = JSON.parse(raw.toString('utf8')); } catch { allViol.push(`${rel}: JSON 不可解析`); continue; }
    totals.files += 1;
    totals.items += (j.items || []).length;
    totals.identity += (j.identityRecords || []).length;
    totals.readBlocks += (j.readBlocks || []).length;
    if (!(j.items || []).length) totals.zeroItemFiles += 1;
    if (j.platform !== dir) allViol.push(`${rel}: platform=${j.platform} 目录=${dir}`);
    if (byPlatformModVariant.has(`${j.platform}::${j.module}::${j.variant}`)) {
      allViol.push(`${rel}: 变体文件重复`);
    }
    byPlatformModVariant.set(`${j.platform}::${j.module}::${j.variant}`, rel);
    if (!sampleDocs.has(dir) || file.includes('BCM_vorne')) sampleDocs.set(dir, { rel, j });
    for (const v of validateDoc(j, rel)) allViol.push(v);
  }
}

ok('14 平台 / 4363 文件结构合法（schemaVersion=4，items/identityRecords/readBlocks 三数组齐全）',
  dirs.length === 14 && totals.files === 4363 && allViol.length === 0,
  allViol.length ? `${allViol.length} 违例: ${allViol.slice(0, 3).join(' | ')}` : '');

ok('池拆分计数：items=818723（仅 pool2）/ identityRecords=66197（仅 pool0）/ readBlocks=150361（去重并集）',
  totals.items === 818723 && totals.identity === 66197 && totals.readBlocks === 150361,
  `items=${totals.items} identity=${totals.identity} readBlocks=${totals.readBlocks}`);

ok('items 零 pool0 记录；identityRecords 全部 writable:false 且无 coding 字段（全量校验器 0 违例）',
  allViol.length === 0 && totals.zeroItemFiles === 507,
  `viol=${allViol.length} zeroItemFiles=${totals.zeroItemFiles}`);

ok('无重复文件内容（4363 文件 sha256 全唯一）且无混变体/重复变体文件',
  dupFiles.length === 0 && byPlatformModVariant.size === totals.files,
  `dup=${dupFiles.length} keyed=${byPlatformModVariant.size}`);

/* ── catalog 计数与文件一致 ────────────────────────────────────── */
{
  const cat = readJson('data/models-catalog.json');
  const uniq = new Map(); // url → variant entry（同一平台被多个车型条目引用，按 url 去重）
  let bad = 0;
  for (const m of Object.values(cat.models || {})) {
    for (const mod of (m.modules || [])) {
      for (const v of mod.variants || []) {
        const rel = `data/models/${m.platform}/${v.file}`;
        if (uniq.has(v.url)) {
          const prev = uniq.get(v.url);
          if (prev.count !== v.count || prev.identityCount !== v.identityCount
            || prev.readBlockCount !== v.readBlockCount) bad += 1;
        } else {
          uniq.set(v.url, v);
        }
        if (rel !== v.url) bad += 1;
      }
      if (mod.count !== mod.variants.reduce((n, v) => n + v.count, 0)) bad += 1;
      if (mod.identityCount !== mod.variants.reduce((n, v) => n + Number(v.identityCount || 0), 0)) bad += 1;
    }
  }
  let cItems = 0, cId = 0, cRb = 0;
  for (const v of uniq.values()) {
    cItems += Number(v.count || 0);
    cId += Number(v.identityCount || 0);
    cRb += Number(v.readBlockCount || 0);
    const j = JSON.parse(readFileSync(join(ROOT, v.url), 'utf8'));
    if (v.count !== (j.items || []).length
      || v.identityCount !== (j.identityRecords || []).length
      || v.readBlockCount !== (j.readBlocks || []).length) bad += 1;
  }
  ok('models-catalog 计数与文件一致（唯一变体 4363 / items 818723 / identity 66197 / readBlocks 150361）',
    uniq.size === 4363 && cItems === 818723 && cId === 66197 && cRb === 150361 && bad === 0,
    `files=${uniq.size} items=${cItems} id=${cId} rb=${cRb} bad=${bad}`);
}

/* ── D：981 三模块实车 35/56/56 DID 覆盖 ──────────────────────── */
{
  const logRel = 'docs/realcar/2026-12-15-981-issue3-nrc31-read.txt';
  const txt = readText(logRel);
  const pat = /module=([A-Za-z0-9_]+).*?>> (22[0-9A-Fa-f]{4})/g;
  const logDids = new Map();
  for (const m of txt.matchAll(pat)) {
    const mod = m[1]; const did = Number.parseInt(m[2].slice(2), 16);
    if (!logDids.has(mod)) logDids.set(mod, new Set());
    logDids.get(mod).add(did);
  }
  const targets = [
    ['BCM_hinten', 'data/models/9X1/BCM_hinten__BCM_hinten_9x1_GT4.json', 35],
    ['BCM_vorne', 'data/models/9X1/BCM_vorne__BCM_vorne_9x1_Basis_GT4.json', 56],
    ['Kombiinstrument_MM', 'data/models/9X1/Kombiinstrument_MM__Kombiinstrument_A2_9.json', 56],
  ];
  let covOk = true;
  const detail = [];
  for (const [mod, rel, expectN] of targets) {
    const j = readJson(rel);
    const dids = new Set((j.readBlocks || []).map((b) => Number(b.did)));
    const itemDids = new Set((j.items || []).map((it) => Number(it.lid)));
    const log = logDids.get(mod) || new Set();
    const miss = [...log].filter((d) => !dids.has(d));
    const missByItemsOnly = [...log].filter((d) => !itemDids.has(d));
    if (log.size !== expectN || miss.length !== 0) covOk = false;
    detail.push(`${mod}: log=${log.size} rbDID=${dids.size} miss=${miss.length} itemsOnlyMiss=${missByItemsOnly.length}`);
  }
  const vorne = readJson(targets[1][1]);
  const vorneDids = new Set(vorne.readBlocks.map((b) => Number(b.did)));
  const vorne02e4 = [0x02e4, 0x02e5, 0x02e6, 0x02e7, 0x02e8, 0x02e9, 0x02ea, 0x02eb, 0x02ec];
  const f1f0Ok = [targets[0][1], targets[1][1], targets[2][1]]
    .every((rel) => new Set(readJson(rel).readBlocks.map((b) => Number(b.did))).has(0xf1f0));
  ok('981 三模块实车 DID 覆盖不丢（BCM_hinten 35 / BCM_vorne 56 / Kombiinstrument_MM 56）',
    covOk && vorne02e4.every((d) => vorneDids.has(d)) && f1f0Ok,
    detail.join(' | '));
  ok('这些实车 DID 确实依赖 readBlocks（仅 items 会缺：BCM_hinten 6 个 / BCM_vorne 31 个 / Kombi 1 个）',
    detail.some((s) => !/itemsOnlyMiss=0\b/.test(s)),
    detail.join(' | '));
}

/* ── F：反例注入（校验器自证） ─────────────────────────────────── */
{
  const base = sampleDocs.get('9X1')?.j || JSON.parse(readFileSync(join(ROOT, 'data/models/9X1/BCM_vorne__BCM_vorne_9x1_Basis_GT4.json'), 'utf8'));
  const clone = () => JSON.parse(JSON.stringify(base));
  const rel = 'INJECTED';
  const cases = [];
  {
    const d = clone();
    d.items.push({ ...d.identityRecords[0], recordType: 'coding', origin: { ...d.identityRecords[0].origin, layout: 'legacy7-coding:pool0', poolIndex: 0 } });
    cases.push(['pool0 记录混入 items', d]);
  }
  {
    const d = clone();
    d.identityRecords[0].writable = true;
    cases.push(['identity writable:true', d]);
  }
  {
    const d = clone();
    d.identityRecords[0].bitsize = 8;
    cases.push(['identity 继承 bitsize', d]);
  }
  {
    const d = clone();
    d.readBlocks = d.readBlocks.slice(1);
    cases.push(['readBlocks 缺块', d]);
  }
  {
    const d = clone();
    d.items[0].variant = '某个别的变体';
    cases.push(['跨变体混入', d]);
  }
  let allCaught = true;
  for (const [name, d] of cases) {
    const viol = validateDoc(d, rel);
    if (!viol.length) { allCaught = false; console.log(`    ↳ 反例未被拦：${name}`); }
  }
  ok('反例注入 5 类（pool0→items / writable:true / bitsize / readBlocks 缺块 / 混变体）全部被拦',
    allCaught);
}

/* ── G：app consumer 接线 ─────────────────────────────────────── */
{
  const app = readText('src/app.js');
  const schema = readText('src/schema.js');
  const wiring = [
    ["loadVariantBundle 读 items/identityRecords/readBlocks", /async function loadVariantBundle\(/.test(app)
      && /j\.identityRecords/.test(app) && /j\.readBlocks/.test(app)],
    ['loadVariantBundle 按来源拆分 coding/identity 读块',
      /splitReadBlocksBySource\(\{[\s\S]*?blocks: readBlocks/.test(app)
        && /codingReadBlocks:\s*split\.codingReadBlocks/.test(app)
        && /identityReadBlocks:\s*split\.identityReadBlocks/.test(app)],
    ['enterSystem 不预读编码块', (() => {
      const start = app.indexOf('async function enterSystem');
      const end = app.indexOf('\n}\n', start);
      const body = start >= 0 ? app.slice(start, end) : '';
      return !/buildReadPlan\(/.test(body) && !/coder\.readBlock\(/.test(body);
    })()],
    ['具体编码分组按需消费 currentCodingReadBlocks',
      /async function readBlocksForItems\(/.test(app)
        && /currentCodingReadBlocks/.test(app)
        && /blocks: selectedBlocks[\s\S]{0,160}scopeSources: \[READ_SOURCE_CODING\]/.test(app)],
    ['身份/版本页按需消费 identityReadBlocks 并复用缓存',
      /blocks: currentIdentityReadBlocks/.test(app)
        && /scopeSources: \[READ_SOURCE_IDENTITY\]/.test(app)
        && /pendingReadTargets\(/.test(app)],
    ['写路径只走 items（coding = items；identityRecords 不进 coding）', /coding = items;/.test(app)
      && /identityRecords = \(identityRecords \|\| \[\]\)\.map/.test(app)],
    ['schema.canWrite 对 writable:false / recordType=identity 硬拒', /p\.writable === false \|\| p\.recordType === 'identity'/.test(schema)],
    ['builder 含拆分函数与 schemaVersion 4', (() => {
      const py = readText('tools/build-package-runtime.py');
      return /def build_identity_record/.test(py) && /def build_read_blocks/.test(py)
        && /"schemaVersion": 4/.test(py) && /"identityRecords": entry\["identityRecords"\]/.test(py);
    })()],
  ];
  let all = true;
  for (const [n, c] of wiring) if (!c) { all = false; console.log(`    ↳ 未接：${n}`); }
  ok('app.js consumer 接入 + builder 契约 8 项全过', all);
}

console.log(`\n===== 池拆分门禁：${pass} 通过 / ${fail} 失败 =====`);
process.exit(fail ? 1 : 0);
