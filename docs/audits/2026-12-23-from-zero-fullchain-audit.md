# 从零全链路审计（自有实现 vs 431 原始包）

## 审计口径与当前边界

本报告只把磁盘上的原始包、原始 BIN/ELF 字节和当前源程序当作事实。既有“全 A”、PRD、交接经验和门禁通过数不作为证据；它们只在需要解释被审对象时引用。地址为 ELF 文件偏移/虚拟地址；运行时映射仍须由 ELF program header 或实际执行器确认。

原始包身份：libPORSCHE_SYSP.so，415,272 字节，SHA-256 a1e81fe9ade6f9a016d997988568253d92f778e9b0a43822da8e98b1af6082ca；PORSCHE_DRIVELINKS.BIN，118,172 字节，SHA-256 439236a5488083f7a6f11f0b2709b3fa2eda1670ada5d02349e77ab859a3b8a8；libPORSCHE_FILE.so SHA-256 80a4e5692adefa90a6bbf210bd6b9d5715eeb6410f3ee34f3bc25994e148bbab。

本轮先完成 DriveLinks 一二层及影响检查，再启动从零审计。下面列出已经有字节/源码双证据的问题和修复方案；没有把未重做的 native 全函数等价证明算作通过。

## D0：本轮对当前代码的影响与已修项目

- [后续闭合] drivelinks-v3 升为 schemaVersion 5；`Xml_GetDriveLinksAddress` 逐指令证明 0x28D3 走普通 `rowCount/candidateCount` 路径，20 行转 active/verified；`Xml_GetDriveLinksData` 按记录自身 mode 分派且 0x1001/0x1002 为 `u16 count + count×14B`。有效唯一行 3,063，verified 3,036，invalid-record-header 27，0xFFFF 占位12，inferred/ambiguous 0。92 条旧 MAP 范围外块=35系统、1015 verified+6 placeholder；PDK 请求键不变。详见 `docs/evidence/431-drivelinks-native-boundary.md`。原 v4 时的 3,043/20 inferred/487 mismatch 仅是该阶段历史快照。
- 0x0F41/0x0F51 第 3 项由下一目录块字节串入，blockKey 0x8D02/0x7403 与 sysId 低字节不变量冲突，且 addrBlock 越出 118,172B 文件，保留为拒绝诊断，不冒充记录。
- bind-plan 已重生：requestKeys 只取 active 行，mode/n/nMixed 只取 bindingFieldsVerified。0x0B1D/0C1D/0D1D/0E1D/0F1D 的 active 请求键补回，PDK 键不变，所有恢复项 bindDirect=false。
- 审计自己的第一版修复发现一个过度推断：0x28D3 从 +10 起 20 行结构连续、记录头合法，但原厂 Xml_GetDriveLinksAddress 的已见指令只特判首字节 0x1D，未证明这个扩展头会被原厂消费。因此该 20 行降为 inferred-layout，不提供请求键、不作为已验证 mode/n。结构推读不是原厂行为证明。
- QA 的高风险132项检查发现初版 verified-only 重算令 nMixed 项从132降为124，等于让8个含错位记录的ECU静默退出风险集合。已修为 nMixed 观察全部 active 行的实读 n，而 n_value/mode 仍仅取 verified；风险集合恢复132且 QA 17/17。该实例说明修复消费过滤时必须保留未知/歧义的风险信号。
- 原 generator-consumer-contract 声称静态真值门禁读 v3 做复算，实际 v3 变量未参与断言。本轮已改挂独立 verifier；首次严格全链暴露 JS 外层只接受 node 命令，Python 入口被拼成 node python3 导致退出 1，已补 node 透传入口并重跑。该项属于“文档写 A、门禁实做 B”的实例，已修。

## F-01（高）：车辆识别主链没有实现原厂分支，仍使用保守替代

字节证据：libPORSCHE_SYSP.so 文件/虚拟地址 0x022450 起是真实 Thumb 函数体，原始字节 2d e9 f0 4f 03 af ad f5 fc 5d 85 b0 05 46 d8 48...；Capstone 解码首段为 push.w {r4,r5,r6,r7,r8,sb,sl,fp,lr} / sub.w sp,#0x1f80 等，并含多个通过 GOT 的间接调用。函数实际存在于包内，不能以“无法离线复现”作为收口理由。

实现证据：src/coder.js:1301-1305 写明原厂模板运行时分支不跑；1354-1369 使用 221102/221101 与保守串行链 1003/22F190/1A90/2151；1364 明说 FUN_0x22450 运行时分支无法离线复现。这是自定适配策略，不是 431 全分支对齐。它会让不满足该串行假设的 ECU 走错身份读取序列。

修复方案：用包内 Unicorn/现有 lib-oracle 把 0x22450 完整执行起来，记录 GOT 依赖、模板表索引、每次分支谓词和输出读写；先从函数入口对若干已支持平台回放，再把成功请求/响应分类编译成 JS 状态机。验收必须是原厂函数回放输出与 JS 序列逐请求一致，反例覆盖每个分支；在完成前从“全链路全 A”中隔离该阶段。

阶段复核（2026-12-23，未闭合）：按库自身映射加载 SYSP，执行初始化构造与 `OpenDiagCommDll`/`OpenDiagReadFileDll`/`OpenPORSCHEEnterSysPassworddll`/`OpenDiagLinkFuncDll` 后，可从 `0x22450` 入口执行到 `-1`、`0x55`、`0xAA` 三类返回；`GetTryCommTimes` 为 0、未知协议模式 1/2/0x10/0x20 之外的配置会耗尽重试返回 `-1`，KWP 分支成功返回 `0x55`，CAN 分支成功返回 `0xAA`。同时 radare2 交叉引用给出 12 个直接调用点：`PorscheReadVIN` 3 个、`PorscheGetVinAndOdo` 6 个、`PorscheReadVehicleVin` 3 个；调用前 `r0` 分别传入 `0x0309`、`0x0608`、`0x0101`、`0x0108`、`0x0308` 等系统 ID，`0x55/0xAA` 是该层返回结果，不是身份请求帧。`0x22450` 把系统 ID 写入 token `+0x64c/+0x24`，按 token `+0x63d/+0x64e/+0x654` 选择 KWP/CAN 调度，再经 `FromCmdIdToCmdBuff`、`PorscheCommunicationPro` 等 GOT 回调构造和发送。故原修复方案的“从 0x22450 单独编译固定身份请求状态机”会混淆通用发送层与上层识别选择；后续闭合须同时重放三个身份调用者的系统 ID/返回码分支和下层真实回调，不能把当前受控回调探针算作 F-01 完成。本项仍未提交替代 JS。

## F-02（高，已修）：VIN 取值从原厂固定 17 字节变成可接受 11 字节并删除 NUL

字节证据：libPORSCHE_SYSP.so 0x02a4b4 起为真实 Thumb 函数；0x02a5bc 原始指令字节 11 22 解码为 movs r2,#0x11（长度 17）。函数体前部有固定缓冲区/栈帧操作。

实现证据（修复前）：src/coder.js:1314-1320 注释承认原厂对 VIN 键取固定长度 17 字节、原始字节 memcpy；1339-1344 实际先 Array.from(body.slice(...)).filter(c != 0) 删除所有 0 字节，再用 val.length >= 11 接受为 VIN。删除中间 NUL 会压缩后续字节，>=11 又会把不完整结果当完整 VIN，两者都与注释的固定长度原始拷贝冲突。

修复方案：VIN 键只接受响应数据区至少有固定偏移+17B，按原始17字节保存，不删 NUL、不因短串成功；解码/显示层单独处理不可打印字符。增加 17B 正常、11B截短、中间含0、错误负响应四类原厂回放向量，替换当前阈值分支。

修复状态：已按原厂固定17B修复并加入 tools/verify-vin-fixed17.mjs；见 docs/evidence/431-vin-session-failclosed.md。

## F-03（中高，已修）：会话选择无证据时仍静默回退，和“逐 ECU 证据驱动”不一致

实现证据（修复前）：src/coder.js:2694-2713 的 SERVICE_SESSION_BYTES 固定 coding=0x89/ident=0x03/routine=0x86/io=0x85/measure=0x03/reset=0x81/routine2=0x4F；sessionForService 在 OEM 序列找不到期望帧且 oemSession 空时返回 fallback，未知 kind 甚至再用 0x89。2729-2730 注释承认固定字节只是没有 ECU 证据时的 fallback。

风险：有证 ECU 走证据、无证 ECU 仍发固定会话，调用方无法区分两者；未知 kind 也可能被当成 coding 会话。它不是已证实的原厂行为，属于默认猜值。包内 SYS_DATA/进模块序列/命令表可用于继续追溯，不能停在“该 ECU 没找到证据”。

修复方案：返回值携带 provenance（oem-frame/sysdata/gag/native-none）；无证据时 fail-closed，不返回 0x89；未知 kind 直接拒绝。允许固定映射只覆盖有包内字节坐标的命令族，并为每种 kind 建原厂向量。

修复状态：2026-12-23 已按上述方案落地；原厂字节与验证见 docs/evidence/431-vin-session-failclosed.md。

## F-04（中，已标注的自创）：超时与适配器绑定证明不是 431 行为

src/comm-timeouts.js:95-118 明确把 KEEPALIVE_MS=2500、MAX_PENDING_MS=60000 定义为 OUR_DESIGN，并说明原厂不存在周期 TesterPresent；src/live-map.js 的 adapter-request-key-roundtrip 也是自有适配证明；src/write-alignment 的额外策略默认关。它们可以作为安全适配保留，但不能计入“和431一致”的行为数量。修复方案是在机器可读行为清单中单列 OWN_DESIGN，带启用条件和退出开关；431一致性统计排除这些分支，并用注入测试证明默认关闭、开启不冒充原厂。

修复状态：2026-12-23 已落地。`src/own-design.js` 单列 8 条记录，`oemByteCoordinate=null`、`includedInAlignmentStats=false`、`defaultEnabled=false`，每条含 `enabledBy`/`disabledBy`；`tools/audit-align431.mjs --own-design-only` 输出机读清单，正式汇总另列 `includedOwnDesign=0 excludedOwnDesign=8`。适配器证明 API 未显式开启时 fail-closed，两处 ELM 调用显式开启后仍写 `design=OUR_DESIGN`；78 保活与 5 个额外写策略默认关闭。`tools/verify-own-design-boundary.mjs` 用默认/显式/未知 ID 注入验证并接入 `npm test`；详见 `docs/evidence/431-own-design-boundary.md`。

## 全链路分域现状与后续审计队列

| 链路域 | 包内可追根 | 当前结论 |
|---|---|---|
| 车辆/车型识别 | SYSP 0x22450、0x29fb8、0x2a4b4 等函数真实存在 | F-02 固定 17B 已修；F-01 仍进行中，`0x22450` 通用调度层已回放到返回，调用者、真实下层回调与 JS 状态机未闭合；旧“全A”不能覆盖 |
| 进模块/会话 | SYS_DATA 命令/序列、libPORSCHE_LINK/FILE | F-03 无证回退已清除并 fail-closed；仍欠逐平台、逐分支的原厂进模块序列增量重放矩阵 |
| 请求键→CAN绑定 | FILE/DRIVELINKS、SYS_DATA路由 | DriveLinks 原生块头、记录布局、有效记录绑定与92条MAP外账本已在执行项3闭合；CAN只来自SYS_DATA 及逐平台路由边界仍需独立重放 |
| seed/key安全访问 | libPORSCHE_ENTERSYSPASSWORD.so及包内算法程序 | 本轮未从零重证全部provider；旧204/1208只能当待复核向量，不能当最终证据 |
| 读数据/测量/编码记录 | ALLDATA/GAG/READWRITE/measure/ coding记录 | 旧门禁覆盖广；需以原始函数/数据重做字段级对账，未在本报告宣称全通过 |
| 写/例程/特殊功能 | OUTPUT/GAG/SPECF等 | F-04 已把 OWN_DESIGN 安全适配与 431 行为分账；原厂控制流仍未完成，三分域写发布开关全部关闭，不开放真车写入 |
| UI/产物 | 自有代码无431对应物 | 只能验证数据来源和协议一致性，不能把UI设计算作431行为 |

本次没有足够依据把整张表宣称为“已全量等价”。后续必须按域产出原厂函数/数据坐标、当前实现坐标、等价/偏离/未证状态和可执行反例；任何无法直接映射的项继续追 native 调用与数据，不以经验、旧审计结论或“不在包内”结项。

## 执行计划与提交状态

状态更新：2026-12-23。每个工作项形成一个独立提交；提交说明必须写清包内字节证据、代码变化、验证结果和剩余边界。新提交信息、新增说明使用“参考包、原生代码、字节证据”等中性术语。

| 顺序 | 工作项 | 状态 | 提交与完成条件 |
|---:|---|---|---|
| 0 | 固定 DriveLinks v4 与审计基线 | 已完成 | 提交 0f292d9e。独立对账器、v4 数据、绑定字段 fail-closed 和审计报告一并固定 |
| 1 | VIN 固定长度与会话证据校验 | 已完成 | 提交 378ee8ae。固定17字节门禁及无证据零发帧测试通过 |
| F-04 | OWN_DESIGN 行为清单、退出开关与 431 统计排除 | 已完成 | 提交 b1f86c04。`src/own-design.js` 单列 8 条，适配器 roundtrip API 默认 fail-closed，仅两处 ELM 路径显式开启且不写 native；`verify-own-design-boundary` 9项、`npm test` 完整退出码0，正式汇总 `A=123/123 includedOwnDesign=0 excludedOwnDesign=8`。证据见 `docs/evidence/431-own-design-boundary.md` |
| 2 | 车辆识别原生函数完整重放与 JS 状态机 | 进行中 | 已按库自身映射执行加载初始化与四个 Open* 入口，从 `0x22450` 入口到 `-1/0x55/0xAA` 三类返回；交叉引用确认 12 个调用点传入系统 ID，`0x55/0xAA` 是返回码。下一步重放 `PorscheReadVIN`、`PorscheGetVinAndOdo`、`PorscheReadVehicleVin` 的系统 ID/返回码分支和真实下层回调，记录 GOT、参数与读写，再编译 JS 状态机并做逐请求差分和分支反例。当前保守链保留并排除在全 A 之外；完成前不提交半成品 |
| 3 | DriveLinks 原生遗留边界 | 已完成 | schemaVersion 5：0x28D3 20行按原生普通块读取转 verified；460个合法记录头行从 mismatch 恢复、27个无效头保留隔离；19个0x1001/0x1002记录按 count×14B 解布局；92条旧MAP外项=35系统/1015 verified+6 placeholder。生成器、bind-plan、独立校验和证据已同步；见执行项3表 |
| 4 | 其余链路从零复核 | 待继续 | 按风险依次复核路由/绑定/会话/安全访问、读取/测量/编码、例程/写入，最后为展示与文档。所有结论写明包内坐标、实现位置、等价/偏离/自有设计/未证及反例；细目见下节 |
| 5 | 最终整链验收 | 未完成 | 更新报告和状态，接入门禁，对最终代码执行一次严格整链并取得退出码0后收口 |

执行约束：不把中间探针、局部通过或未完成分支计作工作项完成；一项未达到提交条件时继续处理，不以阶段小结代替完成。若为隔离风险需要临时内存补丁，只用于查清初始化依赖，不写回原始包，也不作为行为证据。

## 剩余工作明细与取证环境

### DriveLinks 原生遗留边界（执行项 3，已离线闭合）

| 子项 | 现在离线做什么 | 何时才需要实车 | 关闭标准 |
|---|---|---|---|
| 487 个 `ambiguous-mode-mismatch` 行 | 已由 `Xml_GetDriveLinksData@0x18b74` 证明按记录自身 mode 分派、不比较行 mode；460个唯一行恢复 verified，27个指向0xFFFF非记录头的行改列 invalid-record-header | 新恢复请求键的实际 ECU 应答需对应只读实车/既有捕获；格式分类不需要 | 已关闭：ambiguous=0、inferred=0，27个无效头继续 fail-closed |
| `0x1001/0x1002` 载荷 | 已由 `0x18c56..0x18c6c` 后循环证明 `u16 count + count×14B`；19个唯一记录保存 countField/records14，长度按count，不以下一cmdptr截断 | 开放读/测/编码能力时另做运行时验证；本次格式闭合不需要 | 已关闭：布局与完整原始字节保留，0x1010业务模板语义仍不宣称解开 |
| `0x28D3` 与 20 条 inferred 行 | 已由 `Xml_GetDriveLinksAddress@0x18a0c` 证明普通块为 rowCount u8 + candidateCount u8 + candidates；0x28D3为20行/1候选0x003005EE，20行转 active/verified | 具体车型是否使用新请求键才需只读轨迹 | 已关闭：inferred布局清零，0x0B01请求键按原厂路径进入候选绑定 |
| 92 条 MAP 范围外条目 | 已由 BIN→v3 独立对账分类：35系统、92个普通非空块、1,021行出现，其中1015 active/verified、6 placeholder；全部带坐标留账 | 结构记账不需要；新键实际绑定需回帧ID | 已关闭：92条不因旧MAP遗漏被删，两条邻块伪条目继续 rejected |

上述四项均已完成离线取证与数据重生，执行项3不再有未证格式分支。实车只用于把“参考包语义可证”提升为“这台 ECU 实际支持”，不能代替原生字节取证；本执行项不开放写入。0x1010 的0x230字节业务模板仍按原边界保持 opaque，不属于本次已闭合的绑定消费字段。

### 其余链路从零复核（执行项 4）

- 路由/请求键/会话：逐平台重放请求键→SYS_DATA CAN 路由、进模块与会话选择；离线可完成静态/原生矩阵，实际候选绑定和新功能能力需要对应实车回帧。
- seed/key：用包内算法程序、manifest 与 SO oracle 从零重证 provider 和参数；真实 ECU 的 seed 形态、正响应和最终 key 接受只可由实车或受控真车捕获证明，旧 204/1208 向量不直接算作最终取证。
- 读取/测量/编码：离线追 ALLDATA/GAG/READWRITE/measure/coding 的字段、公式、位宽、记录 SID 与回读消费；实车确认实际支持集合、返回载荷、单位/物理值与原厂结果。
- 例程/写入/特殊功能：离线分离原厂控制流、参数来源与 OWN_DESIGN 安全闸；任何真实写入、例程副作用或特殊功能的运行能力都需独立写发布评审与实车验证，当前保持关闭，不属于本轮 DriveLinks 取证出口。
- UI/产物：离线验证数据来源、同步和协议一致性；自有界面不寻求 431 对应物，不计入 431 行为数量。

执行项4本轮进展（未收口）：从零重跑 `tools/seedkey-so-oracle.py`，204 个 provider、1,208 条包内 SO 机器码向量重新生成；`verify-seedkey-provider-binding` 29 项通过，含篡改函数字节/向量/manifest 的 fail-closed 反例。schemaVersion 5 后重新通过 `verify-bindplan-runtime-contract` 27 项与 `verify-align431-static-truth` 21 项，证明请求键与静态 CAN 对账未回退。路由/会话的逐平台矩阵、读取/测量/编码字段级核对及写/例程/特殊功能原厂控制流仍未完成，不因上述门禁通过而标完成。

`npm test` 和 `align431 A=123/123` 是当前回归与统计结果，不替代执行项 2/3/4；执行项 5 仍需在剩余项关闭后对最终代码执行严格整链并取得退出码 0。
