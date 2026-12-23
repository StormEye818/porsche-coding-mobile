# 2026-12-22 全链路零基线审计与修复方案

> 审计基线：`develop` `442a178e4fbacbc879756662830c896bc653768b`。
> 431 原始包：`../02-431-original/porche-v24.58/V24.58`。
> 真车记录只作为独立事实层保留；本文的所有问题均由包内 `.so`、`.BIN`、`.GGP` 字节和当前代码直接证明。

## 本轮修复进展（工作树，持续更新）

下表是零基线问题在原审计基线上的当前处置状态；审计基线原文保留在下方，便于逐项对照。
真实写入发布闸仍未打开：`Coder.writeRelease=false`、`specialWriteRelease=false`、
`programmingWriteRelease=false`。

对应架构决策：[ADR 0010](../adr/0010-native-binding-write-eligibility.md)、
[ADR 0011](../adr/0011-so-oracle-seedkey-proof.md)、
[ADR 0012](../adr/0012-evidence-registry-quarantine-gate.md)、
[ADR 0013](../adr/0013-platform-scoped-diagnostic-ir.md)、
[ADR 0014](../adr/0014-evidence-driven-service-sessions.md)、
[ADR 0015](../adr/0015-platform-domain-ownership-and-runtime-variant-proof.md)、
[ADR 0016](../adr/0016-calc-formula-vm-and-record-isolation.md)、
[ADR 0017](../adr/0017-package-bound-programming-ir-and-offline-state-machine.md)、
[ADR 0018](../adr/0018-request-key-binding-proof-for-adapter-transports.md)、
[ADR 0019](../adr/0019-write-release-domains.md)。

对应 GitHub issue：#8（F-04 seed/key 剩余，已关闭）、#9（F-05 写证明扩展，已关闭）、
#24（F-11 静态车型→变体归属）、#25（F-08 SPECF 控制流）、#26（F-09 CALC 公式 VM）、
#27（F-15 编程/刷写状态机）、#29（F-01 请求键绑定）、#17（真实写入 fail-closed 总跟踪）；F-06 清码限制保留为审计待办。

| 编号 | 当前状态 | 已落地的包内证据与代码结果 |
|---|---|---|
| F-01 | 已修并实车只读验收（#29 已关闭） | native `0x100359` 与 `adapter-request-key-roundtrip` 分层；ELM/串口须闭合包内请求键行、行内 CAN 对、ATSH/ATCRA、221409 实际观测与 `frameId==rx`；不得伪造 native，n==0/table/measured 均不能绕过。2026-12-23 981 Cayman 上 DME measured 与非标准 BCM 地址通过；实车发现并修复包内四类完整请求键加低 16 位补零归一，1,709/1,709 已声明 runtime 键可归一并保持 238 个空键行 fail-closed，门禁 25/25。 |
| F-02 | 已修 | 备份保存 `platform`；正常写、恢复、回显统一走 `writeLidBytes()`，9X7 `0x0A→0x04` 与 `>=0x100` 两字节 LID 已有回归。 |
| F-03 | 已修 | `FF 00 00 00` 默认状态全部禁用；ALL_ACTINFO 的 8 个唯一平台块（14 个索引项）全部生成目录；`runtimeModules` 按精确 `(平台, 模块, SID, 地址, chain)` 投影，UI 移除跨平台 GAG 快查和手动 DID。 |
| F-04 | 已修（#8 已关闭） | 204 providers / 1208 向量由 `libPORSCHE_ENTERSYSPASSWORD.so` 在 Unicorn 中逐项重放并写入 `tools/seedkey-so-oracle-vectors.json`：134 ASAP + 67 mode-dispatch + 3 个 0x1D state；覆盖 DRIVELINKS 实际使用的 57 个 mode 与 3 个 rec+4 state。JS 与 SO 对拍修正 `mode:0x2C/0x36`，`modeVerified=true` 为 966/1070；只声明有证据的 4 字节 seed，遗留 `algo:A/9x7GW`/`algo:B/9x7GW` 与未证宽度继续拒绝。 |
| F-05 | 已修（#9 已关闭） | 写流运行证明扩展为 18 场景 / 141 帧、14 个记录场景；覆盖 5 类 818,674 条可写记录（UDS 2E DID16、KWP 3B LID8 含 read 21/1A、9X7 宽 LID 与 0x0A→0x04）、短/分段/长数据、批量与恢复事务。独立 `.so` 副本与记录级变异均转红；`Coder.writeRelease=false` 不变。 |
| F-06 | 部分修复 | 已按包内实际格式 1/2 解码 `2B DTC+status` / `3B DTC+status`；请求改为 GAG 观测帧 + SYS_DATA 逐 sysId 精确帧选择。纠正：`0xFF001407/0xFF000619` 是回调/进度参数，不是 `18/19` 线上帧。包内没有逐 sysId 清码精确记录，清码仍标 GAG 观测来源。 |
| F-07 | 已修 | 测量 IR 覆盖 14 平台（572,514 行，523,364 行可编解码）；DSTREAM `SubIndexNum=N#...` 复合名按子项 ID 展开（346,660 条）；UI 按平台文件加载并按当前/已选变体投影。 |
| F-08 | 分域闸已修，控制流仍未闭合 | 1,595 符号/67 菜单仍 quarantine，不宣称可执行；coding/special/programming 三域开关隔离、`17/27` 显式域和特殊入口首帧前拒绝已落地（ADR 0019，门禁 22/22）；SPECF 控制流轨迹生成尚未完成。 |
| F-09 | 包内公式闭合并有 SO 向量 | 107 个 DSN 引用公式全部编译为受限 CALC/SYSP IR；9 个表达式、24 个 SYSP 特殊分支和 1 个空脚本逐项有包内字节坐标；789/789 平台模块条目无公式缺口；107 个公式中 106 个只依赖既有响应，`0x8F000002` 的 `03022123` 活体回执由 `runtimeCommands` 显式输入并仅在对应 selector 缺失时隔离；`tools/calc-formula-so-vectors.json` 与门禁 `verify-calc-formula-vm` 通过。 |
| F-10 | 已修 | `sysId + operation + 当前地址` 的 SYS_DATA 会话证据优先；普通服务路径执行完整原厂序列；功能序列显式 `10xx` 原样执行，`10 4F` 映射 `routine2`，不再有固定服务会话覆盖证据。 |
| F-11 | 包内关系闭合 | 25 车型中 21 个平台由 SYSP+MENU 精确证明、4 个保持未决；14 个 ALLDATA 平台的 4,363 变体/818,723 编码/66,197 身份记录建立逐记录坐标关系图；DSN/JOB 选择器分别链接。静态记录使用显式平台域归属而非 `modelAmbiguous:true`，当前 ECU 的 DSN `recordRef` 与关系图完全一致时才在内存副本上放行 `canWrite()`。 |
| F-12 | 已修 | 自动搜索先发 OBD 广播 VIN，平台确定后才查该平台 DME sysId 与 `comm cat=0x10` CAN 对；无包内地址对的平台不猜 `0x0e01/0x7E0`。 |
| F-13 | 已修 | `0x81` KWP StartCommunication 加入可发帧集合并校验 `C1`；`0x0101` 实发序列恢复为 `81 → 1A9A`。 |
| F-14 | 已修 | 14 条 registry unresolved 全部回填包内坐标，`REGISTRY_UNRESOLVED=0`；registry gate 对未决项返回非零，audit 将关联未决行隔离为 `quarantined`。 |
| F-15 | 包内数据链/离线状态机闭合（#27 已关闭） | 11 份 `LSCWHL`、1,526 个 zlib XML 成员、3,089 条 FlashRule、1,409 条 Action、28,378 条 DiagService 全量入 IR；5 个 SO 导出与 18 个命令/头模板逐字节绑定；离线 Pre→Erase/Flash→Post 状态机、响应门、清理与负变异闭合；4 个坏 XML 成员按 775:50 精确隔离。真实编程执行仍关闭。 |

### 关键统计校正

- 执行器：ALL_ACTINFO 头部是 14 个平台索引项，但只有 8 个唯一块（E2/G1/cajun/9x1/918s/E1/9x7/9x6）；9X1 旧目录中混入 1 条 `0x31B80107` 指针前缀假条目，已按 `[u16 len][chain\0]` 边界清除，9X1 为 2,505 项。
- 测量：`data/measure.json` 仍是 9X1 兼容别名（73,344 行）；完整多平台目录位于 `data/measure/<platform>.json` 与 `data/measure/index.json`，总 572,514 行。证据来源包括 `../02-431-original/decoded/*_ALLDATA.BIN` 和各 `DSTREAM_CN.GAG` 记录坐标。
- seed/key：SO oracle 生成链 `tools/seedkey-so-oracle.py`（依赖 `lib_oracle.py`、`asap1a-call.py`）及输入/输出/函数字节签名 `tools/seedkey-so-oracle-vectors.json`（204/1208）均入库；`mode:0x1D` 按 DRIVELINKS rec+4 state 建 provider，`mode:0x2C/0x36` 的 `XOR_CONST_POST` 公式已按 SO 对拍修正；`tools/seedkey-provider-manifest.json` 与 `src/seedkey.js` 生成绑定块同步校验。
- 车型关系：`data/model-variant-relations.json` 记录 25 车型（21 平台可证 / 4 未决）、14 平台、740 模块、4,363 变体、818,723 编码记录与 66,197 身份记录；3,582 个变体由 708 个 DSN 物理记录关联，628 个变体由 5,560 条 JOB ECU/件号记录关联。关系文档同时保存 `MENU.BIN` 节点 SHA/偏移、14 个 ALLDATA 原始/解码 SHA、逐变体文件 SHA、记录坐标覆盖和全部 DSN/JOB 选择器引用。
- 身份公式：`tools/ident-rules-stats.json` 记录 `107` 个引用公式（69 IDENTICAL、4 TEXTTABLE、9 CALC_EXPRESSION、24 CALC_SYSP、1 CALC_EMPTY），`formulaCoverage=789/789`、`affectedModuleEntries=0`；`tools/calc-formula-so-vectors.json` 保存 30 条表达式（含 DSN 9 类与 if/switch/位算式）、32 条覆盖 `0x7F` 全部 28 分支的向量、6 条 `0x8F000001`、3 条 MD5 回放向量和 4 个 SO 哈希。

## 结论

**当前不能宣称“自有链路已与 431 全链路对齐”。真实写入仍必须保持关闭。**

本次从原始包重新确认的阻断问题包括：

1. 地址发现把 `22 14 09` 的应答成功伪造成 `send(0x100359, A, 2)` 的 `uxth==1`，候选数为 0 时完全跳过绑定确认。
2. 9X7 恢复路径丢失 `0x3B` 的特殊 LID 编码，会把 `0x0A` 写错而应为 `0x04`，或截断 `>=0x100` 的两字节 LID。
3. 执行器页混用 9X1 目录到所有平台；314 个可驱动 `2F` 项中 261 个使用生成的默认状态 `FF 00 00 00`，不是包内观测值。
4. seed/key 的“已验证”仍由 JS 对内置 selfcheck 向量复算得出，没有用包内 SO 机器码逐族重放；29 个 mode provider 声明支持 2 字节 seed，但 860 条向量全为 4 字节。
5. 运行时写证明原只覆盖 4 个固定场景；该缺口已由 #9 关闭为 18 场景 / 141 帧、5 类 818,674 条可写记录、独立 `.so` 副本反例与批量/恢复事务。
6. DTC 描述符只切原始记录，当前运行时不输出任何已解码 DTC；读码服务仍按 `lastReadSid` 固定选 `18/19`，没有采用包内逐 ECU 请求模板。
7. 数据流只生成了 9X1 的 73,344 条；同一解析器对其他 13 个平台仍可从包内读出大量记录。UI 又不按变体过滤，产生重复和语义冲突。
8. 特殊功能 1,595 个符号全部不可执行、67 个菜单项映射为 0；而 431 的 `libPORSCHE_SPECF.so` 中有真实函数体和 `10 40 -> 31 01/03/02` 命令模板。
9. 530/789 个平台模块身份条目引用了 JS codec 判定为 `malformed_formula` 或 `missing_formula` 的公式；`992/G2/G3/J1` 全部模块受影响。
10. 所有 818,723 条编码记录被生成器硬编码为 `modelAmbiguous:true`，即使 DSN 已用包内规则唯一命中变体，`canWrite()` 仍恒为 false。
11. “编程”页只是对编码块执行通用读/写/回读；431 的 `libPORSCHE_PROGRAMMING.so` 编程/预编程/擦写流程与 11 份 `*_FLASHCMDS.BIN` 均未接入。

机读证据见 [2026-12-22-fullchain-zero-base-evidence.json](2026-12-22-fullchain-zero-base-evidence.json)，生成器为 [tools/recompute-zero-base-evidence-20261222.py](../../tools/recompute-zero-base-evidence-20261222.py)。

## 全链路覆盖矩阵

| 阶段 | 431 包内入口 | 当前实现 | 结论 |
|---|---|---|---|
| 包体解码/成员定位 | YZJM、GGP、GAG、SO | 原始/解码哈希可复算 | 通过 |
| VIN/年款/平台 | `PorscheReadVehicleVin`、`PorscheGetYearAndModel`、`GetVehicleForVin` | 主链 + OBD 备份；自动搜索初段固定 `0x0e01` | 部分；F-12 |
| 菜单→模块→sysId | `MENU.BIN`、SYS_DATA、DSN | 车型→平台、平台域目录与运行时 DSN 三段分离 | 包内闭合；其他 ID/公式缺口仍见 F-09 |
| 地址候选/绑定 | `DriveLinksMode_1001`、`PorscheSendCommandByID` | `221409` 探针后伪造 `uxth=1` | 不通过；F-01 |
| 进模块/会话 | SYS_DATA comm 序列 + SPECF/PROG | coding/ident 用逐 ECU；其他服务固定 `40/85/03` | 不通过；F-10 |
| 老代 KWP 初始化 | `81 + 1A` | 过滤掉 `81` | 不通过；F-13 |
| 身份/DSN/变体 | DSN 记录 + GAG 公式 + JOB | 781 记录已解析；530/789 公式不闭合 | 不通过；F-09 |
| 编码记录/公式/寻址 | ALLDATA + EXPRESS + CALC | 818,723 条有坐标；仅 53 条公式不支持 | 记录/平台关系闭合；运行时变体证明缺一则拒写 |
| 值编解码/位域 | CALC 各 Get/Formel | 5 种公式 + 标量/文本/BigInt | 核心可用；复合表达式缺口 F-09 |
| seed/key | `libPORSCHE_ENTERSYSPASSWORD.so` | manifest 有哈希/向量，但向量由 JS selfcheck 提供 | 证明链未闭合；F-04 |
| 读 | `21/22/1A`，读包装 | 按记录 SID，支持 1/2 字节 LID | 基本通过 |
| 写 | `3B/2E`，备份→SA→写→回读 | F-02/F-05 已修；记录级 proof 已绑定 | 未发布；真实写入继续 fail-closed |
| 恢复 | 备份逐块写回 | 9X7 平台信息未持久化 | 不通过；F-02 |
| DTC | DTCF + descriptor + 请求模板 | 只切 descriptor 原始记录 | 不通过；F-06 |
| 数据流 | 14 平台 ALLDATA 测量池 | 只生成 9X1；UI 混变体 | 不通过；F-07 |
| 执行器 | 多平台 ALL_ACTINFO + ACTF | 只取 9x1；261 项生成默认状态 | 不通过；F-03 |
| 特殊功能 | `libPORSCHE_SPECF.so` | 1,595 符号/67 菜单全部隔离 | 未实现；F-08 |
| 编程/刷写 | `libPORSCHE_PROGRAMMING.so` + FLASHCMDS | 通用块读写 | 不通过；F-15 |
| 待处理/NRC/传输 | COMM_ABSTRACT、DIAG、ELM 适配 | 78 不重发；ISO-TP 有长度/序号校验 | 核心机制可用；仍需逐链向量 |
| 证据门禁 | registry + rows + verify | 123/123 A 与 14 unresolved 并存 | 假绿；F-14 |

## 实车验证边界（用户现有车辆约束）

当前可做真车验证的车辆只有 **981 Cayman 与 982 Cayman**。因此验收分为三层：

1. **包内字节对齐**：所有实现涉及的平台仍必须从 431 原始 `.so/.BIN/.GGP` 逐字节复算。
   这一层不需要实车，其他平台也必须达到 0 diff，禁止以“没有车”作为保留错误的理由。
2. **模拟/回放闭环**：用原始包生成输入/输出向量，驱动当前 Coder/MockAdapter 验证帧序、
   解析、失败分类和回读；这一层也不依赖实车，所有纳入静态范围的平台必须通过。
3. **真车验收**：只对 981/982 Cayman 上实际存在的 ECU/装备/变体成立。其他平台只能标成
   `static-aligned + simulated`，不得写成 `realcar-verified`；没有对应真车时，结果差异
   应进入“运行时条件未知”，而不是反向否定包内静态结论。

据此调整关闭口径：

- #6 继续等待 981/982 Boxster 实车，保持 open。Cayman 只能证明硬顶装备未装项，不能替代
  敞篷/软顶专属 DID 的实车结果；Boxster 实车机会少时继续等待，不以离线推理关闭 #6。
- #13 中 9X1 身份规则可由 981/982 Cayman 真车验证；其他平台的身份公式只用包内正反向量
  和模拟闭环验收。
- #19/#20 保留 981 Cayman KWP/UDS 真车结论；982 Cayman 可补充复验，但不要求其他平台真车。
- F-12（非 9X1 自动搜索）、F-13（老代 KWP）、F-02（9X7 恢复）继续按包内字节和模拟验收，
  标为真车未验证；F-09 的公式引擎由包内 SO 向量、静态 DSN 回放和模拟闭环验收，
  `0x8F000002` 的活体命令回执不是公式算法缺口。
- F-04/#8、F-05/#9、F-01/#29 已闭合；981/982 Cayman 范围内仍阻断写发布的是 F-08 特殊功能控制流、
  F-03 中 9X1 默认状态边界、F-06、F-07 的 9X1 跨变体问题、F-08、F-10、F-11 和 F-15。

## 独立输入与可复算性

本报告直接使用下列包内文件的 SHA-256 与偏移，不依赖旧审计结论：

| 文件 | SHA-256 |
|---|---|
| `PORSCHE_CN.GGP` | `7caf1c27e475511e4a75db8fe92008684f5632eeb9fbb4484cbc16fa0eec7de3` |
| `PORSCHE_SYS_DATA.BIN`（原始） | `9102da18191fcc2128f0507ffafc7359c77a8efd7a004c2b19f7c4854fc79f43` |
| `PORSCHE_SYS_DATA.BIN`（解码） | `18dca0abdc181510beef8667146f9febac08857e05612a6bb87f8c474d7cc522` |
| `DSN.BIN` | `55e87f5aee37ac5e6a2566434c3e78b3cd3ce1fda86ce70fe9fda981d802291f` |
| `ALL_ACTINFO.BIN`（原始/解码） | `dfaf1f34…ef5b78` / `aa856e33…79f30c` |
| `libPORSCHE_LINK.so` | `4ec50b08d3d864ff65eb462e64eb510f7740b2978073ba529bc6a78e48a7477d` |
| `libPORSCHE_READWRITE.so` | `8f5aef6bf660b0b834dd85ab55e704760a21f7dde3e9d7e46ab96c6478583c7a` |
| `libPORSCHE_DTCF.so` | `7e5f383231eee9c8402b3fd1347c8e342dc873b3496d3c55e7a22006fc0e7a89` |
| `libPORSCHE_SPECF.so` | `e6ac6d3aeda6ca49749489f539549156dbd1628e37a75b9570d40863e9513634` |
| `libPORSCHE_CALC.so` | `40a4bf4ebff5da4f5d3093e469287881a1aee876b483416ef0bdc8d9e8edc543` |
| `libPORSCHE_ENTERSYSPASSWORD.so` | `fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2` |

`PORSCHE_CN.GGP` 中 `COMMAND.GAG` 成员位于 `0x24E974F`、长度 `0xC2DB`，解出的文件 SHA-256 为 `300c8996…29d4bc`。`PORSCHE_SYS_DATA.BIN` 与 `ALL_ACTINFO.BIN` 的原始/解码副本均能按包内算法重算并逐字节一致。

## 阻断问题

### F-01 地址绑定：把探针应答伪造成 `0x100359` 的绑定回执

431 的 `DriveLinksMode_1001` 在 `libPORSCHE_LINK.so` 中是这样的：

- `0x18F62` 的 `cbz` 只跳过 `0xFF001409` 探针循环；候选数为 0 时仍继续到 `0x18FAA`。
- `0x18FAA`：`40 f2 59 39 c0 f2 10 09 02 22 ...` 构造 `movw/movt` `0x100359` 与 `r2=2`；随后调用发送函数。
- `0x18FBC`：`98 47 80 b2 01 28`，对返回值执行 `uxth` 并与 `1` 比较；只有相等才进入绑定成功分支。
- `0x18F80` 的循环另行发送 `0xFF001409`，它不是该绑定回执。

当前实现相反：

- [src/app.js](../../src/app.js) 的 `nativeProbeForRow()` 只发 `221409`，收到正响应/正确回帧 ID 后直接返回 `{uxth:1, source:'native'}`（`src/app.js:147-172`）。
- `probeAddressFor()` 的 `bindDirect` 分支在 `n==0` 时直接返回 `bound`，不发送 `0x100359`，也不检查绑定回执（`src/app.js:631,680-684`）。

结果是：当前 live-map 的“原生绑定”实际上是 JS 根据探针应答生成的，和 431 的两步语义不同。F-01 在写入闸释放后会变成跨候选/跨 ECU 写入风险。

**修复：** 把地址发现拆成 431 同构的三步：源行候选 → 单帧探针 → 仅以原生 `send(0x100359, candidate, 2)` 的 `uxth==1` 建立绑定。`n==0` 也必须执行绑定确认；探针应答只能证明“可达”，不能替代绑定回执。禁止把 JS 推断值填入 `source:'native'` 字段。

**2026-12-22 修复结果（#29 / ADR 0018）：** 保留 native `send(0x100359,A,2)`
为独立 `native-0x100359` 证据；没有原生桥的 ELM/串口使用单独命名的
`adapter-request-key-roundtrip`（OUR_DESIGN）。该证明要求请求键来自 runtime
bind-plan 的 `truth/commCat10` 行并带原始坐标，计划 CAN 对等于观测 CAN 对，
`ATSH/ATCRA` 均成功，实际观测 `221409`，且回帧 `frameId==rx`。
`reportNative()` 仍只接受 native 回执，adapter proof 不写 native live-map；
`writeDeniedReason()` 只接受两种明确来源。`n==0`、table/measured 不能绕开确认；
缺请求键、CAN 冒充请求键、行不一致、寻址失败、非 221409、错 frameId 均 fail-closed。
真实写入仍受 `Coder.writeRelease=false` 与独立发布评审约束。

adapter proof 与 #2 / ADR-0004 的 ISO-TP 流控修复互补：F-01 只证明请求键与 CAN
应答方的地址绑定，不证明长应答能收到连续帧。`221409` 单帧绑定成功后，`22F1A2`、
seed/key 或回读仍需流控链成立；流控失败时不得把绑定证明当作读取或写入完成。

**2026-12-23 981 Cayman 实车只读验收（#29 关闭）：**

- 修正版 APK `0328c06424c34f75681e895c34b208c4d376de0a9d2f5d57b7c99964b4ff2fab`
  分别进入 DME `0x7E0/0x7E8`（measured）和 BCM_hinten `0x70D/0x777`（非标准地址）。
  两者都实际发出一次 `221409`，分别收到 `[7E8] 7F2212` 与 `[777] 7F2231` 后建立
  adapter proof；BCM 还验证 #2 流控 `模式1 FCSH=70D` 可收齐 `22F1A2` 并识别 `050018`。
- 首轮 DME 实车暴露了旧归一化只识别 `0x0030/0xFF60` 的问题：`0x0000054A` 被误拒，
  第二条完整键才成功。修复按包内实际键形态补齐：显式声明的低 16 位补零键归一为
  `0x0030xxxx`，并识别 `0xFF00xxxx` 与 `0x0010xxxx`；裸 CAN 数值仍拒绝。
- 当前 1,947 条 runtime bind-plan 行中 1,709 条声明键全部通过归一（`0x0030`×1,434、
  低 16 位补零×245、`0x0010`×22、`0xFF00`×4、`0xFF60`×4），238 条空键行继续
  fail-closed；`verify-request-key-binding` 25/25。
- 修正版业务日志写类 `>>` 请求 0 条，三个写发布开关不变。证据见
  [`2026-12-23 981 Cayman F-01 只读验收`](../realcar/2026-12-23-981-f01-binding-accept.md)。

### F-02 9X7 恢复路径丢失特殊 LID 编码

包内 `libPORSCHE_READWRITE.so` 的 `SendUdsWriteSidPidCmdFor9x7`（VA/文件偏移 `0x1084C4`）在 `0x10856C` 比较 `LID >= 0x100`，在 `0x1085DE-0x1085E4` 将 `0x0A` 改写为 `0x04`，并分别生成 1/2 字节 LID。

当前正常写入路径调用了 `writeLidBytes()`，但恢复路径没有把平台信息带过去：

- `src/coder.js:2036-2050` 的 `applyChange` 备份对象没有 `platform` 字段。
- `src/coder.js:2179` 的 `_restore` 只按 `writeSid === 0x2E` 决定 `padStart(4|2)`，不调用 `writeLidBytes`。
- `src/app.js:4800` 的恢复页虽然把 `b.platform` 传给 `writeLidBytes`，但 `backupAllCoding()` 与单项备份对象也没有保存 `platform`，因此 `b.platform` 实际恒为 `undefined`。

因此 9X7 下备份 LID `0x0A` 后恢复会发 `3B 0A ...`，而原厂规则要求线上标识符 `04`；LID `0x0100` 以上还会被截成低字节。

**修复：** 备份格式加入不可缺失的 `platform`、`wireLid`、`wide` 字段；`_restore` 和恢复页统一调用 `writeLidBytes()`，并在写回显校验中使用同一 `wireLid/wide`。对 9X7 `0x0A/0x100/0x101/0xFFFF` 做字节级正反测试。

### F-03 执行器：9X1 目录跨平台显示，且使用生成状态

`ALL_ACTINFO.BIN` 头部 `0x00..0xAD` 是 14 条平台块索引（实际覆盖 E2、G1、CAJUN、9x1、918S、E1、9x7、9x6 等），解码副本 SHA-256 为 `aa856e33…79f30c`。当前 `tools/build-actuators.py:223` 只选 `9x1` 块，`data/actuator.json` 的 2,506 项均无顶层 `platform/module` 字段；`src/app.js:5100` 又直接使用全部 `act.items`，没有按当前平台或模块过滤。

此外：

- 314 个未被禁用的 `2F` 项中，`261` 个 `stateSrc="default"`，只有 `53` 个来自包内观测；
- `tools/build-actuators.py:116` 明确写出 `DEFAULT_IO_STATE = 'FF 00 00 00'`，并被 `src/app.js` 实际发送；
- 239 项 `driveDisabled:true`，其中 `31` 类 234/283 项被禁用（原因包括无包内模板/模块内地址歧义）。

这不是“缺少包内证据”。ALL_ACTINFO 已有多平台块；问题在于生成器只取一个块、UI 不做平台过滤，并把没有包内状态的动作补成默认载荷。

**修复：** 重建全平台执行器目录，按 `platform+module+variant` 关联会话与地址；没有包内状态或已证默认值的 `2F` 一律禁用；禁止把 `FF 00 00 00` 作为产品默认负载。执行器页只展示当前平台/当前模块且地址可唯一解析的项。

### F-04 seed/key 证明链仍是 JS 自证

`tools/seedkey-provider-manifest.json` 当前有 159 个 provider：130 个 ASAP variant + 29 个 mode-dispatch，另有 55 个 `unverifiable`。问题不是“没有包内 SO”，而是证明链没有接上 SO：

- `tools/build-seedkey-provider-manifest.mjs:146-188` 只用 JS `computeVariantKey()` 复算 `SEEDKEY-REGISTRY-SELFCHECK.json` 中的向量；
- `:216-242` 只用 JS `resolveKey()` 复算 `SEEDKEY-MODE-MAP.json` 中的向量；
- 脚本没有从 `libPORSCHE_ENTERSYSPASSWORD.so` 机器码执行对应函数，也没有给出向量文件和 SO 函数之间的重放器；
- 29 个 mode provider 声明 `seedWidths:[2,4]`，但 860 条向量全部是 4 字节 seed；2 字节入口从未被证明；
- 46 个 SA2 oracle provider 仍在 `unverifiable`，`mode:0x1D` 仍依赖运行时状态。

这不是“包外缺少输入”。SO 中对应 provider 的函数体和 135 个变体实现都在包内；可以用离线 ARM Thumb 执行器对上文函数按 seed 输入直接产出 key，再把输入/输出/函数区间哈希一起固化。当前 manifest 的 `verified:true` 只能证明“JS 与内置向量一致”，不能证明“向量是 SO 的结果”。

**修复：** 建立包内 SO 重放器（可按函数 VA、参数 ABI、栈/外部调用桩执行），对每个 provider 至少覆盖 2/4 字节 seed、`outlen`、边界值及 mode 状态；将“函数字节哈希 + 向量生成器命令 + 原始输入输出”写进 manifest。没有重放结果的 provider 必须保持 `verified:false`，不能再用手写 selfcheck 向量代替。

### F-05 写行为证明（#9 已修）

旧实现只有 4 个固定烟测场景 / 27 帧，固定 `tx/rx`、LID `0x21`、8-bit 字段和固定值，无法覆盖记录级读写形状。当前已把 `tools/write-expected-manifest.json` 扩展为 **18 场景 / 141 帧 / 14 个记录场景**：

- 扫描 14 平台、818,723 个编码条目，识别 **818,674 条可写记录（writeSid=3B/2E）**，分为 5 类：`UDS_2E_DID16`（806,174）、`KWP_3B_R21_LID8`（11,631）、`KWP_3B_R1A_LID8`（104）、`9X7_3B_LID_WIDE`（649）、`9X7_3B_LID_0A_AS_04`（116）。
- 逐类选取带 `data/model-variant-relations.json` DSN `recordRef`、原始 `origin` 坐标和对应 `express-formulas` 的记录代表，校验其 artifact SHA/字节区间/记录字段/公式定义，再派生原始包期望帧。
- 覆盖短数据（4B）、分段数据（32B）、长数据（261B）、`3B/2E`、KWP `21/1A` 读、9X7 2 字节 LID、9X7 `0x0A→0x04` 写映射、KWP/UDS 批量事务与备份恢复事务；所有帧仍由 GAG 记录解码、SO 立即数、seed/key SO 向量和 SYS_DATA 记录逐字节绑定。
- `src/write-runtime-proof.js` 在进程内真实执行 Coder + MockAdapter，逐帧比较全部 141 帧并绑定 `WRITE_RECORD_CASES_SHA256`；`src/write-alignment.js` 要求 proof 的 scenarioCount 与内嵌期望帧数量一致。
- `tools/verify-write-proof-binding.mjs` 覆盖 20 项正/反例：5 类记录变异（含 9X7 宽 LID、0x0A→0x04、长帧 DID、KWP key、批量写帧）均转红；`tools/verify-write-gate.mjs` 新增独立 `.so` 字节副本篡改反例并转红。
- `Coder.writeRelease=false` 保持关闭；F-05 证明不是真车写入授权，独立写发布评审仍需完成。

## 功能链路缺口

### F-06 DTC：按描述符切了字节，却没有解码任何 DTC

`libPORSCHE_DTCF.so` 的 `PorscheReadDtc` 在 `0x15B20` 载入 `0xFF001407`，在 `0x15B68` 载入 `0xFF000619`；逐指令复核显示这两处是回调/进度路径参数，**不是 18/19 线上请求帧**。真实请求证据来自 `GAG_COMMAND` 的 15 条读码与 8 条清码观测帧，以及 `SYS_DATA` 中 5 个 sysId 的精确读码帧。`0x15B50` 读取 descriptor 的 `[r8+0x6866]`、比较上界 `0xB` 后分派；包内 `dtc-descriptors.json` 已从 `PORSCHE_SYS_DATA.BIN` 得到 643 个 sysId、4,908 个 descriptor，实际格式只有 1（509）和 2（4,399）。

当前 `src/dtc.js:71-115` 即使收到真实 descriptor 也返回 `dtcs:[]`、`decoded:false`，只给原始记录；`src/app.js:5563` 因而只显示“原始记录”。`src/coder.js:2391` 仍用 `lastReadSid` 固定选择 `18 00 40 00` 或 `19 02 89`，没有从每 ECU 的 comm/模板记录取请求；`clearDtc()`（`src/coder.js:2401-2426`）也固定发 `14 FF00`，没有按模块记录选择清码组。

**修复：** 先实现包内实际存在的 format 1/2 的字节布局与 code/status 语义，再把读码命令绑定到 sysId 的 comm 记录和 GAG 模板 ID。没有格式向量的模块只能显示原始记录，但这应作为待实现的能力缺口，不能把“只切边界”写成 DTC 已对齐。

### F-07 数据流：仅生成 9X1，且 UI 混入跨变体记录

`data/measure.json` 当前有 73,344 条，全部 `platform=9X1`；其中 32,328 条 `codecSupported`，40,981 条因 `compound-subindex-record` 被标成不支持。生成器 `tools/build-package-runtime.py:1042-1047` 明确只读取 `9X1_ALLDATA.BIN`。

用同一解析器直接读取其余 ALLDATA 的测量池，得到：E2 18,895、G1 19,082、CS1 29,085、E3 13,785、992 13,555、G3 17,998、E1 4,992 条支持记录（完整表见机读证据）。这些记录均有原始 ALLDATA 偏移和 DSTREAM/EXPRESS 坐标，问题在于生成器只选了 9X1。

`src/app.js:5051-5058` 只按 `platform + module` 过滤，不按当前变体或当前身份裁决过滤。结果：BCM_hinten 在 9X1 下显示 1,415 行，却只有 188 个名称、30 个 PID、17 个变体，1,227 行为跨变体重复；6815 个 UI 名称键中 635 个存在不同 PID/公式/位偏移/位宽/单位的语义冲突。

**修复：** 测量 IR 必须包含 `platform + module + variant + DSN 身份条件 + readSid + PID + formula`；生成器遍历全部 ALLDATA 的测量池；实现 compound subindex 的逐子项展开；UI 只在当前身份裁决或用户显式选中的变体下投影。当前 9X1 记录也必须先解决跨变体重复再开放展示。

### F-08 特殊功能：0 executable 与文档的“687 功能原样执行”冲突

包内 `libPORSCHE_SPECF.so` 有 1,595 个符号；例如 `P9x1_TIP_Oil_Filling` 在 `0x47F14` 有 0x780 字节真实函数体。其 `.rodata` `0x3DFBB3` 开始有 `01 02 10 40`，随后连续出现 `31 01/31 03/31 02` 模板；`0x3DFA1A` 还有 `10 03`、`10 4F` 模板。

当前 `data/function-sequences.json` 为 1,595 个符号全部 `executable:false`、`executableReason:"CONTROL_FLOW_NOT_PROVEN"`；`data/special-function-map.json` 为 `mapped:0`，67 个菜单项中 64 个 `no-seq`、3 个 `no-impl`；`data/special-functions.json` 的 67 项全部 `routineIdVerified:false`。

但 `docs/ARCH-全链路真实对齐-20261120.md:390` 仍写“SPECF 687 功能原样执行”，README 和用户指南也宣传特殊功能。安全 quarantine 可以是当前策略，不能把它当作全链对齐，也不能继续对外描述为已实现。

**修复：** 用符号表 + 函数控制流图 + 命令模板表建立 `function -> 可执行轨迹`，每个轨迹带函数 VA、字节范围、分支条件、模板偏移和参数来源；只有轨迹闭合且能对包内输入复算的功能才进入 UI。未证明项显示为“未支持”，文档同步降级。

> 2026-12-22 分域写闸更新：`#25` 要求的 `coding/special/programming` 发布隔离已落地为
> ADR 0019 与 `tools/verify-write-domain-gates.mjs`。三个开关默认全关且互不放行；
> `17/27` 必须显式声明域；特殊入口在首个会话帧前检查 `special`，关闭时零诊断帧。
> 这不闭合 F-08 本体：1,595 个符号/67 个菜单仍为 0 executable，控制流与模板轨迹继续 open。

### F-09 身份规则：530/789 个模块被不支持的公式卡死

> 2026-12-22 修复更新：本节保留零基线问题原文。当前 `data/ident-rules.json` 已升级为
> `schemaVersion=4`，107 个 DSN 引用公式全部具备 `identityRuleSupported=true`；
> 9 个表达式由 `tools/calc_formula_vm.py` 编译为受限 AST，`0x7F/0x8F/0xFF010001/2`
> 按 `libPORSCHE_SYSP.so:0x2B4B0` 的真实分派生成 VM，表达式和 7F/8F 分支由
> `libPORSCHE_CALC.so`/`libPORSCHE_SYSP.so` 的 Unicorn 向量逐条回放。
> `0x8F000002` 需要 `PorscheSendCommandByIDEX(03022123)` 的额外回执，VM 以显式
> `runtimeCommands` 输入；缺回执时只隔离对应 selector/rule，不阻断同平台其他记录。
> 公式覆盖现在为 789/789，见 ADR 0016、`tools/verify-calc-formula-vm.mjs` 与
> `docs/audits/2026-12-22-fullchain-zero-base-evidence.json`。

`data/ident-rules.json` 解析了 781 个物理 DSN 记录、789 个平台模块条目。按 `src/identity-rules.js` 的规则检查每个 selector 的 formula 后：

- 530/789 个平台模块条目包含 `ok:false` 或 `codecSupported:false` 的公式；
- 992 72/72、G2 90/90、G3 64/64、J1 77/77、E3 104/105、9X6 29/29 受影响；
- 典型原始记录是 `PORSCHE_CN.GGP!EXPRESS.GAG` 偏移 `0x187972F` 的 `0x0000000B`，正文为 `y=ASCII(x1,x2,x3,x4);`；包内 `libPORSCHE_CALC.so` 的 `FormelASCIIgetValue` 位于 `0xA2938`，`GetCOMPUCODEAns` 位于 `0x3561C`，不是包外难题。

`evaluateIdentityRules()` 在遇到这样的 selector 时返回 `metadata-error`，会让整个候选范围失去身份裁决能力。

**修复：** 把公式引擎从“只识别 EXPRESS 的 5 种 kind”扩展为包内 `CALC` 的表达式 VM：至少覆盖 `ASCII/HEX/位运算/COMPUCODE/SPECALC/Formel96/FormelFloat`，并对 `0x7F/0x8F` 这类前缀公式建立解析入口；对单个公式缺失只隔离对应 record/variant，不能用一条坏公式中断整个平台。

### F-10 会话/服务：固定服务会话覆盖逐 ECU 证据，`routine2=4F` 是死代码

包内 SPECF 同时存在 `10 40`（`0x3DFBB3`）、`10 4F`（`0x3DFA1A`）和 `10 03/89/85/86` 模板；`data/sysdata-comm.json` 的 874 条 comm 记录里 `10 03=706、10 89=210、10 85=2、10 86=5`，且每个 sysId 有独立序列。

当前 `src/coder.js:2556-2569` 定义固定 `routine=0x40 / io=0x85 / measure=0x03 / reset=0x81 / routine2=0x4F`；`:2616` 只对 `coding/ident` 使用 `this.oemSession`，对其他服务使用固定值。`src/app.js` 的例程按钮一律 `enterSessionFor('routine')`，没有任何 `routine2` 调用点。

另外 `enterSessionFor()` 最终调用 `enterSession()` 时没有传 `oemSequence:true`，因此普通服务路径会走 `3E00` + 默认识别链，而不是该 sysId 对应的 comm 序列。

**修复：** 把“操作类型”加入 `setOemContext`/comm 选择键，按 `sysId + operation + 当前地址` 选帧序；`routine2` 不应作为死常量存在，应由位置/功能记录选择。对每个 sysId 的模板以原始 GAG 记录复算，禁止用全局固定会话表覆盖逐 ECU 证据。

### F-11 所有编码记录被硬编码为 `modelAmbiguous`，精确身份也无法解锁

> 2026-12-22 修复更新：本节保留零基线问题原文。当前实现已删除生成器中的统一
> `modelAmbiguous:true`，改用 `data/model-variant-relations.json` 的平台域关系与
> 当前 DSN `recordRef` 运行时证明；见 ADR 0015 和
> `tools/verify-model-variant-relations.mjs`。

`tools/build-package-runtime.py` 在多个写入分支硬编码 `modelAmbiguous: True`。当前磁盘上 14 个平台、4,363 个变体文件中，818,723/818,723 条 `codingItem` 全部为 `modelAmbiguous:true`；`src/schema.js:390` 在 `canWrite()` 最前面直接拒绝。

这不是缺少车型/变体证据。DSN 中已有可复算的精确身份规则，例如 9X1 Steering_Control_Unit 的物理记录在 `DSN.BIN:0x21FC3`，值集在 `0x22177`，规则 `_EPS_#000005#nein` 指向 `EPS_A2_3`；运行时也能通过该规则得到变体名。即便如此，`data/models/9X1/Steering_Control_Unit__EPS_A2_3.json` 的记录仍带 `modelAmbiguous:true`，`canWrite()` 继续返回 false。

**修复：** 把“平台归属”“模型归属”“运行时身份证明”拆成三个独立字段：平台归属可由 ALLDATA 证明；模型/变体关系由包内 `MENU + JOB + ALLDATA + DSN` 生成静态关系；运行时身份规则再提供当前 ECU 的精确变体。只有当三者都闭合时才允许 `canWrite()`，而不是用一个永久硬编码的布尔值把所有记录锁死。短期内继续保留 `writeRelease=false`。

### F-12 自动搜索硬编码 DME sysId/7E0

`src/app.js:1525-1526` 无论车型平台都先 `setAddress(0x7E0,0x7E8,'DME')`，再 `setOemContext('0x0e01')`。包内平台 DME/ECM sysId 显然不是统一值：9X6 `0x0101`、9X7 `0x0501`、E2 `0x0b01`、G1 `0x0c01`、CAJUN `0x0f01`、CS1 `0x1301`，只有 9X1 是 `0x0e01`。

因此非 9X1 车辆在自动搜索第一阶段会拿错误的 DME 实例发送错误会话/识别序列；OBD 广播 VIN 只是后续补救，不能覆盖这个错误。当前部分平台连 `DME` 名称都不在 9X1 的平台目录中。

**修复：** 自动搜索先走包内 VIN/OBD 链取得平台证据，再按平台选择 DME sysId；取得平台前只允许已由 431 证据支持的公共广播/非破坏性请求，禁止把 9X1 的 `0x0e01` 当通用身份。

### F-13 老代 KWP 序列中的 `81` 被静默丢弃

`PORSCHE_SYS_DATA.BIN` 的 `0x0101` comm 记录在解码副本 `0x1318`（原始容器偏移 `0x1318+30`）引用命令 `0x00000001` 与 `0x00000005`；`GAG_COMMAND.GAG` 对应记录分别给出：

- `0x00000001` → `01 01 81`（record 1016，索引偏移 `0x221B`）；
- `0x00000005` → `01 02 1A 9A`（record 1020，索引偏移 `0x223B`）。

当前 `src/oem-enter-frames.js:939` 的 `OEM_SENDABLE_SID` 不含 `0x81`；`src/coder.js:970-974` 以“链路层/服务声明/复合脚本”为由跳过该帧。于是老代 sessionless ECU 的实际发送只有 `1A 9A`，与包内 `81 + 1A 9A` 不再逐字节一致。

**修复：** 把 `81` 作为 KWP 初始化/快启动分支显式建模，按适配器能力决定线上等价实现；不能在没有等价链路初始化证据时静默过滤。门禁应断言初始化的实发编码/链路命令，而不是只看 `1A`。

### F-14 123/123 A 与 14 条 unresolved 同时存在

机械检查当前账本：

- `tools/align431-rows.json`：41 baseline + 82 added = 123 行，123 行为 `A`；
- `data/align431-evidence-registry.json`：62 条目，14 条目为 `unresolved`；
- `node tools/verify-align431-evidence-registry.mjs` 实测打印 `REGISTRY_UNRESOLVED 14` 后仍输出 `VERIFY_EVIDENCE_REGISTRY PASS`、退出码 0。

更严重的是若某行把隔离状态当作对齐证据：`AD-FEATURE-FUNCSEQ` 检查 token `"mapped": 0`、`AD-FEATURE-MEASURE` 检查 `"groupCap":0`，即把“0 个可执行特殊功能”“只实现一个平台数据流”记为 A。`verify-u1-triple` 也把 U1 的“无猜测值”当作通过条件，而不是把目标字节坐标补齐。

**修复：** 账本的 A 判据必须是“当前生产消费者 + 原始字节复算 + 可执行向量 + 负变异”四项同时成立；registry 有 unresolved 时任何关联 row 都不得为 A；隔离项只能记 `quarantined`，不能记 `A`。`audit-align431` 和 registry gate 必须对不一致返回非零。

### F-15 编程链被通用编码块读写替代

431 包内存在 `libPORSCHE_PROGRAMMING.so`，导出 `PorscheProgrammingFunc`（VA `0x1DBE8`）、`PorschePreProgramming`（`0x1DDEC`）、`PorscheDoProgramming`（`0x1E010`）、`PorschePostProgramming`（`0x1E01C`）和 `PorscheEraseAndFlashBlock`（`0x1E48C`），并有 11 份平台 `*_FLASHCMDS.BIN`。

当前 `src/app.js:4937-4948,5689-5765` 的“编程”页只让用户手输一个 LID，随后调用通用 `coder.readBlock()`、`coder.securityAccess()`、`coder.uds()` 和回读；它不读取 `FLASHCMDS`、不解析 XML/FLASHFILEINFO、不执行预编程/擦除/分块刷写/后编程。即使把编码块写成功，也不能称为 431 编程链对齐。

**修复：** 把编程单独建模为包内 XML/flash 数据驱动状态机：解析 `FLASHFILEINFO/DATABLOCK/SEGMENT/SECURITY`，按 `PreProgramming -> Erase/Flash -> PostProgramming` 执行，并把每个块/参数绑定到原始 `FLASHCMDS`、编程 SO 函数 VA 和真车回放。该链在证据闭合前应与 DTC/特殊功能一样明确标为未完成。

**2026-12-22 修复结果（#27）：** `tools/build-programming-ir.py` 从原始包重算全部
11 份 `FLASHCMDS` 与 `libPORSCHE_PROGRAMMING.so`。容器解析得到 1,526 个成员，
1,522 个 XML 严格解析成功；`E3/G2/G3/J1` 中同名
`A6542EC238630DB9D90DFE17EECB4E71.BIN` 因未转义引号在第 775 行第 50 列失败，
4 份均保留原 offset/length 并隔离。IR 还保存 3,089 条规则、1,409 条 Action、
28,378 条诊断服务及 741 个控制原语成员的来源。

SO 五个入口均有 VA/size/原始函数 SHA；`PorscheProgrammingFunc` 的 `TOKEN+0x63D == 0x10`
分派、Pre 的 6 个查询 + final 帧、flashEntireData 的 `ERASE` 分支、Erase/Flash 的
8/14/下载/3/26 字节模板、Post 的 1 秒等待与 doPostFlashing 都由原始指令和 `.rodata`
坐标证明。`src/programming-ir.js` 只接受离线回放，正向覆盖完整链路，负向覆盖非 UDS、
未知 TYPE、缺 security/data、Pre/Post 响应门失败、Flash 失败后 Post 清理、模板变异和
0 长度尾帧隔离。门禁 `tools/verify-programming-ir.mjs` 真读 IR、原包并执行状态机。
真实 ECU 编程没有开放，`Coder.writeRelease=false` 不变。

## 文档与实现的口径漂移

- `README.md` 和 `docs/USER-GUIDE.md` 把 DTC、数据流、执行器、特殊功能描述为可用功能；当前分别是“原始记录不解码”“仅 9X1”“跨平台混用且有默认载荷”“0 executable”。
- `docs/ARCH-全链路真实对齐-20261120.md:390` 写“SPECF 687 功能原样执行”，当前 `function-sequences.json` 是 1,595 个符号、0 executable，`special-function-map.json` 是 0 mapped。
- `docs/CURRENT-STATUS.md:139`、`scripts/sync.mjs`、`tools/build-align431-rows.mjs:947` 仍写测量 49,370 条；实际 `data/measure.json` 是 73,344 条。
- `docs/CURRENT-STATUS.md:116` 写 2,589 个变体和 518,203 条记录；实际磁盘平台 canonical 是 4,363 个变体文件、818,723 条 codingItem，按 25 个车型累加目录是 1,161,028 条（模型目录在平台内重复复用）。
- `docs/CURRENT-STATUS.md` 顶部已经写明“不能宣称全链路已与 431 完全对齐”；但同一仓库的 123/123 A 账本、功能表和公开 README 仍造成相反口径，必须统一为部分完成/隔离状态。

## 修复顺序与验收门

### Phase 0：保持只读并停用以下能力

继续令三个写发布开关保持 `false`；F-04/F-05/F-15（离线链）与 F-01/#29 已关闭，F-08 特殊功能控制流闭合与独立写发布评审未完成。将特殊功能、跨平台执行器、数据流、DTC 原始记录明确标为“未完成/只读”，不要把 `quarantined` 计入 A。

### Phase 1：先修可能写错对象的 P0

1. **已完成（#29，已关闭）**：native `0x100359` 与 adapter roundtrip 分层，n==0/table/measured 均执行绑定确认；981 Cayman DME/BCM 只读实车通过，包内四类完整请求键与低 16 位补零行归一闭合；见 ADR 0018。
2. 备份持久化 `platform/wireLid/wide`，`_restore` 与恢复页统一走 `writeLidBytes()`。
3. 执行器只消费包内状态；没有状态/模板的项 fail-closed；按平台/模块索引。
4. 建立 SO 离线重放器，重新生成 seed/key provider manifest，所有 2/4 字节 seed 均有 SO 输入/输出向量。
5. **已完成（#9）**：写行为证明按 5 类 818,674 条可写记录生成 18 场景/141 帧事务向量，加入记录级与独立 `.so` 副本 mutation gate；但仍不能作为真车写入发布授权。

关门前必须实跑：9X7 LID `0x0A/0x100` 恢复字节等价、`n==0` 与 `n>0` 绑定帧序列、无状态执行器不发 `2F`、2 字节 seed 与 SO 逐位一致、每个写事务与 raw GAG/SO 期望逐字节一致。

### Phase 2：重建数据 IR

1. `measure` 遍历全部 14 个平台，输出 raw/decoded/Hash/offset，解析 compound subindex、RAT_FUNC/COMPUCODE，并按变体/身份条件投影。
2. 执行器遍历 ALL_ACTINFO 全部平台块，记录 platform/module/variant/模板偏移和实测状态。
3. 特殊功能从 `libPORSCHE_SPECF.so` 的控制流和 `.rodata` 模板生成可执行轨迹；不允许关键词扫描、不确认的 `31 xx`、截断或默认参数。
4. DTC 实现 descriptor format 1/2 及剩余分支的独立向量；读码调用走每 sysId 的 comm/GAG 记录。
5. 身份公式实现 CALC 表达式 VM；单个坏公式只隔离对应 record/variant，不使整平台失去身份裁决。

### Phase 3：修正会话与入口链

1. `sysId + operation + 地址` 决定 comm 序列；移除固定 `routine=40/io=85/measure=03` 对逐 ECU 证据的覆盖。
2. `routine2=4F` 必须由功能/位置记录实际选择，不能保留死常量。
3. 老代 KWP 的 `81` 初始化或等价链路命令必须实现并留帧证据。
4. 自动搜索从 VIN/OBD 平台证据进入；禁止所有平台固定 `0x0e01/7E0/7E8`。

### Phase 4：车型归属与写发布

从 `MENU + JOB + ALLDATA + DSN` 生成 `model -> platform -> module -> variant -> record` 的显式关系，区分静态关系与运行时身份证明；禁止用永久 `modelAmbiguous:true` 替代证明，也禁止删除闸门来“修复”。只有同时满足静态关系、当前身份裁决、地址绑定、写入帧、回读结果时才允许开放单项写发布。

本阶段包内部分已完成（2026-12-22）：关系图、运行时消费者、反例门禁和 ADR 0015
均已落地；F-05/#9 与 F-01/#29 已关闭，三个写发布开关默认关闭不变，真实发布仍需 F-08 控制流闭合与独立写发布评审。

同日 #25 分域闸门已按 ADR 0019 落地：普通编码、特殊功能、未来编程三个开关互不放行，
`17/27` 显式域，特殊入口关闭时零诊断帧。F-08 可执行控制流仍未完成，独立写发布评审仍未进行。

### Phase 5：重做门禁

- 禁止以 quarantine、`mapped:0`、文件存在、字符串命中等作为 A；
- registry 有 `unresolved` 时关联 row 必须失败；
- 每个“全链对齐”结论必须给出 raw 坐标、生产消费者、可执行向量、负变异结果和复跑退出码；
- 所有统计从当前磁盘/原始包重算，不得沿用 49,370、2,589、518,203 等旧数字。

## 本次已验证的正面项

- YZJM 解码容器校验、`COMMAND.GAG` 原始成员与解码 SHA 一致；
- 写入值位宽/范围检查已改为不可关闭的构帧不变量；
- `7F xx 78` 默认不重发原请求、不补发 `3E00`，只有显式工程开关保留 `OUR_DESIGN` 路径；
- `sendPending` 和 ISO-TP 分段器具备重组长度/连续帧序号/填充校验；
- DSN 身份规则解析本身严格消费 781 个物理记录；107 个引用公式现由 CALC/SYSP VM
  覆盖（ADR 0016），旧的 `modelAmbiguous` 策略已改为平台域关系与运行时 DSN 证明
  （ADR 0015）。
