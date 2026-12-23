#!/usr/bin/env node
/** Issue #32：传输关闭必须成为终态，App 不得继续向失效端口重试。 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { BtPort } from '../src/bt-port.js';
import { Elm327 } from '../src/elm327.js';
import { LinkDoctor } from '../src/link-doctor.js';
import { MfiPort } from '../src/mfi-port.js';
import { PortError } from '../src/port-channel.js';

const CLOSED = 'TRANSPORT_CLOSED';
let pass = 0;
function ok(name, condition, detail = '') {
  assert.ok(condition, `${name}${detail ? ` — ${detail}` : ''}`);
  pass += 1;
  console.log(`  ok   ${name}${detail ? ` — ${detail}` : ''}`);
}
async function waitFor(fn, ms = 300) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (fn()) return true;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  return false;
}

console.log('\n[1] BtPort：读取关闭后进入终态，后续写零原生调用');
{
  globalThis.__PORT_PLATFORM__ = 'android';
  BtPort._setSppPollMsForTest(2);
  let failReads = false;
  let disconnected = false;
  const writes = [];
  const plugin = {
    checkBluetoothPermissions: async () => ({ granted: true }),
    isConnected: async () => ({ connected: false }),
    connect: async () => {},
    read: async () => {
      if (failReads) throw new Error('Not connected');
      return { value: '' };
    },
    write: async ({ value }) => {
      writes.push(value);
      if (disconnected) throw new Error('Failed to send data to the device');
    },
    disconnect: async () => {},
  };
  BtPort._setPluginForTest(plugin);
  const port = new BtPort({
    engine: 'spp', device: { name: 'OBDLink MX+', address: 'AA:BB:CC:DD:EE:FF' }, platform: 'android',
  });
  const closed = [];
  port.on('closed', (err) => closed.push(err));
  await port.connect();
  disconnected = true;
  failReads = true;
  ok('读取异常触发 BtPort closed', await waitFor(() => closed.length === 1), `closed=${closed.length}`);
  ok('closed 事件携带稳定传输关闭错误码', closed[0]?.code === CLOSED, `${closed[0]?.code}`);
  const before = writes.length;
  let err = null;
  try { await port.write('ATI\r'); } catch (e) { err = e; }
  ok('关闭后的 write 以 TRANSPORT_CLOSED 失败且不再调用原生插件',
    err?.code === CLOSED && writes.length === before,
    `${err?.code} · writes ${before}->${writes.length}`);
  await port.close();
  BtPort._setPluginForTest(null);
  BtPort._setSppPollMsForTest(20);
  delete globalThis.__PORT_PLATFORM__;
}

console.log('\n[2] Elm327：closed 立即终止等待中的命令和后续命令');
{
  const handlers = new Map();
  let writes = 0;
  const port = {
    on(evt, cb) { handlers.set(evt, cb); return this; },
    async write() { writes += 1; },
  };
  const elm = new Elm327(port, { timeoutMs: 250 });
  const pending = elm.cmd('ATI', 250).catch((e) => e);
  await new Promise((resolve) => setTimeout(resolve, 10));
  const closedAt = Date.now();
  handlers.get('closed')?.(new PortError('连接已关闭', '重新连接自检', CLOSED));
  const first = await pending;
  const elapsed = Date.now() - closedAt;
  ok('等待中的命令由 closed 立即终止，不等到 ELM 超时',
    first?.code === CLOSED && elapsed < 100, `${first?.code} · ${elapsed}ms`);
  const writesBefore = writes;
  const second = await elm.cmd('ATRV', 250).catch((e) => e);
  ok('Elm327 进入终态后，后续命令零写入并返回同一关闭错误',
    second?.code === CLOSED && writes === writesBefore,
    `${second?.code} · writes ${writesBefore}->${writes}`);
}

console.log('\n[3] LinkDoctor：底层关闭只回调一次，显式关闭不误报');
{
  class FakeBt {
    constructor() { this.cbs = new Map(); }
    on(evt, cb) {
      const list = this.cbs.get(evt) || [];
      list.push(cb);
      this.cbs.set(evt, list);
      return this;
    }
    async connect() {}
    async close() {}
    _emitClosed(err) { for (const cb of this.cbs.get('closed') || []) cb(err); }
  }
  const doctor = new LinkDoctor({
    platform: 'android', channel: 'bt', adapters: { mfi: MfiPort, bt: FakeBt },
  });
  const seen = [];
  doctor.onPortClosed = (err) => seen.push(err);
  ok('BT 会话建立成功', await doctor.openSession({ name: 'mock', address: 'AA:BB:CC:DD:EE:FF', engine: 'spp' }));
  const closed = new PortError('连接已关闭', '重新连接自检', CLOSED);
  doctor.port._emitClosed(closed);
  doctor.port._emitClosed(closed);
  ok('LinkDoctor 将非预期底层关闭上报且只上报一次',
    seen.length === 1 && seen[0]?.code === CLOSED, `seen=${seen.length}`);
  const before = seen.length;
  await doctor.close();
  ok('doctor.close 的显式关闭不触发非预期断开回调', seen.length === before);
}

console.log('\n[4] App 生命周期接线：关闭即失效 readiness、缓存与操作入口');
{
  const app = readFileSync(new URL('../src/app.js', import.meta.url), 'utf8');
  const start = app.indexOf('function handleTransportClosed');
  const end = start >= 0 ? app.indexOf("$('btnDoctor').onclick", start) : -1;
  const handler = start >= 0 && end > start ? app.slice(start, end) : '';
  ok('doctor 创建后立即注册唯一 onPortClosed 处理器',
    /doctor\.onPortClosed\s*=\s*handleTransportClosed/.test(app));
  ok('处理器立即失效读取会话、OBD readiness 与 Coder 连接代际并关闭操作',
    /invalidateConnectionReadSession\(\)/.test(handler)
      && /obdReadiness\.invalidate\(\)/.test(handler)
      && /coder\.transportClosed\s*=\s*true/.test(handler)
      && /refreshModelSelectionControls\(\)/.test(handler)
      && /btnScan.*disabled\s*=\s*true/s.test(handler));
  const needBody = app.slice(app.indexOf('function needLink()'), app.indexOf('// ---------- 全屏加载遮罩'));
  ok('needLink 在传输关闭终态直接拒绝，不因旧 Coder 引用仍存在而放行',
    /coder && !transportClosed/.test(needBody) && /蓝牙连接已断开/.test(needBody));
  ok('处理器显示明确“蓝牙连接已断开”提示并要求重新自检',
    /蓝牙连接已断开/.test(handler) && /重新连接自检|重新.*自检/.test(handler));
  ok('候选循环对 fatal transport error 直接上抛，不再补帧或换候选',
    (app.match(/isTransportClosedError\(e\)/g) || []).length >= 3);
  ok('enterSystem 的 fail-closed catch 不把传输关闭改写为普通通讯失败',
    /catch \(e\) \{[\s\S]{0,500}isTransportClosedError\(e\)[\s\S]{0,200}return false;/.test(app));
}

console.log('\n[5] Android 蓝牙插件补丁：写异常不得伪装成功，关闭必须清理连接表');
{
  const patch = readFileSync(
    new URL('../patches/@ascentio-it+capacitor-bluetooth-serial+8.0.1.patch', import.meta.url), 'utf8');
  ok('SPP 输出流 IOException 以失败返回给 Capacitor',
    patch.includes('public synchronized boolean write(byte[] buffer)')
      && patch.includes('return r.write(out);')
      && patch.includes('return false;'));
  ok('连接关闭后无论 socket 状态都会从连接表移除',
    patch.includes('boolean result = true;')
      && patch.includes('connections.remove(address);')
      && patch.includes('return result;'));
}

console.log(`\n===== 传输关闭门禁：${pass} 通过 / 0 失败 =====`);
