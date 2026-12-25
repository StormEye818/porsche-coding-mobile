# #35：DTC 上下文映射与状态边界

## 缺口

旧实现把 `PORSCHEDTCMAP.BIN` 中所有与 TCODE 文本相同的行汇总为一张全局
`preferredRaw` 表。该做法会把不同 ECU/变体的同名原始码合并，也会在重复描述时
失去模块上下文；format 1 的 2 字节标识还没有接入同一映射，状态也仅区分 UDS。

## 当前实现

- `tools/export-dtc-table.py` 从 `PORSCHE_SYS_DATA.BIN` descriptor 提取 sysId 高位族和
  header 第 4 字节路由键，再读取 `PORSCHEDTCMAP.BIN` 的根路由表、二级路由表和映射块。
- `data/dtc.json` schemaVersion 4 保存 50,870 条原文、151 条可达路由、120 个去重映射块、
  50,320 个查表键和 48 条故障类型。两条路径引用同一块时只保存一份，路由引用另有计数。
  type 3 行固定生成六位键；数值不超过 `0xFFFF` 的行另生成四位 format 1 别名。
  type 2 行只生成四位键。两个键宽共存，避免同一映射块服务 format 1 与 format 2
  描述符时按数值大小任选一种解释。
- `src/dtc.js` 仅在持有当前 sysId 与选中 descriptor 时查映射块。映射块没有原始码返回
  `no-catalogue-entry`，路由缺失返回 `no-module-mapping`，命中空文本返回
  `empty-description`；不再使用跨模块的全局首选文本或“全表唯一”回退。
- UDS 与 KWP 各自返回标准位定义来源；其它协议或非法状态返回
  `unknown-status-mapping`，同时保留原始状态字节。`TEXT_CN` 有精确文案的四项携带
  `textId` 和 `package-text-cn` 来源；其余四项明确标为 `protocol-standard`。
- `src/app.js` 传入当前 sysId、变体和实际 descriptor，并显示原始码、文本 ID、故障类型、
  状态以及缺失原因。

## 参考证据

`PORSCHEDTCMAP.BIN` 解码体 SHA-256 为
`b911e7903651354a9e3ecab36e142e176e96c09ab860710e1765baee07cfd0ee`。

### descriptor 路由

- **控制流核对**：`PoscheGetNewCarDtcAdd@libPORSCHE_FILE.so:0x1AC58` 读取文件头 `+9`
  的五项根路由，按传入对象的 `[+2]` 选择路由表；随后对映射表的四项大端键做二分查找，
  命中后把对应块偏移写到对象 `+0x409CE0`。根键 `0x0B..0x0E` 指向 `0x23` 的路由表，
  `0x0F` 指向 `0x47F` 的路由表。
- **观察**：`data/dtc-descriptors.json` 中 EPS_A2_3 的 descriptor 来自
  `PORSCHE_SYS_DATA.BIN:0x32BED`，原始 8 字节是
  `04 00 00 00 53 FF 02 03`；sysId `0x0E45` 的高位族是 `0x0E`。
- **推断**：`0x23` 表把键 `0x53` 指向 `0x2F89B`。该块头为 136 条、类型 3；
  `0x2FA8B` 行 `02 20 C1 53 E4 0B 00 80` 还原为原始码 `C12002` → 文本 ID
  `0x80000BE4`；`0x2FBE3` 行 `85 20 C1 53 B2 01 00 80` 还原为 `C12085` →
  `0x800001B2`。门禁以 `C12002` 同时查 `0B:01` 与 `0E:53`，分别断言
  `0x80000177` 与 `0x80000BE4`；若退回全局首选文本，两条断言不可能同时通过。
- TCODE 原文坐标由 `data/dtc.json` 保留：`0x80000BE4` 是“与发动机控制单元无通信”，
  `0x800001B2` 是“检查 PSM 控制单元故障记忆内容”。

旧验收语句引用的 `0x1A53` 行 `02 20 C1 01 77 01 00 80` 属于键 `0x01` 的块
`0x196B`，对应另一组 descriptor，不是 EPS 的 `0x53` 块。这是同一原始码在不同上下文
具有不同文本的实例，不能作为 EPS 的全局映射。

### format 1

**观察**：`0x0F55` 的 `Unprogrammiertes_Zusatzheizung_SG` descriptor 是
`03 00 00 02 55 FF 01 02`（format 1、每条 3 字节）。路由 `0F:55` 命中块 `0x57423`，
原始数值 `0x0001` 映射到 `0x80003246`（“基本设置缺失或错误”）。回归用
`[00 01 20]` 真调用 `parseDtcPayload` 与 `resolveDtcSemantics`，结果为 `P0001`；
把映射键误改回全局 `C12002` 文本时断言转红。

### format 2 的前导零

**观察**：`0x0B49` 的 `Kompass_A2` descriptor 是
`04 00 00 00 11 FF 02 03`（format 2、每条 4 字节）。路由 `0B:11` 命中块 `0x11733`，
首行 `04 80 00 11 87 0C 00 80` 表示原始码 `008004` → `0x80000C87` → “旋转环，故障”。
回归用 `[00 80 04 28]` 真调用解析链并断言六位键命中。

旧生成器按数值大小决定字符串宽度，把该行写成 `8004`；运行时 format 2 保留的是
`008004`，所以旧表必然返回 `no-catalogue-entry`。反例是把六位键改回数值缩写后运行
同一向量，文案会立刻消失。当前生成器同时保存 `008004` 与可表示的 `8004`；块
`0x57423` 同时被 format 1/2 descriptor 引用，因此也同时保存 `0001` 与 `000001`。
50,320 个查表键全部解析到有效 TCODE；目录 3,392 个不同六位码中，2,638 个出现在
至少一个可达映射块，754 个没有任何可达包内映射。后者继续按当前上下文返回
`no-module-mapping` 或 `no-catalogue-entry`，不能跨模块补猜。

### 状态字节

**控制流核对**：`GetSysDtcStaInfo@libPORSCHE_DTCF.so:0x194D4` 先调用
`GetDtcStaData@libPORSCHE_FILE.so:0x1BA24`，再把原始状态字节和该函数返回的两个键传给
`GetDtcStaID@libPORSCHE_FILE.so:0x1BC2C`。两个函数打开的资源名由
`libPORSCHE_FILE.so:0x60CE8` 附近字节给出为 `RESETSPEFUNMENU.BIN`。

**执行回放（受控输入）**：将解码后的 `RESETSPEFUNMENU.BIN` 作为文件读取回放输入，
直接执行上述两个原生函数。`GetDtcStaData` 使用 `0x4100` 根的模块键和二级状态键，
输出两个字节；`GetDtcStaID` 使用 `0x466A` 根，按这两个键和掩码后的状态查第三张表，
再返回行内四个字节。受控输入 `(状态=00h, 第一键=03h, 第二键=00h)` 返回
`0x6AC50103`。这些返回值不是 `0x8000xxxx` TCODE ID，也不是 `TEXT_CN` 的
`0xF000xxxx` 文本 ID。回放没有提供当前 ECU 的完整不透明上下文对象，只能反证“返回值
可直接当状态文案 ID”，不能证明 EPS 应选择哪一项，也不能赋予这些打包值未经证明的
UI 含义。

**观察**：`PORSCHE_CN.GGP!TEXT_CN.GAG` 中以下四个精确条目可由
`package_ir.text_by_id` 回算：

| 标准位 | 文本 ID | 原文 |
|---|---|---|
| `pendingDTC` | `0xF0004184` | 未决诊断故障码 |
| `confirmedDTC` | `0xF0004185` | 已确认的 DTC |
| `testNotCompletedSinceLastClear` | `0xF0004186` | 最后一次清除后测试无法完成 |
| `testFailedSinceLastClear` | `0xF0004187` | 最后一次清除后测试失败 |

**推断**：上述四行按通用 DTC 状态位的名称和含义绑定到对应位；这四项的显示原文来自
`TEXT_CN`，位义仍来自 UDS/KWP 标准。`testFailed`、两项当前循环位及警告灯请求没有
找到同名且调用链闭合的包内状态文案，继续使用明确标注的协议标准中文译文。

当前实现不把 `GetSysDtcStaInfo` 的打包值冒充逐 ECU 状态文案。若以后要增加 ECU
自定义状态文案，必须另行给出当前 ECU/变体选择键、打包值的消费者解释、最终文本
坐标和与标准位不同的反例；在此之前保持 `unknown-status-mapping` 或标准位来源，未知位
不得猜测。

## 验证与边界

`node tools/verify-issue35-dtc-semantics.mjs` 执行 21 项断言：EPS 实车载荷（脱敏后的
纯协议字节）、原生路由与上下文差异、format 1/2 同块键宽、前导零原始码、状态文案
文本 ID、缺失原因、UDS/KWP 状态和 UI 接线。生成器契约还要求所有查表键指向有效
TCODE。这些是离线字节分析与受控输入测试，证明包内可达映射已完整导出，不证明所有
ECU 都会返回这些码，也不证明逐 ECU 自定义状态文案；不替代新 APK 上 EPS 界面的
只读复验。全程没有发送清码或写类请求。
