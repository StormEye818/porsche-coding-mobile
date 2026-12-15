#!/usr/bin/env node
/**
 * P2-01 gate: NRC 0x78 never triggers an undeclared 3E00 on the real path.
 *
 * The package has no evidence for "our" 2.5 s/60 s keepalive design.  Default
 * Coder behavior therefore:
 *   - sends the original request exactly once;
 *   - sends zero 3E00 frames;
 *   - surfaces CodingError(nrc=0x78) with "结果不明/回读核验".
 *
 * Only an explicit engineeringKeepalive=true instance may run the legacy
 * OUR_DESIGN continuation loop, and that mode is logged as such.
 */
import { MockAdapter } from '../src/mock-adapter.js';
import { Elm327 } from '../src/elm327.js';
import { Coder, CodingError, KEEPALIVE_MS, MAX_PENDING_MS } from '../src/coder.js';

let pass = 0;
let fail = 0;
const ok = (name, cond, detail = '') => {
  if (cond) { pass++; console.log(`  ok   ${name}${detail ? ' — ' + detail : ''}`); }
  else { fail++; console.log(`  FAIL ${name}${detail ? ' — ' + detail : ''}`); }
};
const norm = (s) => String(s).replace(/\s+/g, '').toUpperCase();
const countTx = (ecu, frame, mark = 0) =>
  ecu.txLog.slice(mark).filter((x) => norm(x) === frame).length;

async function link(waitOpts = {}, engineering = false) {
  const ecu = new MockAdapter({ latencyMs: 0, ...waitOpts });
  const elm = new Elm327(ecu, { timeoutMs: 3000 });
  await elm.init({ protocol: 6 });
  const coder = new Coder(elm, { tx: 0x7E0, rx: 0x7E8, ecuName: '78', verbose: false });
  coder.keepAliveMs = 10;
  coder.engineeringKeepalive = engineering;
  await coder.setAddress(0x7E0, 0x7E8, '78');
  return { ecu, coder };
}

const WRITE = '2E0102AABB';
const WRITE_OK = '6E 01 02';

console.log('\n[KEEPALIVE_78_DEFAULT_OFF] 431 路径不发送包外保活帧');
{
  const { ecu, coder } = await link({ delay78: { nrcTimes: 3, frames: [WRITE_OK], delayMs: 0 } });
  const mark = ecu.txLog.length;
  let err = null;
  try { await coder.uds(WRITE, 3000, { pendingWait: true }); } catch (e) { err = e; }
  const wr = countTx(ecu, WRITE, mark);
  const ka = countTx(ecu, '3E00', mark);
  ok('KEEPALIVE_78_DEFAULT_OFF 默认 78：原请求只发 1 次、3E00=0，向上报结果不明',
    err instanceof CodingError && err.nrc === 0x78 && wr === 1 && ka === 0
      && /结果不明|回读核验/.test(err.message),
    `write=${wr} 3E00=${ka} err=${err?.message?.slice(0, 48)}`);
}
{
  const { ecu, coder } = await link({ delay78: { nrcTimes: 2, delayMs: 0 } });
  const mark = ecu.txLog.length;
  let err = null;
  try { await coder.uds('31010107', 3000); } catch (e) { err = e; }
  ok('默认 78 对 31 同样不重发、不补 3E00',
    err instanceof CodingError && err.nrc === 0x78
      && countTx(ecu, '31010107', mark) === 1 && countTx(ecu, '3E00', mark) === 0);
}
{
  const { ecu, coder } = await link();
  const mark = ecu.txLog.length;
  let err = null;
  let res = null;
  try { res = await coder.uds('22F190', 3000, { pendingWait: true }); } catch (e) { err = e; }
  ok('无 78 正常读：无保活、读 1 次、直接正响应',
    !err && res?.body?.[0] === 0x62
      && countTx(ecu, '22F190', mark) === 1 && countTx(ecu, '3E00', mark) === 0);
}

console.log('\n[KEEPALIVE_78_ENGINEERING] 仅显式工程模式保留 OUR_DESIGN 行为');
{
  const { ecu, coder } = await link(
    { delay78: { nrcTimes: 2, frames: [WRITE_OK], delayMs: 0 } }, true,
  );
  const mark = ecu.txLog.length;
  let err = null;
  let res = null;
  try { res = await coder.uds(WRITE, 8000, { pendingWait: true }); } catch (e) { err = e; }
  ok('engineeringKeepalive=true：原写帧 1 次、3E00=2、最终拿到 6E',
    !err && res?.body?.[0] === 0x6e
      && countTx(ecu, WRITE, mark) === 1 && countTx(ecu, '3E00', mark) === 2
      && res.pendingRounds === 2,
    `write=${countTx(ecu, WRITE, mark)} 3E00=${countTx(ecu, '3E00', mark)}`);
}
{
  const c = new Coder(new Elm327(new MockAdapter({ latencyMs: 0 }), { timeoutMs: 3000 }),
    { tx: 0x7E0, rx: 0x7E8 });
  ok('默认工程保活=false，常量仍明确标记为 OUR_DESIGN',
    c.engineeringKeepalive === false && KEEPALIVE_MS > 0 && MAX_PENDING_MS >= KEEPALIVE_MS);
}

console.log(`\n===== KEEPALIVE_78: ${pass} passed / ${fail} failed =====`);
process.exit(fail ? 1 : 0);
