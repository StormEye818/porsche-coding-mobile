# #35：DTC 上下文映射与状态边界

## 缺口

旧实现把 `PORSCHEDTCMAP.BIN` 中所有与 TCODE 文本相同的行汇总为一张全局
`preferredRaw` 表。该做法会把不同 ECU/变体的同名原始码合并，也会在重复描述时
失去模块上下文；format 1 的 2 字节标识还没有接入同一映射，状态也仅区分 UDS。

## 当前实现

- `tools/export-dtc-table.py` 从 `PORSCHE_SYS_DATA.BIN` descriptor 提取 sysId 高位族和
  header 第 4 字节路由键，再读取 `PORSCHEDTCMAP.BIN` 的根路由表、二级路由表和映射块。
- `data/dtc.json` schemaVersion 4 保存 50,870 条原文、151 条可达路由、120 个去重映射块、
  31,091 个唯一原始码条目和 48 条故障类型。两条路径引用同一块时只保存一份，路由引用
  另有计数。
- `src/dtc.js` 仅在持有当前 sysId 与选中 descriptor 时查映射块。映射块没有原始码返回
  `no-catalogue-entry`，路由缺失返回 `no-module-mapping`，命中空文本返回
  `empty-description`；不再使用跨模块的全局首选文本或“全表唯一”回退。
- UDS 与 KWP 各自返回标准位定义来源；其它协议或非法状态返回
  `unknown-status-mapping`，同时保留原始状态字节。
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

### 状态字节

`GetSysDtcStaInfo@libPORSCHE_DTCF.so:0x194D4` 先通过函数指针调用
`GetDtcStaData/GetDtcStaID@libPORSCHE_FILE.so:0x1BA24/0x1BC2C`。后两者打开的数据名在
共享库 `0x60CE0` 处内联为 `RESETSPEFUNMENU.BIN`。在只读受控回放中用零初始化的映射
输入和状态 `0x28`，查询返回码为 `0x37323050`，按字节是 `P027`，来自标准故障码文本
区，并非 `TEXT_CN` 文本 ID。该输入不等于 EPS 的逐 ECU 配置，只用于反证“返回值就是
状态文本 ID”的推断，也没有证明所有 RESET 记录只含标准故障码。

因此当前实现只声明 ISO UDS/KWP 标准位定义，不把上述函数冒充逐 ECU 状态表。若以后
要增加 ECU 自定义状态文案，必须另行给出原生调用入口、当前 ECU/变体选择键、返回文本
坐标和与标准位不同的反例；在此之前保持 `unknown-status-mapping` 或标准位来源，未知位
不得猜测。

## 验证与边界

`node tools/verify-issue35-dtc-semantics.mjs` 执行 18 项断言：EPS 实车载荷（脱敏后的
纯协议字节）、原生路由与上下文差异、format 1、缺失原因、UDS/KWP 状态和 UI 接线。
这些是离线字节分析与受控输入测试，不证明其它 119 个映射块已经全部实车通过，
也不替代新 APK 上 EPS 界面的只读复验。完整 `npm test` 退出码 0；全程没有发送清码
或写类请求。
