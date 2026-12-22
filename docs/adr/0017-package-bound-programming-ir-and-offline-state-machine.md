# 包内编程 IR 与离线状态机

431 的编程链不是“给编码块发 3B/2E”。`libPORSCHE_PROGRAMMING.so` 有独立的预编程、
擦除/下载/安全帧、后编程清理流程，11 份 `*_FLASHCMDS.BIN` 又保存规则、诊断服务、
控制原语和车辆信息。把这些数据留在压缩容器里、再由页面手输 LID 调通用读写，既不能
证明帧序，也会把普通编码写误当成 ECU 刷写。

## Status

Accepted（2026-12-22；#27 的包内数据链和离线状态机闭合，真实编程继续保持关闭）

## 背景与包内证据

- `libPORSCHE_PROGRAMMING.so` SHA-256：
  `d8d7404b411de07fbb2129adfb1616fca239fd5311eabc237073d5a2a22550d6`。
  五个入口为 `PorscheProgrammingFunc@0x1DBE8`、
  `PorschePreProgramming@0x1DDEC`、`PorscheDoProgramming@0x1E010`、
  `PorschePostProgramming@0x1E01C`、`PorscheEraseAndFlashBlock@0x1E48C`。
- `PorscheProgrammingFunc@0x1DC32/0x1DC36` 读取 `TOKEN+0x63D` 并与 `0x10` 比较，
  只有 UDS 分支进入 `PorscheFlashJobUDS`；非 UDS 分支不执行编程。
- `PorschePreProgramming` 依次发出 6 个查询数组和 1 个 14 字节最终帧；
  `PorschePostProgramming` 在首个响应门通过后等待 1 秒，重发部分查询并进入
  `doPostFlashing`。
- `flashEntireData@0x1E3C4` 用 `ERASE` 区分“只擦除”和“只刷写”；
  `PorscheEraseAndFlashBlock` 的 8 字节擦除帧、14 字节 flash 头、下载头、
  3 字节确认帧、26 字节 security 帧都由立即数或 `.rodata` 模板直接取出。
- `GetXmlFileInfo@0x2109C` 及 `GetDATABLOCKSInfo@0x1FFC8` 等函数给出
  `CHECKSUN / SESSIONS / DATABLOCKS / FLASHDATAS / ECU-MEM-CONNECTORS`
  的读取路径；段刷写从 `SEGMENT+0x0C` 取 `SOURCE-START-ADDRESS`，从
  `SEGMENT+0x10` 取 `COMPRESSED-SIZE`，security 帧取首条 `SECURITY` 的
  `FW-SIGNATURE.value`。
- 11 份 `*_FLASHCMDS.BIN` 都是 `LSCWHL` 容器：16 字节头固定，随后
  `memberCount` 个 88 字节目录项（80 字节文件名 + 8 字节 offset/length），
  数据区逐成员是独立 zlib 流。全量解析得到 1,526 个 XML 成员、
  188,687,602 字节解压文本：741 `ControlPrimitives`、737 `DiagServices`、
  11 `FlashRegeln` / `Asls` / `FunctionalGroups` / `VehicleInformations`。
- `FlashRegeln` 共 3,089 条规则、1,409 条 Action：4 个平台有规则+动作，
  6 个平台只有规则，G3 为 0 条规则。每份规则保留 `mode/productKey/modelYear`
  等原属性、当前/目标 ECU 与 `SelectFlashware/SelectFlashmedium` 引用。
- `E3/G2/G3/J1` 中同一个 `A6542EC238630DB9D90DFE17EECB4E71.BIN` 成员含未转义
  属性引号，严格 XML 解析在解压后第 775 行第 50 列失败；4 份均以精确成员坐标
  隔离，不能伪装为已解析。其余 1,522 个成员全部解析成功。

## Decision

1. 新增 `tools/build-programming-ir.py` 作为单一生成器，只读取当前 431 包的 11 份
   `FLASHCMDS` 和编程 SO；禁止读取 git 历史、旧版 `data/` 或人工补表。
2. 每个容器成员记录原文件 SHA、目录表偏移、压缩区 offset/length、压缩与解压
   SHA、XML 长度、根元素、状态和处置；无法解析的 XML 进入 `quarantined`，保留
   精确错误行号而非静默清洗。
3. IR 保存全部 3,089 条 `FlashRule`、1,409 条 Action、28,378 条诊断服务摘要、
   741 个 `ControlPrimitives` 成员摘要，以及 11 个平台的规则状态；不把规则存在
   误写成可执行。
4. 编程帧以 SO 模板和立即数写入 IR，每个模板带 `sourceVa`、原始字节、SHA-256
   与 CRC32；状态机只消费这些模板，不按关键词或 ECU 名称猜命令。
5. 状态机采用 `PreProgramming → flashEntireData → PostProgramming`。
   `flashEntireData` 按原顺序处理 blocks；`ERASE` 只走擦除，`DRIVER /
   ERASE_PROGRAMMING_ROUTINE / ERASE_ROUTINE` 走刷写。431 对其它 TYPE 的
   fall-through 行为保留为证据，但本项目按 `OUR_DESIGN` 在发帧前隔离。
6. 下载分块使用原函数公式 `total < chunk ? 1 : floor(total/chunk)+1`。
   整除边界会产生 0 字节尾帧；该行为作为边界向量保留，但 `OUR_DESIGN` 禁止把它
   发到真实 ECU。start address 限制 0..255，compressed size 限制 24 位，
   chunk≤253、security≤20 字节；越界全部 fail-closed。
7. `src/programming-ir.js` 不导入 `Coder`、ELM 或任何端口，只接受
   `mode='offline-replay'` 的回放回调。它用于证明正例、响应门、清理路径和负变异，
   不提供真实编程传输入口。
8. 编程页继续只显示“数据链已建模，真实执行未发布”，不接入执行按钮。
   `Coder.writeRelease=false` 及现有写发布评审边界不变。

## Considered Options

- **继续让编程页调用通用 3B/2E 块读写**：拒绝。帧语义、擦除/下载/security 阶段和
  后编程清理都不同，且会误导为“刷写成功”。
- **把 `FLASHCMDS` 仅解到 JSON 文本而不绑定字节坐标**：拒绝。规则、XML 成员和
  SO 模板任一漂移后无法证明来源。
- **对所有非 `ERASE` 类型照搬 431 的 flash fall-through**：拒绝。431 分支本身作为
   E0 证据记录，但未知输入会变成写操作，本项目必须先于发帧拒绝。
- **在状态机内直接接 Coder 以“完成闭环”**：拒绝。会把离线回放误当真实写入授权；
  真实执行需要独立写发布评审与后续传输实现。

## Consequences

- #27 的 11 份二进制、5 个 SO 入口、XML 解析契约、阶段顺序、帧模板和离线正反
  向量均有可复算证据；4 个坏 XML 成员和 G3 无规则状态明确保留，不宣称可执行。
- `data/programming-ir.json` 是离线证据/状态机输入，运行时不 fetch，不进入 APK。
- `tools/verify-programming-ir.mjs` 在源包在场时重新执行生成器 `--check`，并逐字节
  校验 SO 与 11 份 FLASHCMDS；同时执行离线状态机正反向量。
- 真实 ECU 编程仍不可用；这不是未解析包内数据，而是明确的发布边界。未来开放
  必须另行接入真实传输、独立写发布评审和真车验收，不能通过修改本 ADR 的离线 IR
  自动获得授权。

## 证据坐标

- 生成器：`tools/build-programming-ir.py`。
- 产物：`data/programming-ir.json`。
- 离线状态机：`src/programming-ir.js`。
- 门禁：`tools/verify-programming-ir.mjs`。
- SO 关键指令：`0x1DC32/0x1DC36/0x1DC3C`、`0x1DE3C..0x1DF9A`、
  `0x1E050..0x1E0C8`、`0x1E3C4/0x1E3FE`、`0x1E516/0x1E5E2/0x1E60C`、
  `0x1E680/0x1E69E/0x1E76E/0x1E77E`、`0x1EC1C/0x1EC32/0x1EC6A`、
  `0x2111A/0x211C4/0x211D6/0x211E8/0x211FA`。
- 原始模板：`0x61B5F..0x61B83`、`0x61C6E..0x61C80`、`0x667B8`、
  `0x667C8`、`0x667D8..0x667EB`。

## 关联 ADR

- ADR 0006：读取与写入资格分离；本 ADR 不改变写资格。
- ADR 0010：原生绑定仍是真实写入地址证据；离线状态机不构成绑定回执。
- ADR 0015：运行时变体证明不因编程 IR 而放宽。
