/**
 * mock-adapter.js — 模拟适配器 + 模拟车。
 *
 * 用途：
 *   ① 没接头时完整体验所有车型/功能
 *   ② 离线验证读写流程、日志、反馈
 *   ③ 演示给车友看
 *
 * 仿真策略：
 *   - ELM327 AT 命令照常回（ATI 回 vLinker，ATSP/ATSH 回 OK）
 *   - UDS/KWP 请求按 SID 回正响应
 *   - 读编码块返回一份「结构正确」的假数据（按 bitsize 铺开）
 *   - 写入接受并回读一致
 *   - 可注入故障（无应答 / NRC），用来验错误反馈
 */
import { Emitter } from './emitter.js';
import { MAX_SF_PAYLOAD } from './isotp-tx.js';

/**
 * 模拟车身份（VIN / 车名 / 车型 / 模块身份串四者同源，2026-11-13 修复）。
 *   · VIN WP0ZZZ991GS123456 → 参考诊断仪 分派 id=14 · 车型码 991 → 911（991）；
 *     1A 9F 的 DSN 前缀、1A 84/92/94 的 991 件号、1A 97 的 ISO 码都与它同代，不改。
 *   · 车名 = 原厂 24 条车型名表（src/model-name-table.js vid=8）「911（991）」的
 *     **ASCII 写法**：matchModelNameExact 会把半角括号归一成全角，'911(991)' 与白名单全等。
 *     旧值 '718 Boxster T' 是 982 的商品名，与 991 VIN 矛盾 → 自动搜索显示「已选 718」
 *     却按 VIN 落定 911（991）。这里只修车名，不动 VIN / 件号等其余 991 证据。
 *   · 模块身份串：拓扑内 ECU 用自己的 sysName/dsn；未列地址用 identText（目录变体名）。
 */
const SIM_VIN = 'WP0ZZZ991GS123456';
const SIM_VEHICLE_NAME = '911(991)';
const asciiHex = (s) => [...s].map((c) => c.charCodeAt(0).toString(16).padStart(2, '0')).join('');

export class MockAdapter extends Emitter {
  /**
   * @param {{blocks?:Object<number,Uint8Array>, fail?:Object, latencyMs?:number}} opts
   *   blocks: { lid: Uint8Array }  指定某 LID 返回什么
   *   fail:   { lid: 'empty'|'nrc'|nrcCode }  注入故障
   */
  constructor(opts = {}) {
    super();
    // ★ 2026-11-11：模拟适配器标记 —— Coder.uds 的回帧 ID 硬校验（原厂FilterId 语义）
    //   在 mock 上必须跳过：mock 不模拟 ATCRA 过滤，应答头固定 7E8，与测试 coder 的 rx 无关。
    this.mock = true;
    this.blocks = opts.blocks || {};
    this.fail = opts.fail || {};
    this.latencyMs = opts.latencyMs ?? 40;
    // ⚠️ 严格模式钩子（2026-10-18 加）。默认**全关** —— 模拟车保持原来的宽容行为，
    //    免得老流程/演示被卡住。要验真实链路时显式打开，见 tools/walkthrough.mjs。
    //    · seedBytes        0x27 取 seed 时发的字节（默认 12 34）
    //    · keyVerifier      (seedBytes, level) => 期望 key(Uint8Array) | null。
    //                       给了就**逐字节校验**工具发来的 key，不对回 NRC 0x35。
    //    · routinePending   第几次 31 01 才成功（先回 NRC 0x78，验跟随轮询）
    //    · writeVerify      (lid, data) => true/false —— false 就当成「写不进去」，
    //                       用来验「回读不一致 → 恢复备份」这条路径
    this.seedBytes = opts.seedBytes || [0x12, 0x34];
    // KWP 0x17 的 seed 单独建模；默认保持旧行为 [57, 00]，只有 proof 显式开启时
    // 才走完整 17 00 00 → 17 40 <key> 事务。
    this.kwpSeedBytes = opts.kwpSeedBytes || null;
    this.keyVerifier = opts.keyVerifier || null;
    this.routinePending = opts.routinePending || 0;
    this.writeVerify = opts.writeVerify || null;
    // 9X7 的 3B 可发送 2 字节 LID；测试证明需要显式声明线上 LID 宽度。
    // 默认保持历史行为：2E=2B、3B=1B。
    this.writeIdWidths = opts.writeIdWidths || {};
    // 9X7 的 3B LID 0x0A 在原厂机器码中改写为 0x04；测试可显式映射到逻辑块。
    this.writeAliases = opts.writeAliases || {};
    this.hooks = opts.hooks || {};
    // 观测用计数器（演练脚本断言）
    this.stats = {
      keyTries: 0, keyRejects: 0, routineCalls: 0, nrc78: 0, writes: 0, writeRejects: 0,
      txSegErrors: 0,
    };
    this.lastSeed = null;
    this.txLog = [];
    // ★ 2026-11-17：与 txLog **同下标**的时刻数组（验 STmin 节拍用）。
    this.txTimes = [];
    // ★ 2026-11-17 TX 方向的 ISO-TP 模型（仅 caf===0）观测面：
    //   · txFrames   每一段的原文（`10082F…` / `2100…`），按发送顺序
    //   · txPayloads 重组后的**业务载荷**（`2F010103FF000000`）—— 断言「我方发出的
    //                业务帧逐字节等于记录值」应该看这个，而不是 txLog（txLog 是线上分段）
    this.txFrames = [];
    this.txPayloads = [];
    // 流控（FC）配方：blockSize / stMin(原始字节) / status(低 nibble，2=溢出)
    //   blockSize>0 时「收满一个 block 才回一次 FC」，且 FC 是**异步推送**的
    //   （真车 ECU 主动上总线，不靠客户端触发）—— 没等 FC 就硬发 CF 会被丢帧。
    this.fc = { blockSize: 0, stMin: 0, status: 0, ...(opts.fc || {}) };
    // FC 异步推送延迟（ms）：给客户端留出「停下来等」的窗口
    this.fcDelayMs = opts.fcDelayMs ?? 5;
    // 指定命令回 `?`（验「ATCAF0 不被支持 → 拒绝发送」）
    this.rejectAt = (opts.rejectAt || []).map((s) => String(s).toUpperCase());
    this._rxSeg = null;               // TX 分段重组中的状态
    this.at = { echo: false, headers: true, protocol: 6 };
    this.address = { tx: 0x7E0, rx: 0x7E8 };
    // ★ 2026-10-29：默认按真车行为（ATCAF1：适配器自动加/剥 PCI）。
    //   caf=0 保留旧的「带 PCI」输出，供 parseResp(CAF0) 的回归用。
    this.caf = opts.caf ?? 1;
    // 严格地址拓扑：给了 ecus 就只回应表里的 tx（真车上不存在的地址就是 NO DATA）。
    //   ecus = { 0x7E0: { name:'DME', dsn:'P200', kwp:false }, ... }
    this.strictAddress = !!opts.strictAddress;
    this.ecus = opts.ecus || null;
    // ★ 2026-11-07 wire 级仿真（治本：测试必须走真代码路径）：ecus 项支持
    //   dsn(1A9F 文本) / noIdent1A(1A 全族不应答=真车 KWP 静默模块) /
    //   ident22(22 11 02 文本) / ident22b(22 07 05 文本) / vo(22 14 09 应答)。
    //   ★ 修复② 身份帧：sysName(1A9B 系统名，默认回 name) /
    //   odxIdent(22F19E ODX 文件标识，默认回 dsn)。
    this.identText = null;
    this.identTextTx = null;
    // ★ 识别链文本：设置后 1A xx 一律回 ASCII —— 自动选变体靠它命中变体名
    //   （对齐真车 ODX 识别链，进模块不弹变体选择，2026-11-04）
    this.identText = opts.identText || '';
    // ★ 2026-11-08 实车日志重放模式（任务清单⑥）：replay = [{ req:'1089', resp:'7E8 02 50 89' }, …]
    //   逐条重放用户日志的应答字节（原文上总线，含 PCI/多帧行）；req 归一化 hex 命中
    //   （按序消费，同 req 可多条）即回对应 resp，未命中回 NO DATA 并记 replayMisses。
    //   txLog 保留全部发出帧，供「断言我方发出的每帧与规格逐字节一致」。
    this.replay = opts.replay || null;
    this.replayUsed = new Set();
    this.replayMisses = [];
    // ★ 2026-11-16 延迟最终响应（`7F xx 78` 挂起）能力 —— 验「78 只续等、绝不重发原帧」。
    //   delay78 = { nrcTimes: 2, frames: ['61A1 FF 00 00 00'], delayMs: 120, keepAliveNrc: 0x12 }
    //     · nrcTimes      本次请求总共回几次 `7F <sid> 78`（**含原请求那一次**）
    //     · frames        挂起结束后要「带出来」的帧（原样，`\r` 分隔多行）。
    //                     省略则用原请求的正常应答（`#respond` 的结果）
    //     · delayMs       最后一次应答的额外延迟（模拟 ECU 还在算；0/null = 不加）
    //     · keepAliveNrc  非空时，等待期间**保活帧自己的**应答改成 `7F 3E <code>`
    //                     （默认回正常的 `7E 00`）—— 用来验「保活自报 NRC 不算本请求失败」
    //   时序（nrcTimes=2，请求 2E…）：
    //     原请求 → 7F 2E 78 ；第 1 轮 3E00 → 7F 2E 78 ；第 2 轮 3E00 → 「3E 自己的应答」+「pending 帧」
    //   ⚠️ pending 帧**挂在后续某一帧的应答里**一起返还 —— 真车 ECU 处理完不会自己主动上总线，
    //      它是在收到下一帧时才把结果带出来。这正是「保活 + 扫描本轮所有帧」的前提。
    //   ⚠️ txLog 记录**每一次** TX 的原始字符串（含 AT 命令与业务帧），
    //      「原帧只出现 1 次」就是从这里数出来的。
    this.delay78 = opts.delay78 || null;
    this._d78 = null;                 // { sid, pending, nrcLeft, keepAliveNrc } —— 挂起中的原请求
    this._delayHint = 0;              // 下一次应答的额外延迟（ms），由 #uds 设置
    // ★ 2026-11-30 流控能力仿真（ADR-0004 回归）：
    //   · 'auto'（默认）——自动流控始终可用，保持既有用例与模拟车行为不变
    //   · 'pair'       ——只有匹配的自定义地址对才回连续帧；用于“模式 1 不生效”的适配器
    //   · 'none'       ——只有标准 Rx-8 自动规则可用；用于两条路径都失败的克隆
    //   stExt=false 时 ST 命令回 `?`（无 ST 扩展）。
    this.fcCapability = opts.fcCapability || 'auto';
    this.stExt = opts.stExt !== false;
    this.stFcPairs = [];              // [{ tx, rx }] 已配置的自定义流控地址对
    this.fcAt = { mode: 0, header: null };
    this.name = 'vLinker MS (模拟)';
  }

  // ---- PortLike ----
  write(data) {
    const cmd = String(data).replace(/\r/g, '').trim();
    this.txLog.push(cmd);
    this.txTimes.push(Date.now());
    setTimeout(() => {
      // ⚠️⚠️ 无论 #handle 返回什么，都**必须**回一个 prompt ——
      //    静默不回会让 elm.cmd 永远等不到 → enterSession 挂死 → 转圈停不下来
      //    （2026-10-17 实测「进模块一直转圈」）。宁可回 NO DATA，也不能不回。
      let out;
      try {
        out = this.#handle(cmd);
      } catch (e) {
        out = 'NO DATA';
      }
      if (out === null || out === undefined) out = 'NO DATA';
      // ★ 2026-11-16：延迟最终响应（delay78.delayMs）。#handle 已在本轮同步算出
      //   应答，这里只是把**回送时刻**推迟 —— 相当于 ECU 还在算。
      const extra = this._delayHint || 0;
      this._delayHint = 0;
      if (extra > 0) {
        setTimeout(() => this.#emitText(out), extra);
        return;
      }
      this.#emitText(out);
    }, this.latencyMs);
  }

  /** 把一段文本（含结尾 prompt）按字节推给上层（Elm327._feed 收 Uint8Array）。 */
  #emitText(out) {
    const s = out + '\r\r>';
    const u8 = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) u8[i] = s.charCodeAt(i) & 0xff;
    this.emit('data', u8);
  }
  close() { }

  // ---- 伪造 ELM327 ----
  #handle(cmd) {
    const up = cmd.toUpperCase().trim();
    if (this.rejectAt.includes(up)) return '?';        // 验「适配器不支持」路径
    if (up.startsWith('AT')) {
      if (up === 'ATZ') return 'ELM327 v2.3';
      if (up === 'ATI') return this.name;
      if (up === 'ATRV') return '12.6V';
      // ★ 2026-11-17：CAF 必须能被真的关掉 —— 关掉之后由**我方**拼 PCI（见 #txIsoTp）
      if (up.startsWith('ATCAF')) {
        const v = parseInt(cmd.slice(5), 10);
        if (v === 0 || v === 1) this.caf = v;
        return 'OK';
      }
      if (up.startsWith('ATSH')) { this.address.tx = parseInt(cmd.slice(4), 16) || 0x7E0; return 'OK'; }
      if (up.startsWith('ATCRA')) { this.address.rx = parseInt(cmd.slice(5), 16) || 0x7E8; return 'OK'; }
      if (up.startsWith('ATSP')) { this.at.protocol = +cmd.slice(4) || 6; return 'OK'; }
      if (up.startsWith('ATFCSH')) { this.fcAt.header = parseInt(cmd.slice(6), 16) || null; return 'OK'; }
      if (up.startsWith('ATFCSM')) {
        // 'none' 适配器对 FCSM1 回 OK 但内部仍是模式 0（只保留 Rx-8 自动规则）
        if (this.fcCapability !== 'none') this.fcAt.mode = +cmd.slice(6) || 0;
        return 'OK';
      }
      if (up.startsWith('ATFCSD')) {
        const n = cmd.slice(6).trim().split(/\s+/).filter(Boolean).length;
        return n >= 1 && n <= 5 ? 'OK' : '?';
      }
      if (up.startsWith('ATDPN')) return 'A6';
      if (up.startsWith('ATDP')) return 'AUTO, ISO 15765-4 (CAN 11/500)';
      return 'OK';
    }
    // ST 扩展（OBDLink/STN 命令集）：流控地址对与设备识别
    if (up.startsWith('ST')) {
      if (!this.stExt) return '?';
      if (up.startsWith('STCFCPC')) { this.stFcPairs = []; return 'OK'; }
      if (up.startsWith('STCFCPA')) {
        const m = up.match(/STCFCPA\s+([0-9A-F]+)\s*,?\s*([0-9A-F]+)/);
        if (!m) return '?';
        this.stFcPairs.push({ tx: parseInt(m[1], 16), rx: parseInt(m[2], 16) });
        return 'OK';
      }
      if (up.startsWith('STI')) return 'STN1170 v5.6.2';
      return 'OK';
    }
    // ★ 重放模式：非 AT 请求按脚本逐条回放用户日志应答（原文，不再伪造）
    if (this.replay) {
      const clean = cmd.replace(/[^0-9A-Fa-f]/g, '').toUpperCase();
      for (let i = 0; i < this.replay.length; i++) {
        if (this.replayUsed.has(i)) continue;
        const req = String(this.replay[i].req || '').replace(/[^0-9A-Fa-f]/g, '').toUpperCase();
        if (req === clean) {
          this.replayUsed.add(i);
          return String(this.replay[i].resp || '');
        }
      }
      this.replayMisses.push(clean);
      return 'NO DATA';
    }
    // ★ 2026-11-17：caf=0 时线上是**带 PCI 的原始帧**，必须先按 ISO-TP 重组再交给业务层。
    //   这不是「多此一举」：把 8 字节业务帧原样发出去时，首字节 0x2F 的高 nibble=2
    //   会被当成 CF —— 重组器会判「无首帧」，回 NO DATA。旧路径正是这样失败的（门禁 ⑧）。
    if (this.caf === 0) return this.#txIsoTp(cmd);
    return this.#dispatch(cmd);
  }

  /**
   * 把一条**业务载荷**（已剥 PCI）交给业务层：先问外部钩子，再走默认实现。
   *
   * ⚠️ caf=0（我们自己拼 PCI）时，钩子必须作用在**重组后的载荷**上，而不是线上帧。
   *    否则 `hooks.uds` 看到的是 `10223B…` 这种带 PCI 的首帧，既有测试里
   *    `cmd.startsWith('3B')` 这类判据会全部落空 —— 表现为「钩子根本没被调用」，
   *    看起来像客户端没发写帧，实际是 mock 的建模缺口。
   */
  #dispatch(payloadHex) {
    const hooked = this.hooks.uds ? this.hooks.uds(payloadHex) : undefined;
    if (hooked !== undefined && hooked !== null) return hooked;
    return this.#uds(payloadHex);
  }

  /**
   * TX 方向的 ISO-TP 模型（仅 `caf === 0`）。
   *
   * 语义（对应 `elm327.sendIsoTp`）：
   *   · `1x`（FF）→ 记下声明长度与已收字节，回一帧 FC（`30 <BS> <STmin>`）；
   *     若 fc.status 低 nibble = 2 → 立刻回 `32 …` 并**不再接受任何 CF**
   *     （客户端必须停发；硬发的 CF 一律丢）。
   *   · `2x`（CF）→ 校序号、拼字节；收满声明长度就把**业务载荷**交给 `#dispatch`，
   *     应答照常回（caf=0 时带 PCI）。
   *   · `0x`（SF）→ 按 PCI 长度位剥出载荷再交 `#dispatch`。**必须剥**：`06 3E 00`
   *     原样交给业务层，业务层会把 `0x06` 当 SID 解析（错帧）。
   *   · `3x`（FC）→ 现实中「客户端发 FC」不会出现；保持原样交 `#uds`，
   *     不做重组也不剥 PCI（改了零收益、只有回归风险）。
   *   · `blockSize > 0` 时，收满一个 block 就**异步推送**一帧 FC（真车 ECU 是
   *     主动上总线的），并把状态置为「等 FC」；此时收到 CF 一律丢帧并记
   *     `stats.txSegErrors` —— 这样「没等 FC 就硬发」必然失败，门禁才抓得到。
   *   · 序号错 / 缺首帧 / 长度不符 → 回 `NO DATA` + `txSegErrors++`。
   */
  #txIsoTp(hex) {
    const clean = String(hex || '').replace(/[^0-9A-Fa-f]/g, '').toUpperCase();
    if (!clean.length || clean.length % 2 !== 0) { this.stats.txSegErrors += 1; return 'NO DATA'; }
    const bytes = [];
    for (let i = 0; i < clean.length; i += 2) bytes.push(parseInt(clean.substr(i, 2), 16) & 0xff);
    this.txFrames.push(clean);
    const pci = bytes[0];
    const type = (pci >> 4) & 0x0f;

    // ── CF ──
    if (type === 0x2) {
      const seg = this._rxSeg;
      if (!seg) { this.stats.txSegErrors += 1; return 'NO DATA'; }        // 缺首帧
      if (seg.awaitFc) { this.stats.txSegErrors += 1; this._rxSeg = null; return 'NO DATA'; }
      if ((pci & 0x0f) !== seg.expectSeq) {                               // 序号错
        this.stats.txSegErrors += 1;
        this._rxSeg = null;
        return 'NO DATA';
      }
      seg.expectSeq = (seg.expectSeq + 1) & 0x0f;
      for (const b of bytes.slice(1)) seg.data.push(b);
      seg.cfCount += 1;
      if (seg.data.length >= seg.len) {
        const payload = seg.data.slice(0, seg.len);
        const hexPayload = payload.map((b) => b.toString(16).padStart(2, '0')).join('').toUpperCase();
        this._rxSeg = null;
        this.txPayloads.push(hexPayload);
        return this.#dispatch(hexPayload);                                // 交给业务层（钩子优先）
      }
      const bs = Number(this.fc.blockSize) || 0;
      if (bs > 0 && seg.cfCount > 0 && seg.cfCount % bs === 0) {
        seg.awaitFc = true;
        this.#scheduleFc();
      }
      return '';
    }

    // ── FF ──
    if (type === 0x1) {
      const len = ((pci & 0x0f) << 8) | (bytes[1] | 0);
      if (len <= 0 || len > 0x0fff) { this.stats.txSegErrors += 1; return 'NO DATA'; }
      const data = bytes.slice(2);
      // 溢出：先回 FC 0x32，然后**不接受任何 CF**（客户端应停发）
      if ((Number(this.fc.status) & 0x0f) === 2) {
        this._rxSeg = null;
        return this.#flowControlFrame();
      }
      if (data.length >= len) {                                           // 畸形 SF-in-FF：直接完成
        const payload = data.slice(0, len);
        const hexPayload = payload.map((b) => b.toString(16).padStart(2, '0')).join('').toUpperCase();
        this._rxSeg = null;
        this.txPayloads.push(hexPayload);
        return this.#dispatch(hexPayload);
      }
      this._rxSeg = { len, data, expectSeq: 1, cfCount: 0, awaitFc: false };
      return this.#flowControlFrame();
    }

    // ── SF（0x0）──
    if (type === 0x0) {
      // `0L <L 字节载荷>`：**必须剥 PCI**。把 `06 3E 00` 原样交给业务层，
      // 业务层会把 0x06 当 SID 解析 —— 那是最难查的一类错帧（能解析、但答非所问）。
      const len = pci & 0x0f;
      if (len <= 0 || len > MAX_SF_PAYLOAD || bytes.length < 1 + len) {
        this.stats.txSegErrors += 1;
        return 'NO DATA';
      }
      const hexPayload = bytes.slice(1, 1 + len)
        .map((b) => b.toString(16).padStart(2, '0')).join('').toUpperCase();
      return this.#dispatch(hexPayload);
    }

    // ── FC（0x3）：现实中不会由客户端发出，保持原样交给业务层 ──
    return this.#uds(clean);
  }

  /** 组一帧 FC 原文：`<CAN ID> 30|status <BS> <STmin>`。 */
  #flowControlFrame() {
    // ⚠️ FC 是**接收方**在总线上发的 3 字节帧，`ATCAF0` 下适配器原样打印（`7e8 30 00 00`），
    //    前面**没有** SF 的 PCI 长度字节 —— 别走 #frame（它会给 payload 加 `0N`）。
    const id = this.address.rx.toString(16).padStart(this.address.rx > 0x7ff ? 8 : 3, '0');
    const b = (v) => (Number(v) & 0xff).toString(16).padStart(2, '0');
    return [
      id,
      b(0x30 | (Number(this.fc.status) & 0x0f)),
      b(Number(this.fc.blockSize) || 0),
      b(Number(this.fc.stMin) || 0),
    ].join(' ');
  }

  /** 异步推送一帧 FC（模拟 ECU 主动上总线），并把「等 FC」状态解除。 */
  #scheduleFc() {
    setTimeout(() => {
      const seg = this._rxSeg;
      if (!seg || !seg.awaitFc) return;
      seg.awaitFc = false;
      seg.cfCount = 0;
      this.#emitText(this.#flowControlFrame());
    }, Number(this.fcDelayMs) || 5);
  }

  // ---- 伪造 UDS/KWP ----
  /**
   * 78（responsePending）延迟最终响应的状态机 —— 包在 `#respond` 外面。
   *
   * 语义（对应 coder.uds 的续等循环）：
   *   1. 原请求首次到达 → 先回 `7F <sid> 78`，把**要带出来的帧**存进 `_d78.pending`
   *   2. 之后每收到一帧（任意命令）：若 `nrcLeft > 0` 再回一个 78，否则
   *      回「本帧自己的正常应答」+ `\r` + `pending` 各帧，然后清空
   *   3. `pending` 一旦取走就清空 `_d78`，后续 3E 回到普通的 `7E 00` 应答
   *
   * ⚠️ 原请求**只被记账一次**：`_d78` 非空期间同一 sid 的原请求不会再次进入这里
   *    （真车也不会因为我们重发就重新受理）。所以 txLog 里原帧出现几次，
   *    就证明我们发了几次 —— 这是「78 不重发」断言的观测点。
   */
  #uds(hex) {
    const clean = String(hex || '').replace(/\s+/g, '').toUpperCase();
    const sid = parseInt(clean.slice(0, 2), 16);
    const d78 = this.delay78;
    // ── 挂起中：每收一帧先消化一次 78，最后一次把 pending 帧随本轮应答带出 ──
    if (this._d78) {
      if (this._d78.nrcLeft > 0) {
        this._d78.nrcLeft -= 1;
        this.stats.nrc78++;
        return this.#frame([0x7F, this._d78.sid, 0x78]);
      }
      const pend = this._d78.pending || [];
      const kaNrc = this._d78.keepAliveNrc;
      this._d78 = null;
      this._delayHint = Number(d78?.delayMs) > 0 ? Number(d78.delayMs) : 0;
      // 本帧自己的应答：保活帧可被要求回 NRC（验「保活自报 NRC 不算本请求失败」）
      const own = (sid === 0x3E && kaNrc != null)
        ? this.#frame([0x7F, 0x3E, Number(kaNrc) & 0xff])
        : this.#respond(clean);
      const parts = [own, ...pend].filter((x) => x !== '' && x != null);
      return parts.length ? parts.join('\r') : 'NO DATA';
    }
    const out = this.#respond(clean);
    // ── 原请求首次进入挂起状态 ──
    if (d78 && Number(d78.nrcTimes) > 0 && sid !== 0x3E && Number.isFinite(sid)) {
      const frames = Array.isArray(d78.frames) && d78.frames.length
        ? d78.frames.map((f) => String(f))
        : [out];
      this._d78 = {
        sid,
        pending: frames.filter((f) => f !== '' && f != null),
        nrcLeft: Number(d78.nrcTimes) - 1,
        keepAliveNrc: d78.keepAliveNrc,
      };
      this.stats.nrc78++;
      return this.#frame([0x7F, sid, 0x78]);
    }
    return out;
  }

  // ---- 伪造 UDS/KWP 的默认应答 ----
  #respond(hex) {
    const clean = hex.replace(/\s+/g, '').toUpperCase();
    const bytes = [];
    for (let i = 0; i < clean.length; i += 2) bytes.push(parseInt(clean.substr(i, 2), 16));
    if (!bytes.length) return 'NO DATA';
    const sid = bytes[0];

    // ── 识别链：identText **只回在 0x9F**（DSN/变体名载体，自动选变体用）──
    //   2026-11-06 用户实测：全 1A xx 同回 identText → 版本信息 16 条全同值；
    //   其余 1A xx 走下方 IDENT canned 值（每条各自的真实形态）——实车每条本就不同。
    if (sid === 0x1A && this.identText && (bytes[1] ?? 0x9F) === 0x9F
        && (this.identTextTx == null || this.identTextTx === this.address.tx)) {
      const asc = [...this.identText].map((c) => c.charCodeAt(0) & 0xff);
      return this.#frame([0x5A, bytes[1] ?? 0x9F, ...asc]);
    }

    // ── 地址拓扑（真车只有装了的 ECU 才应答）──
    const ecu = this.ecus ? this.ecus[this.address.tx] : null;
    if (this.ecus && this.strictAddress && !ecu) return '';   // 这个 tx 上没有模块
    if (ecu && ecu.noIdent1A && sid === 0x1A) return '';       // ★ KWP 识别静默（IC 类）
    if (ecu && ecu.nrcAll) {
      // ★ 只回 NRC 的 ECU（真车 0x7F1 形态：22 14 09→7F 22 12、1A xx→7F 1A 11、10 89→7F 10 12）
      //   —— 该地址有 ECU 但身份不符，探测判定必须 nrc-reject，不算候选。
      return this.#frame([0x7F, sid, 0x12]);
    }
    if (ecu) {
      // 协议族不匹配 → 服务不支持（真车就是这样回 NRC 0x11）
      const kwpSids = [0x21, 0x3B, 0x17, 0x1A];
      const udsSids = [0x22, 0x2E, 0x27, 0x2F, 0x19, 0x18, 0x14];
      if (ecu.kwp === true && udsSids.includes(sid) && sid !== 0x14) {
        return this.#frame([0x7F, sid, 0x11]);
      }
      if (ecu.kwp === false && kwpSids.includes(sid) && sid !== 0x1A) {
        return this.#frame([0x7F, sid, 0x11]);
      }
      // 1A9F 回该模块自己的 DSN（用于身份验证/探测归属）
      if (sid === 0x1A && bytes[1] === 0x9F && ecu.dsn) {
        const asc = [...ecu.dsn].map((c) => c.charCodeAt(0) & 0xff);
        return this.#frame([0x5A, 0x9F, ...asc]);
      }
    }
    // ★ 身份帧 1A9B（cat=0x60 模板，绑定后身份裁决用）：拓扑内 ECU 回自身系统名；
    //   未列地址（模拟车按真车拓扑「任意探测地址应答」）回当前模块识别串 identText。
    //   ⚠️ 绝不落到下面 0x1A 的通用 '--' 占位 —— 占位不是身份串，会被身份裁决误读。
    if (sid === 0x1A && bytes[1] === 0x9B) {
      const t = (ecu && (ecu.sysName || ecu.name || ecu.dsn)) || this.identText || '';
      if (!t) return '';
      return this.#frame([0x5A, 0x9B, ...[...t].map((c) => c.charCodeAt(0) & 0xff)]);
    }

    // 注入故障
    const lidKey = bytes.length > 1 ? bytes[1] : 0;
    const f = this.fail[lidKey];
    if (f === 'empty') return '';                       // 无应答
    if (f === 'nrc') return this.#frame([0x7F, sid, 0x31]);
    if (typeof f === 'number') return this.#frame([0x7F, sid, f]);

    switch (sid) {
      case 0x10:   // SessionControl
        return this.#frame([0x50, bytes[1], 0x00, 0x32, 0x01, 0xF4]);
      case 0x3E:   // TesterPresent
        return this.#frame([0x7E, bytes[1]]);
      case 0x1A: { // ReadECUIdentification —— 真实应答是 **ASCII 字符串**（零件号/版本号），
        // 不是随机二进制。此前 mock 造 32 字节假块 → 界面全是乱码（2026-10-16 实测）。
        const kid = bytes.length >= 3 ? ((bytes[1] << 8) | bytes[2]) : bytes[1];
        // ★ 块语义（RE-FLOWSPEC §3.2.3）：1A <LID8> 也作编码块读（5A <LID8> <block>）。
        //   已注入/已写入的块优先返回块数据，否则回识别文本 —— 写入回读（1a/2e 记录）才闭环。
        if (this.blocks[kid]) {
          const blk = this.blocks[kid];
          return this.#frame([0x5A, kid, ...blk]);
        }
        const IDENT = {
          0x9F: '5A9F' + asciiHex(SIM_VIN.slice(0, 11)), // 5A 9F "<VIN 前 11 位>"（DSN，与 VIN 同源）
          0x90: '5A90' + asciiHex(SIM_VIN),              // 1A 90=VIN（真车同款）
          0x87: '5A873030303030303030303030',   // 5A 87 "000000000000"（序列号）
          0x84: '5A843939313634363030313030',   // 5A 84 "99164600100"（零件号）
          0x91: '5A913030303030303030303030',   // 5A 91 "000000000000"（图号）
          0x92: '5A923939313634363030313030',   // 5A 92 "99164600100"（硬件号）
          0x93: '5A933035',                     // 5A 93 "05"（硬件版本）
          0x94: '5A943939313634363030313030',   // 5A 94 "99164600100"（软件号）
          0x95: '5A9531322E322E31',             // 5A 95 "12.2.1"（软件版本）
          0x96: '5A963030303030303030303030',   // 5A 96 "000000000000"（认证号）
          0x97: '5A97393931',                   // 5A 97 "991"（ECU ISO 码）
          0x9A: '5A9A426F736368',               // 5A 9A "Bosch"（系统供应商）
        };
        const hex = IDENT[kid] || '5A' + kid.toString(16).padStart(2, '0') + '2D2D';  // "--"
        return this.#frame(Array.from({length: hex.length/2}, (_, i) => parseInt(hex.substr(i*2,2),16)));
      }
      case 0x21:   // ReadDataByLID（9X7 的 LID>=0x100 走 2 字节 BE）
      case 0x22: { // ReadDataByIdentifier
        const idLen = sid === 0x22 || bytes.length >= 3 ? 2 : 1;
        const id = bytes.slice(1, 1 + idLen);
        const did = ((id[0] || 0) << 8) | (id[1] || 0);
        // ★ wire 级：22 14 09=VO 读（探测）/ 22 11 02 · 22 07 05=识别读（探测后取文本）
        if (sid === 0x22 && did === 0x1409) {
          if (ecu && ecu.vo === false) return '';               // 静默模块
          const vo = [...'VO000001'].map((c) => c.charCodeAt(0) & 0xff);
          return this.#frame([0x62, 0x14, 0x09, ...vo]);
        }
        // ★ 0x1102=**车级商品名**（GetVehicleNameID strcmp 对 trim 名，强证据）——所有 ECU 同答车名；
        //   0x0705=模块识别文本（探测归属用）。旧建模把模块名塞进 0x1102 是错的。
        if (sid === 0x22 && did === 0x1102) {
          const t = (this.ecus && this.ecus.vehicleName) || SIM_VEHICLE_NAME;
          return this.#frame([0x62, id[0], id[1], ...[...t].map((c) => c.charCodeAt(0) & 0xff)]);
        }
        // KWP 车名正路：21 51 与 UDS 22 11 02 同源回当前模拟车商品名，
        // 供自动搜索在已判 KWP 时跳过 22 服务请求后仍能完成车型匹配。
        if (sid === 0x21 && bytes[1] === 0x51) {
          const t = (this.ecus && this.ecus.vehicleName) || SIM_VEHICLE_NAME;
          return this.#frame([0x61, 0x51, ...[...t].map((c) => c.charCodeAt(0) & 0xff)]);
        }
        if (sid === 0x22 && did === 0x0705) {
          // ★ 模块识别文本（探测归属用）：目标地址（identTextTx=族中位）回 identText，
          //   否则回该 ECU 自己的 ident22（真车每模块各回各的）。
          const atTarget = this.identText && (this.identTextTx == null || this.identTextTx === this.address.tx);
          const t = (ecu && (ecu.ident22b || ecu.ident22)) || (atTarget ? this.identText : '');
          if (!t) return '';
          return this.#frame([0x62, id[0], id[1], ...[...t].map((c) => c.charCodeAt(0) & 0xff)]);
        }
        // ★ 身份帧 22F19E 回 ODX 文件标识（cat=0x60 模板身份帧）：拓扑内 ECU 回
        //   odxIdent/dsn；未列地址回当前模块识别串 identText（与 1A9B 同源）。
        //   无身份串 → NO DATA（不造随机块/占位，避免污染身份裁决）。
        if (sid === 0x22 && did === 0xF19E) {
          const t = (ecu && (ecu.odxIdent || ecu.dsn)) || this.identText || '';
          if (!t) return '';
          return this.#frame([0x62, 0xF1, 0x9E, ...[...t].map((c) => c.charCodeAt(0) & 0xff)]);
        }
        // ★ 身份帧 22F1A2：模拟模式返回当前模块 DSN / 识别串，走与真车相同的
        //   identityAdjudicate 裁决。不能落入 #readBlock 造编码块——那会让身份
        //   变成可打印乱码并按 fail-closed 拒绝加载模块。
        if (sid === 0x22 && did === 0xF1A2) {
          const injected = this.blocks[0xF1A2];
          if (injected) return this.#frame([0x62, 0xF1, 0xA2, ...injected]);
          const atTarget = this.identText
            && (this.identTextTx == null || this.identTextTx === this.address.tx);
          const t = (atTarget ? this.identText : '')
            || (ecu && (ecu.ident22a2 || ecu.dsn))
            || '';
          if (!t) return '';
          return this.#frame([0x62, 0xF1, 0xA2, ...[...t].map((c) => c.charCodeAt(0) & 0xff)]);
        }
        const data = this.#readBlock(id, sid);
        return this.#frame([sid + 0x40, ...id, ...data]);
      }
      case 0x3B:   // WriteDataByLID
      case 0x2E: { // WriteDataByIdentifier
        const idLen = sid === 0x2E ? 2 : (Number(this.writeIdWidths['3b']) || 1);
        const id = bytes.slice(1, 1 + idLen);
        const data = bytes.slice(1 + idLen);
        const wireKey = id.reduce((a, b) => a * 256 + b, 0);
        const aliasKey = sid === 0x3B ? this.writeAliases[`3b:${wireKey}`] : undefined;
        const key = Number.isInteger(aliasKey) ? aliasKey : wireKey;
        this.stats.writes++;
        // 严格模式：ECU 可以拒写（验证「写入失败」这条路径，不是「回读不一致」）
        if (this.writeVerify && !this.writeVerify(key, data)) {
          this.stats.writeRejects++;
          return this.#frame([0x7F, sid, 0x72]);   // generalProgrammingFailure
        }
        this.blocks[key] = Uint8Array.from(data);
        return this.#frame([sid + 0x40, ...id]);
      }
      case 0x27:   // SecurityAccess
        if (bytes[1] % 2 === 1) {
          // 取 seed
          this.lastSeed = Uint8Array.from(this.seedBytes);
          return this.#frame([0x67, bytes[1], ...this.seedBytes]);
        }
        // 发 key —— 严格模式（keyVerifier）下**逐字节校验**，不对回 NRC 0x35
        if (this.keyVerifier) {
          this.stats.keyTries++;
          const want = this.keyVerifier(this.lastSeed || new Uint8Array(0), bytes[1] - 1);
          const got = bytes.slice(2);
          let same = !!want && want.length === got.length;
          if (same) for (let i = 0; i < got.length; i++) if (got[i] !== want[i]) { same = false; break; }
          if (!same) {
            this.stats.keyRejects++;
            return this.#frame([0x7F, 0x27, 0x35]);   // invalidKey
          }
        }
        return this.#frame([0x67, bytes[1]]);
      case 0x17: { // SecAccess(KWP)：seed=17 00 00 / key=17 40 <key>
        if (bytes[1] === 0x40 && this.kwpSeedBytes) {
          if (this.keyVerifier) {
            this.stats.keyTries++;
            const want = this.keyVerifier(this.lastSeed || new Uint8Array(0), 0);
            const got = bytes.slice(2);
            let same = !!want && want.length === got.length;
            if (same) for (let i = 0; i < got.length; i++) if (got[i] !== want[i]) { same = false; break; }
            if (!same) {
              this.stats.keyRejects++;
              return this.#frame([0x7F, 0x17, 0x35]);
            }
          }
          return this.#frame([0x57, 0x40]);
        }
        if (this.kwpSeedBytes && bytes[1] === 0x00) {
          this.lastSeed = Uint8Array.from(this.kwpSeedBytes);
          return this.#frame([0x57, ...this.kwpSeedBytes]);
        }
        return this.#frame([0x57, bytes[1]]);
      }
      case 0x31: { // RoutineControl
        this.stats.routineCalls++;
        // 严格模式：前 N 次例程请求回 NRC 0x78（响应待定）。
        //   ⚠️ **不限 subFunc** —— 真实 ECU 的 `31 03`（查结果）同样会 pending，
        //      只让 0x01 挂起会掩盖「跟随轮询里 31 03 自己也要重试」这一点。
        //   （想单独验「stop 不轮询」时，靠 runRoutine 的 subFunc===0x02 短路即可。）
        if (this.routinePending > 0) {
          this.routinePending--;
          this.stats.nrc78++;
          return this.#frame([0x7F, 0x31, 0x78]);
        }
        return this.#frame([0x71, bytes[1], bytes[2], bytes[3], 0x00]);
      }
      case 0x2F:   // IOControl
        return this.#frame([0x6F, bytes[1], bytes[2], bytes[3], ...(bytes.slice(4))]);
      case 0x19:   // ReadDTC
        return this.#frame([0x59, bytes[1], 0x08, 0x01, 0x23, 0x45, 0x2F]);
      case 0x18:
        return this.#frame([0x58, bytes[1]]);
      case 0x14:   // ClearDTC
        return this.#frame([0x54]);
      case 0x11:   // ECUReset
        return this.#frame([0x51, bytes[1]]);
      case 0x81:   // KWP StartCommunication (老代 81 快初始化)
        return this.#frame([0xC1]);
      case 0x30:
      case 0x32:
      case 0x33:
        return this.#frame([sid + 0x40, ...(bytes.slice(1, 3))]);
      default:
        return this.#frame([0x7F, sid, 0x11]);   // 服务不支持
    }
  }

  /** 取编码块：优先用注入的，否则造一份结构正确的假数据 */
  #readBlock(id, sid) {
    const key = id.reduce((a, b) => a * 256 + b, 0);
    // VIN（0xF190）造真实值，否则「读 VIN→定车型」链路测不了
    if (key === 0xF190) {
      return Uint8Array.from([...SIM_VIN].map((c) => c.charCodeAt(0)));
    }
    // ★ 商品名/trim 名（参考诊断仪 22 11 02 应答=名字文本，GetVehicleNameID strcmp 入参）
    //   —— 与 SIM_VIN 同源：991 VIN 必须回 991 名表条目，不能回 982 的 718 商品名。
    if (key === 0x1102) {
      return Uint8Array.from([...SIM_VEHICLE_NAME].map((c) => c.charCodeAt(0)));
    }
    // 平台/车辆 ID 附加读（0x140A）—— 同一份车名（真车格式留日志观察）
    if (key === 0x140A) {
      return Uint8Array.from([...SIM_VEHICLE_NAME].map((c) => c.charCodeAt(0)));
    }
    if (this.blocks[key]) return this.blocks[key];
    // 造 32 字节假块，bit 模式按 lid 分布，看起来像真的
    const n = 32;
    const b = new Uint8Array(n);
    let seed = key * 2654435761 % 251;
    for (let i = 0; i < n; i++) {
      seed = (seed * 31 + 7) & 0xff;
      b[i] = seed;
    }
    this.blocks[key] = b;
    return b;
  }

  /**
   * 打 ISO-TP 帧 —— 字节之间**必须空格分隔**（parseResp 按空白切 token）。
   * 单帧 ≤7 字节；更长走首帧 + 连续帧。
   */
  /** 当前流控配置能否让接收方继续发连续帧（ADR-0004 的三种适配器能力）。 */
  #fcAvailable() {
    const autoRule = () => this.address.rx - this.address.tx === 8;
    if (this.fcCapability === 'auto') return true;
    if (this.fcCapability === 'none') return autoRule();
    // 'pair'：模式 1 被忽略；有地址对按表匹配，无地址对回到 Rx-8 自动规则
    if (this.stFcPairs.length) {
      return this.stFcPairs.some((p) => p.tx === this.address.tx && p.rx === this.address.rx);
    }
    return autoRule();
  }

  /** 截断应答：只返回首帧原文（与真车“无 FC 时 ECU 不再发连续帧”一致）。 */
  #truncateFirstFrame(payload) {
    const id = this.address.rx.toString(16).padStart(this.address.rx > 0x7ff ? 8 : 3, '0');
    const b = (v) => (v & 0xff).toString(16).padStart(2, '0');
    const ff = [0x10 | ((payload.length >> 8) & 0x0f), payload.length & 0xff, ...payload.slice(0, 6)];
    return id + ' ' + ff.map(b).join(' ');
  }

  #frame(payload) {
    // 11-bit 用 3 位 CAN ID、29-bit 用 8 位 —— 与真车 ELM 的输出一致
    const id = this.address.rx.toString(16).padStart(this.address.rx > 0x7ff ? 8 : 3, '0');
    const b = (v) => (v & 0xff).toString(16).padStart(2, '0');
    const line = (arr) => id + ' ' + arr.map(b).join(' ');
    // 多帧应答但适配器流控配置不足以让 ECU 继续发：只回首帧（不伪造完整载荷）。
    if (payload.length > 7 && !this.#fcAvailable()) return this.#truncateFirstFrame(payload);
    // ★ 真车 ATCAF1：适配器已剥离 PCI、自行重组，输出是「每行 ≤7 字节的纯数据」。
    //   这正是 2026-10-29 审计 P0-1 的场景：旧解析器会把数据首字节当 PCI。
    if (this.caf === 1) {
      if (!payload.length) return '';
      const rows = [];
      for (let i = 0; i < payload.length; i += 7) rows.push(line(payload.slice(i, i + 7)));
      return rows.join('\r');
    }
    if (payload.length <= 7) {
      return line([payload.length, ...payload]);
    }
    const lines = [line([0x10 | ((payload.length >> 8) & 0x0f), payload.length & 0xff,
                        ...payload.slice(0, 6)])];
    let idx = 1, p = 6;
    while (p < payload.length) {
      lines.push(line([0x20 | (idx & 0x0f), ...payload.slice(p, p + 7)]));
      p += 7; idx++;
    }
    return lines.join('\r');
  }
}

/** 造一个默认的模拟适配器（可指定故障注入） */
export function makeMock(opts) {
  return new MockAdapter(opts);
}
