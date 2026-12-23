/**
 * link-doctor.js — 连接自检（多通道：按「平台 × 接头类型」分流）。
 *
 * 目的：上车前把链路的**每一层**都验一遍，失败时明确指出卡在哪。
 *       不做任何写操作。
 *
 * 分层（任何一层断了都要能报出来；L1/L2 按通道分流，L3-L5 通道无关）：
 *   L1  配件可见        mfi→EA 配件(MfiPort.list)；bt→蓝牙发现(BtPort.discover)
 *   L2  会话打开        mfi→EA session(MfiPort.connect)；bt→蓝牙连接(BtPort.connect)
 *   L3  ELM327 活着     ATI 回 ELM327
 *   L4  协议锁定        ATSP6 + 0100/0902 有实质应答
 *   L5  模块可达        KWP 1A9F 对某个地址有响应
 *
 * 通道分流（2026-11-18，安卓实测 bug 修复）：
 *   iOS × vLinker/自动   → MFi（EA，MfiSerial 只允许出现在这条路径）
 *   iOS × ELM327/OBDKey → 蓝牙 BLE（非 MFi 分流；不可用给明确提示，不抛裸插件错误）
 *   安卓 × 任意          → 蓝牙 SPP/BLE —— **安卓任何路径不得触达 MfiSerial**（守卫见 mfi-port.js）
 *
 * 2026-10 实测教训（全部在本文件里固化）：
 *   · ATSP0 自动探测必失败 → 用 ATSP6 显式锁定
 *   · ATSH7DF 才是 OBD 功能寻址；ATSH000 发进空气
 *   · rx ≠ tx+8（网关 710/77A）
 *   · 保时捷走 KWP 1A 9F/95/93，不是 UDS 22
 *   · 7F 是负响应(NRC)不算数据；62/5A 才是正响应
 *   · 命令间 120ms 间隔，否则 SEARCHING→STOPPED
 */

import { MfiPort } from './mfi-port.js';
import { BtPort } from './bt-port.js';
import {
  detectPlatform, pickChannel, channelLabel, fixHint,
  TransportClosedError, isTransportClosedError,
} from './port-channel.js';
import { Elm327 } from './elm327.js';
import { parseRespCaf1 } from './coder.js';
import { parseAdapterVoltage } from './adapter-voltage.js';

// 保时捷 981 已知地址 —— 6 条 proven（参考诊断仪 锚点验证，见 ECU-ADDRESSING-20261019.md §2）
export const KNOWN_ADDRS = [
  { name: 'Gateway 网关', tx: 0x710, rx: 0x77A, note: '实测 710/77A，rx≠tx+8' },
  { name: 'DME 发动机',   tx: 0x7E0, rx: 0x7E8, note: '实测 7E0/7E8' },
  { name: 'PDC 驻车',     tx: 0x7CF, rx: 0x7D7, note: '参考诊断仪 proven' },
  { name: 'PASM 悬架',    tx: 0x7D0, rx: 0x7D8, note: '参考诊断仪 proven' },
  { name: '前端电子',     tx: 0x7D1, rx: 0x7D9, note: '参考诊断仪 proven BCM_vorne' },
  { name: '后端电子',     tx: 0x74F, rx: 0x757, note: '参考诊断仪 proven BCM_hinten' },
];

// 识别探针：KWP + UDS 双栈（参考诊断仪 主力是 UDS 22，GAG 2050 条 vs KWP 1A 只 55 条）
// 判定放宽：正响应 OR 负响应(7F) 都算「模块在」—— 7F=模块活着但不支持该服务
export const KWP_PROBES = [
  { hex: '1A9F', label: 'DSN',         positive: '5A9F' },
  { hex: '1A95', label: '软件版本',     positive: '5A95' },
  { hex: '1A93', label: '硬件版本',     positive: '5A93' },
  { hex: '1A87', label: '零件号',       positive: '5A87' },
];
export const UDS_PROBES = [
  { hex: '22F190', label: 'VIN',       positive: '62F190' },
  { hex: '22F187', label: '零件号',     positive: '62F187' },
  { hex: '22F189', label: '软件版本',   positive: '62F189' },
  { hex: '22F180', label: 'BootSW',    positive: '62F180' },
];

export class LinkDoctor {
  /**
   * opts: { adapterKind?: 'auto'|'vlinker'|'elm'|'obdkey', platform?: 'ios'|'android'|'web',
   *         channel?: 'mfi'|'bt', adapters?: { mfi, bt },
   *         pickDevice?: (devices)=>Promise<device|null> } —— adapters/pickDevice 是测试缝；
   *         pickDevice 是「已配对设备列表手动点选」UI 钩子（app.js 实现弹窗）。
   */
  constructor(opts = {}) {
    this.steps = [];
    this.port = null;
    this.elm = null;
    this.onPortClosed = null;
    this.transportClosed = false;
    this._portCloseSeen = false;
    this._closing = false;
    this.onStep = null;
    this.identityBootstrap = null;
    this.adapterVoltage = null;
    this.adapterKind = opts.adapterKind || 'auto';
    this.platform = opts.platform || detectPlatform();
    this.channel = opts.channel || null;   // null = 按「平台 × 接头类型」自动分流
    this.adapters = opts.adapters || { mfi: MfiPort, bt: BtPort };
    this.pickDevice = opts.pickDevice || null;   // 已配对设备手动点选 UI 钩子
  }

  _ok(id, title, detail) {
    const s = { id, title, ok: true, detail };
    this.steps.push(s);
    if (this.onStep) this.onStep(s);
    return s;
  }
  _fail(id, title, detail, fix) {
    const s = { id, title, ok: false, detail, fix };
    this.steps.push(s);
    if (this.onStep) this.onStep(s);
    return s;
  }

  _attachPortLifecycle(port) {
    if (!port || typeof port.on !== 'function') return;
    port.on('closed', (e) => {
      if (this._closing || this._portCloseSeen) return;
      this._portCloseSeen = true;
      this.transportClosed = true;
      const err = isTransportClosedError(e)
        ? e
        : new TransportClosedError(
          '传输连接已断开' + (e?.message ? '：' + e.message : ''),
          '请返回首页重新执行「连接自检」。', e instanceof Error ? e : null);
      this.onPortClosed?.(err);
    });
  }

  /** 通道分流：'mfi' | 'bt'（接头类型选择直接决定通道） */
  _resolveChannel() {
    return this.channel || pickChannel({ platform: this.platform, adapterKind: this.adapterKind });
  }

  /** L1 —— 配件可见（mfi→EA 配件；bt→蓝牙发现） */
  async checkAccessory() {
    const ch = this._resolveChannel();
    this.channel = ch;
    // ★ 平台守卫断言：安卓任何路径不得触达 MfiSerial（双保险，mfi-port.js 内另有 guardMfi）
    if (this.platform === 'android' && ch === 'mfi') {
      this._fail('L1', '通道分流', '安卓平台不走 MFi（MFi 是苹果外部配件协议）',
        fixHint('bt', 'android', 'L1'));
      return null;
    }
    if (ch === 'mfi') {
      let devices = [];
      try {
        devices = await this.adapters.mfi.list();
      } catch (e) {
        this._fail('L1', 'EA 配件', String(e?.message || e),
          e?.fix || fixHint('mfi', this.platform, 'L1'));
        return null;
      }
      const vlink = devices.find((d) =>
        /vlink/i.test(d.name || '') || /vlink/i.test(d.model || '')) || devices[0];
      if (!vlink) {
        this._fail('L1', 'EA 配件', `发现 ${devices.length} 个配件，无 vLinker`,
          fixHint('mfi', this.platform, 'L1'));
        return null;
      }
      this._ok('L1', 'EA 配件',
        `${vlink.name} · SN ${vlink.serial} · 协议 ${JSON.stringify(vlink.protocolStrings)}`);
      return vlink;
    }
    // bt 通道：只从**已配对**设备里选（2026-11-18 安卓实测：禁用周边扫描）——
    // 记住的设备直连 → 否则弹列表手动点选（pickDevice）→ 兜底唯一设备。
    try {
      const found = await this.adapters.bt.discover({
        platform: this.platform, adapterKind: this.adapterKind,
      });
      if (!found.devices.length) {
        this._fail('L1', '蓝牙发现', '没有已配对的蓝牙设备',
          '先到系统蓝牙设置里配对接头（如 OBDLink），配对好再回来点「连接自检」。发现只列已配对设备，不扫周围。');
        return null;
      }
      let chosen = null;
      let how = '';
      if (found.engine === 'ble') {
        // BLE：记住的设备直连（getDevices）/ 系统选择器手动点选（与安卓同 UX，禁盲连第一个）
        chosen = found.devices[0] || null;
        how = found.how === 'remembered' ? '记住的设备直连' : '系统选择器（手动点选）';
      } else {
        const remembered = this.adapters.bt.getRememberedDevice?.() || null;
        if (remembered && found.devices.some((d) => d.address === remembered.address)) {
          chosen = found.devices.find((d) => d.address === remembered.address);
          how = '记住的设备直连';
        } else if (typeof this.pickDevice === 'function') {
          chosen = (await this.pickDevice(found.devices)) || null;
          how = '手动点选';
        } else if (found.devices.length === 1) {
          chosen = found.devices[0];
          how = '唯一已配对设备';
        }
      }
      if (!chosen) {
        this._fail('L1', '蓝牙发现', `已配对 ${found.devices.length} 个设备，未选择接头`,
          '请在已配对设备列表里点选接头（名称+MAC）；选过一次会记住，下次直连。');
        return null;
      }
      this.adapters.bt.rememberDevice?.(chosen);
      chosen.engine = chosen.engine || found.engine;
      this.selectedDevice = chosen;
      this._ok('L1', '蓝牙发现',
        `${chosen.name} · ${chosen.address} · ${how} · 通道 ${found.engine === 'spp' ? '经典蓝牙 SPP' : 'BLE'}`);
      return chosen;
    } catch (e) {
      this._fail('L1', '蓝牙发现', String(e?.message || e),
        e?.fix || fixHint('bt', this.platform, 'L1'));
      return null;
    }
  }

  /** L2 —— 会话打开（mfi→EA session；bt→蓝牙连接） */
  async openSession(device) {
    if (!device) {
      this._fail('L2', '会话', '未选择设备', fixHint('bt', this.platform, 'L2'));
      return false;
    }
    const ch = this.channel || this._resolveChannel();
    this.transportClosed = false;
    this._portCloseSeen = false;
    this._closing = false;
    if (ch === 'mfi') {
      const proto = (device.protocolStrings || [])[0] || null;
      this.port = new this.adapters.mfi({
        connectionId: device.connectionId,
        protocol: proto,
        name: device.name,
      });
      this._attachPortLifecycle(this.port);
      try {
        await this.port.connect();
      } catch (e) {
        this._fail('L2', 'EA 会话', String(e?.message || e),
          e?.fix || fixHint('mfi', this.platform, 'L2'));
        return false;
      }
      this.elm = new Elm327(this.port);
      this._ok('L2', 'EA 会话', `已打开，协议串 ${proto}`);
      return true;
    }
    this.port = new this.adapters.bt({
      engine: device.engine || (this.platform === 'android' ? 'spp' : 'ble'),
      device,
      platform: this.platform,
    });
    this._attachPortLifecycle(this.port);
    try {
      await this.port.connect();
    } catch (e) {
      this._fail('L2', '蓝牙会话', String(e?.message || e),
        e?.fix || fixHint('bt', this.platform, 'L2'));
      return false;
    }
    this.elm = new Elm327(this.port);
    this._ok('L2', '蓝牙会话',
      `已打开（${this.port.engineKind === 'spp' ? '经典蓝牙 SPP' : 'BLE'}），${channelLabel(ch)}通道`);
    return true;
  }

  /** L3 —— ELM327 活着 */
  async checkElm() {
    const id = await this.elm.cmd('ATI', 4000);
    if (!/ELM327/i.test(id || '')) {
      this._fail('L3', 'ELM327', `ATI 返回 ${JSON.stringify(id)}`,
        '适配器无响应：确认接头已上电（点火 ON）、手机没被别的 App 占用蓝牙。');
      return false;
    }
    const volt = await this.elm.cmd('ATRV', 3000);
    this.adapterVoltage = parseAdapterVoltage(volt);
    this._ok('L3', 'ELM327', `${id} · 电压 ${volt || '?'}`);
    return true;
  }

  /**
   * L4 —— 协议锁定
   * ATSP0 自动探测必失败，必须显式试 ATSP6/7/8/9。
   * 判据：0100/0902 有 41/49 正响应。NO DATA vs CAN ERROR 要分开报。
   */
  async lockProtocol() {
    // ⚠️ P0（2026-10-17 审计）：真机路径从不发 `ATE0` —— elm327.init() 里的完整配方
    //    (`ATE0 ATL0 ATS0 ATH1 ATCAF0 ATSTFF`) 全工程无一处调用，ELM327 上电默认
    //    **ATE1（回显开）**。回显行会被 parseResp 当成 ISO-TP 帧（如 `210A` 被判成 CF），
    //    导致多帧读全灭 / body[0] 不是正响应 SID → 「响应异常」。
    //    实车日志 `>> 1003 << 1003` 里的第二个 1003 就是回显。
    //    此处补发初始化配方；同时 parseResp 里再做一道回显行剔除（双保险）。
    // ✅ 2026-10-18 审计：这里改成调用 `Elm327.prepareLink()` —— 与 `init()` 同一套配方，
    //    包含 ATE0/ATL0/ATS0/ATAL/ATH1/ATCAF0/ATSTFF/ATAT0 + 流控三件套。
    //    此前真机路径只手动发了 ATE0/ATL0/ATS0/ATCAF0/ATH0/ATS1，**ATAL 和流控配方都没发**，
    //    `init()` 却全工程无人调用 —— 多帧读写在真车上缺少必要配置。
    await this.elm.prepareLink();
    await this.elm.cmd('ATH0', 1500);   // 探测阶段用干净格式便于解析
    await this.elm.cmd('ATS1', 1500);
    await this.elm.cmd('ATSH7DF', 1500); // OBD 功能寻址（不是 ATSH000！）
    await this.elm.cmd('ATCRA000', 1500);

    // ⚠️⚠️ 2026-10-17 真车实测修的两个 bug（参考诊断仪 能连、我们连不上）：
    //   ① 探测用 `0100`（OBD-II PID）问 0x7DF 广播 —— 保时捷走 **KWP `1A 9F`**，
    //      即使总线通了 0100 也只会 NO DATA，判据对保时捷无效。
    //   ② 试完 6/7/8/9 全失败后**没有把协议设回去**，停在 ATSP9（11bit/250k）。
    //      保时捷是 500k，之后 enterSession 寻址 0x7E0 用错波特率 → 全是 CAN ERROR。
    //      日志里「L4 是 NO DATA、后面全是 CAN ERROR」就是这么来的。
    //   改法：用 KWP 1A9F @ DME 0x7E0 探测；结束时**无条件恢复 ATSP6**。
    const PROTOS = [
      [6, '11bit/500k'], [7, '29bit/500k'], [8, '11bit/250k'], [9, '29bit/250k'],
    ];
    const tries = [];
    let locked = null;
    for (const [p, desc] of PROTOS) {
      await this.elm.cmd(`ATSP${p}`, 2500);
      // 保时捷用 KWP 读标识（HANDOFF 实证：1A 9F/95/93/87），不是 OBD-II 0100
      await this.elm.cmd('ATSH7E0', 1500);
      await this.elm.cmd('ATCRA7E8', 1500);
      const r = (await this.elm.cmd('1A9F', 8000) || '').trim();
      // KWP 正响应 `5A`；UDS 正响应 `62`/`49`；负响应 `7F` 也算协议通（ECU 活着）
      const hit = /\b5A\b/i.test(r) || /\b62\b/i.test(r) || /\b49\b/i.test(r) || /\b7F\b/i.test(r);
      tries.push(`ATSP${p}(${desc})→${r.slice(0, 24) || '空'}`);
      if (hit) {
        locked = p;
        // 只保存可用于身份读取的正响应证据；7F/NRC 仅说明协议有回应，不能当 VIN 地址证据。
        if (/5A\s*9F/i.test(r)) {
          this.identityBootstrap = {
            tx: 0x7E0,
            rx: 0x7E8,
            family: 'kwp',
            command: '1A9F',
            raw: r,
            protocol: p,
            source: 'link-doctor',
          };
        }
        break;
      }
    }
    // ⚠️ 无论成败，**必须**把协议固定下来 —— 绝不能停在试到一半的波特率上。
    await this.elm.cmd(`ATSP${locked ?? 6}`, 2500);
    await this.elm.cmd('ATH1', 1500);   // 恢复 CAN 头给模块扫描用
    await this.elm.cmd('ATS0', 1500);

    if (locked) {
      const desc = PROTOS.find(([p]) => p === locked)[1];
      this._ok('L4', '协议锁定', `ATSP${locked}（CAN ${desc}）已锁定 · KWP 1A9F 有应答`);
      return `ATSP${locked}`;
    }
    // 诊断：NO DATA = 协议对但无 ECU；CAN ERROR = 波特率错
    const allNodata = tries.every((t) => /NO DATA/i.test(t));
    this._fail('L4', '协议锁定', tries.join('  '),
      allNodata
        ? '全部 NO DATA：波特率可能对但无 ECU 应答。检查点火 ON、电压 >12.4V、OBD 口 CAN 线是否接上。'
        : '出现 CAN ERROR：波特率不对。已强制回 ATSP6（11bit/500k）。请重试连接。');
    return null;
  }

  /**
   * L5 —— 模块可达（KWP 1A9F / UDS 22F190 读 DSN）。
   *
   * @deprecated 2026-10-22 起不再从 run() 调用：自检只做 L1–L4，
   *   模块触达移到 enterSystem（地址查表 + 按需探测）。
   *   保留此方法仅供手动排查；新代码不要依赖它。
   *   本方法中的 NRC-only 口径是旧 L5 规则，不适用于当前
   *   enterSystem/sweep 的“探测阶段 NRC=地址在场可绑”语义。
   */
  async probeModules() {
    const found = [];
    const allProbes = [...KWP_PROBES, ...UDS_PROBES];
    for (const a of KNOWN_ADDRS) {
      try {
        await this.elm.cmd(`ATSH${a.tx.toString(16).toUpperCase()}`, 2500);
        await this.elm.cmd(`ATCRA${a.rx.toString(16).toUpperCase()}`, 2500);
      } catch (e) { continue; }
      const row = { ...a, idents: {}, alive: false };
      for (const pr of allProbes) {
        let r = '';
        try { r = (await this.elm.cmd(pr.hex, 6000) || '').trim(); } catch (e) { continue; }
        // ⚠️ ATS0（无空格）时应答是 `7E8035A9F…` 连写 —— 必须先剥 CAN ID 再判前缀，
        //    否则 startsWith('5A9F') 永远不命中 → 误报「无 KWP 应答」（2026-10-17 实车日志）
        // 用 parseResp 统一剥 CAN ID + ISO-TP PCI（ATS0/ATS1 两种格式都认）
        const p2 = parseRespCaf1(r);
        const body = Array.from(p2.body || [])
          .map((x) => x.toString(16).padStart(2, '0').toUpperCase()).join('');
        // 正响应才记录识别信息
        if (body.startsWith(pr.positive)) {
          row.idents[pr.label] = body.slice(0, 48);
          row.alive = true;
        } else if (p2.kind === 'nrc' || body.startsWith('7F')) {
          // 7F 只能说明「地址上有模块」，不能算识别成功。
          // 2026-10-29 审计 P1-5：此前 7F 与任意 ok 字节都置 alive，
          // 任何噪声都会让 L5 全绿，模块可达判定形同虚设。
          row.nrcOnly = (row.nrcOnly || 0) + 1;
        }
      }
      const n = Object.keys(row.idents).length;
      if (n) {
        found.push(row);
        this._ok('L5', `模块 ${a.name}`,
          `${a.tx.toString(16).toUpperCase()}/${a.rx.toString(16).toUpperCase()} → ` +
          Object.entries(row.idents).map(([k, v]) => `${k}=${v}`).join('  '));
      } else if (row.nrcOnly) {
        // 模块活着但只回 NRC——不算「可达」，也不能当识别成功
        this._ok('L5', `模块 ${a.name}`,
          `${a.tx.toString(16).toUpperCase()}/${a.rx.toString(16).toUpperCase()} → 有应答但只回 NRC（${row.nrcOnly} 条），无识别数据`);
      } else {
        this._fail('L5', `模块 ${a.name}`, '无应答',
          '该模块不在诊断 CAN 上（五条主 CAN 在网关后面），或地址需调整。');
      }
    }
    return found;
  }

  /**
   * 全流程 —— 只做 L1-L4（验链路）。
   * ⚠️ L5 模块探测不再跑在自检里（2026-10-22）：
   *   ① 自检拖太长（扫 6 个模块 × 8 个探针）
   *   ② coder 要等 L5 完才赋值 → 自检中点自动搜索必报「未连接」
   *   ③ 模块触达移到 enterSystem（地址查表 + 自动探测），按需才做
   */
  async run() {
    this.steps = [];
    const dev = await this.checkAccessory();
    if (!dev) return this.result();
    if (!(await this.openSession(dev))) return this.result();
    if (!(await this.checkElm())) return this.result();
    if (!(await this.lockProtocol())) return this.result();
    return this.result();
  }

  result() {
    return {
      ok: this.steps.filter((s) => s.ok).length,
      fail: this.steps.filter((s) => !s.ok).length,
      steps: this.steps,
      port: this.port,
      elm: this.elm,
      channel: this.channel,
      adapterVoltage: this.adapterVoltage,
    };
  }

  async close() {
    this._closing = true;
    if (this.port) await this.port.close();
  }
}

/**
 * ECU 物理地址扫描 —— 逐个试 0x7XX，看哪个有应答。
 * 比查表猜靠谱：车上有哪些 ECU、地址是多少，实测说了算。
 *
 * @param {Elm327} elm
 * @param {(msg:string)=>void} onLog
 * @returns {Promise<Array<{tx:number,rx:number,sid:string,raw:string}>>}
 */
export async function scanEcuAddresses() {
  // ★ 2026-11-05 终审：地址盲扫（0x700-0x7F0 逐地址试）退役 —— 参考诊断仪 的扫描=
  //   「系统扫描/快速测试」（TEXT_CN UI 文本库实证），按系统清单逐个走
  //   「表候选+探测+文本匹配」解析（app.js btnScan 已改同款）。本函数留空壳，可整段删除。
  return [];
}
