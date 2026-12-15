# 2026-12-15 全链路零基线审计

> 审计对象：Porsche Coder `feature/9x7-9x1`，基线 `d608873d`；431 离线包
> `../02-431-original/porche-v24.58/V24.58`。本报告从原始包字节重新取证，
> 不采用既有审计结论作为真值；真车记录只保留为单独证据层，不拿来替代包内证明。

## 修复实施记录（追加）

2026-12-15 在 `develop`（基于 `c3439249`）完成本轮可安全收口部分；下面原始审计
正文保留为基线记录，不改变其取证意义：

- **真实写发布闸**：`Coder.writeRelease` 默认 `false`；真实端口在发帧前拒绝写类
  SID，模拟端口只用于离线演示/回放，不冒充真车。
- **P0-01（#10，已关闭）**：删除默认变体回退与身份阻断旁路；重进模块仍保持只读。
- **P0-03（#11，已关闭）**：删除静默位掩码截断，可表示性成为构帧不变量。
- **P0-02（#8，保持 open）**：精确名称未验证 provider 旁路已关闭；
  函数 VA、签名哈希、seed 宽度与包内输入/输出向量的强制绑定仍未完成，纳入 #8。
- **P0-04（#9，保持 open）**：静态快照授权已删除，运行时授权只接受当前进程真实
  执行后铸造的证明；期望帧由原始包字节生成并全量校验仍未完成，纳入 #9。
- **P1-01**：新增 `src/value-codec.js`，区分 raw/base type 与 physical/data type，
  实现 `IDENTICAL / LINEAR / TEXTTABLE / SCALE-LINEAR / TAB-INTP`、大小端、BitMask、
  文本/字节块、有符号/浮点往返；不支持或不可逆公式保持 raw-only 并拒写。
- **P1-02**：删除 `isDefault` 车型吸收；运行时改为 14 个平台 canonical 目录、
  2,589 变体 / 518,203 条记录，全部 `modelAmbiguous:true` 且 `canWrite=0`；
  4 个平台无法唯一证明的车型继续显式 ambiguous。
- **P1-03**：`data/bind-plan.json` 只保留 `commCat10` 静态 pair；
  `data/bind-plan-derived.json` 独立并标 `notForRuntime:true`。130 个高风险 sysId
  中 runtime 114、显式 fail-closed 16、未处置 0；623 个 sysId 无静默缺口。
- **P1-04**：`data/function-sequences.json` 改为 1,595 个符号的纯隔离清单
  （`executable:0`、`cmds:[]`），菜单实现映射不绑定未证明命令；
  `src/function-sequence.js` 在会话/总线前拦截未证明序列。
- **P1-05**：DTC 文本表按 `TCODE_CN.GAG` 重建 50,870 条并保留坐标；descriptor
  由 `PORSCHE_SYS_DATA.BIN` 真实 8 字节结构解析（643 sysId / 597 default / 46 变体
  消歧）。运行时按 `entryLen/headerLen/count` 切记录；12 个 format 分支在独立向量
  落盘前保持 `decoded:false`，不把边界解析冒称语义解析。
- **P1-06**：按 `libDEVICEID.so` 的 `keygen@0x70D4 / andr_memfread@0x7758` 重算 YZJM
  并做全量字节比较；模型/测量/DTC/actuator/coding-v2 均带原始与解码坐标。
  actuator 的 2,506 条目录改由当前 `ALL_ACTINFO.BIN` 9x1 块与 `DSTREAM_CN` 独立
  枚举，不读取 git 历史或上一版产物。
- **P2-01**：默认 `7F xx 78` 不重发、不补 `3E00`，以 `CodingError(nrc=0x78)` 返回
  结果不明；只有显式工程开关保留 `OUR_DESIGN` 续等。
- **P2-02**：测量页保留全量 49,370 条并改为 30 条稳定分页，移除数据层截断。

新增回归入口 `node tools/verify-p1-p2-reset-fixes.mjs` 已接入 `npm test`；
本轮审计账本为 123/123 行 A。P0-02/#8 与 P0-04/#9 未关闭，因此原始结论
“不能宣称全链路对齐”仍有效，真实车辆写入继续 fail-closed。

## 结论

**当前不能宣称“全链路已与 431 对齐”，也不应继续开放真实车辆写入。**

本次确认了 4 个 P0、6 个 P1 和 2 个 P2 问题。它们会分别导致：

- 身份未确认后仍可在再次进入模块时使用默认变体并放行写入；
- 未验证的 seed/key 算法可进入写入链路；
- 超出字段位宽的值被静默截断并写入，回读还可显示“成功”；
- 写流验证器没有验证任何“当前行为”，却在运行时把 13 项固定快照项宣称为全 A；
- 431 的字符串、字节块、线性公式、字节序与单位被压成无类型数字；
- 模型归属、地址候选、特殊功能序列和 DTC 解析均出现包内语义与运行时不一致。

本报告没有把任何问题归因于“包内没有证据”。下文列出的问题均有包内文件、哈希和字节
坐标；问题在于派生器丢了字段、生成器自造了默认值、运行时用了不同模型，或验证器没有
验证实际实现。

## 1. 输入完整性与解码链

- `../02-431-original/SHA256SUMS-02-20261125.txt` 中 193 个
  `porche-v24.58/V24.58/*` 文件逐个重算，193/193 与清单一致。
- 用 `libDEVICEID.so` 偏移 `0xFB52` 的 32 字节常量及 `YZJM` 解密变换，对 30 个 YZJM
  原始 BIN 重算，30/30 与 `decoded/` 逐字节一致。
  例：`9X1_ALLDATA.BIN` 原始 SHA-256 `25ef4a56…4d99b0d`，重算和
  `decoded/9X1_ALLDATA.BIN` 的 SHA-256 均为 `f32173d7…a76a2e`。
- `PORSCHE_CN.GGP` 的目录包含 `EXPRESS.GAG`，其原始成员范围为
  `0x180c8a7 + 0xbc0b25`。解出的 GAG 文件 SHA-256 为
  `62fc3b7ee38ecf51d45493aab37e09722a83761ce5b129a48e5774217496ca2b`，
  与 `decoded/GAG_EXPRESS.GAG.bin` 完全一致。

这证明本报告使用的 GGP、SO 和 ALLDATA 字节都能从原始包直接复算，不需要任何
“包外补充”。

## 2. 阻断问题

### P0-01 身份未确认后的默认变体会在再次进入模块时重新打开写闸

证据链：

1. `src/app.js:3368`、`:3376` 在变体未识别时置
   `state.identityUnresolved = true`，并跳过本次编码块加载。
2. 同一次 `enterSystem` 的后半段在 `src/app.js:3444-3467` 又执行：
   映射不一致且 `fits.length !== 1` 时，`state.selectedVariant[mod] = def`，
   其中 `def = autoPickVariant(mi, '').name`。
3. `src/app.js:4046-4048` 与 `:4053-4058` 只在
   `identityUnresolved && !state.selectedVariant[p.module]` 时拒写。
4. `state.selectedVariant` 只随车型切换清空；再次进入同一模块时
   `src/app.js:3278`、`:3337` 直接把它当成已选变体，随后正常加载编码块。
   因而第一次的未识别默认值会在下一次进入时变成可写变体。
5. 对当前 `models-catalog` 按 `variantMapsIdentical()` 同一签名复算：
   1,129 个多变体“车型×模块”中有 969 个映射不同，路径并非理论死角。

**修复：** 删除 `3446`、`3449`、`3466` 三处自动填默认变体的行为；将
`selectedVariant` 改成带来源的对象 `{name, source, evidence}`，只允许
`identity`、`partNumber`、`userExplicit` 或 `allVariantsIdentical` 四种已证来源。
`autoPickVariant(..., '')` 的结果绝不能写入 `selectedVariant`。

### P0-02 未验证的 seed/key 算法仍能通过精确名称进入写链路

`src/seedkey.js:117-183` 中只有 `9x7GW` 是 `verified:true`，其余大量变体（包括
`EPB`、`BMS2`、`RealTopview`、`EPS`）都是 `verified:false`。`pickVariant()`
会对精确名称返回这些对象，`makeProvider()` 也保留了 `verified:false`
（`src/seedkey.js:203-246`）。但运行时唯一的插槽拒绝条件是
`src/app.js:4020-4023` 的
`variantSource === 'alias' && verified === false`，于是“精确匹配但未验证”不会
被拦截。

一个可达实例：

- `918 Spyder` 的 `EPB` 与 `BMS2` 在 `data/drivelinks.json` 对应 sysId 下没有
  `modeVerified:true` 行，`variantForName('EPB')` 也不命中 32 位函数名表；
- 代码会落到 `src/app.js:3113-3114` 的 `pickVariant()` 分支；
- `pickVariant('EPB')` 和 `pickVariant('BMS2')` 都返回 `verified:false`；
- `data/models/918_Spyder/EPB_BaseSys.json` 有 419 个可写条目，
  `BMS2_BaseSys.json` / `BMS2_A1_1.json` 各有 10 个可写条目。

**修复：** 在 `Coder.securityAccessEx` 和所有写入入口统一要求
`seedKeyProvider.verified === true`，不得再只拦 alias。`verified` 必须绑定到包内函数
地址、签名哈希、seed 宽度和至少一组包内可复算的输入/输出向量。

### P0-03 越界值不报错，按位掩码静默回绕后写入并报成功

`src/schema.js:288-294` 的 `SAFETY.range` 默认是 `false`；
`src/app.js:3838`、`:3968`、`:4103`、`src/coder.js:1943` 都只在开关开启时检查范围。
`src/schema.js:189-205` 的 `injectField()` 则直接 `v &= mask`。

实跑纯函数结果：

```text
字段：8 bit，min=0，max=255，原字节 [0x12]
输入：256
fieldInRange=false
injectField([0x12], field, 256) => [0]
回读 => 0
```

界面此时会以“新值 256”进入确认，却在总线上写入 0，随后因回读得到 0 而报告成功。
负值也会被按补码掩码写入。这与 `AGENTS.md` 的“位宽或值域不足时停止写入”直接矛盾。

**修复：** 位宽、符号和值域是构帧不变量，不是可选安全增强。`parseFieldInput` 之后、
确认框之前必须严格拒绝；`injectField` 自身也要拒绝无法无损表示的输入，并在编码后做
`extractField(injectField(v)) === v` 校验。

### P0-04 写流“每次实跑 13 项”不是事实：验证器只检查快照自身

`src/write-alignment.js:156-179` 保存了固定的
`measuredKwp` / `measuredUds` 字符串和 `behaviorEvidence.* = true`。
`src/write-alignment.js:188-275` 的 `evaluateWriteAlignmentChecks()` 只对这些常量做
正则和布尔值判断；它没有 import 或执行 `Coder`、`MockAdapter`，也没有读取包内字节。
`writeProfileFromAlignment()` 却在运行时调用它，并把结果当作 `verified:true`。

`tools/verify-write-gate.mjs:358-384` 的“反例注入”也只是复制并修改
`WRITE_ALIGNMENT.measuredKwp`，不是修改当前 `coder.js` 的行为。这样可以得到
“60 通过 / 0 失败”，但不会发现上面 P0-01～P0-03 中的任何一项。

**修复：** 建立真正的行为验证器：每次使用当前 `Coder` + mock transport 构造真实帧，
与从原始包解析出的期望帧比较；将帧序列、会话、seed/key、地址绑定和值编解码都作为
可执行输入。删除 `behaviorEvidence` 这种自报布尔字段，禁止由常量验证常量。

### P1-01 公式、数据类型、字节序和物理值被丢弃，字符串字段被当成数字

包内 `PORSCHE_CN.GGP` 中 `EXPRESS.GAG` 的原始记录给出：

- `0xF00009BB`：`BaseDataType=A_BYTEFIELD, BitLength=400, HighLow=1`；
  GGP 绝对偏移 `0x1db1031`，解码正文长度 142。
- `0xF000000F`：`BaseDataType=A_ASCIISTRING, BitLength=88, DataType=A_UNICODE2STRING`；
  GGP 绝对偏移 `0x1d2b249`，正文长度 149。
- `0xF0003FFE`：`LINEAR, Xb=1.0, Xc=100.0, BitLength=8, HighLow=1`；
  GGP 绝对偏移 `0x20c2e71`，正文长度 205。
- `0xF0001EFE`：`LINEAR, Xb=10.0, BitLength=8, DataType=A_FLOAT64, Precision=2`；
  GGP 绝对偏移 `0x1ed81ab`，正文长度 178。

`libPORSCHE_CALC.so` 的导出表明确包含
`_Z12GetLINEARAnsSsSsPhiiiRSs`、`_Z18GetLINEARInputInfoSsRSsSsi`、
`_Z15GetSCALE_LINEARSsPhiRSsii`、`_Z12GetTEXTTABLEXXSsRSt6vectorISsSaISsEES2_`
等实现。REA 对 `GetLINEARAns` 的分析覆盖到完整 6,479 个 UTF-16 代码单元；
`libPORSCHE_CODING.so`/`libPORSCHE_READWRITE.so` 通过计算库指针调用公式引擎。

但运行时完全不同：

- `src/schema.js:218-245` 的 `decodeValue` / `encodeValue` 只处理 enum/switch，
  不读取 `formula`、`formulaKind`、`HighLow`、`DataType`、`Encoding`、`Precision`。
- `data/models/**/*.json` 的 1,490,288 条记录中，带原始公式 ID 的为 0，带
  dataType/encoding/byte-order 的为 0，带 file/offset/evidenceRef 的为 0。
- `data/coding-v2.json` 直接按原始 GAG 公式复算有 106 条 `bitsize` 与
  `BitLength` 不同；其中 218 条源类型是字符串/字节块却被标成 `kind:"number"`。
- 直接例子：`data/models/Boxster_981_/DME_BDE_Continental_BaseSys.json` 的
  `M数字块1`（chain `0xF0020F55`）在包内是 400-bit `A_BYTEFIELD`，
  当前 JSON 却是 `bitsize:1, min:0, max:1, kind:"number"`。这不是展示细节；
  它会直接决定读取宽度、输入控件和写回字节。
- `data/measure.json` 的 1,719 条全部只有 `express/name/unit` 的转写，
  没有 `formulaKind`、`xa/xb/xc` 或精度/字节序字段；`src/app.js:4980-5015`
  读回后直接显示原始整数，不执行任何公式。

**修复：** 建立与 ODX/431 公式引擎同义的统一 codec：保留 raw bitfield，另算 physical
value；实现 `IDENTICAL`、`TEXTTABLE`、`LINEAR`、`SCALE-LINEAR`、字符串、字节块、
有符号/浮点、BitMask、HighLow、Encoding、Precision、Unit。写入必须先做逆公式，再做
位宽与可逆性检查。对不支持的 formula/type，只允许显示原始 bytes，禁止构造写帧。

### P1-02 模型归属靠“默认模型吸收通用变体”，已产生大量跨车型泄漏

`rebuild-all.py:99-116` 对 `isDefault=true` 的模型执行：
`elif is_def and not re.search(<exclude regex>, variant): hit = True`。
它不是包内车型—变体关系，而是一个“没有明确车型词的变体就复制给所有默认模型”的规则。

当前数据直接暴露了后果：

- `data/model-map.json` 中 `911（964/993）` 只有一条
  `platform=9X6, pattern="964|993", isDefault=true, variantCount=0`；
- 但 `data/models/911_964_993_/` 下有 54 个 JSON、696 条编码项；
- 更明显的是 `GT2（996）`：其 `modelMap` 只列出 `pattern="GT2",
  isDefault=true` 的 9X1/CS1/918S 规则，没有 `911（996）` 所用的 9X6 平台；
  当前目录却生成了 249 个 JSON、120,547 条记录，平台分布为
  9X1 `59,932` / 918S `27,664` / CS1 `32,951`（9X6 为 0）。同目录还包含
  `EV_ECM40FSI0119P1906033P_001.json`（9X1）和 `ACC3_BaseSys.json`，
  说明 `isDefault=true` 把不符合显式模式的通用变体也收进了特定车型。
  `GT3（996）` 同样生成 254 个文件、119,791 条记录，平台分布同样没有 9X6。
- 例如 `E1_pcm2_bose_BaseSys.json` 明文只被 `Panamera-970` 的显式规则
  `E1_pcm2|pcm2` 认领，却同时出现在 `911（964/993）`、`911（996）`、
  `Boxster（986）`；同一版变体被复制到 4 个车型目录；
- 对全部目录按 `(platform,module,variant)` 聚合，存在 453 组跨车型重复变体、
  2,181 个重复文件、593,706 条重复行。

`data/models/911_964_993_/ACC3_BaseSys.json` 等文件会因此被
`loadVariantItems()` 当作该车型合法编码数据加载。模型归属错误会直接让用户看到并写入
不属于该车型的映射。

**修复：** 禁止正则/默认模型兜底。模型归属只能来自包内菜单、车型/平台目录与实际变体表
的连接；无法从包内唯一的变体必须显式标成 `modelAmbiguous` 并不进入写入口。为每个
`model×module×variant` 生成唯一 provenance 记录，并删除跨车型复制产生的派生产物。

### P1-03 地址候选包含大量自造派生项，且 provenance 与真值字段自相矛盾

`tools/export-bind-plan.py` 在原始 DRIVELINKS/SYS_DATA 记录之外又生成：

- `genRoutingStaticTable`：同代路由表 can 全集；
- `rx_for()` 的 `adapter-plus8-unproven`；
- `rxDefaultPlus8` 的无记录 `rx=tx+8`；
- 同代 `commCat10-family-default` 和其他 `derived` 候选。

运行时 `src/bind-plan-rows.js:99-115` 会把所有 `pairs`（包括 derived）输出，
`src/sweep.js:88-108` 再把结果送入 `probeAddressFor`，逐个发送在车探针。它们不是
431 的“某一 ECU 记录所指候选”，而是按代际/路由表/`+8/10/20/6A` 合成的猜测集合。

当前数量：

- 623 个 ECU entry、6,339 个地址 pair；其中 5,923 个标为 derived；
- 1,079 个实际车型×模块到 sysId 的映射中，264 个只有 derived 候选；
- 其中 33 个只有 `adapter-plus8-unproven` 的 `rx=tx+8` 候选；
- `provenance` 数组中有 3,723 个 derived pair 被同一条目同时标成
  `provable:"static"`；另有 2,200 个 derived pair 找不到对应 provenance 条目。

例如 `0x0101` 的 `pairs` 标为 derived，但 `provenance` 对同一 CAN/RX 行写
`provable:"static"`。这已经构成机器可判定的证据自相矛盾。

**修复：** 把“包内记录候选”和“工程推理候选”拆成两个文件/两个命名空间；真实设备
路径只能消费前者。没有静态候选时直接报“无包内寻址证据/不支持”，不得再发跨代广播
扫。生成器发现 pair/provenance 矛盾必须退出非零。

### P1-04 特殊功能命令序列是启发式拼出来的，并且运行时无法执行自己生成的命令

`tools/build-function-sequences.py` 的真实算法是：

1. 扫描 `.text` 字面池，吸附到模板区（容差 3 字节）；
2. `parse_at()` 遇非法就逐字节重新同步，最多容忍 24 个噪声字节；
3. 按 `OK_SUB31` 丢弃它不认识的 `31 20/33 20/32 20/32 10/33 10`；
4. 用关键词给 67 个中文功能选函数，取第一个候选；
5. 超过 60 条就截断。

`libPORSCHE_SPECF.so` 偏移 `0x3dfdf7` 的连续模板记录
实际包含：

```text
21 22 · 31 20 · 33 20 · 32 20 · 32 10 · 31 10 · 33 10 ·
31 01 04 29 · 31 03 04 29 · 22 04 C2 · 2F 04 01 03 FF 27 10 75 30 …
```

当前生成物 `data/function-sequences.json` 的 `P9x1_TIP_Oil_Filling` 只保留其中一部分，
并含有裸的 `31 10`。`src/app.js:4864-4875` 对裸 `31 10` 解析为
`sub=0x10, rid=NaN`，随后 `coder.routineControl()` 在 `src/coder.js:2168`
因 `Number.isFinite(routineId)` 为假直接抛错。当前 `special-function-map.json` 中有
45 个可见实现函数、54 个平台×功能项含有这种 2 字节 `31 xx`；这些按钮必然在执行中
失败或跳过原厂命令。

此外，当前出库的 `function-sequences.json` 有 72 个函数超过 60 条，最大 253 条；
而生成器明确会截断到 60。按仓库内生成器重跑会改变 72 个函数的运行时载荷，说明
当前文件不是该生成器的可复现产物。

**修复：** 立即从可执行目录删除全部启发式生成的 `zhMatches` 与无地址/无版本的
`function-sequences`。对每个 431 函数做真正的控制流提取：基本块、分支条件、循环、
动态参数来源、返回值判定；生成“具体输入下的唯一命令轨迹”，并附函数 VA/字节范围和
模板偏移。任何未解析分支的项只能只读展示，不能执行。

### P1-05 DTC 解析固定为 3 字节/条，绕过了包内的运行时 descriptor 分派

包内 `libPORSCHE_DTCF.so`：

- `PorscheReadDtc` 在文件偏移 `0x15b50` 读取 `[r8+0x6866]` 的 descriptor 值，
  `cmp r0,#0xb` 后执行 `tbh [pc,r0,lsl#1]`，对应 12 个格式分支；
- `PorscheCalcDtcCount` 在 `0x17dfc-0x17e24` 读取 descriptor 的
  `[r6]`、`[r6+2]`、`[r6+6]`，并对格式 3/4/5 分别计数。

运行时 `src/app.js:5091` 却始终传常量
`{entryLen: 3, headerLen: dtcHeaderLen, format: 2, count: null}`；
`src/dtc.js:69-100` 即使没有读取描述符也返回 `descriptorUsed:true`。
因此它不是“按描述符解析”，而是把固定 2 字节 DTC + 1 字节 status 冒充为按 431
描述符解析；对 package descriptor 的 4 字节/变长/其他 status 记录会产生错位。
这也是文档明确要求描述符路径、实现却固定值的情况。

**修复：** 从原始模块/ODX 数据中把 descriptor 作为记录字段带入
`readDtc()`；`parseDtcPayload` 必须按实际 `entryLen/headerLen/format/count` 运行。
无法拿到 descriptor 时只能显示原始字节，不能填 `descriptorUsed:true`。

### P1-06 运行时数据没有逐行字节溯源，生成器把语义信息丢了

本次对出库运行时文件逐行统计：

| 数据 | 行数 | 有 file/offset/e0Coord 的行 | 有 formula/dataType/endianness 的行 |
|---|---:|---:|---:|
| `data/models/**/*.json` | 1,490,288 | 0 | 0 |
| `data/measure.json` | 1,719 | 0 | 0（只有 `express` 数字串） |
| `data/function-sequences.json` | 687 | 0 | 0 |
| `data/dtc.json` | 4,059 | 0 | 不适用 |
| `data/actuator.json` | 2,506 | 0（只有部分 `ctrlBytes`/`chain`） | 不适用 |

`data/models` 还有明确的旁路默认/截断：

- `rebuild-all.py:131` 把找不到的名称层过滤掉；
- `:139-141` 把 `bitsize > 256` 的字段压成 1；
- `:145-160` 没有把 `BaseDataType`、`Encoding`、`HighLow`、`Formula` 带进产物；
- 后续脚本追加的 `kind/min/max` 是工程默认或按位宽推导，不是包内语义。

因此，尽管原始内容都在包内（`EXPRESS.GAG`/ALLDATA/SO 均可读），当前运行数据本身
无法完成“某一条 UI 行为 ← 哪个原始记录/函数字节”的逐字节证明。这是产物设计缺陷，
不是证据不足。

**修复：** 定义统一 IR（例如 `tools/package-ir`）：每条记录必须带
`artifactSha256 / member / rawOffset / rawLength / decodedOffset / recordIndex`；
同一记录同时保留 raw type、formula、bitmask、endian、unit、source access SID。
构建门禁要求每个运行时 JSON 条目回溯到 IR；无坐标的条目不进入 bundle。

### P2-01 `OUR_DESIGN` 保活帧仍在真实 78 响应循环里默认发送

`src/comm-timeouts.js:107-112` 明确定义 `KEEPALIVE_MS=2500`、
`MAX_PENDING_MS=60000` 为“我方设计值”，不是包内值；
`src/coder.js:1517-1535` 在收到多次 `7F xx 78` 后按该定时器发送额外 `3E00`。
即使假设它对某些 ECU 更宽容，这也**不是 431 行为**，而且会真实多写总线帧。

**修复：** 默认关闭任何包外保活/自动延长；仅在显式“工程兼容模式”中启用，并在日志
和验收记录中标为本项目行为。若要求严格 431 对齐，则必须从包内
`PorscheSendCommandByID`/`SetCommunicationMaximumWaitTime`/`PorscheSetLinkKeep`
的实际控制流重新建立超时与续等，不得把设计常量混入对齐矩阵。

### P2-02 测量页仍然人为截断 1,719 条数据

`src/app.js:4627-4641` 先筛选再 `.slice(0,100)`，随后 `.slice(0,30)`。
`data/measure.json` 有 1,719 条；即使 `special-catalog` 的 bootstrap 能枚举全集，
主测量页仍只渲染前 30 条并声明全集只到 100。

**修复：** 改为完整分页/虚拟列表，逐条展示源头坐标与类型；在 `measure` 完成
公式/单位/字节序修复前，不能把 raw number 当成 431 测量值展示。

## 3. 已跑但不足以证明对齐的既有门禁

本轮只读运行了：

- `node tools/verify-write-gate.mjs` → 60/0；
- `node tools/verify-bindplan-runtime-contract.mjs` → 26 项通过；
- `node tools/verify-align431-evidence-registry.mjs` → 62 条目、14 unresolved，
  命令退出 0；
- `node tools/verify-catalog-frame-bytes.mjs` → 61/0。

这些绿结果没有覆盖本报告的 P0-01～P0-04 和 P1 findings：

- bind-plan gate 检查 `pairs` 的 derived/static 排序，却没有检查同一行的
  `provenance` 子数组是否自相矛盾；
- write gate 的注入对象是静态 `WRITE_ALIGNMENT` 副本，不是当前 `Coder` 的实发帧；
- catalog gate 只验证 actuator 帧与此前生成的表一致，不验证 431 的完整执行流、
  数据类型、公式、未解决参数和模型归属；
- evidence registry gate 验证“坐标字段存在、命令能退出 0”，不验证坐标所指向的指令
  是否与 `practice` 语义一致。

这些门禁可以保留为回归，但不能再作为“全链路 A 级 / 可发布”的主证据。

## 4. 修复方案与收口顺序

### Phase 0：立即止损

1. 在 `doWrite`、批量写、恢复、编程写、`runSequence` 含写命令和 `runRoutine`
   入口统一置只读，直到 Phase 1 完成。
2. 在 UI 标记以下数据“未通过零基线审计”：模型编码、测量、DTC、模型绑定、特殊功能。
3. 不再用当前 `npm test` 绿结果对外声称可写或全链路对齐。

验收：任何真实传输层都无法构造 `2E/3B/2F/31/27/17/14/11` 写类帧；所有入口有同一
deny reason。

### Phase 1：修复 P0 状态机与安全门

1. 变体状态改成单向状态机：
   `unresolved -> verified -> writable`；不得由 `unresolved` 自动回退成 `default`。
   重进模块不得清除 `identityUnresolved`，只有匹配/件号/用户显式选择可置 verified。
2. seed/key provider 必须携带 provenance：
   `verified`、包内函数地址区间、输入/输出测试向量摘要；任何 `verified !== true`
   在 `Coder.securityAccessEx` 与 `app.doWrite` 双层拒绝。
3. `injectField` 改为严格编码器：越界、负数、非整数、精度损失都返回失败，不再静默
   `& mask`；`decode(inject(value)) === value` 失败即拒写。
4. 删除静态 `behaviorEvidence` 作为写闸依据；新增真实执行门禁：
   对当前 `Coder` 实例化 mock transport，捕获真实帧，与从包内生成的期望帧比较。
5. 将 `OUR_DESIGN.KEEPALIVE_MS/MAX_PENDING_MS` 从默认 431 路径移除，改为显式
   非默认开关。

验收：为上述 4 个 P0 各写正/反例；反例必须在真实运行路径转红，且不能靠改静态 JSON
通过。特别测试“未识别变体进入一次 → 退出 → 再进入”仍必须只读。

### Phase 2：重建统一包内 IR，先于任何 UI 数据

新增 `tools/package-ir`，只从原始包/可重算解码缓存生成：

```json
{
  "recordId": "...",
  "origin": {
    "artifact": "PORSCHE_CN.GGP",
    "sha256": "7caf...",
    "containerMember": "EXPRESS.GAG",
    "rawOffset": "0x1db1031",
    "rawLength": 142,
    "decodedOffset": "...",
    "decoder": "..."
  },
  "payload": {
    "dataType": "A_BYTEFIELD",
    "formula": "IDENTICAL",
    "bitLength": 400,
    "bitMask": 0,
    "highLow": 1,
    "encoding": "Undefined"
  },
  "access": { "readSid": 34, "writeSid": 46, "lid": 182 },
  "relations": { "platform": "9X1", "module": "DME...", "variant": "..." }
}
```

要求：

- 原始 YZJM 的 30 个文件都能重算到 decoded 并比对 hash；
- GGP 成员定位与 GAG 解码给出原始容器成员范围；
- 任何被派生转写的字段，不得覆盖原始字段；例如 `bitsize=1` 只能是解析结果，不能由
  “不支持/越界”默认产生；
- `data/models`、`coding-v2`、`measure`、`dtc`、`actuator` 全由该 IR 生成；
- 每条运行记录至少有一条 `origin.recordId`，缺失就让构建失败。

验收：随机抽取和全量遍历都必须 100% 回算字节；删除/篡改包内一条 formula 或一个
function 模板，对应生成物或门禁必须变红。

### Phase 3：重做语义层，而不是修补输出

1. 实现类型化 codec：raw number、signed、float、string、bytefield、texttable、linear、
   scale-linear、bitmask、字节序、精度、单位全部覆盖；对每个公式做 forward/inverse
   对拍。
2. 模型归属改为包内 `platform -> model -> variant` 的显式关系；删除
   `isDefault` 正则兜底。无法唯一归属的变体不进入 model JSON。
3. 地址候选只允许来自有 record-specific 坐标的 DRIVELINKS/SYS_DATA 记录；删除
   `genRoutingStaticTable`、`adapter-plus8-unproven`、`rxDefaultPlus8` 的真实车运行时
   使用。每行同时输出 pair 与 provenance，由同一个对象生成，禁止双账。
4. 特殊功能必须从 431 函数控制流产生执行轨迹；禁止正则猜函数、禁止逐字节 resync、
   禁止 keyword match。对 31 子功能按包内实际长度处理，不能把裸 31 xx 一律塞进
   `routineControl`。未证明分支结果的功能只展示，不执行。
5. DTC 从包内模块 descriptor 解析全部 12 个格式；`descriptorUsed` 只在真实读取
   descriptor 后为 true。
6. 测量 UI 全量分页，显示物理值/单位/精度/数据源；原始值仅在诊断模式显示。

### Phase 4：把“全链路对齐”变成可证伪的能力

1. 输出 package coverage ledger：按 29 个 SO、89 个 BIN、9 个 GAG 登录
   函数/记录/命令的字节范围、消费者、运行入口、反例测试。
2. 每条 `align431-rows` 行必须有：
   `sourceRange`、`consumerSymbol`、`runtimeVector`、`negativeMutation` 四列；
   `A` 只能由当前实现和原始字节重算得出，不得只靠历史账本映射。
3. 删除“symbol 命中即通过”“命令读一段文件退出 0 即通过”的断言；所有证据执行器必须
   校验语义（指令/分支/数据字段），不是只校验地址存在。
4. 做 mutation gate：对包内模板、描述符字段、字节序、formula、地址候选、DTC format
   逐一篡改副本，要求对应运行时测试失败；若仍绿，证明测试无效。
5. 在干净 clone、无旧缓存条件下从原始包重新生成并通过上述门禁；任何失败项以
   `fail` 结账，不使用“包内无证据”或“硬件原因”作为默认结案理由。

## 5. 本报告对应的机读证据

同目录 `2026-12-15-fullchain-reset-evidence.json` 记录本次引用的 artifact SHA-256、
原始/派生路径、关键字节范围、对应源码行和实跑结果。所有问题都没有使用真车数据补洞；
真车证据只在原真车记录中作为独立 R 级事实保留。
