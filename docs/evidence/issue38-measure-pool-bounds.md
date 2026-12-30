# Issue #38：测量池抽取循环边界与池尾记录恢复

本记录说明 `tools/build-package-runtime.py` 测量池 16 字节记录抽取的边界缺陷、修复范围与离线验证结果。目标运行设备仍为 ELM327 兼容适配器；本文的 `981 PASM` 参考捕获来自参考实现使用的专用诊断硬件，不是 ELM327 连续时序等价证明。

## 缺口与影响

修复前，981 PASM 选中变体 `PASM_9x1_a2_1` 的 `22 00 00` 数据流只定义偏移 `5/7/9`，缺少右后高度偏移 `11`；同一模块的 `PASM_PADM_9x1_a2_1` 与参考捕获却包含四轮高度。进一步核对确认根因不是变体过滤：`data/measure.json` 的测量字段本身来自 `9X1_ALLDATA.BIN` 池抽取，而抽取循环把池尾最后一条完整 16 字节记录排除在外。

- 参考捕获：`../logs/oncar-20261229-193730-recent-can/candump-2026-12-29_193730.log`，SHA-256 `9fcddc9750d293605a078de4e42a7df6837def2393c753190229618cd9b9edde`（仓库外，未入库）。
- 参考捕获中的 `22 00 00` 响应为 25 字节，四轮高度位于数据区 `5/7/9/11`，公式 `0xF000261C`（16 位大端有符号整数 / 100，单位 mm）。
- 目标证据：`9X1_ALLDATA.BIN` 中 `PASM_9x1_a2_1` 的测量池范围 `8724699..8724922`，长度 `223 = 15 + 13×16`。
- 池尾最后一条记录位于 decodedOffset `8724906`：`22 00 00 00 00 36 3F 00 50 0B 00 00 1C 26 00 F0`，即 `sid=0x22`、`pid=0`、`nameId=0x50003F36`（右后高度值）、`byte=11`、`formula=0xF000261C`，与 `PASM_PADM_9x1_a2_1` 保留的右后字段一致。

## 根因与修复

`tools/build-package-runtime.py` 的 base 探测与记录导出均使用 `range(base, ce - mp - 16, 16)`，把池尾边界当作开区间，恰好漏掉最后一条完整记录；当池中只有该条记录时 `best_ok < 1` 导致整个单字段变体被跳过。

修复内容：

- `tools/build-package-runtime.py:980` 新增 `measure_record_range(pool_len, base)`，统一表达 `i + 16 <= pool_len`。
- `tools/build-package-runtime.py:1012`（base 探测）与 `:1030`（记录导出）共用该边界。
- `tools/audit-read-measure-coding.py:206` 独立重算器同步使用相同边界（`:225`、`:242`），保持“重算器 = 生成器”边界一致。
- 重新生成 `data/measure.json`、`data/measure/*.json`、`data/measure/index.json`、`data/express-formulas.json`；`data/measure.json` 新尺寸 `101,332,308` 字节、SHA-256 `e4b5608a88acaff599a1e3e4f5433071b26ce8c9bd0dd1788795bc1f1aa424e1`，并同步确定性 gzip `data/measure.json.gz` 与 `scripts/prepare-data.mjs` 校验常量。
- 更新独立证据账本 `docs/audits/2026-12-24-item4-read-measure-coding-evidence.json`：测量 `14` 平台 / `575,493` 条、公式可解码 `526,301` 条、复合名展开 `347,833` 条；coding/identity 计数不变。

## 跨平台结果

| 平台 | 修复前 | 修复后 | 新增 | 说明 |
|---|---:|---:|---:|---|
| 918S | 28,018 | 28,180 | +162 | 含 1 个 base 重选池 |
| 992 | 35,324 | 35,599 | +275 | 含 6 个 base 重选池 |
| 9X1 | 73,344 | 73,699 | +355 | 含 1 个 base 重选池、981 PASM 右后高度 |
| 9X6 | 18,518 | 18,533 | +15 | 池尾记录 |
| 9X7 | 435 | 435 | 0 | 无缺失 |
| CAJUN | 48,919 | 49,171 | +252 | 池尾记录 |
| CS1 | 67,788 | 67,991 | +203 | 含 1 个 base 重选池 |
| E1 | 55,079 | 55,079 | 0 | 无缺失 |
| E2 | 44,101 | 44,386 | +285 | 池尾记录 |
| E3 | 38,349 | 38,661 | +312 | 含 1 个 base 重选池 |
| G1 | 41,472 | 41,730 | +258 | 池尾记录 |
| G2 | 41,016 | 41,303 | +287 | 含 5 个 base 重选池 |
| G3 | 43,135 | 43,443 | +308 | 池尾记录 |
| J1 | 37,016 | 37,283 | +267 | 池尾记录 |
| 合计 | 572,514 | 575,493 | +2,979 | 其中 49 个单字段变体整组恢复 + 15 个 base 重选池各多 1 条 |

`49` 个单字段变体分布：`918S 5`、`992 11`、`E2 4`、`E3 6`、`G1 2`、`G2 7`、`G3 4`、`J1 5`、`CAJUN 5`；全部在池尾 `start + 15` 恢复导出。

## 15 个 base 重选池逐池核对

把池尾记录纳入 base 评分后，以下 15 个池的 base 从旧对齐切换到与池尾一致的 `pool_len mod 16`。逐池扫描池内全部候选 16 字节位置后确认：新对齐覆盖池内所有唯一合法记录，旧对齐导出的记录是新对齐的子集，新导出无重复、无错位。

| 平台 | 模块 / 变体 | 池范围 | 长度 | 旧 base / 旧行 | 新 base / 新行 |
|---|---|---|---:|---:|---:|
| 918S | `Kombiinstrument / unprogrammiertes_SG_Kombi` | 3831141..3831250 | 109 | 8 / 2 | 13 / 3 |
| 992 | `BV_DashBoardUDS / EV_DashBoardLGEPO513_003` | 3042499..3042640 | 141 | 8 / 3 | 13 / 4 |
| 992 | `BV_DashBoardUDS / EV_DashBoardLGEPO513_004` | 3183790..3183931 | 141 | 8 / 3 | 13 / 4 |
| 992 | `BV_DashBoardUDS / EV_DashBoardLGEPO513_005` | 3327919..3328060 | 141 | 8 / 3 | 13 / 4 |
| 992 | `BV_DashBoardUDS / EV_DashBoardLGEPO513_006` | 3491386..3491527 | 141 | 8 / 3 | 13 / 4 |
| 992 | `BV_DashBoardUDS / EV_DashBoardLGEPO536_001` | 3653139..3653280 | 141 | 8 / 3 | 13 / 4 |
| 992 | `BV_DashBoardUDS / EV_DashBoardLGEPO536_002` | 3837062..3837203 | 141 | 8 / 3 | 13 / 4 |
| 9X1 | `DME_BDE_Continental / SDI_9_1_unprogrammiert` | 4789045..4789376 | 331 | 6 / 8 | 11 / 9 |
| CS1 | `DME_BDE_Continental / SDI_9_1_unprogrammiert` | 5668340..5668671 | 331 | 6 / 8 | 11 / 9 |
| E3 | `BV_NightVisioUDS / EV_NightVisioG3AUTOLPO536_001` | 1679453..1683178 | 3725 | 8 / 115 | 13 / 116 |
| G2 | `BV_BedienSG_vo_MSB / EV_BSGVBHTCPO536_001` | 9048066..9048205 | 139 | 6 / 2 | 11 / 3 |
| G2 | `BV_BedienSG_vo_MSB / EV_BSGVPREHPO536_001` | 9050490..9050663 | 173 | 8 / 4 | 13 / 5 |
| G2 | `BV_BedienSG_vo_MSB / EV_BSGVPREHPO68x_001` | 9054262..9054435 | 173 | 8 / 4 | 13 / 5 |
| G2 | `BV_BedienSG_vo_MSB / EV_BSGVPREHPO68x_002` | 9057526..9057699 | 173 | 8 / 4 | 13 / 5 |
| G2 | `BV_BedienSG_vo_MSB / EV_BedienSG_vo_BHTC_PO623` | 9060993..9062286 | 1293 | 8 / 39 | 13 / 40 |

这些池的内部由多个列表组成（前导头之后按 `count + 记录` 分组），不同列表的 16 字节对齐会随 5 字节分组头偏移；池尾列表是完整汇总列表，旧对齐选择只取到较早列表。修复后按池尾对齐导出与池尾列表一致，不会引入重复记录。

## 抽查点

- `PASM_9x1_a2_1`：`22 00 00` 的 `5/7/9/11` 四条高度字段均存在，名称 ID 依次 `0x50003F33/0x50003F34/0x50003F35/0x50003F36`，公式均为 `0xF000261C`；右后记录 decodedOffset `8724906`、rawOffset `8724936`、member `9X1_ALLDATA.BIN`。
- `BCM_hinten_BaseSys` decodedOffset `2989472`：`nameId=0x4000035D`（滑动/举升式车顶）、`byte=1`、`bit=7`、`bitsize=1`、`formula=0xF0002AF2`。
- `BCM_hinten_E2_GT2` decodedOffset `3160540`：`nameId=0x40005C98`（电源电压（控制单元））、`byte=0`、`bit=0`、`bitsize=8`、`formula=0xF0001EFE`。

## 回归与门禁

新增 `tools/verify-issue38-measure-pool-bounds.py` 并接入 `npm test`，覆盖：

- 单记录池（长度 31、base 15）、池尾最后一条记录、partial tail 排除、base 探测与导出共用同一范围函数；
- 合成 ALLDATA 容器直接调用真实 `parse_measure_rows`：单记录池、两条记录池、仅池尾有效记录、带 15 字节残缺尾部的池；
- 真实数据：14 平台 `575,493` 条总数、PASM 四轮高度与右后来源、BCM_hinten 两条池尾记录、`49` 个单字段变体全部在 `start+15` 导出、`15` 个 base 重选池按池尾对齐且无缺失/重复。

实际执行结果：

- `python3 tools/verify-issue38-measure-pool-bounds.py`：17/17 通过。
- `node tools/verify-measure-group-read.mjs`：19/19 通过。
- `node tools/verify-item4-read-measure-coding.mjs --all`：12/12 通过。
- `node tools/verify-item4-release-surface.mjs`：9/9 通过。
- `e2e-flow.mjs`：125/125 通过；`tools/verify-fullchain-audit.mjs`：95/95 通过；`tools/verify-p1-p2-reset-fixes.mjs`：21/21 通过。
- `python3 tools/audit-read-measure-coding.py --domain all`：重算 `measure=575493 coding=818723 identity=66197` 并写出证据账本。
- `python3 tools/audit-release-surface.py`：同步 4,434 个 JSON 逐字节一致；release-surface 证据账本已更新。
- 本交接包工作区不含 `.git`，依赖 `git ls-files` 的门禁（`smoke-fixes.mjs` 的 F14 `gitfacts=1`、`verify-generator-consumer-contract.mjs` 等）在本地无法完成入库判定；这属于交接包环境限制，不写成通过。

## 边界

本次只修改离线测量池抽取边界和重新生成只读测量数据；未修改 DSN 身份规则、编码变体、变体过滤、写入路径、安全访问、ELM327 只读边界或发布开关。参考捕获中的约 20 Hz `22 00 00` 连续刷新时序仍属于专用诊断硬件观察，不写成 ELM327 目标设备等价要求。新数据进入 APK 的实车展示仍需重新构建并在受控只读实车中确认。
