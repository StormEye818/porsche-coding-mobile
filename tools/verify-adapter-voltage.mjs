#!/usr/bin/env node
/** Header OBD voltage parser, foreground-only polling lifecycle, and UI wiring. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Elm327 } from '../src/elm327.js';
import {
  OBD_VOLTAGE_POLL_MS,
  createAdapterVoltageMonitor,
  formatAdapterVoltage,
  parseAdapterVoltage,
} from '../src/adapter-voltage.js';

let passed = 0;
const ok = (name, condition, detail = '') => {
  assert.ok(condition, `${name}${detail ? ` — ${detail}` : ''}`);
  passed += 1;
  console.log(`  ok   ${name}${detail ? ` — ${detail}` : ''}`);
};

console.log('\n[1] ATRV response parsing');
{
  ok('ATRV decimal readings parse without changing the measured value',
    parseAdapterVoltage('12.6V') === 12.6 && parseAdapterVoltage(' 12.2 V\r\n') === 12.2
      && parseAdapterVoltage('13V') === 13 && parseAdapterVoltage('0.0V') === 0);
  ok('NO DATA, prompts, errors and out-of-range values are unavailable',
    [null, undefined, '', '>', 'NO DATA', '?', 'ERROR', '12.6', '101V', '-1V']
      .every((s) => parseAdapterVoltage(s) === null));
  ok('display uses one decimal and an explicit unit',
    formatAdapterVoltage(12.6) === '12.6 V' && formatAdapterVoltage(13) === '13.0 V'
      && formatAdapterVoltage(null) === '-- V');
}

console.log('\n[2] foreground-only, single schedule polling');
{
  ok('recommended default interval is five seconds', OBD_VOLTAGE_POLL_MS === 5000);
  let foreground = true;
  let reads = 0;
  let nextError = false;
  let timerId = 0;
  const timers = new Map();
  const changes = [];
  const replies = ['12.6V', '13.8V'];
  const monitor = createAdapterVoltageMonitor({
    readVoltage: async () => {
      reads += 1;
      if (nextError) {
        nextError = false;
        throw new Error('timeout');
      }
      return replies.shift() ?? '12.4V';
    },
    onChange: (state) => changes.push(state),
    isForeground: () => foreground,
    setTimer: (fn, ms) => { const id = ++timerId; timers.set(id, { fn, ms }); return id; },
    clearTimer: (id) => timers.delete(id),
  });
  const last = () => changes.at(-1);
  const fire = async () => {
    const entry = timers.values().next().value;
    assert.ok(entry, 'expected a scheduled voltage read');
    timers.clear();
    entry.fn();
    await new Promise((resolve) => setImmediate(resolve));
  };

  monitor.start({ initial: 12.2 });
  ok('connection self-test voltage appears immediately without another ATRV',
    last().value === 12.2 && last().phase === 'ready' && reads === 0
      && [...timers.values()][0].ms === 5000);
  await fire();
  ok('timer performs one ATRV read and schedules only after completion',
    reads === 1 && last().value === 12.6 && last().phase === 'ready'
      && timers.size === 1 && [...timers.values()][0].ms === 5000);

  foreground = false;
  monitor.pause();
  ok('background pause clears the timer and shows unavailable placeholder',
    timers.size === 0 && last().value === null && last().phase === 'paused');
  foreground = true;
  monitor.resume();
  await new Promise((resolve) => setImmediate(resolve));
  ok('foreground resume refreshes immediately and resumes the five-second cadence',
    reads === 2 && last().value === 13.8 && timers.size === 1);

  nextError = true;
  await fire();
  ok('one failed/invalid read clears the value but still schedules recovery',
    reads === 3 && last().value === null && last().phase === 'unavailable' && timers.size === 1);
  await fire();
  ok('next valid read recovers the display',
    reads === 4 && last().value === 12.4 && last().phase === 'ready');
  monitor.stop();
  ok('disconnect/reconnect teardown cancels timer and rejects late resume',
    !monitor.active && timers.size === 0 && last().phase === 'idle' && last().value === null);
  monitor.resume();
  await new Promise((resolve) => setImmediate(resolve));
  ok('stopped monitor never issues another read', reads === 4 && timers.size === 0);
}

console.log('\n[3] Diagnostic commands outrank queued voltage polling');
{
  class ControlledPort {
    constructor() { this.handlers = {}; this.writes = []; }
    on(event, fn) { (this.handlers[event] ||= []).push(fn); }
    async write(data) { this.writes.push(String(data).replace(/\r/g, '')); }
    reply(text) { for (const fn of this.handlers.data || []) fn(new TextEncoder().encode(`\r${text}\r>`)); }
  }
  // _cmdLocked polls its receive buffer every 30 ms; allow one poll turn plus queue microtasks.
  const flush = async () => { await new Promise((resolve) => setTimeout(resolve, 60)); };

  const port = new ControlledPort();
  const elm = new Elm327(port, { timeoutMs: 500 });
  const active = elm.cmd('ATI', 500, { noDelay: true });
  await flush();
  assert.deepEqual(port.writes, ['ATI']);
  const voltage = elm.cmdLowPriority('ATRV', 1000, { noDelay: true });
  const urgent = elm.cmd('ATZ', 500, { noDelay: true });
  port.reply('ELM327 v1.4b');
  await flush();
  ok('diagnostic queued after an already-waiting ATRV runs first',
    port.writes.join(',') === 'ATI,ATZ', port.writes.join(','));
  port.reply('ELM327 v1.4b');
  await flush();
  ok('low-priority ATRV runs only after all queued diagnostics finish',
    port.writes.join(',') === 'ATI,ATZ,ATRV', port.writes.join(','));
  port.reply('12.6V');
  assert.deepEqual(await Promise.all([active, urgent, voltage]), ['ELM327 v1.4b', 'ELM327 v1.4b', '12.6V']);
  ok('priority queue preserves each command result and serializes writes', true, port.writes.join(','));

  const port2 = new ControlledPort();
  const elm2 = new Elm327(port2, { timeoutMs: 500 });
  const inFlightVoltage = elm2.cmdLowPriority('ATRV', 1000, { noDelay: true });
  await flush();
  const urgent2 = elm2.cmd('ATI', 500, { noDelay: true });
  await flush();
  ok('an ATRV already on the wire is not preempted',
    port2.writes.join(',') === 'ATRV', port2.writes.join(','));
  port2.reply('12.2V');
  await flush();
  ok('the waiting diagnostic starts immediately after the in-flight ATRV completes',
    port2.writes.join(',') === 'ATRV,ATI', port2.writes.join(','));
  port2.reply('ELM327 v1.4b');
  assert.deepEqual(await Promise.all([inFlightVoltage, urgent2]), ['12.2V', 'ELM327 v1.4b']);
}

console.log('\n[4] App integration and header display');
{
  const app = readFileSync(new URL('../src/app.js', import.meta.url), 'utf8');
  const doctor = readFileSync(new URL('../src/link-doctor.js', import.meta.url), 'utf8');
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  ok('header contains separate OBD voltage and Bluetooth status badges',
    html.includes('id="obdVoltageBadge"') && html.includes('OBD -- V')
      && html.includes('id="linkBadge"') && html.includes('.badge.voltage'));
  ok('monitor reads AT RV through the low-priority serialized queue with bounded timeout',
    app.includes("readVoltage: () => elm.cmdLowPriority('ATRV', 1000)")
      && !app.includes("readVoltage: () => coder") && !app.includes('OBD_VOLTAGE_POLL_MS ='));
  ok('voltage is installed from the self-test reading and foreground-gated',
    doctor.includes('this.adapterVoltage = parseAdapterVoltage(volt)')
      && doctor.includes('adapterVoltage: this.adapterVoltage')
      && app.includes('adapterVoltageMonitor.start({ initial: r.adapterVoltage })')
      && app.includes("document.visibilityState !== 'hidden'")
      && app.includes('adapterVoltageMonitor.pause()') && app.includes('adapterVoltageMonitor.resume()'));
  ok('startup, disconnect, transport close and simulation switch reset ownership',
    (app.match(/adapterVoltageMonitor\.stop\(\)/g) || []).length >= 5
      && app.includes("badge.textContent = `OBD ${value == null ? formatAdapterVoltage(null) : formatted}`"));
}

console.log(`\n===== OBD adapter voltage: ${passed} passed / 0 failed =====`);
console.log('ADAPTER_VOLTAGE_PASS');
