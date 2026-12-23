#!/usr/bin/env node
/**
 * Issue #33: DSN bytefield identity rules use the original CALC formatter's
 * `0xHH HH` representation. Verify native replay vectors, raw DSN rules and
 * the two real-car responses without widening unproved byte layouts.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { decodeSelectorValue, evaluateIdentityRules } from '../src/identity-rules.js';
import { resolveReferenceRoot } from './reference-paths.mjs';

const ROOT = resolve(new URL('..', import.meta.url).pathname);
const readJson = (rel) => JSON.parse(readFileSync(join(ROOT, rel), 'utf8'));
const rules = readJson('data/ident-rules.json');
const vectors = readJson('tools/calc-formula-so-vectors.json');
let passed = 0;
const ok = (name, condition, detail = '') => {
  assert.ok(condition, `${name}${detail ? ` — ${detail}` : ''}`);
  passed += 1;
  console.log(`  ok   ${name}${detail ? ` — ${detail}` : ''}`);
};

console.log('\n[1] Original CALC machine code vectors');
{
  const bytefield = vectors.identicalBytefield;
  ok('native vector set is bound to IDENTICAL 0x8000056E and six 16-bit responses',
    bytefield?.formulaId === '0x8000056E'
      && bytefield.functionVa === '0x27090'
      && bytefield.vectorCount == null && bytefield.vectors?.length === 6
      && bytefield.vectors.every((v) => v.byteOffset === 1 && v.bitOffset === 0),
    `vectors=${bytefield?.vectors?.length}`);
  const expected = ['0x42 10', '0x01 00', '0x40 00', '0x41 10', '0x02 00', '0xFF FF'];
  ok('real PDK/Waehlhebel responses and neighboring values match native output',
    bytefield.vectors.map((v) => v.output).join('|') === expected.join('|'),
    bytefield.vectors.map((v) => `${v.responseWithoutPositiveSidHex}→${v.output}`).join(', '));

  const selector = rules.records['0x1EC75'].selectors[0];
  const formula = rules.formulas[bytefield.formulaId];
  const jsValues = bytefield.vectors.map((v) => {
    const body = [0x5A, ...Buffer.from(v.responseWithoutPositiveSidHex, 'hex')];
    const decoded = decodeSelectorValue(selector, body, formula);
    return decoded.ok ? decoded.value : decoded.reason;
  });
  ok('JavaScript selector formatter equals native GetIDENTICAL for every vector',
    jsValues.join('|') === expected.join('|'), jsValues.join('|'));
}

console.log('\n[2] Raw DSN bytes and generated rules');
{
  ok('generated ident-rules came from the reference DSN SHA-256',
    /^[0-9a-f]{64}$/.test(rules.sourceSha256) && rules.schemaVersion === 4);
  const refRoot = resolveReferenceRoot();
  const dsnPath = refRoot ? join(refRoot, 'decoded', 'DSN.BIN') : null;
  if (dsnPath && existsSync(dsnPath)) {
    const dsn = readFileSync(dsnPath);
    const sha = createHash('sha256').update(dsn).digest('hex');
    ok('reference DSN.BIN hash equals generated sourceSha256', sha === rules.sourceSha256, sha);
    const checkRule = (setPtr, rule) => {
      const count = dsn.readUInt16LE(setPtr);
      const itemLength = dsn.readUInt16LE(setPtr + 2);
      const raw = dsn.subarray(setPtr + 4, setPtr + 4 + Buffer.byteLength(rule) + 1);
      return count === 1 && itemLength === 0x33 && raw.toString('latin1') === `${rule}\0`;
    };
    ok('DSN 0x1EE6D raw value set is exactly “0x42 10” + NUL + zero padding',
      checkRule(0x1EE6D, '0x42 10')
        && dsn.subarray(0x1EE6D + 4 + 8, 0x1EE6D + 2 + 0x35).every((b) => b === 0));
    ok('DSN 0x2327A raw value set is exactly “0x01 00” + NUL + zero padding',
      checkRule(0x2327A, '0x01 00')
        && dsn.subarray(0x2327A + 4 + 8, 0x2327A + 2 + 0x35).every((b) => b === 0));
  } else {
    console.log('  ok   reference DSN.BIN absent; checked-in native vectors and rules still exercised');
    passed += 1;
  }
  ok('generated records bind those rules to the expected variants',
    rules.records['0x1EC75'].variants.some((v) => v.name === 'PDK_A3_ohne_Quersperre'
      && v.rules.includes('0x42 10'))
      && rules.records['0x23223'].variants.some((v) => v.name === 'WH'
        && v.rules.includes('0x01 00')));
}

console.log('\n[3] Real 981 Cayman responses and negative mutations');
{
  const evaluate = (module, body) => evaluateIdentityRules({
    rules, platform: '9X1', modules: [module], responses: { '1A9F': body },
  });
  const tip = evaluate('Getriebesteuerung_PDK', [0x5A, 0x9F, 0x42, 0x10]);
  ok('Tiptronic 5A 9F 42 10 matches PDK_A3_ohne_Quersperre by exact rule',
    tip.status === 'matched' && tip.module === 'Getriebesteuerung_PDK'
      && tip.variant === 'PDK_A3_ohne_Quersperre' && tip.recordRef === '0x1EC75'
      && tip.rule === '0x42 10' && tip.formulaComplete === true,
    JSON.stringify({ status: tip.status, variant: tip.variant, rule: tip.rule }));
  const selector = evaluate('Waehlhebel', [0x5A, 0x9F, 0x01, 0x00]);
  ok('选档杆 5A 9F 01 00 matches WH by exact rule',
    selector.status === 'matched' && selector.module === 'Waehlhebel'
      && selector.variant === 'WH' && selector.recordRef === '0x23223'
      && selector.rule === '0x01 00' && selector.formulaComplete === true,
    JSON.stringify({ status: selector.status, variant: selector.variant, rule: selector.rule }));
  ok('visible-character truncation can no longer produce the wrong match',
    tip.variant !== 'PDK_A3' && tip.rule !== '0x42 00'
      && evaluate('Getriebesteuerung_PDK', [0x5A, 0x9F, 0x42, 0x00]).variant === 'PDK_A3');
  const tipUnknown = evaluate('Getriebesteuerung_PDK', [0x5A, 0x9F, 0x42, 0x11]);
  const whUnknown = evaluate('Waehlhebel', [0x5A, 0x9F, 0x01, 0x01]);
  ok('one-byte mutations remain unresolved/no-match',
    tipUnknown.status === 'unresolved' && tipUnknown.reason === 'no-match'
      && whUnknown.status === 'unresolved' && whUnknown.reason === 'no-match');
  const negative = evaluate('Getriebesteuerung_PDK', [0x7F, 0x1A, 0x12]);
  ok('negative response is not formatted into a match',
    negative.status === 'unresolved' && negative.reason === 'invalid-response');
}

console.log('\n[4] Formatting stays limited to the proved byte layout');
{
  const selector = rules.records['0x1EC75'].selectors[0];
  const formula = rules.formulas['0x8000056E'];
  const wide = decodeSelectorValue(selector, [0x5A, 0x9F, 0x42, 0x10, 0x00], {
    ...formula, bitLength: 24, effectiveBitLength: 24,
  });
  ok('unproved 24-bit bytefield remains raw array and cannot accidentally match text rules',
    wide.ok && Array.isArray(wide.value) && wide.value.join(',') === '66,16,0');
  const numeric = decodeSelectorValue({ ...selector, formula: '0x0000000E' }, [0x5A, 0x9F, 0x10, 0x41, 0x30, 0x32], {
    ...rules.formulas['0x0000000E'],
  });
  ok('CALC VM path is unchanged', numeric.ok && numeric.value === '1041');
}

console.log(`\n===== Issue #33 PDK identity: ${passed} passed / 0 failed =====`);
console.log('ISSUE33_PDK_IDENTITY_PASS');
