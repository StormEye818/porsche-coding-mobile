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

## F-01（高，离线状态机已收口、ELM327 策略已接入）：车辆识别主链恢复

字节证据：libPORSCHE_SYSP.so 文件/虚拟地址 0x022450 起是真实 Thumb 函数体，原始字节 2d e9 f0 4f 03 af ad f5 fc 5d 85 b0 05 46 d8 48...；Capstone 解码首段为 push.w {r4,r5,r6,r7,r8,sb,sl,fp,lr} / sub.w sp,#0x1f80 等，并含多个通过 GOT 的间接调用。函数实际存在于包内，不能以“无法离线复现”作为收口理由。

修复前实现证据：`src/coder.js` 曾写明原厂模板运行时分支不跑，并使用 `221102/221101` 与保守串行链 `1003/22F190/1A90/2151`。这是自定适配策略，不覆盖参考包已恢复的身份选择分支。

修复方案：用包内 Unicorn/现有 lib-oracle 把 0x22450 完整执行起来，记录 GOT 依赖、模板表索引、每次分支谓词和输出读写；先从函数入口对若干已支持平台回放，再把成功请求/响应分类编译成 JS 状态机。验收必须是原厂函数回放输出与 JS 序列逐请求一致，反例覆盖每个分支；在完成前从“全链路全 A”中隔离该阶段。

阶段复核（2026-12-23）：按库自身映射加载 SYSP，执行初始化构造与 `OpenDiagCommDll`/`OpenDiagReadFileDll`/`OpenPORSCHEEnterSysPassworddll`/`OpenDiagLinkFuncDll` 后，可从 `0x22450` 入口执行到 `-1`、`0x55`、`0xAA` 三类返回；`GetTryCommTimes` 为 0、未知协议模式 1/2/0x10/0x20 之外的配置会耗尽重试返回 `-1`，KWP 分支成功返回 `0x55`，CAN 分支成功返回 `0xAA`。交叉引用给出 12 个直接调用点：`PorscheReadVIN` 3 个、`PorscheGetVinAndOdo` 6 个、`PorscheReadVehicleVin` 3 个；调用前 `r0` 分别传入 `0x0309`、`0x0608`、`0x0101`、`0x0108`、`0x0308` 等系统 ID，`0x55/0xAA` 是该层返回结果，不是身份请求帧。`0x22450` 把系统 ID 写入 token `+0x64c/+0x24`，按 token `+0x63d/+0x64e/+0x654` 选择 KWP/CAN 调度，再经 `FromCmdIdToCmdBuff`、`PorscheCommunicationPro` 等 GOT 回调构造和发送。该阶段证明 `0x22450` 是通用发送层，身份分支还须从三个调用者追到真实命令缓冲和线上字节。

修复状态（2026-12-24）：已完成三个调用者、0x22450 调度层和 FILE/COMM 下层回调的执行回放。加载器应用真实 ARM 重定位；39 条原生向量覆盖 12 个直接调用点、系统 ID、协议模式、重试次数、返回码和失败分支；23 条线上帧向量由原始 GAG 字节和真实命令转换函数闭合，`22140A` 缺项保留，不补造。`PorscheReadVehicleVin` 的六条选择分支已逐请求差分并落到纯 JS 策略；406 条平台 profile 覆盖 377 个系统，用于区分可由 ELM327 执行的普通队列与未证队列。

运行时实现位于 `src/vehicle-identity-native.js`、`src/vehicle-identity-policy.js`、`src/elm-vehicle-vin-runtime.js` 和 `src/vehicle-identity-system-profiles.js`。真实连接创建的 Coder 使用显式 `elm-first`：先经真实 ELM327 地址设置与诊断收发执行 `0900 → 0902` 或 `1003 → 22F190`；两条 CAN 路线均失败时，只执行有完整线上证据的 `0x0608` 普通队列 `1089 → 1A9F`。`0x0309` 含 `flag 3` 复合脚本、`0x0101` 缺少显式 CAN 地址，均保持 `VEHICLE_VIN_SYSTEM_DISPATCH_UNPROVEN`，不拆成猜测帧。未证或失败时记录原因并回到原有保守链；该回退属于 ELM327 适配层的 `adapter-owned` fail-closed 行为，不计作参考行为等价。

策略运行只临时切换 `tx/rx/protocol`，结束时恢复原 ECU 地址与会话上下文；VIN 从当前分支的精确响应头后固定取 17 字节，保留中间 NUL，短载荷和错误头返回空值。测试使用明确标为 `synthetic` 的合法 17 字节 fixture；带 `*` 的脱敏实车捕获只证明帧结构、长度和回放自洽，不参与真实 VIN 值验收。

验证结果：原生向量与状态机 17 项、ELM327 运行时 15 项、Coder/ELM327/MockAdapter 集成 7 项、线上帧 23 条、平台 profile 406 条/377 系统、VIN 固定 17 字节 5 项均通过；生成器与消费者契约覆盖 `vehicle-identity-native-oracle.py`、`vehicle-identity-wire-oracle.py`、`vehicle-identity-platform-oracle.py`、`vehicle-identity-caller-profiles.py`、`vehicle-identity-system-oracle.py` 五组真实产物，完整契约门禁 `count=43 external=3` 退出码 0。契约提交 `7489b60d` 后执行完整 `npm test`，退出码 0。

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
| 车辆/车型识别 | SYSP 0x22450、0x29fb8、0x2a4b4 等函数真实存在 | F-02 固定 17B 已修；F-01 三个调用者、下层命令转换、平台/系统 profile 与 JS 选择策略已离线收口，ELM327 两条 CAN 路线和普通 `0x0608` 队列已接入；复合脚本 `0x0309` 与缺地址 `0x0101` 保持未证并 fail-closed，不宣称全部参考行为等价或全平台实车通过 |
| 进模块/会话 | SYS_DATA 命令/序列、libPORSCHE_LINK/FILE | F-03 无证回退已清除并 fail-closed；仍欠逐平台、逐分支的原厂进模块序列增量重放矩阵 |
| 请求键→CAN绑定 | FILE/DRIVELINKS、SYS_DATA路由 | DriveLinks 原生块头、记录布局、有效记录绑定与92条MAP外账本已在执行项3闭合；CAN只来自SYS_DATA 及逐平台路由边界仍需独立重放 |
| seed/key安全访问 | libPORSCHE_ENTERSYSPASSWORD.so及包内算法程序 | 本轮未从零重证全部provider；旧204/1208只能当待复核向量，不能当最终证据 |
| 读数据/测量/编码记录 | ALLDATA/GAG/READWRITE/measure/ coding记录 | 旧门禁覆盖广；需以原始函数/数据重做字段级对账，未在本报告宣称全通过 |
| 写/例程/特殊功能 | OUTPUT/GAG/SPECF等 | F-04 已把 OWN_DESIGN 安全适配与 431 行为分账；原厂控制流仍未完成，三分域写发布开关全部关闭，不开放真车写入 |
| UI/产物 | 自有代码无431对应物 | 只能验证数据来源和协议一致性，不能把UI设计算作431行为 |

本次没有足够依据把整张表宣称为“已全量等价”。后续必须按域产出原厂函数/数据坐标、当前实现坐标、等价/偏离/未证状态和可执行反例；任何无法直接映射的项继续追 native 调用与数据，不以经验、旧审计结论或“不在包内”结项。

## 执行计划与提交状态

状态更新：2026-12-24，审计启动代码基线 `824eeb74`，F-01 后续提交覆盖 `25d41d94..7489b60d`。每个工作项形成一个独立提交；提交说明必须写清包内字节证据、代码变化、验证结果和剩余边界。新提交信息、新增说明使用“参考包、原生代码、字节证据”等中性术语。

| 顺序 | 工作项 | 状态 | 提交与完成条件 |
|---:|---|---|---|
| 0 | 固定 DriveLinks v4 与审计基线 | 已完成 | 提交 0f292d9e。独立对账器、v4 数据、绑定字段 fail-closed 和审计报告一并固定 |
| 1 | VIN 固定长度与会话证据校验 | 已完成 | 提交 378ee8ae。固定17字节门禁及无证据零发帧测试通过 |
| F-04 | OWN_DESIGN 行为清单、退出开关与 431 统计排除 | 已完成 | 提交 b1f86c04。`src/own-design.js` 单列 8 条，适配器 roundtrip API 默认 fail-closed，仅两处 ELM 路径显式开启且不写 native；`verify-own-design-boundary` 9项、`npm test` 完整退出码0，正式汇总 `A=123/123 includedOwnDesign=0 excludedOwnDesign=8`。证据见 `docs/evidence/431-own-design-boundary.md` |
| 2 | 车辆识别原生函数完整重放与 JS 状态机 | 已完成（ELM327 可证范围） | 提交 `25d41d94..7489b60d`：真实重定位加载、39 条原生向量、23 条线上帧、六条 VIN 选择分支、406 条平台 profile、377 个系统与受限 JS 状态机；真实连接路径以 `elm-first` 执行两条 CAN 路线及普通 `0x0608` 队列，恢复原地址并保留固定 17 字节。复合脚本 `0x0309`、缺地址 `0x0101` 和未证 dispatcher 不映射猜测帧，由适配层 fail-closed 回退并记录原因；该边界标为 `adapter-owned`，不计作参考行为等价。门禁与完整契约已接入，剩余实车覆盖另列 |
| 3 | DriveLinks 原生遗留边界 | 已完成 | schemaVersion 5：0x28D3 20行按原生普通块读取转 verified；460个合法记录头行从 mismatch 恢复、27个无效头保留隔离；19个0x1001/0x1002记录按 count×14B 解布局；92条旧MAP外项=35系统/1015 verified+6 placeholder。生成器、bind-plan、独立校验和证据已同步；见执行项3表 |
| 4 | 其余链路从零复核 | 已完成 | 2026-12-24 四个子域均落独立账本和门禁：协议/安全 21 项、读取/测量/编码 12 项、写/编程/issue #25 延期边界 17 项、UI/发布面 9 项；生成器消费者契约 `count=47`。818674 条写记录、1595 个特殊功能符号零执行；真实写入与特殊/编程执行关闭。证据总览见 `docs/evidence/item4-closure.md` |
| 5 | 最终整链验收 | 已完成 | 基线 `aab18de4` 的干净隔离工作区完成同步、普通完整回归与 `test:full` 严格档，最终退出码 0；47 项生成器消费者契约通过。首轮瞬态子门禁失败已隔离复跑并补强诊断，第二轮完整严格档通过；实车覆盖矩阵与未做项见 `docs/audits/2026-12-24-final-strict-acceptance.md` |

执行约束：不把中间探针、局部通过或未完成分支计作工作项完成；一项未达到提交条件时继续处理，不以阶段小结代替完成。若为隔离风险需要临时内存补丁，只用于查清初始化依赖，不写回原始包，也不作为行为证据。

## 当前工作状态与实车待办（审计基线 824eeb74；F-01 提交至 7489b60d）

### 总览

| 状态 | 工作 | 证据与边界 |
|---|---|---|
| 已完成 | DriveLinks 原生块头、记录布局、行/记录 mode 分域、92条MAP外项 | schemaVersion 5；有效唯一行3,063、verified3,036、invalid-record-header27、placeholder12、ambiguous/inferred0；提交 `824eeb74` |
| 已完成 | F-02 固定VIN、F-03 会话fail-closed、F-04 OWN_DESIGN边界 | 对应门禁与 `b1f86c04` 等提交已固定；OWN_DESIGN独立统计，不混入431一致性 |
| 已完成（离线可证范围） | F-01 车辆识别原生调用者、回调与 ELM327 策略 | 三个调用者与六条选择分支已回放；23 条线上帧、406 条平台 profile/377 个系统及受限状态机已验证；真实连接启用 `elm-first`，两条 CAN 路线与普通 `0x0608` 队列可执行；未证 dispatcher 记录原因后 fail-closed，不冒充参考等价 |
| 已完成 | 执行项4：路由/会话/seed-key、读取/测量/编码、写边界、UI/发布面 | 四个独立账本与门禁闭合；协议805 ECU/204 provider、572514测量、818723 coding、818674写记录、4363模型文件、4432同步文件；特殊功能按issue #25延期且0可执行；契约count=47 |
| 已完成 | 执行项5最终整链验收 | 基线 `aab18de4` 上同步、完整回归与严格 `test:full` 最终退出码0；契约 `count=47`，实车覆盖矩阵与发布边界已固定 |

DriveLinks、VIN 固定长度、会话 fail-closed 与 OWN_DESIGN 的既有验证对应代码基线 `824eeb74`；F-01 后续验证对应提交 `25d41d94..7489b60d`，并已在完整回归中再次通过。本地分支提交尚未推送，是否推送是外部同步动作，不影响上述审计结论。

### 实车状态

已有实车验收可复用，不重复跑车：

- 981 Cayman DME、BCM 的只读请求键绑定验收（`docs/realcar/2026-12-23-981-f01-binding-accept.md`）；
- PDK `0x0E02/0x0E44` 请求键 `0x192/0x196` 的真实只读回帧与绑定验收（`docs/realcar/2026-12-23-issue31-pdk-binding-accept.md`）；
- PDK 身份规则与蓝牙后台断开恢复等既有实车记录。

后续实车工作按下表执行；本轮没有新增实车上车，DriveLinks、OWN_DESIGN、seed-key向量均为离线取证。

| 实车项 | 当前可做到哪一步 | 上车前置与边界 |
|---|---|---|
| DriveLinks 新恢复请求键/29个变化ECU视图的运行时确认 | 已具备schemaVersion 5离线依据，可开始整理最小只读探针清单；PDK已覆盖项不重复 | 只验证运行时实际选中的请求键、候选CAN对与受影响ECU，不批量发送全部新键；以真实回帧ID和正/负响应确认，仍不标新ECU已绑定 |
| 路由/会话未覆盖单元 | 可先用981、PDK等已有捕获填覆盖矩阵 | 只对现有日志未覆盖的平台/ECU做只读捕获；确认ATSH/ATCRA、真实回帧ID和进模块/会话帧序 |
| F-01 车辆识别原生链 | 离线状态机与 ELM327 适配已可执行，可先用受控原车捕获补齐 `0900/1003/22F190` 只读覆盖 | `0902` 脱敏捕获只证明结构；不得用打码 VIN 推断车型/年款。复合脚本 `0x0309` 和缺地址 `0x0101` 无稳定 ELM327 预期，不能为实车覆盖而猜帧发送 |
| seed-key真实ECU行为 | provider算法向量已重跑，可整理已有真车捕获 | 不混入普通只读路测；验证seed/key正响应或接受性会改变安全状态，必须专项授权且禁止猜key、连写和枚举尝试 |
| 读取/测量/编码物理值 | 可先做字段级离线对账 | 对未覆盖模块只读比较原始载荷、单位、物理值与原厂结果；编码写入需等对应写域发布资格 |
| 例程、普通写、特殊功能、编程 | 继续离线审计控制流 | 当前禁止真车执行；须完成对应域审计、独立写发布评审后，才在可控车辆或台架验证备份、写入、回读、终止/恢复 |
| 最终实车验收 | 继续复用已有捕获并维护覆盖矩阵 | 在F-01与执行项4收口后，按协议族、平台、功能风险补齐未覆盖代表；不要求每ECU重复，但未覆盖分支不得宣称为实车已验证 |

实车优先顺序：先做 DriveLinks 受影响请求键的只读最小确认和路由/会话日志缺口；F-01 可复用受控捕获补齐已有策略路线的真实覆盖，对未证队列不发猜测帧；读取/测量值在字段审计后验证；seed-key 专项验证及所有写入、例程、特殊功能继续受安全评审和发布闸门约束。

## 剩余工作明细与取证环境

### F-01 车辆识别原生链（执行项 2，已按 ELM327 边界收口）

| 子项 | 已完成内容 | ELM327 行为与关闭边界 |
|---|---|---|
| 原生加载与调用者 | `tools/sysp-native-loader.py` 应用真实 ARM 重定位；`vehicle-identity-native-oracle.py` 生成 39 条向量，覆盖 12 个直接调用点、三类返回与失败分支；`vehicle-identity-caller-profiles.py` 重放六条 VIN 选择分支 | 离线受控回放只证明函数分支、返回码和请求选择，不冒充实车观察 |
| 命令缓冲与线上帧 | `vehicle-identity-wire-oracle.py` 执行原始命令转换函数，把命令 ID、COMM 缓冲和实际线上载荷闭合为 23 条向量；`22140A` 缺项保留 | `src/vehicle-identity-native.js` 只按显式转换表发送已知线上载荷，缺失或负响应立即停止 |
| 平台与系统队列 | `vehicle-identity-platform-oracle.py` 生成 406 条 profile、覆盖 377 个系统；`vehicle-identity-system-oracle.py` 生成 ELM327 可观察的运行时 profile | `0x0608` 的普通队列 `1089 → 1A9F` 可执行；`0x0309` 含 `flag 3` 复合脚本、`0x0101` 缺显式地址，均保持未证，不拆帧猜测 |
| VIN 运行时策略 | `src/vehicle-identity-policy.js` 与 `src/elm-vehicle-vin-runtime.js` 执行 `0900 → 0902`、`1003 → 22F190`；成功时从精确响应头后取固定 17 字节并保留中间 NUL | `elm-first` 记录 `elm-policy:<分支>`；未证或失败记录原因后回到保守链，属于 `adapter-owned` fail-closed，不计作参考行为等价；结束时恢复原 ECU 地址与会话上下文 |
| 契约与回归 | 五组生成器/产物已登记到 `tools/generator-consumer-contracts.json`；原生 17 项、ELM327 运行时 15 项、Coder 集成 7 项、线上帧 23 条、profile 406 条、固定 17 字节 5 项均通过 | 完整生成器契约 `count=43 external=3` 退出码 0；真实车辆只读覆盖仍按下表现有捕获和受控采集逐步补齐，脱敏 VIN 不作为真实值证据 |

执行项 2 不再以“等待离线状态机”阻塞后续链路；F-01 的未证 dispatcher 分支已经转为明确的适配层行为边界，继续禁止把缺失分支写成参考行为已实现或全平台实车通过。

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

执行项4收口（2026-12-24）：协议/安全、读取/测量/编码、写/例程/特殊功能/编程、UI/发布面四个子域均已形成独立 JSON 账本与门禁，分别通过 21、12、17、9 项；生成器消费者契约最终 `count=47 external=3`。写账本实跑 REA 离线证据并确认当前写后回读属于自有安全包装、默认自动恢复关闭；特殊功能按 issue #25 当前产品范围保持 0 可执行，不计作执行项4未闭合项。执行项 4 已完成。

`npm test` 和 `align431 A=123/123` 是回归与统计结果，不替代实车覆盖结论。执行项 5 已于 2026-12-24 在基线 `aab18de4` 的干净隔离工作区完成严格 `test:full`，最终退出码 0；首轮瞬态子门禁失败、隔离复跑和补诊断后的完整通过均记录在最终验收报告中。离线审计执行项 0–5 至此全部闭合；真实写入/例程/特殊功能/编程和未覆盖实车矩阵仍按发布边界保持关闭或未证。
