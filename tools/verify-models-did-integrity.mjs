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
 *   **所有 readSid** → DID = (prefix[4] << 8) | prefix[3]
 *   （位宽是**帧构造**的事，不是 DID 值的事：见下方「位宽」段）
 *
 * 断言：
 *   (a) 每条能在真值表按 (platform,module,variant,chain,byte,bit) 定位的条目，
 *       lid 必须等于 prefix 重算值 —— 不等即红；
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

/**
 * 从 7B prefix 重算 DID —— 门禁的核心判据，独立于任何已存值。
 *
 * ★ 2026-12-10 修订：旧规则「0x1a/0x21 一律取 prefix[3] 单字节」**是错的**，
 *   其前提「pid_hi 恒为 0x00，实测 8390/8390」已被真值表推翻 —— 实测 77 条
 *   0x1a/0x21 条目 prefix[4] ≠ 0（0x87 / 0xD0 / 0xF0）。
 *
 *   铁证（两条独立）：① 参考诊断仪 OdxSendUdsReadSidPidCmdStand@libPORSCHE_COMM.so
 *   :0x138c0 机器码里 0x1a/0x21 **按 pid 值**分支（`cmp r6,#0x100` / `cmp r6,#0xff`），
 *   pid ≥ 0x100 时发 2 字节 BE；② 9X7 PAS 同一模块同变体里并存
 *   `1a…9a000000`（版本：）与 `1a…9a870000`（ELV 数据记录版本），chain 不同 ——
 *   若 prefix[4] 不算 DID，这两条就是同一 DID 指向两个 chain，不成立。
 *
 *   故 DID **值**一律 (prefix[4]<<8)|prefix[3]；**位宽**由帧构造按 SID+值决定：
 *     读 0x22 / 0x31        → 恒 2 字节 BE
 *     读 0x1a / 0x21        → pid < 0x100 发 1 字节，≥ 0x100 发 2 字节 BE
 *     写 0x2E               → 恒 2 字节 BE
 *     写 0x3B               → 恒取低字节（参考诊断仪 0xfdf84 单次 `strb r6`，不判范围）
 *   位宽实现见 src/coder.js _readBlockImpl / writeBlock。
 */
const KWP_SIDS = new Set([0x21, 0x1a]);
function didFromPrefix(pre, _readSid) {
  if (pre.length >= 7) return (pre[4] << 8) | pre[3];
  return pre.length > 3 ? pre[3] : 0;
}

/** 载入真值，压成 key -> [{byte,bit,prefix}]。key 用 \u0000 连接避免歧义。
 *  同时建两层回退索引（均**按 readSid 分组**，0x22 与 0x2e/0x31 位数不同不可混）：
 *    cross     (plat,mod,chain,rs)  -> Set<did>   同模块跨变体
 *    crossPlat (plat,chain,rs)      -> Set<did>   跨模块
 *  @returns {{index: Map, cross: Map, crossPlat: Map}|null}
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
  const crossPlat = new Map();
  for (const [plat, mods] of Object.entries(truth)) {
    for (const [mod, variants] of Object.entries(mods)) {
      for (const [variant, chains] of Object.entries(variants)) {
        for (const [chain, entries] of Object.entries(chains)) {
          const key = [plat, mod, variant, chain].join('\u0000');
          const list = entries.map(([byte, bit, prefixHex]) => ({
            byte, bit, pre: Buffer.from(prefixHex, 'hex'),
          }));
          index.set(key, list);
          for (const e of list) {
            const d = didFromPrefix(e.pre, e.pre[0]);
            const ck = [plat, mod, chain, e.pre[0]].join('\u0000');
            let set = cross.get(ck);
            if (!set) { set = new Set(); cross.set(ck, set); }
            set.add(d);
            const pk = [plat, chain, e.pre[0]].join('\u0000');
            let pset = crossPlat.get(pk);
            if (!pset) { pset = new Set(); crossPlat.set(pk, pset); }
            pset.add(d);
          }
        }
      }
    }
  }
  return { index, cross, crossPlat };
}

/**
 * 为一条条目解析目标 DID。
 *
 * 只考虑 prefix[0]（readSid）与条目 readSid **相同**的真值记录：0x22 条目绝不能
 * 拿 0x1A/0x21 的 KWP 记录来算 DID（反之亦然），否则会把单字节 LID 误当成
 * 16 位 DID 判红。
 *
 * 若该 chain 在 431 里有记录、但**没有任何一条** readSid 与条目一致 → 这是
 * **SID 写错**（实测：我方 0x21 / 431 0x1a 共 74 条），必须判红而不是放过。
 *
 * @returns {{did:number|null, reason:string, truthSids?:number[]}}
 */
function resolve(allEntries, byte, bit, readSid) {
  const entries = allEntries.filter((e) => e.pre[0] === readSid);
  if (!entries.length) {
    const truthSids = [...new Set(allEntries.map((e) => e.pre[0]))];
    // 区分两种情况：
    //  (1) byte.bit 精确命中、只是 SID 不同 → **真的 SID 写错**，判红；
    //  (2) byte.bit 也命中不了 → 我方多了 431 该变体没有的条目（归属偏差），
    //      DID 无从验证，单列 orphan 桶、不判红但必须明示。
    const exactAny = allEntries.filter((e) => e.byte === byte && e.bit === bit);
    return { did: null, reason: exactAny.length ? 'sid_mismatch' : 'orphan_entry', truthSids };
  }
  const exact = entries.filter((e) => e.byte === byte && e.bit === bit)
    .map((e) => didFromPrefix(e.pre, e.pre[0]));
  if (exact.length) {
    const uniq = new Set(exact);
    // byte.bit 精确命中 → bbOk=true（数据位置与 431 一致）
    if (uniq.size === 1) return { did: exact[0], reason: 'exact', bbOk: true };
    return { did: null, reason: 'ambiguous_exact', bbOk: true };
  }
  // ★ byte.bit 未命中任何记录：DID 只能靠 chain 唯一性回退，此时**数据位置与 431 不符**。
  //   truthBB 给出 431 该 chain 该 readSid 下真实存在的全部 byte.bit，供判红与修复。
  const truthBB = [...new Set(entries.map((e) => `${e.byte}.${e.bit}`))].sort();
  const all = new Set(entries.map((e) => didFromPrefix(e.pre, e.pre[0])));
  if (all.size === 1) return { did: didFromPrefix(entries[0].pre, entries[0].pre[0]), reason: 'unique_fallback', bbOk: false, truthBB };
  return { did: null, reason: 'ambiguous_chain', bbOk: false, truthBB };
}

/**
 * 扫描全部 data/models 下各 slug 目录的 json 并比对。
 *
 * **所有 readSid 一律走判据**（旧版只管 0x22/0x21/0x1A，其余 10,431 条完全漏检，
 * 实测把 readSid=0x2e 的 lid 改成 9999 门禁仍 PASS）。
 *
 * @param {Map} index 真值索引（本变体）
 * @param {Map} cross 跨变体索引 (plat,mod,chain,readSid) -> Set<did>
 * @param {object} [inject] 反例注入：{file, match, mutate}
 */
function scan(index, cross, crossPlat, inject) {
  const stats = {
    files: 0, items: 0, items22: 0, kwp: 0, otherSid: 0,
    verified: 0, mismatch: 0, noTruth: 0, ambiguous: 0,
    sidMismatch: 0, orphan: 0,
    bbMismatch: 0,
    kwpOver255: 0,
    // 回退层 1：同模块跨变体
    crossNone: 0, crossAmbiguous: 0, crossUnique: 0, crossMismatch: 0,
    // 回退层 2：跨模块
    platAmbiguous: 0, platUnique: 0, platMismatch: 0, platKwpSkipped: 0,
  };
  const samples = [];
  const mismatchSamples = [];
  const crossSamples = [];
  const sidSamples = [];
  const orphanSamples = [];
  const platSamples = [];
  const bbSamples = [];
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
        let rs = it.readSid;

        // 反例注入：只作用一次，命中即改写内存中的 lid / readSid（不写盘）。
        if (inject && !injected && rel === inject.file
            && rs === inject.match.readSid
            && it.module === inject.match.module
            && it.variant === inject.match.variant
            && it.chain === inject.match.chain) {
          const mutated = inject.mutate(it);
          if (mutated && typeof mutated === 'object') Object.assign(it, mutated);
          else it.lid = mutated;
          injected = true;
          rs = it.readSid; // 注入可能改了 readSid，必须重读，否则 SID 判据测不到
        }

        const isKwp = KWP_SIDS.has(rs);
        if (rs === 0x22) stats.items22++;
        else if (isKwp) stats.kwp++;
        else stats.otherSid++;

        if (isKwp && it.lid > 0xff) {
          stats.kwpOver255++;
          if (samples.length < 10) {
            samples.push(`${rel} KWP lid>0xff ${it.module}/${it.variant}/${it.chain} lid=${it.lid}`);
          }
        }

        const key = [it.platform, it.module, it.variant, it.chain].join('\u0000');
        const entries = index.get(key);
        if (!entries) {
          stats.noTruth++;
          // ---- 回退层 1：本变体无此 chain，同模块其他变体有唯一 DID 则判红 ----
          const cset = cross.get([it.platform, it.module, it.chain, rs].join('\u0000'));
          if (cset) {
            if (cset.size !== 1) { stats.crossAmbiguous++; continue; }
            stats.crossUnique++;
            const expect = [...cset][0];
            if (it.lid !== expect) {
              stats.crossMismatch++;
              if (crossSamples.length < 10) {
                crossSamples.push(`${rel} ${it.module}/${it.variant}/${it.chain} b${it.byte}.${it.bit} rs=0x${rs.toString(16)} lid=0x${it.lid.toString(16)} expect=0x${expect.toString(16)}`);
              }
            }
            continue;
          }
          // ---- 回退层 2：同模块也无此 chain，跨模块唯一 DID 则判红 ----
          // KWP(0x1a/0x21) 的 LID 是**模块局部**的：不同模块完全可以有不同 LID，
          // 跨模块不可比（实测 45 条 0x7000049C 我方 0x9f vs 跨模块 0x9c 属正常）。
          // 只有 0x22/0x2e/0x31 的 pid 是全局 DID/routineId，跨模块唯一才可信。
          if (isKwp) { stats.platKwpSkipped++; continue; }
          const pset = crossPlat.get([it.platform, it.chain, rs].join('\u0000'));
          if (!pset) { stats.crossNone++; continue; }
          if (pset.size !== 1) { stats.platAmbiguous++; continue; }
          stats.platUnique++;
          const pexpect = [...pset][0];
          if (it.lid !== pexpect) {
            stats.platMismatch++;
            if (platSamples.length < 10) {
              platSamples.push(`${rel} ${it.module}/${it.variant}/${it.chain} b${it.byte}.${it.bit} rs=0x${rs.toString(16)} lid=0x${it.lid.toString(16)} expect=0x${pexpect.toString(16)}`);
            }
          }
          continue;
        }
        const r = resolve(entries, it.byte, it.bit, rs);
        if (r.reason === 'sid_mismatch') {
          stats.sidMismatch++;
          if (sidSamples.length < 10) {
            sidSamples.push(`${rel} ${it.module}/${it.variant}/${it.chain} b${it.byte}.${it.bit} 我方rs=0x${rs.toString(16)} 431rs=[${r.truthSids.map((s) => '0x' + s.toString(16)).join(',')}]`);
          }
          continue;
        }
        if (r.reason === 'orphan_entry') {
          stats.orphan++;
          if (orphanSamples.length < 10) {
            orphanSamples.push(`${rel} ${it.module}/${it.variant}/${it.chain} b${it.byte}.${it.bit} 我方rs=0x${rs.toString(16)} 431该变体无此 byte.bit（431该chain的rs=[${r.truthSids.map((s) => '0x' + s.toString(16)).join(',')}]）`);
          }
          continue;
        }
        if (r.did === null) { stats.ambiguous++; continue; }
        stats.verified++;
        if (it.lid !== r.did) {
          stats.mismatch++;
          if (mismatchSamples.length < 10) {
            mismatchSamples.push(`${rel} ${it.module}/${it.variant}/${it.chain} b${it.byte}.${it.bit} rs=0x${rs.toString(16)} lid=${it.lid} expect=${r.did} (${r.reason})`);
          }
        } else if (r.bbOk === false) {
          // ★ DID 恰好对、但 byte.bit 与 431 不符：旧门禁只比 DID，实测这类条目
          //   全部漏检（全平台 6,122 条，最大在 9X7）。数据位置错 = 读错字节，必须判红。
          stats.bbMismatch++;
          if (bbSamples.length < 10) {
            bbSamples.push(`${rel} ${it.module}/${it.variant}/${it.chain} rs=0x${rs.toString(16)} 我方b${it.byte}.${it.bit} 431该rs有[${(r.truthBB || []).join(',')}] lid=0x${it.lid.toString(16)}`);
          }
        }
      }
    }
  }
  return { stats, samples, mismatchSamples, crossSamples, sidSamples, platSamples, orphanSamples, bbSamples };
}

function main() {
  const loaded = loadTruth();
  if (!loaded) {
    for (const f of failures) console.log(`FAIL ${f}`);
    console.log('\nIS_PASS: NO');
    process.exit(1);
  }
  const { index, cross, crossPlat } = loaded;
  console.log(`真值 chain 键数: ${index.size} · 跨变体键数(按SID分组): ${cross.size}`);

  const { stats, samples, mismatchSamples, crossSamples, sidSamples, platSamples, orphanSamples, bbSamples } = scan(index, cross, crossPlat, null);
  console.log('\n=== 实跑（未注入） ===');
  console.log(`扫描文件            : ${stats.files}`);
  console.log(`条目总数            : ${stats.items}`);
  console.log(`  readSid=0x22      : ${stats.items22}`);
  console.log(`  KWP(0x21/0x1A)    : ${stats.kwp}`);
  console.log(`  其他 readSid      : ${stats.otherSid}`);
  console.log(`已逐条复核(全 SID)  : ${stats.verified}`);
  console.log(`  不符（必须为 0）  : ${stats.mismatch}`);
  console.log(`  byte.bit 不符（必须为0）: ${stats.bbMismatch}`);
  console.log(`  SID 写错（必须为0）: ${stats.sidMismatch}`);
  console.log(`  归属偏差(431该变体无此byte.bit,不判红): ${stats.orphan}`);
  console.log(`  查不到真值        : ${stats.noTruth}`);
  console.log(`    ├ 同模块跨变体唯一→判红: ${stats.crossUnique}`);
  console.log(`    │  └ 不符(必须0) : ${stats.crossMismatch}`);
  console.log(`    ├ 同模块跨变体歧义(不判红): ${stats.crossAmbiguous}`);
  console.log(`    ├ 跨模块唯一→判红: ${stats.platUnique}`);
  console.log(`    │  └ 不符(必须0) : ${stats.platMismatch}`);
  console.log(`    ├ 跨模块歧义(不判红): ${stats.platAmbiguous}`);
  console.log(`    ├ KWP 跨模块不可比(不判红): ${stats.platKwpSkipped}`);
  console.log(`    └ 完全无此chain(不判红): ${stats.crossNone}`);
  console.log(`  歧义跳过(不判红)  : ${stats.ambiguous}`);
  console.log(`KWP lid>0xff（必须0）: ${stats.kwpOver255}`);
  if (samples.length) {
    console.log('\nKWP lid>0xff 样例（宽 KWP，pid>=0x100 发 2 字节属合法）:');
    for (const s of samples) console.log(`  ${s}`);
  }
  if (mismatchSamples.length) {
    console.log('\nDID 不符样例:');
    for (const s of mismatchSamples) console.log(`  ${s}`);
  }
  if (sidSamples.length) {
    console.log('\nSID 写错样例:');
    for (const s of sidSamples) console.log(`  ${s}`);
  }
  if (orphanSamples.length) {
    console.log('\n归属偏差样例:');
    for (const s of orphanSamples) console.log(`  ${s}`);
  }
  if (crossSamples.length) {
    console.log('\n同模块跨变体不符样例:');
    for (const s of crossSamples) console.log(`  ${s}`);
  }
  if (platSamples.length) {
    console.log('\n跨模块不符样例:');
    for (const s of platSamples) console.log(`  ${s}`);
  }
  if (bbSamples.length) {
    console.log('\nbyte.bit 不符样例（DID 恰好对、数据位置错）:');
    for (const s of bbSamples) console.log(`  ${s}`);
  }

  if (stats.mismatch > 0) fail(`DID_MISMATCH count=${stats.mismatch}`);
  if (stats.bbMismatch > 0) fail(`BYTEBIT_MISMATCH count=${stats.bbMismatch}`);
  if (stats.sidMismatch > 0) fail(`SID_MISMATCH count=${stats.sidMismatch}`);
  if (stats.crossMismatch > 0) fail(`CROSS_VARIANT_DID_MISMATCH count=${stats.crossMismatch}`);
  if (stats.platMismatch > 0) fail(`CROSS_MODULE_DID_MISMATCH count=${stats.platMismatch}`);
  // ★ 2026-12-10：KWP lid>0xff **不再判红** —— 0x1a/0x21 的 pid 本就可以 ≥ 0x100
  //   （参考诊断仪按值发 2 字节）。该计数只作口径展示；正确性由上面的
  //   DID_MISMATCH 判（lid 必须等于 prefix 重算的 16 位值）。
  if (stats.kwpOver255 > 0) {
    console.log(`KWP lid>0xff（合法，pid≥0x100 发 2 字节）: ${stats.kwpOver255}`);
  }
  if (stats.verified === 0) fail('NO_ENTRIES_VERIFIED（真值表与 data/models 无交集，门禁形同虚设）');
  if (stats.crossUnique === 0) fail('NO_CROSS_ENTRIES（跨变体层无任何条目可判，门禁跨变体判据形同虚设）');
  if (stats.platUnique === 0) fail('NO_PLAT_ENTRIES（跨模块层无任何条目可判，门禁跨模块判据形同虚设）');
  if (stats.otherSid === 0) fail('NO_OTHER_SID（其他 readSid 无条目，盲区修复形同虚设）');

  // ---- 反例注入 (c)：把一条已复核 0x22 条目的 lid 改回 prefix[3] 低字节 ----
  const probe = findProbe(index);
  if (!probe) {
    fail('INJECT_NO_PROBE（找不到可用于反例注入的条目）');
  } else {
    const inj = scan(index, cross, crossPlat, {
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

  // ---- 反例注入 (d)：把一条**宽 KWP**（pid≥0x100）条目的 lid 退回 8 位低字节 ----
  //   这正是 2026-12-10 修掉的 bug 形态：旧规则「KWP 一律取 prefix[3]」把高字节丢了。
  //   注入后 DID_MISMATCH 必须 > 0，否则说明门禁对 KWP 高字节没有判据。
  const kwpProbe = findKwpWideProbe(index);
  if (!kwpProbe) {
    console.log('\n=== 反例注入 (d)：data/models 里没有 pid≥0x100 的 KWP 条目，跳过 ===');
  } else {
    const inj2 = scan(index, cross, crossPlat, {
      file: kwpProbe.rel,
      match: { readSid: kwpProbe.readSid, module: kwpProbe.module, variant: kwpProbe.variant, chain: kwpProbe.chain },
      mutate: () => kwpProbe.lowByte,
    });
    console.log('\n=== 反例注入 (d)：宽 KWP lid 退回 8 位低字节 ===');
    console.log(`注入目标: ${kwpProbe.rel} ${kwpProbe.module}/${kwpProbe.variant}/${kwpProbe.chain}`);
    console.log(`  正确 DID=0x${kwpProbe.did.toString(16)} → 注入 lid=0x${kwpProbe.lowByte.toString(16)}`);
    console.log(`  注入后不符数: ${inj2.stats.mismatch}（必须 > 0）`);
    if (inj2.stats.mismatch === 0) {
      fail('INJECT_KWP_HIGHBYTE_NOT_DETECTED（KWP 退回 8 位未转红，门禁对 KWP 高字节无判据）');
    }
  }

  // ---- 反例注入 (e)：把一条**跨变体**条目的 lid 改回低字节（本门禁新增判据的自证） ----
  const crossProbe = findCrossProbe(index, cross);
  if (!crossProbe) {
    fail('INJECT_NO_CROSS_PROBE（找不到可用于跨变体反例注入的条目）');
  } else {
    const inj3 = scan(index, cross, crossPlat, {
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

  // ---- 反例注入 (f)：把一条「其他 readSid」条目的 lid 改成错值（盲区一自证） ----
  const otherProbe = findOtherSidProbe(index);
  if (!otherProbe) {
    fail('INJECT_NO_OTHER_SID_PROBE（找不到可用于其他 readSid 反例注入的条目）');
  } else {
    const inj4 = scan(index, cross, crossPlat, {
      file: otherProbe.rel,
      match: { readSid: otherProbe.readSid, module: otherProbe.module, variant: otherProbe.variant, chain: otherProbe.chain },
      mutate: () => 9999,
    });
    console.log('\n=== 反例注入 (f)：其他 readSid 的 lid 改成 9999 ===');
    console.log(`注入目标: ${otherProbe.rel} ${otherProbe.module}/${otherProbe.variant}/${otherProbe.chain} rs=0x${otherProbe.readSid.toString(16)}`);
    console.log(`  正确 DID=${otherProbe.did} → 注入 lid=9999`);
    console.log(`  注入后不符数: ${inj4.stats.mismatch}（必须 > 0）`);
    if (inj4.stats.mismatch === 0) {
      fail('INJECT_OTHER_SID_NOT_DETECTED（其他 readSid 注入未转红，盲区一未修复）');
    }
  }

  // ---- 反例注入 (g)：把一条条目的 readSid 改成 431 不认的 SID（SID 判据自证） ----
  if (otherProbe) {
    const inj5 = scan(index, cross, crossPlat, {
      file: otherProbe.rel,
      match: { readSid: otherProbe.readSid, module: otherProbe.module, variant: otherProbe.variant, chain: otherProbe.chain },
      mutate: () => ({ readSid: 0x99 }),
    });
    console.log('\n=== 反例注入 (g)：readSid 改成 431 不认的 0x99 ===');
    console.log(`注入目标: ${otherProbe.rel} ${otherProbe.module}/${otherProbe.variant}/${otherProbe.chain}`);
    console.log(`  注入后 SID 写错数: ${inj5.stats.sidMismatch}（必须 > 0）`);
    if (inj5.stats.sidMismatch === 0) {
      fail('INJECT_SID_NOT_DETECTED（readSid 错误注入未转红，SID 判据不可证伪）');
    }
  }

  // ---- 反例注入 (h)：把一条 byte.bit 精确命中的条目改到 431 该 chain 没有的位置（byte.bit 判据自证） ----
  const bbProbe = findByteBitProbe(index);
  if (!bbProbe) {
    fail('INJECT_NO_BYTEBIT_PROBE（找不到可用于 byte.bit 反例注入的条目）');
  } else {
    const inj6 = scan(index, cross, crossPlat, {
      file: bbProbe.rel,
      match: { readSid: bbProbe.readSid, module: bbProbe.module, variant: bbProbe.variant, chain: bbProbe.chain },
      mutate: () => ({ byte: bbProbe.badByte, bit: bbProbe.badBit }),
    });
    console.log('\n=== 反例注入 (h)：byte.bit 改成 431 该 chain 该 rs 不存在的位置 ===');
    console.log(`注入目标: ${bbProbe.rel} ${bbProbe.module}/${bbProbe.variant}/${bbProbe.chain} rs=0x${bbProbe.readSid.toString(16)}`);
    console.log(`  注入 byte.bit → b${bbProbe.badByte}.${bbProbe.badBit}（431 该 rs 真实有 [${bbProbe.truthBB.join(',')}]）`);
    console.log(`  注入后 byte.bit 不符数: ${inj6.stats.bbMismatch}（必须 > 0）`);
    if (inj6.stats.bbMismatch === 0) {
      fail('INJECT_BYTEBIT_NOT_DETECTED（byte.bit 错误注入未转红，byte.bit 判据不可证伪）');
    }
  }

  console.log('\n=== 口径声明 ===');
  console.log(`不可证条目（跨变体歧义 + 跨模块歧义/KWP不可比 + 无此chain + 本变体歧义 + 归属偏差）: ${stats.crossAmbiguous + stats.platAmbiguous + stats.platKwpSkipped + stats.crossNone + stats.ambiguous + stats.orphan}`);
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
function findKwpWideProbe(index) {
  const dir = join(ROOT, MODELS_REL);
  for (const slug of readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort()) {
    for (const file of readdirSync(join(dir, slug)).filter((f) => f.endsWith('.json')).sort()) {
      const rel = `${MODELS_REL}/${slug}/${file}`;
      const obj = JSON.parse(readFileSync(join(ROOT, rel), 'utf8'));
      for (const it of obj.items || []) {
        if (it.readSid !== 0x21 && it.readSid !== 0x1A) continue;
        const entries = index.get([it.platform, it.module, it.variant, it.chain].join('\u0000'));
        if (!entries) continue;
        const r = resolve(entries, it.byte, it.bit, it.readSid);
        // 必须精确命中且 pid ≥ 0x100（否则退回低字节后与正确值相同，测不出判据）
        if (r.did === null || r.reason !== 'exact' || r.did <= 0xff || it.lid !== r.did) continue;
        return {
          rel, readSid: it.readSid, module: it.module, variant: it.variant, chain: it.chain,
          did: r.did, lowByte: r.did & 0xff,
        };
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
        const cset = cross.get([it.platform, it.module, it.chain, it.readSid].join('\u0000'));
        if (!cset || cset.size !== 1) continue;
        const did = [...cset][0];
        if (did <= 0xff || it.lid !== did) continue;
        return { rel, module: it.module, variant: it.variant, chain: it.chain, did, lowByte: did & 0xff };
      }
    }
  }
  return null;
}

/**
 * 找一条**非 0x22 / 非 KWP** 且本变体有真值的条目（盲区一的自证目标）。
 * 旧版门禁对这些 readSid 完全不校验，实测把 lid 改成 9999 仍 PASS。
 */
function findOtherSidProbe(index) {
  const dir = join(ROOT, MODELS_REL);
  for (const slug of readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort()) {
    for (const file of readdirSync(join(dir, slug)).filter((f) => f.endsWith('.json')).sort()) {
      const rel = `${MODELS_REL}/${slug}/${file}`;
      const obj = JSON.parse(readFileSync(join(ROOT, rel), 'utf8'));
      for (const it of obj.items || []) {
        const rs = it.readSid;
        if (rs === 0x22 || KWP_SIDS.has(rs)) continue;
        const entries = index.get([it.platform, it.module, it.variant, it.chain].join('\u0000'));
        if (!entries) continue;
        const r = resolve(entries, it.byte, it.bit, rs);
        // 必须 byte.bit **精确**命中（reason==='exact'）：否则注入改 readSid 后会落进
        // orphan 桶而不是 sid_mismatch，测不出 SID 判据。
        if (r.did === null || r.reason !== 'exact' || it.lid !== r.did) continue;
        return { rel, readSid: rs, module: it.module, variant: it.variant, chain: it.chain, did: r.did };
      }
    }
  }
  return null;
}

/**
 * 找一条 **byte.bit 精确命中且 DID 正确** 的条目作为 byte.bit 反例注入目标。
 *
 * 注入条件必须同时满足，否则注入后落不进 bbMismatch 桶（判据就测不出来）：
 *   ① 当前 reason==='exact'（byte.bit 精确命中）且 it.lid === r.did（DID 正确）；
 *   ② 该 chain 该 readSid 下 **DID 唯一** —— 注入错 byte.bit 后 resolve 会走
 *      unique_fallback（DID 仍唯一），才会进 bbMismatch；若 DID 不唯一则落
 *      ambiguous_chain（did===null，不判红），测不出判据；
 *   ③ 能构造一个 431 该 chain 该 readSid 下**不存在**的 byte.bit。
 */
function findByteBitProbe(index) {
  const dir = join(ROOT, MODELS_REL);
  for (const slug of readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort()) {
    for (const file of readdirSync(join(dir, slug)).filter((f) => f.endsWith('.json')).sort()) {
      const rel = `${MODELS_REL}/${slug}/${file}`;
      const obj = JSON.parse(readFileSync(join(ROOT, rel), 'utf8'));
      for (const it of obj.items || []) {
        const rs = it.readSid;
        const entries = index.get([it.platform, it.module, it.variant, it.chain].join('\u0000'));
        if (!entries) continue;
        const same = entries.filter((e) => e.pre[0] === rs);
        if (!same.length) continue;
        const r = resolve(entries, it.byte, it.bit, rs);
        if (r.did === null || r.reason !== 'exact' || it.lid !== r.did) continue;
        // 注入后必须仍能回退出唯一 DID
        const dids = new Set(same.map((e) => didFromPrefix(e.pre, rs)));
        if (dids.size !== 1) continue;
        const bbSet = new Set(same.map((e) => `${e.byte}.${e.bit}`));
        const truthBB = [...bbSet].sort();
        let badByte = -1;
        let badBit = -1;
        for (let b = 0; b < 64 && badByte < 0; b++) {
          for (let t = 0; t < 8 && badByte < 0; t++) {
            if (!bbSet.has(`${b}.${t}`)) { badByte = b; badBit = t; }
          }
        }
        if (badByte < 0) continue;
        return {
          rel, readSid: rs, module: it.module, variant: it.variant, chain: it.chain,
          did: r.did, badByte, badBit, truthBB,
        };
      }
    }
  }
  return null;
}

main();
