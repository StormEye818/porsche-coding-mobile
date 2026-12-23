#!/usr/bin/env node
/** F-04: OUR_DESIGN behavior is machine-readable, opt-in and excluded from 431 alignment. */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import {
  OWN_DESIGN_BEHAVIORS, OWN_DESIGN_INVENTORY_KIND, ownDesignActivation,
  ownDesignBehavior, ownDesignInventoryView,
} from '../src/own-design.js';
import { SAFETY, setSafety } from '../src/schema.js';
import {
  BINDING_SOURCE_ADAPTER, BINDING_SOURCE_NATIVE, FAIL_CLOSED_REASON, PROBE_FRAME,
  clear, confirmAdapterRequestKey, snapshot,
} from '../src/live-map.js';
import { Coder } from '../src/coder.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
let pass = 0;
const ok = (name, condition, detail = '') => {
  assert.ok(condition, name + (detail ? ' — ' + detail : ''));
  pass += 1;
  console.log(`  ok   ${name}${detail ? ' — ' + detail : ''}`);
};

const ids = OWN_DESIGN_BEHAVIORS.map((r) => r.id);
const protectedIds = [
  'adapter-request-key-roundtrip', 'pending-keepalive-78', 'pending-keepalive-deadline',
  'write-safety-range', 'write-safety-level', 'write-safety-addr-state',
  'write-safety-auto-restore', 'write-safety-span',
];
ok('清单覆盖审计点名的三类自有行为及全部额外写策略',
  OWN_DESIGN_INVENTORY_KIND === 'own-design-behavior-inventory'
    && new Set(ids).size === ids.length && protectedIds.every((id) => ids.includes(id)),
  `entries=${ids.length}`);
ok('每条均无参考包字节坐标、默认关闭、带启停条件且不计入 431 统计',
  OWN_DESIGN_BEHAVIORS.every((r) => r.design === 'OUR_DESIGN'
    && r.oemByteCoordinate === null && r.defaultEnabled === false
    && typeof r.enabledBy === 'string' && r.enabledBy.length > 0
    && typeof r.disabledBy === 'string' && r.disabledBy.length > 0
    && r.includedInAlignmentStats === false),
  `entries=${ids.length}`);
ok('默认运行时开启数为 0，未知行为 fail-closed',
  ownDesignInventoryView({}).every((r) => r.enabled === false)
    && ownDesignBehavior('not-declared') === null
    && ownDesignActivation('not-declared', { ownDesignEnabled: true }) === false);

const RK = '0x003006CC';
const CAN = { tx: 0x0714, rx: 0x077e };
const proofEvidence = (extra = {}) => ({
  rowRequestKey: RK,
  planSource: 'truth',
  e0Coord: 'PORSCHE_SYS_DATA.BIN:0x0',
  addressingOk: true,
  probeObserved: true,
  probeFrame: PROBE_FRAME,
  planned: CAN,
  observed: { tx: CAN.tx, rx: CAN.rx, frameId: CAN.rx },
  ...extra,
});

clear();
const disabled = confirmAdapterRequestKey(RK, proofEvidence());
ok('适配器自有证明 API 默认关闭：缺退出开关时零绑定',
  disabled.ok === false && disabled.code === FAIL_CLOSED_REASON.OWN_DESIGN_DISABLED
    && disabled.design === 'OUR_DESIGN' && snapshot().size === 0);
{
  clear();
  const enabled = confirmAdapterRequestKey(RK, proofEvidence({ ownDesignEnabled: true }));
  ok('显式开启后仍标 OUR_DESIGN，来源与 native 0x100359 分离',
    enabled.ok === true && enabled.binding.source === BINDING_SOURCE_ADAPTER
      && enabled.binding.source !== BINDING_SOURCE_NATIVE
      && enabled.binding.proof.design === 'OUR_DESIGN'
      && enabled.binding.proof.behaviorId === 'adapter-request-key-roundtrip'
      && enabled.binding.proof.ownDesignEnabled === true && snapshot().size === 0);
}

const originalSafety = { ...SAFETY };
try {
  for (const [id, key] of [
    ['write-safety-range', 'range'], ['write-safety-level', 'level'],
    ['write-safety-addr-state', 'addrState'], ['write-safety-auto-restore', 'autoRestore'],
    ['write-safety-span', 'span'],
  ]) {
    setSafety({ [key]: false });
    assert.equal(ownDesignActivation(id, { safety: SAFETY }), false);
    setSafety({ [key]: true });
    const view = ownDesignInventoryView({ safety: SAFETY });
    assert.equal(view.find((r) => r.id === id).enabled, true);
    assert.equal(view.find((r) => r.id === id).includedInAlignmentStats, false);
  }
  setSafety(originalSafety);
  const safetyRows = ownDesignInventoryView({ safety: SAFETY })
    .filter((r) => r.id.startsWith('write-safety-'));
  ok('5 个额外写策略逐项注入：默认关、仅显式开启对应开关才出现在启用态',
    safetyRows.length === 5 && safetyRows.every((r) => r.enabled === false));
} finally {
  setSafety(originalSafety);
}

const coder = new Coder({ mock: true, cmd: async () => '' }, { verbose: false });
ok('Coder 默认 engineeringKeepalive=false；显式实例开关才激活 78 自有分支',
  coder.engineeringKeepalive === false
    && ownDesignActivation('pending-keepalive-78', coder) === false
    && ownDesignActivation('pending-keepalive-78', { engineeringKeepalive: true }) === true
    && ownDesignActivation('adapter-request-key-roundtrip', coder) === false);

const audit = spawnSync(process.execPath,
  [join(ROOT, 'tools/audit-align431.mjs'), '--own-design-only'],
  { cwd: ROOT, encoding: 'utf8' });
ok('431 审计输出机读清单并声明全部排除',
  audit.status === 0
    && audit.stdout.includes('OWN_DESIGN_INVENTORY kind=own-design-behavior-inventory')
    && audit.stdout.includes(`entries=${ids.length}`)
    && audit.stdout.includes('enabledByDefault=0 includedInAlignmentStats=0')
    && audit.stdout.includes(`excludedFrom431=${ids.length}`),
  (audit.stdout.split('\n')[0] || audit.stderr || '').trim());
ok('431 汇总代码显式单列 excludedOwnDesign，避免把己方分支算作原厂一致',
  readFileSync(join(ROOT, 'tools/audit-align431.mjs'), 'utf8')
    .includes('431一致性统计 A=${aCount}/${allRows.length} includedOwnDesign=0 excludedOwnDesign=${ownDesign.length}'));

console.log(`\nOWN_DESIGN_BOUNDARY_PASS count=${pass}`);
console.log(`OWN_DESIGN_INVENTORY entries=${ids.length} enabled=${ownDesignInventoryView({}).filter((r) => r.enabled).length} includedIn431=0`);
