# 2026-12-31 QA/审计机制加固验收记录

## 结论

本批为**工程环境与门禁加固**，不改产品行为（`git diff dfb04bed e9187848 -- src/` 为空，无 android/ios/www/data 改动）。
本地提交 `95cbaac7`（主改动）与 `e9187848`（独立 QA 第 1 轮发现修复）已完成主树全链、独立 QA 两轮与干净 clone 严格档全链验证。
独立 QA 角色与实现者分离：第 1 轮 `qa-independent`（审 `95cbaac7`）、第 2 轮 `qa-recheck`（复验 `e9187848`），均新眼睛、只读主仓库、反例注入在 `/tmp` 副本执行并清理。
未 push、未发版；实车未复验（本批不触及固件/车端协议链路）。

## 交付内容（按用户指定的 P0-1、P0-2、关键行动 3/4/5）

| 项 | 交付 | 主要文件 |
|---|---|---|
| P0-1 实车脱敏 | 恢复 `docs/realcar/2026-12-18-981-issue15-16-readonly.txt` 脱敏字节（`33590fee` 数据重生成覆盖回原始 VIN；不改写历史提交），新增脱敏门禁入链 | `tools/verify-realcar-redaction.mjs`、该 `.txt`/`.redaction.json` |
| P0-2 多渠禁词 | 规则单一真值；发布面 + 构建工件扫描；提交信息检查；issue/评论发前自检 CLI；构建/安装脚本去内联 `grep \|\| true` | `tools/wording-ban.mjs`、`verify-release-surface-words.mjs`、`verify-commit-wording.mjs`、`tools/check-wording.mjs`、`scripts/build-android.sh`、`scripts/install-device.sh` |
| 行动 3 | `npm test` 改统一执行器（步骤表 107 步、失败继续、机器汇总）；门禁登记门禁（孤儿判红、步数与关键 id 基线） | `scripts/run-gates.mjs`、`scripts/gate-steps.json`、`tools/verify-gate-inventory.mjs`、`tools/xcheck-model-write-truth.py`（原孤儿对拍脚本更名） |
| 行动 4 | SKIP 统一严格开关；验收两档机器行；删 HANDOFF 机器路径约定 | `tools/verify-acceptance-mode.mjs`、`verify-reference-paths.mjs`、`verify-comm-timeouts.mjs`、`verify-catalog-frame-bytes.mjs`、`docs/HANDOFF-V085-20261209.md` |
| 行动 5 | 证据快照 `--check` 入链（不覆盖、列 DIFF、退出 1）；独立 QA 留痕规范入工程规范 §8 | `tools/audit-release-surface.py`、`docs/工程规范-验收文档与发版面.md` §8、`AGENTS.md`、`docs/CURRENT-STATUS.md` |

## 1. 主树全链（`95cbaac7` 同内容工作树）

- 命令：按 SOP 先将 gitignored 假红文件 `analysis/seedkey-coverage-audit-20261108.md` 移开，`NODE_OPTIONS='' npm test`，结束后恢复。
- 结果：退出码 **0**，耗时 26m24s。
- 关键机器行：`GATES_SUMMARY total=107 passed=107 failed=0 skipped=0 duration_ms=1583813 acceptance_mode=E0_FULL strict=0 byte_checks=enabled` + `GATES_RESULT PASS`。

## 2. 干净 clone 严格档全链（`e9187848`）

- clone：`git clone 01-repo /tmp/qa-clone-hardening`（无兄弟参考包，无 gitignored 本机文件），`npm install --prefer-offline`。
- 命令：`PORSCHE_REF_ROOT=<工作区>/02-431-original NODE_OPTIONS='' npm run test:full`（`ALIGN431_REQUIRE_LOCAL_ASSETS=1`，SKIP 一律升级 FAIL）。
- 结果：`CLONE_TESTFULL_PLACEHOLDER`

## 3. 独立 QA 第 1 轮（`qa-independent`，审 `95cbaac7`）

- 裁决：有条件通过。六项声明主体成立（脱敏/多渠禁词/runner/两档/证据快照/零产品改动实跑复现），11 类自设计注入 10 类按声明转红。
- 发现（已全部进入修复提交或记录为技术债）：
  - P1-1 `verify-reference-paths.mjs` 在 `E0_ABSENT` 非严格档仍 exit 1（`align431-eval` 占位路径），与 `verify-acceptance-mode` 同档 exit 0 矛盾 → 修复。
  - P1-2 `verify-gate-inventory.mjs` 引用池含全部 tools/scripts 文本（含注释）、无步数基线，删步骤（107→106）不红 → 修复。
  - P1-3 `run-gates.mjs` `--only` 子集输出无 scope 标记、缺参退化为跑全量 → 修复。
  - P2-1 脱敏门禁未校验 `originalSha256==redactedSha256` 不自洽 → 修复（VIN 缺席的无操作脱敏仍放行，现有 4 份此类 sidecar 保持 PASS）。
  - 其余 P2（工件仅扫 `.js/.html/.htm`、提交禁词仅 HEAD+未推送、脱敏仅扫 git 跟踪的 `docs/realcar`、iOS 构建产物未复扫、HANDOFF 历史机器路径等）记录为遗留。

## 4. 修复提交 `e9187848` 与独立 QA 第 2 轮（`qa-recheck`）

- 第 2 轮裁决：**闭合**。上轮 P1-1/P1-2/P1-3/P2-1 均实跑复现为已闭合，无回归；`git diff 95cbaac7 e9187848 --stat` 仅 7 个文件（4 tools/scripts + 3 docs），无 `src/`、无新增文件。

| 复验项 | 命令（简） | 退出码 | 关键输出 |
|---|---|---:|---|
| 无参考包非严格 | `/tmp` clone（无兄弟参考包）`env -u PORSCHE_REF_ROOT -u E0_ROOT node tools/verify-reference-paths.mjs` | 0 | `REFERENCE_PATH_GATE_PASS count=8 skipped=5 mode=E0_ABSENT strict=0` |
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

主仓库在 `e9187848` 上复跑的受影响单门禁（均退出码 0）：`verify-acceptance-mode`、`verify-realcar-redaction`、`verify-release-surface-words`、`verify-commit-wording`、`verify-gate-inventory`、`audit-release-surface.py --check`（`ITEM4_RELEASE_SURFACE_CHECK PASS sha256=6281d35a88a79bb12fa251cdfca9baadc50c68b77fe8da5a8a3928ab9cfbcb5c`）、`verify-reference-paths`、`verify-forbidden-words`、`verify-u2-numbers`、`verify-comm-timeouts`（20 passed / 0 failed / 0 skipped）、`verify-catalog-frame-bytes`（`CATALOG_FRAME_BYTES PASS`）。

## 5. 证据与坐标

- 提交：`95cbaac7`（主改动）、`e9187848`（QA 修复）；本验收记录随后续提交入库；`develop` 领先 `origin/develop` 4 个提交（含 issue39 的 `c7e0d875`、`dfb04bed`），**未 push**。
- 脱敏文件 sha256：`c43c1c39918895d47599f3ef11ad8800cd14c7da58e0a7d23b6bc3642aa5a11f`（等于其 sidecar `redactedSha256`，不再等于 `originalSha256`）。
- 步骤表：`scripts/gate-steps.json` 107 步；执行器机器行见 `scripts/run-gates.mjs`；清单门禁 `GATE_INVENTORY verifyScripts=100 bound=100 unbound=0 steps=107 min_steps=107 required_ids=22`。
- 两档机器行：`ACCEPTANCE_MODE=E0_FULL|E0_ABSENT`（本记录两条全链均为 `E0_FULL`、`byte_checks=enabled`）。
- 参考包根：本机通过 `PORSCHE_REF_ROOT` 指向工作区同级 `02-431-original`（7.3G 未入库，属于 E0 归位前提，不随仓库发布）。

## 6. 未证与遗留（技术债，不阻断本批收口）

1. `verify-gate-inventory.mjs` 的 `stripComments` 只剥块注释与整行 `//`/`#`，**行尾行内 `//` 注释仍算登记**（第 2 轮实测 exit 0、`bound=101`）。
2. `verify-gate-inventory.mjs` 引用池收 `scripts/`、`tools/` 下全部 `.mjs/.js`，含 gitignored 本机脚本（主树 `poolFiles=51` vs 干净 clone 36）；干净 clone 基线仍绿，但「只在 ignored 文件里被提到」的门禁会在本机绿、clone 红。后续应只收 git 跟踪文件。
3. `docs/HANDOFF-V085-20261209.md` 历史交接记录中另有 7 处 `/Users/se818` 路径属历史证据不改写；本批只替换了踩坑表中作为约定表述的那一行。`docs/工程规范-验收文档与发版面.md` §8 的 `GATES_SUMMARY` 字段列表未列出新增的 `total_declared=/scope=/only=/byte_checks=`。
4. 第 1 轮 QA 的其余 P2 仍在：工件扫描仅 `.js/.html/.htm`（`.json/.css` 不扫）；提交禁词只查 HEAD + `@{upstream}..HEAD`（推送后历史不再复查）；`verify-realcar-redaction` 仅扫 git 跟踪的 `docs/realcar`（未跟踪文件不扫）；`install-device.sh` 未复扫 iOS 构建产物。
5. 本批通过只证明「门禁与审计机制按声明执行」，**不构成**实车验收或任何写域发布授权；`writeRelease`、`specialWriteRelease`、`programmingWriteRelease` 保持 `false`。
