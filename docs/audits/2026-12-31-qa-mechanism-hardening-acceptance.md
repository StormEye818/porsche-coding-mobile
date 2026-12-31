# 2026-12-31 QA/审计机制加固验收记录

## 结论

本批为**工程环境与门禁加固**，不改产品行为（`git diff dfb04bed a7d043fb -- src/` 为空，无 android/ios/www/data/src 改动；数据侧仅重写了证据快照 JSON）。
本地提交：`95cbaac7`（主改动）、`e9187848`（独立 QA 第 1 轮发现修复）、`a7d043fb`（干净 clone 暴露的发版面账本可移植性修复）；本验收记录随后续提交入库。
验收结果：主树 `npm test` 退出码 0（107/107，skipped=0）；干净 clone（提交 `a7d043fb`）`npm test` 退出码 0（107/107，skipped=0，`E0_FULL`）；独立 QA 三轮均与实现者分离（`qa-independent` 审 `95cbaac7`、`qa-recheck` 复验 `e9187848`、`qa-final` 复验 `a7d043fb`），反例注入在 `/tmp` 副本执行并清理，主仓库只读。
未 push、未发版；实车未复验（本批不触及固件/车端协议链路）。

## 交付内容（对应 P0-1、P0-2、关键行动 3/4/5）

| 项 | 交付 | 主要文件 |
|---|---|---|
| P0-1 实车脱敏 | 恢复 `docs/realcar/2026-12-18-981-issue15-16-readonly.txt` 脱敏字节（`33590fee` 数据重生成覆盖回原始 VIN；不改写历史提交），新增脱敏门禁入链 | `tools/verify-realcar-redaction.mjs`、该 `.txt`/`.redaction.json` |
| P0-2 多渠禁词 | 规则单一真值；发布面 + 构建工件扫描；提交信息检查；issue/评论发前自检 CLI；构建/安装脚本去掉内联 `grep \|\| true` | `tools/wording-ban.mjs`、`verify-release-surface-words.mjs`、`verify-commit-wording.mjs`、`tools/check-wording.mjs`、`scripts/build-android.sh`、`scripts/install-device.sh` |
| 行动 3 | `npm test` 改统一执行器（步骤表 107 步、失败继续、机器汇总）；门禁登记门禁（孤儿判红、`MIN_STEPS=107` 与关键 id 基线） | `scripts/run-gates.mjs`、`scripts/gate-steps.json`、`tools/verify-gate-inventory.mjs`、`tools/xcheck-model-write-truth.py` |
| 行动 4 | SKIP 统一严格开关；验收两档机器行；删 HANDOFF 机器路径约定 | `tools/verify-acceptance-mode.mjs`、`verify-reference-paths.mjs`、`verify-comm-timeouts.mjs`、`verify-catalog-frame-bytes.mjs`、`docs/HANDOFF-V085-20261209.md` |
| 行动 5 | 证据快照 `--check` 入链（不覆盖、列 DIFF、退出 1）；账本改为可发布面口径（干净 clone 可复现）；独立 QA 留痕规范入工程规范 §8 | `tools/audit-release-surface.py`、`docs/audits/2026-12-24-item4-release-surface-evidence.json`、`verify-item4-release-surface.mjs`、`docs/工程规范-验收文档与发版面.md` §8 |

## 1. 主树全链（`95cbaac7` 同内容工作树）

- 命令：按 SOP 先将 gitignored 假红文件 `analysis/seedkey-coverage-audit-20261108.md` 移开，`NODE_OPTIONS='' npm test`，结束后恢复。
- 结果：退出码 **0**，26m24s。
- 关键机器行：`GATES_SUMMARY total=107 passed=107 failed=0 skipped=0 duration_ms=1583813 acceptance_mode=E0_FULL strict=0 byte_checks=enabled` + `GATES_RESULT PASS`。

## 2. 干净 clone 验收（提交 `a7d043fb`）

- clone：`git clone 01-repo /tmp/qa-clone-hardening`（无兄弟参考包、无 gitignored 本机文件），`npm install --prefer-offline`。
- 命令：`PORSCHE_REF_ROOT=<工作区>/02-431-original NODE_OPTIONS='' npm test`。
- 结果：退出码 **0**，26m12s。
- 关键机器行：`GATES_SUMMARY total=107 total_declared=107 scope=full only=- passed=107 failed=0 skipped=0 duration_ms=1566878 acceptance_mode=E0_FULL strict=0 byte_checks=enabled` + `GATES_RESULT PASS`。

### 2.1 干净 clone 严格档试验与发现（提交 `e9187848`）

在 `e9187848` 上先于干净 clone 试跑严格档 `NODE_OPTIONS='' npm run test:full`（`ALIGN431_REQUIRE_LOCAL_ASSETS=1`），结果退出码 **1**，4 门判红：

| 失败门禁 | 原因 | 处置 |
|---|---|---|
| `audit-release-surface-check` | 账本把本机 gitignored 离线产物（`data/coverage-audit.json`、`data/module-disposition-252.json`）与本机 ignored 生成器算入 `sources/summary`，快照只在主树自洽（`topJson` 49 vs 47、`syncFiles` 4434 vs 4432、`skipped` 15 vs 10、`sources/generators` 不同） | 已在 `a7d043fb` 改为**可发布面口径**并重生成快照；`--check` 现于主树与干净 clone 同 sha 通过 |
| `verify-comm-timeouts` | 层 (b) 需本机 gitignored `ref/`（含反编译件 `ref/reverse/ghidra/libCOMM_ABSTRACT_LAYER.txt`，不在交接参考包内）；严格档把 4 项 SKIP 升级为 FAIL | 非缺陷：严格档依赖本机 `ref/` 资产，只在主树作为验收档；干净 clone 走容错档（`SKIP_REF` 按设计跳过）。已写入工程规范 §8 与本记录第 6 节 |
| `npm-audit-align431` | 级联：`verify-comm-timeouts` 严格失败使 `COMM_TIMEOUT_431_STATIC` 行变成非 A（A=122/123），与账本改动无关 | 主树（有 `ref/`）下 `audit:align431` 已复跑 123/123 退出 0 |
| `verify-align431-qa` | 级联：audit 退出 1 导致 Q15/Q16 等连带失败（10/17） | 主树复跑 17/17 通过；干净 clone 容错档随全链通过 |

主树在账本修复后的复跑：`npm run audit:align431` 退出 0（`基线=41 新增=82 总行数=123 A=123 非A=0`，`sha256=5a5839ea62ea8f7db219ae6d9ced83c4536451eca41dc6ccc8199d2c5dcbe170`）；`node tools/verify-align431-qa.mjs` 退出 0（`QA_SUMMARY 17/17 PASS`、`QA_ALL_PASS PASS`）。

## 3. 独立 QA 第 1 轮（`qa-independent`，审 `95cbaac7`）

- 裁决：有条件通过。六项声明主体成立（脱敏/多渠禁词/runner/两档/证据快照/零产品改动实跑复现），11 类自设计注入 10 类按声明转红。
- 发现：P1-1 `verify-reference-paths.mjs` 在 `E0_ABSENT` 非严格档误判红（`align431-eval` 占位路径）；P1-2 `verify-gate-inventory.mjs` 引用池过宽（注释即算登记）+ 无步数基线；P1-3 `run-gates.mjs` `--only` 子集无 scope 标记、缺参退化为跑全量；P2-1 脱敏门禁未校验 `originalSha256==redactedSha256` 不自洽。其余 P2 记录为遗留（第 6 节）。

## 4. 修复提交 `e9187848` 与独立 QA 第 2 轮（`qa-recheck`）

- 第 2 轮裁决：**闭合**。P1-1/P1-2/P1-3/P2-1 均实跑复现为已闭合、无回归；`git diff 95cbaac7 e9187848 --stat` 仅 7 个文件（4 tools/scripts + 3 docs），无 `src/`、无新增文件。

| 复验项 | 命令（简） | 退出码 | 关键输出 |
|---|---|---:|---|
| 无参考包非严格 | `/tmp` clone `env -u PORSCHE_REF_ROOT -u E0_ROOT node tools/verify-reference-paths.mjs` | 0 | `REFERENCE_PATH_GATE_PASS count=8 skipped=5 mode=E0_ABSENT strict=0` |
| 无参考包严格 | 同上 + `ALIGN431_REQUIRE_LOCAL_ASSETS=1` | 1 | `REFERENCE_PATH_GATE_FAIL failed=5 skipped=0 mode=E0_ABSENT strict=1` |
| 有参考包 | 主仓库 `node tools/verify-reference-paths.mjs` | 0 | `count=13 skipped=0 mode=E0_FULL` |
| 清单基线 | clone `node tools/verify-gate-inventory.mjs` | 0 | `verifyScripts=100 bound=100 unbound=0 steps=107 min_steps=107 required_ids=22` / `GATE_INVENTORY_PASS` |
| 孤儿门禁 | clone 新建 `tools/verify-zzz-dummy.mjs` | 1 | `FAIL UNBOUND_GATE ... tools/verify-zzz-dummy.mjs` |
| 删步骤 | clone `gate-steps.json` 删 `verify-comm-timeouts`（107→106） | 1 | `FAIL STEPS_BELOW_BASELINE steps=106 min=107` |
| 关键 id 改名 | clone 将 `verify-sysp-native-loader` 改名（仍 107 步） | 1 | `FAIL REQUIRED_STEP_MISSING id=verify-sysp-native-loader` |
| `--only` 缺参 | `node scripts/run-gates.mjs --only` | 1 | `FAIL --only 缺少步骤 id 子串（不退化为跑全部步骤）` |
| 子集标记 | `node scripts/run-gates.mjs --only verify-acceptance-mode` | 0 | `GATES_START steps=1 total_declared=107 scope=subset only=verify-acceptance-mode`；`GATES_SCOPE subset：仅执行 1/107 步…` |
| 失败继续 | clone 步骤表改为 `exit 3` + `exit 0` 两步 | 1 | `[gate 1/2] FAIL exit=3` → `[gate 2/2] PASS exit=0`；`passed=1 failed=1`；`GATES_RESULT FAIL` |
| 脱敏基线 | 主仓库 `node tools/verify-realcar-redaction.mjs` | 0 | `tracked=69 txt=28 md=25 sidecars=14 verified=14 syntheticAllow=1` / `REALCAR_REDACTION_PASS` |
| 哈希不自洽 | clone 将 issue15-16 sidecar `originalSha256` 改为等于 `redactedSha256` | 1 | `FAIL ... originalSha256==redactedSha256 但文件含 VIN 形态（sidecar 与文件不自洽）` |
| VIN 缺席放行 | 4 份 12-21 sidecar 保持 `original==redacted` | 0 | `verified=14` / `REALCAR_REDACTION_PASS` |
| 提交信息禁词 | `git log -1 --format=%B` 经 `check-wording.mjs --text` | 0 | `WORDING_CHECK target=text hits=0 result=PASS` |
| 回归范围 | `git diff 95cbaac7 e9187848 --stat` | 0 | 仅 7 个文件，无 `src/` |

主仓库在 `e9187848` 上复跑的受影响单门禁（均退出码 0）：`verify-acceptance-mode`、`verify-realcar-redaction`、`verify-release-surface-words`、`verify-commit-wording`、`verify-gate-inventory`、`audit-release-surface.py --check`、`verify-reference-paths`、`verify-forbidden-words`、`verify-u2-numbers`、`verify-comm-timeouts`（20 passed / 0 failed / 0 skipped）、`verify-catalog-frame-bytes`（`CATALOG_FRAME_BYTES PASS`）。

## 5. 修复提交 `a7d043fb` 与独立 QA 第 3 轮（`qa-final`）

- 改动：`audit-release-surface.py` 账本改用**可发布面口径**（顶层 `data/*.json` 仅计 git 跟踪或可由跟踪 `.gz` 还原者；生成器候选只认 `tools/` 入库文件；本机 ignored 离线产物计入 `localOnlyAbsent=2`），重生成证据快照（`top=47 sync=4432 identical=4432 dynamic=3`，`sha256=08ae24f1551fc82f918f56f63002da3eb6d40508c25dc975cdacaf215fc84036`），`verify-item4-release-surface.mjs` 常量同步为 47/19/8/20、4432、sources=47（9 条断言全保留）。
- 主树与干净 clone 的 `--check` 输出同 sha 通过；注入 `sourceArtifacts`/`summary` 篡改仍列 DIFF 退出 1 且不覆盖证据文件。
- 第 3 轮裁决：**通过**（无阻断问题，3 项 P2 观察见第 7 节）。复验证据：主树与干净 clone `--check` 同 sha 通过；`verify-item4-release-surface` 9 条通过；注入 `sourceArtifacts.src/app.js`→64×0 退出 1 且列 `DIFF sourceArtifacts.src/app.js`、注入前后证据文件 sha 不变；`summary.topJson`→48 退出 1 列 DIFF；新增未跟踪 `data/zz-local-only.json`、`tools/build-zz-local-only.py` 仍 exit 0（本地 ignored 产物不入账）；仅改 data 端 `actuator.json` 或双端同改均退出 1；`git diff e9187848 a7d043fb` 无 `src/`、`sources=47` 且 `generators` 非空、动态族 14/8/4363 与 digest 未变、`verify-item4` 仅 9 条断言常量对齐未删断言。
- 第 3 轮后追加的纯文本修正：`audit-release-surface.py` 的 `shipped_data_filter` 文档串不再写出数据文件名（原写法被 `generator_candidates` 文本匹配命中，使 `measure.json` 的 `generators` 误列审计脚本自身）；重生成账本后 `measure.json` 的 `generators` 恢复为 4 个入库生成器，账本 sha256 由 `17929868…` 变为 `08ae24f1551fc82f918f56f63002da3eb6d40508c25dc975cdacaf215fc84036`。该修正不改任何断言/逻辑，主树 `--check`/`verify-item4` 与干净 clone（拉取到该提交后）`--check` 同 sha 通过。

## 6. 证据与坐标

- 提交：`95cbaac7`、`e9187848`、`a7d043fb`（+ 本验收记录入库提交）；`develop` 领先 `origin/develop` 6 个提交（含 issue39 的 `c7e0d875`、`dfb04bed`），**未 push**。
- 脱敏文件 sha256：`c43c1c39918895d47599f3ef11ad8800cd14c7da58e0a7d23b6bc3642aa5a11f`（等于 sidecar `redactedSha256`，不等于 `originalSha256`）。
- 发版面账本 sha256：`08ae24f1551fc82f918f56f63002da3eb6d40508c25dc975cdacaf215fc84036`（主树/干净 clone 一致）。
- 审计指纹：`5a5839ea62ea8f7db219ae6d9ced83c4536451eca41dc6ccc8199d2c5dcbe170`（123/123 A，账本重生成后）。
- 步骤表：`scripts/gate-steps.json` 107 步；`GATE_INVENTORY verifyScripts=100 bound=100 unbound=0 steps=107 min_steps=107 required_ids=22`。
- 两档机器行：`ACCEPTANCE_MODE=E0_FULL|E0_ABSENT`（本记录两条全链均为 `E0_FULL`、`byte_checks=enabled`）。
- 参考包：`PORSCHE_REF_ROOT` 指向工作区同级 `02-431-original`（未入库，E0 归位前提，不随仓库发布）。

## 7. 未证与遗留（技术债，不阻断本批收口）

1. 严格档 `npm run test:full` 需本机 gitignored `ref/`（含 `ref/reverse/ghidra/libCOMM_ABSTRACT_LAYER.txt` 反编译件，不在交接参考包内）及本机离线中间产物；干净 clone 以容错档 `npm test` + `PORSCHE_REF_ROOT` 为验收口径。严格档只在主树作为强验收档使用。
2. `verify-gate-inventory.mjs` 的 `stripComments` 只剥块注释与整行 `//`/`#`，行尾行内 `//` 注释仍算登记（第 2 轮实测 exit 0、`bound=101`）。
3. `verify-gate-inventory.mjs` 引用池收 `scripts/`、`tools/` 下全部 `.mjs/.js`，含 gitignored 本机脚本（主树 `poolFiles=51` vs 干净 clone 36）；干净 clone 基线仍绿，但「只在 ignored 文件里被提到」的门禁会本机绿、clone 红。后续应收窄为只收 git 跟踪文件。
4. `docs/HANDOFF-V085-20261209.md` 历史交接记录中另有 7 处 `/Users/se818` 路径属历史证据不改写；本批只替换了踩坑表中作为约定表述的那一行。`docs/工程规范-验收文档与发版面.md` §8 的 `GATES_SUMMARY` 字段列表未列出新增的 `total_declared=/scope=/only=/byte_checks=`。
5. 第 1 轮 QA 的其余 P2：工件扫描仅 `.js/.html/.htm`；提交禁词只查 HEAD + `@{upstream}..HEAD`（推送后历史不再复查）；`verify-realcar-redaction` 仅扫 git 跟踪的 `docs/realcar`；`install-device.sh` 未复扫 iOS 构建产物。
6. 第 3 轮 QA 的 P2 观察：① `audit-release-surface.py` 中由 `tools/generator-consumer-contracts.json` 提供的 `exact_generator` 仍指向 2 个未入库生成器脚本（`tools/build-function-sequences.py`、`tools/build-special-catalog.py`，干净 clone 不存在但合同入库，账本稳定），「生成器均为入库」表述对这 2 条不成立；② 动态族（`measure/*.json`、`actuator/*.json`、`models/**`）的 `DATA.glob(pattern)` 未按 `shipped` 过滤，在 `data/models` 放本机未跟踪文件仍会让 `dynamicSources` 漂移；③ `verify-item4-release-surface.mjs` 只校验 `generators` 非空。
7. 本批通过只证明「门禁与审计机制按声明执行」，**不构成**实车验收或任何写域发布授权；`writeRelease`、`specialWriteRelease`、`programmingWriteRelease` 保持 `false`。
