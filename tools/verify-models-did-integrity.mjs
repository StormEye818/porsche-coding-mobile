#!/usr/bin/env node
/**
 * verify-models-did-integrity.mjs — data/models DID 完整性门禁（v0.8.5 阶段 1.3）。
 *
 * 背景：实车 31/31 NRC31 的根因是 shipped data/models 的 lid 丢了 UDS 0x22 DID 的
 * 高字节。v0.8.3 修的是 data/coding-v2.json，而实车读码实际走
 * app.js loadModuleItems → loadVariantItems → fetch('data/models/${slug}/${file}')，
 * **不经过 coding-v2.json** —— 这就是 v0.8.3 假绿的根因。本门禁直接钉在 data/models。
 *
 * 真值源：tools/allmodel-did-truth.json（由 tools/alldata-parse.py 从 14 个
 * *_ALLDATA.BIN 提取的 7B prefix）。门禁**从 prefix 现场重算** DID，
 * 不信任任何已存的 DID 值：
 *   readSid === 0x22 → DID = (prefix[4] << 8) | prefix[3]
 *   readSid ∈ {0x21, 0x1A} → 单字节 prefix[3]（KWP 套 16 位会写坏帧）
 *
 * 断言：
 *   (a) 每条 readSid=0x22 且能在真值表按 (platform,module,variant,chain,byte,bit)
 *       定位的条目，lid 必须等于 prefix 重算值 —— 不等即红；
 *   (b) 每条 readSid ∈ {0x21,0x1A} 的条目 lid ≤ 0xff；
 *   (c) 反例注入：把某条 0x22 条目的 lid 改回 prefix[3] 低字节，判据必须转红；
 *   (d) 反例注入：把某条 KWP 条目的 lid 改成 16 位值，判据必须转红；
 *   (e) 反例注入：把某条**跨变体**条目的 lid 改回低字节，判据必须转红。
 *
 * 跨变体层（v0.8.5 阶段 1 补丁）
 * ------------------------------
 * 本变体查不到该 chain 时，按 (platform,module,chain) 聚合**同模块全部变体**的
 * 0x22 真值：DID 唯一即**判红**（不再一律放过）。
 * 背景：阶段 1 首版把「本变体查不到真值」一律算作不可证，于是**变体错挂**
 * （chain 实际属于同模块另一变体的合法段）的高字节丢失条目被漏判——实测
 * 67,305 条 / 1853 文件，全部是纯高字节丢失（其他不符 0 条）。
 *
 * 口径声明（末行必须可见）：门禁 PASS ≠ 全部条目已上车验证。跨变体歧义 /
 * 跨变体完全无此 chain / 本变体歧义的条目只统计不判红。
 *
 * 跑法：node tools/verify-models-did-integrity.mjs
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url)).replace(/\/$/, '');
const TRUTH_REL = 'tools/allmodel-did-truth.json';
const MODELS_REL = 'data/models';

const failures = [];
const fail = (msg) => { failures.push(msg); };

/** 从 7B prefix 重算 DID / LID —— 门禁的核心判据，独立于任何已存值。 */
function didFromPrefix(pre, readSid) {
  if (readSid === 0x22 && pre.length >= 7) return (pre[4] << 8) | pre[3];
  return pre.length > 3 ? pre[3] : 0;
}

/** 载入真值，压成 key -> [{byte,bit,prefix}]。key 用 \u0000 连接避免歧义。
 *  同时建**跨变体**索引 (plat,mod,chain) -> Set<did>，用于「变体错挂」判红。
 *  @returns {{index: Map, cross: Map}|null}
 */
function loadTruth() {
  const p = join(ROOT, TRUTH_REL);
  if (!existsSync(p)) {
    fail(`TRUTH_MISSING ${TRUTH_REL}（先跑 python3 tools/alldata-parse.py）`);
    return null;
  }
  const truth = JSON.parse(readFileSync(p, 'utf8'));
  const index = new Map();
  const cross = new Map();
  for (const [plat, mods] of Object.entries(truth)) {
    for (const [mod, variants] of Object.entries(mods)) {
      for (const [variant, chains] of Object.entries(variants)) {
        for (const [chain, entries] of Object.entries(chains)) {
          const key = [plat, mod, variant, chain].join('\u0000');
          const list = entries.map(([byte, bit, prefixHex]) => ({
            byte, bit, pre: Buffer.from(prefixHex, 'hex'),
          }));
          index.set(key, list);
          // 跨变体聚合：只收 readSid=0x22 记录的 DID。
          const ck = [plat, mod, chain].join('\u0000');
          let set = cross.get(ck);
          if (!set) { set = new Set(); cross.set(ck, set); }
          for (const e of list) {
            if (e.pre[0] === 0x22) set.add(didFromPrefix(e.pre, 0x22));
          }
        }
      }
    }
  }
  return { index, cross };
}

/**
 * 为一条条目解析目标 DID。
 *
 * 只考虑 prefix[0]（readSid）与条目 readSid **相同**的真值记录：0x22 条目绝不能
 * 拿 0x1A/0x21 的 KWP 记录来算 DID（反之亦然），否则会把单字节 LID 误当成
 * 16 位 DID 判红。
 *
 * @returns {{did:number|null, reason:string}}
 */
function resolve(allEntries, byte, bit, readSid) {
  const entries = allEntries.filter((e) => e.pre[0] === readSid);
  if (!entries.length) return { did: null, reason: 'no_sid_match' };
  const exact = entries.filter((e) => e.byte === byte && e.bit === bit)
    .map((e) => didFromPrefix(e.pre, e.pre[0]));
  if (exact.length) {
    const uniq = new Set(exact);
    if (uniq.size === 1) return { did: exact[0], reason: 'exact' };
    return { did: null, reason: 'ambiguous_exact' };
  }
  const all = new Set(entries.map((e) => didFromPrefix(e.pre, e.pre[0])));
  if (all.size === 1) return { did: didFromPrefix(entries[0].pre, entries[0].pre[0]), reason: 'unique_fallback' };
  return { did: null, reason: 'ambiguous_chain' };
}

/**
 * 扫描全部 data/models 下各 slug 目录的 json 并比对。
 * @param {Map} index 真值索引（本变体）
 * @param {Map} cross 跨变体索引 (plat,mod,chain) -> Set<did>
 * @param {object} [inject] 反例注入：{file, match, mutate}
 */
function scan(index, cross, inject) {
  const stats = {
    files: 0, items: 0, items22: 0, kwp: 0,
    verified: 0, mismatch: 0, noTruth: 0, ambiguous: 0,
    kwpOver255: 0,
    // 跨变体层（本变体查不到真值时）
    crossNone: 0, crossAmbiguous: 0, crossUnique: 0, crossMismatch: 0,
  };
  const samples = [];
  const crossSamples = [];
  const dir = join(ROOT, MODELS_REL);
  const slugs = readdirSync(dir, { withFileTypes: true })
    .filter((d) => d.isDirectory()).map((d) => d.name).sort();

  for (const slug of slugs) {
    const files = readdirSync(join(dir, slug)).filter((f) => f.endsWith('.json')).sort();
    for (const file of files) {
      stats.files++;
      const rel = `${MODELS_REL}/${slug}/${file}`;
      const obj = JSON.parse(readFileSync(join(ROOT, rel), 'utf8'));
      let injected = false;
      for (const it of obj.items || []) {
        stats.items++;
        const rs = it.readSid;

        // 反例注入：只作用一次，命中即改写内存中的 lid（不写盘）。
        if (inject && !injected && rel === inject.file
            && rs === inject.match.readSid
            && it.module === inject.match.module
            && it.variant === inject.match.variant
            && it.chain === inject.match.chain) {
          it.lid = inject.mutate(it);
          injected = true;
        }

        if (rs === 0x22) {
          stats.items22++;
          const key = [it.platform, it.module, it.variant, it.chain].join('\u0000');
          const entries = index.get(key);
          if (!entries) {
            stats.noTruth++;
            // ---- 跨变体层：本变体无此 chain，同模块其他变体有唯一 DID 则判红 ----
            const cset = cross.get([it.platform, it.module, it.chain].join('\u0000'));
            if (!cset) { stats.crossNone++; continue; }
            if (cset.size !== 1) { stats.crossAmbiguous++; continue; }
            stats.crossUnique++;
            const expect = [...cset][0];
            if (it.lid !== expect) {
              stats.crossMismatch++;
              if (crossSamples.length < 10) {
                crossSamples.push(`${rel} ${it.module}/${it.variant}/${it.chain} b${it.byte}.${it.bit} lid=0x${it.lid.toString(16)} expect=0x${expect.toString(16)}`);
              }
            }
            continue;
          }
          const { did, reason } = resolve(entries, it.byte, it.bit, rs);
          if (did === null) { stats.ambiguous++; continue; }
          stats.verified++;
          if (it.lid !== did) {
            stats.mismatch++;
            if (samples.length < 10) {
              samples.push(`${rel} ${it.module}/${it.variant}/${it.chain} b${it.byte}.${it.bit} lid=${it.lid} expect=${did} (${reason})`);
            }
          }
        } else if (rs === 0x21 || rs === 0x1A) {
          stats.kwp++;
          if (it.lid > 0xff) {
            stats.kwpOver255++;
            if (samples.length < 10) {
              samples.push(`${rel} KWP lid>0xff ${it.module}/${it.variant}/${it.chain} lid=${it.lid}`);
            }
          }
        }
      }
    }
  }
  return { stats, samples, crossSamples };
}

function main() {
  const loaded = loadTruth();
  if (!loaded) {
    for (const f of failures) console.log(`FAIL ${f}`);
    console.log('\nIS_PASS: NO');
    process.exit(1);
  }
  const { index, cross } = loaded;
  console.log(`真值 0x22 chain 键数: ${index.size} · 跨变体键数: ${cross.size}`);

  const { stats, samples, crossSamples } = scan(index, cross, null);
  console.log('\n=== 实跑（未注入） ===');
  console.log(`扫描文件            : ${stats.files}`);
  console.log(`条目总数            : ${stats.items}`);
  console.log(`readSid=0x22 条目   : ${stats.items22}`);
  console.log(`  已逐条复核        : ${stats.verified}`);
  console.log(`  不符（必须为 0）  : ${stats.mismatch}`);
  console.log(`  查不到真值        : ${stats.noTruth}`);
  console.log(`    ├ 跨变体唯一→判红: ${stats.crossUnique}`);
  console.log(`    │  └ 不符(必须0) : ${stats.crossMismatch}`);
  console.log(`    ├ 跨变体歧义(不判红): ${stats.crossAmbiguous}`);
  console.log(`    └ 跨变体无此chain(不判红): ${stats.crossNone}`);
  console.log(`  歧义跳过(不判红)  : ${stats.ambiguous}`);
  console.log(`KWP(0x21/0x1A) 条目 : ${stats.kwp}`);
  console.log(`  lid>0xff（必须为0）: ${stats.kwpOver255}`);
  if (samples.length) {
    console.log('\n不符样例:');
    for (const s of samples) console.log(`  ${s}`);
  }
  if (crossSamples.length) {
    console.log('\n跨变体不符样例:');
    for (const s of crossSamples) console.log(`  ${s}`);
  }

  if (stats.mismatch > 0) fail(`DID_MISMATCH count=${stats.mismatch}`);
  if (stats.crossMismatch > 0) fail(`CROSS_VARIANT_DID_MISMATCH count=${stats.crossMismatch}`);
  if (stats.kwpOver255 > 0) fail(`KWP_LID_OVER_255 count=${stats.kwpOver255}`);
  if (stats.verified === 0) fail('NO_ENTRIES_VERIFIED（真值表与 data/models 无交集，门禁形同虚设）');
  if (stats.crossUnique === 0) fail('NO_CROSS_ENTRIES（跨变体层无任何条目可判，门禁跨变体判据形同虚设）');

  // ---- 反例注入 (c)：把一条已复核 0x22 条目的 lid 改回 prefix[3] 低字节 ----
  const probe = findProbe(index);
  if (!probe) {
    fail('INJECT_NO_PROBE（找不到可用于反例注入的条目）');
  } else {
    const inj = scan(index, cross, {
      file: probe.rel,
      match: { readSid: 0x22, module: probe.module, variant: probe.variant, chain: probe.chain },
      mutate: () => probe.lowByte,
    });
    console.log('\n=== 反例注入 (c)：lid 改回 prefix[3] 低字节 ===');
    console.log(`注入目标: ${probe.rel} ${probe.module}/${probe.variant}/${probe.chain}`);
    console.log(`  正确 DID=${probe.did} (0x${probe.did.toString(16)}) → 注入 lid=${probe.lowByte}`);
    console.log(`  注入后不符数: ${inj.stats.mismatch}（必须 > 0）`);
    if (inj.stats.mismatch === 0) {
      fail('INJECT_HIGHBYTE_NOT_DETECTED（低字节注入未转红，门禁不可证伪）');
    }
  }

  // ---- 反例注入 (d)：把一条 KWP 条目的 lid 改成 16 位值 ----
  const kwpProbe = findKwpProbe();
  if (!kwpProbe) {
    console.log('\n=== 反例注入 (d)：无 KWP 条目可用，跳过 ===');
  } else {
    const inj2 = scan(index, cross, {
      file: kwpProbe.rel,
      match: { readSid: kwpProbe.readSid, module: kwpProbe.module, variant: kwpProbe.variant, chain: kwpProbe.chain },
      mutate: () => 0x1234,
    });
    console.log('\n=== 反例注入 (d)：KWP lid 改成 0x1234 ===');
    console.log(`注入目标: ${kwpProbe.rel} ${kwpProbe.module}/${kwpProbe.variant}/${kwpProbe.chain}`);
    console.log(`  注入后 KWP lid>0xff 数: ${inj2.stats.kwpOver255}（必须 > 0）`);
    if (inj2.stats.kwpOver255 === 0) {
      fail('INJECT_KWP_NOT_DETECTED（KWP 16 位注入未转红）');
    }
  }

  // ---- 反例注入 (e)：把一条**跨变体**条目的 lid 改回低字节（本门禁新增判据的自证） ----
  const crossProbe = findCrossProbe(index, cross);
  if (!crossProbe) {
    fail('INJECT_NO_CROSS_PROBE（找不到可用于跨变体反例注入的条目）');
  } else {
    const inj3 = scan(index, cross, {
      file: crossProbe.rel,
      match: { readSid: 0x22, module: crossProbe.module, variant: crossProbe.variant, chain: crossProbe.chain },
      mutate: () => crossProbe.lowByte,
    });
    console.log('\n=== 反例注入 (e)：跨变体条目 lid 改回低字节 ===');
    console.log(`注入目标: ${crossProbe.rel} ${crossProbe.module}/${crossProbe.variant}/${crossProbe.chain}`);
    console.log(`  正确 DID=${crossProbe.did} (0x${crossProbe.did.toString(16)}) → 注入 lid=${crossProbe.lowByte}`);
    console.log(`  注入后跨变体不符数: ${inj3.stats.crossMismatch}（必须 > 0）`);
    if (inj3.stats.crossMismatch === 0) {
      fail('INJECT_CROSS_NOT_DETECTED（跨变体低字节注入未转红，跨变体判据不可证伪）');
    }
  }

  console.log('\n=== 口径声明 ===');
  console.log(`不可证条目（跨变体歧义/无此 chain + 本变体歧义）: ${stats.crossAmbiguous + stats.crossNone + stats.ambiguous}`);
  console.log('门禁 PASS ≠ 全部条目已上车验证；仅表示可定位条目（含跨变体唯一真值）逐条复核通过。');

  if (failures.length) {
    console.log('');
    for (const f of failures) console.log(`FAIL ${f}`);
    console.log('\nIS_PASS: NO');
    process.exit(1);
  }
  console.log('\nIS_PASS: YES');
}

/** 找一条 DID 高字节非 0 的已复核条目作为反例注入目标。 */
function findProbe(index) {
  const dir = join(ROOT, MODELS_REL);
  for (const slug of readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort()) {
    for (const file of readdirSync(join(dir, slug)).filter((f) => f.endsWith('.json')).sort()) {
      const rel = `${MODELS_REL}/${slug}/${file}`;
      const obj = JSON.parse(readFileSync(join(ROOT, rel), 'utf8'));
      for (const it of obj.items || []) {
        if (it.readSid !== 0x22) continue;
        const entries = index.get([it.platform, it.module, it.variant, it.chain].join('\u0000'));
        if (!entries) continue;
        const { did } = resolve(entries, it.byte, it.bit, it.readSid);
        if (did === null || did <= 0xff || it.lid !== did) continue;
        return { rel, module: it.module, variant: it.variant, chain: it.chain, did, lowByte: did & 0xff };
      }
    }
  }
  return null;
}

/** 找一条 KWP 条目作为反例注入目标。 */
function findKwpProbe() {
  const dir = join(ROOT, MODELS_REL);
  for (const slug of readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort()) {
    for (const file of readdirSync(join(dir, slug)).filter((f) => f.endsWith('.json')).sort()) {
      const rel = `${MODELS_REL}/${slug}/${file}`;
      const obj = JSON.parse(readFileSync(join(ROOT, rel), 'utf8'));
      for (const it of obj.items || []) {
        if (it.readSid !== 0x21 && it.readSid !== 0x1A) continue;
        return { rel, readSid: it.readSid, module: it.module, variant: it.variant, chain: it.chain };
      }
    }
  }
  return null;
}

/**
 * 找一条**跨变体**条目作为反例注入目标：本变体无真值、跨变体 DID 唯一、
 * 且 DID 高字节非 0（否则低字节注入后与正确值相同，测不出判据）。
 */
function findCrossProbe(index, cross) {
  const dir = join(ROOT, MODELS_REL);
  for (const slug of readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort()) {
    for (const file of readdirSync(join(dir, slug)).filter((f) => f.endsWith('.json')).sort()) {
      const rel = `${MODELS_REL}/${slug}/${file}`;
      const obj = JSON.parse(readFileSync(join(ROOT, rel), 'utf8'));
      for (const it of obj.items || []) {
        if (it.readSid !== 0x22) continue;
        if (index.get([it.platform, it.module, it.variant, it.chain].join('\u0000'))) continue;
        const cset = cross.get([it.platform, it.module, it.chain].join('\u0000'));
        if (!cset || cset.size !== 1) continue;
        const did = [...cset][0];
        if (did <= 0xff || it.lid !== did) continue;
        return { rel, module: it.module, variant: it.variant, chain: it.chain, did, lowByte: did & 0xff };
      }
    }
  }
  return null;
}

main();
