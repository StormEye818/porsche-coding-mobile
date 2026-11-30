#!/usr/bin/env node
import assert from 'node:assert/strict';
import {
  createConsoleLogcatSink,
  createTraceId,
  formatBusinessLog,
  isAndroidDebugLogcat,
} from '../src/log-sink.js';

let passed = 0;
let failed = 0;
function ok(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`ok ${name}`);
  } catch (error) {
    failed += 1;
    console.error(`FAIL ${name}: ${error.message}`);
    process.exitCode = 1;
  }
}

ok('FORMAT_LEVEL_CONTEXT', () => {
  assert.equal(
    formatBusinessLog({
      level: 'warn',
      model: 'Boxster_981_',
      module: 'DME_BDE_Continental',
      traceId: 'ab12cd34',
      message: '会话无正响应',
    }),
    '[PC][WARN][model=Boxster_981_][module=DME_BDE_Continental][trace=ab12cd34] 会话无正响应',
  );
});

ok('FORMAT_NONE_DEFAULTS', () => {
  assert.equal(
    formatBusinessLog(),
    '[PC][INFO][model=none][module=none][trace=none] ',
  );
});

ok('FORMAT_NO_REDACTION', () => {
  const message = 'VIN=WP0ZZZ98Z4L000IOQ1 seed=12 34 key=56 78 MAC=AA:BB:CC:DD:EE:FF';
  assert.equal(
    formatBusinessLog({ model: 'Cayman_982_', message }),
    `[PC][INFO][model=Cayman_982_][module=none][trace=none] ${message}`,
  );
});

ok('ENABLE_ANDROID_DEBUG_ONLY', () => {
  assert.equal(isAndroidDebugLogcat({ getPlatform: () => 'android', DEBUG: true }), true);
  assert.equal(isAndroidDebugLogcat({ getPlatform: () => 'android', DEBUG: false }), false);
  assert.equal(isAndroidDebugLogcat({ getPlatform: () => 'ios', DEBUG: true }), false);
  assert.equal(isAndroidDebugLogcat(null), false);
});

ok('SINK_DISABLED_NO_OUTPUT', () => {
  const calls = [];
  const sink = createConsoleLogcatSink({
    isEnabled: () => false,
    output: { log: (...args) => calls.push(args), warn() {}, error() {} },
  });
  assert.equal(sink.emit('info', 'hidden'), false);
  assert.deepEqual(calls, []);
});

ok('SINK_LEVEL_MAPPING', () => {
  const calls = [];
  const sink = createConsoleLogcatSink({
    isEnabled: () => true,
    output: {
      log: (...args) => calls.push(['log', ...args]),
      warn: (...args) => calls.push(['warn', ...args]),
      error: (...args) => calls.push(['error', ...args]),
    },
    getContext: () => ({
      model: 'Cayman_987_',
      module: 'PASM_PADM_BaseSys',
      traceId: '00112233',
    }),
  });
  assert.equal(sink.emit('ok', '完成'), true);
  assert.equal(sink.emit('warn', '注意'), true);
  assert.equal(sink.emit('err', '失败'), true);
  assert.deepEqual(calls.map((row) => row[0]), ['log', 'warn', 'error']);
  assert.match(calls[0][1], /^\[PC\]\[INFO\]\[model=Cayman_987_\]\[module=PASM_PADM_BaseSys\]\[trace=00112233\] 完成$/);
  assert.match(calls[1][1], /^\[PC\]\[WARN\]/);
  assert.match(calls[2][1], /^\[PC\]\[ERROR\]/);
});

ok('SINK_CONTEXT_FAILURE_BEST_EFFORT', () => {
  const sink = createConsoleLogcatSink({
    isEnabled: () => true,
    output: { log() { throw new Error('console failed'); }, warn() {}, error() {} },
    getContext: () => { throw new Error('context failed'); },
  });
  assert.equal(sink.emit('info', 'must not throw'), false);
});

ok('TRACE_ID_SHORT_HEX', () => {
  const id = createTraceId({
    getRandomValues(bytes) {
      bytes.set([0x01, 0x23, 0xab, 0xcd]);
      return bytes;
    },
  });
  assert.equal(id, '0123abcd');
});

console.log(`===== LOGCAT_SINK: ${passed} passed / ${failed} failed =====`);
