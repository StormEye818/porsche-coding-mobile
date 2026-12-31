#!/usr/bin/env node
/**
 * verify-acceptance-mode.mjs — 验收档位机器行（有/无参考包两档）。
 *
 * 档位定义（2026-12-31 QA 机制评审行动 4）：
 *   E0_FULL   ：参考包（decoded/ALL_ACTINFO.BIN + analysis/）存在 → 字节级核对可用，
 *               可声明「E0 字节核对已执行」。
 *   E0_ABSENT ：参考包缺席 → 只做非 E0 断言；`byte_checks=not_verified`，
 *               **不得**声称引用字节核对通过。严格档（ALIGN431_REQUIRE_LOCAL_ASSETS=1）
 *               下直接 FAIL，防止无参考包却报验收通过。
 *
 * 机器行：
 *   `ACCEPTANCE_MODE=E0_FULL|E0_ABSENT`
 *   `ACCEPTANCE_MODE_LINE mode=.. ref_package=present|absent byte_checks=enabled|not_verified strict=0|1`
 *   `ACCEPTANCE_CLAIM_LIMIT ...`
 * 退出码：0=档位成立（E0_FULL 或 非严格档 E0_ABSENT）；1=严格档缺参考包。
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { resolveReferenceRoot } from './reference-paths.mjs';

const STRICT = /^(1|true|yes)$/i.test(String(process.env.ALIGN431_REQUIRE_LOCAL_ASSETS || ''));
const root = resolveReferenceRoot();
const complete = Boolean(root)
  && existsSync(join(root, 'decoded', 'ALL_ACTINFO.BIN'))
  && existsSync(join(root, 'analysis'));

if (complete) {
  console.log('ACCEPTANCE_MODE=E0_FULL');
  console.log(`ACCEPTANCE_MODE_LINE mode=E0_FULL ref_package=present byte_checks=enabled strict=${STRICT ? 1 : 0}`);
  console.log('ACCEPTANCE_CLAIM_LIMIT byte_checks=available; 实车结论仍需实车证据，模拟结果不得升级为真车事实');
  console.log('ACCEPTANCE_MODE_PASS');
  process.exit(0);
}

console.log('ACCEPTANCE_MODE=E0_ABSENT');
console.log(`ACCEPTANCE_MODE_LINE mode=E0_ABSENT ref_package=absent byte_checks=not_verified strict=${STRICT ? 1 : 0}`);
console.log('ACCEPTANCE_CLAIM_LIMIT byte_checks=not_verified 禁止声称引用字节核对通过');
if (STRICT) {
  console.log('FAIL 严格档（ALIGN431_REQUIRE_LOCAL_ASSETS=1）要求本地参考包存在（decoded/ALL_ACTINFO.BIN + analysis/）');
  console.log('ACCEPTANCE_MODE_FAIL');
  process.exit(1);
}
console.log('ACCEPTANCE_MODE_PASS');
process.exit(0);
