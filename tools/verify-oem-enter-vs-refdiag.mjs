#!/usr/bin/env node
/**
 * verify-oem-enter-vs-refdiag.mjs — 进模块帧序列「与参考诊断仪原始包对齐」门禁。
 *
 * 背景：既有门禁 verify-oem-frames.mjs 只验证「生成的静态表 == data/sysdata-comm.json」
 * （自洽），不验证「data/sysdata-comm.json == 参考诊断仪原始包」。原始包不在仓库内，
 * 故由 tools/build-oem-enter-431-truth.py 一次性从原始包独立解析并固化指纹到
 * data/oem-enter-431-truth.json；本门禁只读两个 JSON 比对，干净 clone 也能跑。
 *
 * 指纹算法（必须与 build-oem-enter-431-truth.py 逐字节一致）：
 *   每 block -> JSON{cat, cmds:[8位大写hex], frames:[连续大写hex]}，键序 cat/cmds/frames，
 *   紧凑分隔符；block 间用 '|' 串联；整体 sha256。
 *
 * 断言：
 *   1. 指纹 sysId 集合与数据源「有帧 sysId」集合完全一致（不多不少）
 *   2. 逐 sysId 指纹一致
 *   3. cmds 总数 / frames 总数 == 固化值（3350 / 3350）
 *   4. 关键样本明文一致（0x0e23 三帧、0x1075 三条重复 block）
 *   5. 未建模 block 集合与固化值一致（全在 0x011e，且数据源侧确无 cmds）
 *   6. 换键常量与 body 结构口径与固化 meta 一致
 * 反例注入（验证门禁能转红）：改 cmd 高字节 / 改帧字节 / 删 sysId / 改样本。
 *
 * 跑法：node tools/verify-oem-enter-vs-refdiag.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const TRUTH = path.join(ROOT, 'data', 'oem-enter-431-truth.json');
const SRC = path.join(ROOT, 'data', 'sysdata-comm.json');

const truth = JSON.parse(fs.readFileSync(TRUTH, 'utf8'));
const src = JSON.parse(fs.readFileSync(SRC, 'utf8'));

const lines = [];
const emit = (s = '') => lines.push(String(s));
let fail = 0;
const ok = (name, cond, detail = '') => {
  if (!cond) fail++;
  emit(`  ${cond ? 'ok  ' : 'FAIL'} ${name}${detail ? '  — ' + detail : ''}`);
};

const hex8 = (c) => (typeof c === 'string' ? parseInt(c, 16) : c).toString(16).toUpperCase().padStart(8, '0');
const frameHex = (f) => f.map((x) => (x & 0xff).toString(16).toUpperCase().padStart(2, '0')).join('');

/** 与 Python json.dumps(sort_keys=True, separators=(',',':')) 逐字节一致 */
const blockJson = (cat, cmds, frames) => '{"cat":' + JSON.stringify(cat)
  + ',"cmds":' + JSON.stringify(cmds) + ',"frames":' + JSON.stringify(frames) + '}';

/** 数据源一侧：把一个 sysId 的全部 block 归一为 {cat, cmds, frames} */
function blocksOf(v) {
  const out = [];
  for (const blk of v.blocks || []) {
    const cmds = [];
    for (const s of blk.subs || []) for (const c of s.cmds || []) cmds.push(c);
    if (!cmds.length) for (const c of blk.cmds || []) cmds.push(c);
    out.push({
      cat: blk.cat,
      cmds: cmds.map(hex8),
      frames: (blk.frames || []).map(frameHex),
      hasCmds: cmds.length > 0,
    });
  }
  return out;
}

function fingerprint(blocks) {
  const parts = blocks
    .filter((b) => b.hasCmds)
    .map((b) => blockJson(b.cat, b.cmds, b.frames));
  return crypto.createHash('sha256').update(parts.join('|')).digest('hex');
}

// ---------- 主验证（可对任意 src 副本跑，便于反例注入） ----------
function verify(srcObj) {
  const res = { fails: [], cmds: 0, frames: 0, unmodeled: [], withFrames: new Set() };
  const ecu = srcObj.ecu;
  for (const [sid, v] of Object.entries(ecu)) {
    const blocks = blocksOf(v);
    const live = blocks.filter((b) => b.hasCmds);
    for (const b of blocks) {
      if (!b.hasCmds) res.unmodeled.push({ sysId: sid, cat: b.cat });
    }
    if (!live.length) continue;
    res.withFrames.add(sid);
    for (const b of live) { res.cmds += b.cmds.length; res.frames += b.frames.length; }
    const fp = fingerprint(blocks);
    if (truth.fingerprints[sid] !== fp) {
      res.fails.push(`指纹不符 ${sid}`);
    }
  }
  for (const sid of Object.keys(truth.fingerprints)) {
    if (!res.withFrames.has(sid)) res.fails.push(`数据源缺 sysId ${sid}`);
  }
  for (const sid of res.withFrames) {
    if (!(sid in truth.fingerprints)) res.fails.push(`数据源多出 sysId ${sid}`);
  }
  return res;
}

emit('=== 进模块帧序列 vs 参考诊断仪原始包指纹 ===');
emit(`指纹源=${path.relative(ROOT, TRUTH)}  数据源=${path.relative(ROOT, SRC)}`);
emit(`指纹 sysId=${Object.keys(truth.fingerprints).length}  固化 cmds=${truth.stats.cmds}  frames=${truth.stats.frames}`);
emit(`换键常量=${truth.meta.xor_key_ctx_0x87}  body 结构=${truth.meta.body_layout}`);
emit('--- 断言 ---');

const main = verify(src);

ok('指纹 sysId 集合与数据源完全一致', main.fails.filter((f) => /sysId/.test(f)).length === 0,
  main.fails.filter((f) => /sysId/.test(f)).slice(0, 5).join('; '));
ok('逐 sysId 指纹全部一致', main.fails.filter((f) => /指纹不符/.test(f)).length === 0,
  main.fails.filter((f) => /指纹不符/.test(f)).slice(0, 5).join('; '));
ok(`cmds 总数 = ${truth.stats.cmds}`, main.cmds === truth.stats.cmds, `实际 ${main.cmds}`);
ok(`frames 总数 = ${truth.stats.frames}`, main.frames === truth.stats.frames, `实际 ${main.frames}`);
ok('数据源未建模 block 数与固化一致',
  main.unmodeled.length === truth.unmodeled.length,
  `实际 ${main.unmodeled.length} / 固化 ${truth.unmodeled.length}`);
ok('未建模 block 全部落在 0x011e',
  main.unmodeled.every((u) => u.sysId === '0x011e'),
  main.unmodeled.map((u) => u.sysId).join(','));

// 关键样本
const s0e23 = truth.samples['0x0e23'];
ok('0x0e23 固化样本存在且为单 block', Array.isArray(s0e23) && s0e23.length === 1);
if (s0e23 && s0e23[0]) {
  const fr = s0e23[0].frames.map((h) => h.slice(4)); // 去 flag/len，取 SID+payload
  ok('0x0e23 进入序列 = 3E00 → 22F1A2 → 1003',
    fr.join(',') === '3E00,22F1A2,1003', fr.join(' → '));
  ok('0x0e23 不含 22F19E / 1089',
    !fr.includes('22F19E') && !fr.includes('1089'), fr.join(','));
  // 数据源侧同 sysId 必须逐 block 一致
  const ours = blocksOf(src.ecu['0x0e23']).filter((b) => b.hasCmds);
  ok('数据源 0x0e23 帧与固化样本一致',
    ours.length === 1 && ours[0].frames.join(',') === s0e23[0].frames.join(','),
    ours.map((b) => b.frames.join(',')).join(' || '));
}
const s1075 = truth.samples['0x1075'];
ok('0x1075 固化样本为 3 条重复 block', Array.isArray(s1075) && s1075.length === 3,
  `实际 ${s1075 ? s1075.length : 'N/A'}`);
if (s1075 && s1075.length === 3) {
  const uniq = new Set(s1075.map((b) => JSON.stringify(b)));
  ok('0x1075 三条 block 内容完全相同', uniq.size === 1, `唯一值 ${uniq.size}`);
  const ours = blocksOf(src.ecu['0x1075']).filter((b) => b.hasCmds);
  ok('数据源 0x1075 同样保留 3 条', ours.length === 3, `实际 ${ours.length}`);
}
ok('换键常量 = DC686538', truth.meta.xor_key_ctx_0x87 === 'DC686538', truth.meta.xor_key_ctx_0x87);
ok('body 结构口径 = [flag][len][SID+payload]',
  truth.meta.body_layout === '[flag][len][SID+payload]', truth.meta.body_layout);

// ---------- 反例注入（证明门禁不是空转） ----------
emit('--- 反例注入（必须全部转红）---');
const clone = () => JSON.parse(JSON.stringify(src));
const redCount = (r) => r.fails.length;

const inj = [];
// A 改 cmd 高字节
{
  const c = clone();
  const blk = c.ecu['0x0e23'].blocks[0];
  const s = blk.subs[0];
  s.cmds[0] = '0x011003A7';
  const r = verify(c);
  inj.push(['A 改 cmd 高字节', redCount(r) > 0, r.fails[0] || '']);
}
// B 改帧字节
{
  const c = clone();
  c.ecu['0x0e23'].blocks[0].frames[1][3] ^= 0xff;
  const r = verify(c);
  inj.push(['B 改帧 payload 字节', redCount(r) > 0, r.fails[0] || '']);
}
// C 删 sysId
{
  const c = clone();
  delete c.ecu['0x0e23'];
  const r = verify(c);
  inj.push(['C 删 sysId 0x0e23', redCount(r) > 0, r.fails[0] || '']);
}
// D 删 0x1075 的一条重复 block
{
  const c = clone();
  c.ecu['0x1075'].blocks.pop();
  const r = verify(c);
  inj.push(['D 删 0x1075 一条重复 block', redCount(r) > 0, r.fails[0] || '']);
}
// E 改 flag（帧首字节）
{
  const c = clone();
  c.ecu['0x0e23'].blocks[0].frames[0][0] = 1;
  const r = verify(c);
  inj.push(['E 改帧 flag 字节', redCount(r) > 0, r.fails[0] || '']);
}
for (const [name, turnedRed, first] of inj) {
  ok(`反例 ${name} 转红`, turnedRed, first);
}

emit('--- 可复跑命令 ---');
emit('node tools/verify-oem-enter-vs-refdiag.mjs');
emit('（重新生成指纹需原始包：python3 tools/build-oem-enter-431-truth.py）');
emit(`OEM_ENTER_REFDIAG_ALIGNED 失败项=${fail}（应为 0）`);
const pass = fail === 0;
emit(`结论：进模块帧序列与参考诊断仪原始包对齐=${pass ? 'YES' : 'NO'}，退出码=${pass ? 0 : 1}`);

process.stdout.write(lines.join('\n') + '\n');
process.exit(pass ? 0 : 1);
