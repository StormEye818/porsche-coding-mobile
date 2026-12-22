# 服务会话与自动搜索由包内 SYS_DATA 证据驱动

诊断服务不能用一个全局固定会话号覆盖当前 ECU 的 SYS_DATA 记录。普通服务进入、
功能序列、老代 KWP 初始化和自动搜索都必须先使用包内证据确定目标；没有平台或
地址证据时失败关闭，不把 9X1 的常量当成所有平台默认值。

## Status

Accepted（2026-12-22；协议族仍受 ADR 0008 约束）

## 背景

`data/sysdata-comm.json` 的 874 条 comm 记录包含 `10 03`、`10 89`、`10 85`、`10 86`
等逐 ECU/逐序列证据。旧实现虽然在 `coding/ident` 使用 `oemSession`，却对
`routine/io/measure/reset/routine2` 使用固定表，并在普通服务路径回退到通用识别链；
`routine2=0x4F` 没有真实调用点。

老代 KWP 的 `0x0101` 序列包含 `81`（KWP StartCommunication）和 `1A 9A`；旧
`OEM_SENDABLE_SID` 静默过滤 `81`。自动搜索则固定进入 `0x0e01` 与 `0x7E0/0x7E8`，
而包内其它平台 DME sysId 和 CAN 对不同。

## Decision

1. `setOemContext(sysId, tx)` 绑定当前 ECU 后，`sessionForService(kind)` 对 `coding`、
   `ident`、`routine`、`io`、`measure`、`reset`、`routine2` 统一优先使用当前 sysId
   的 SYS_DATA 会话证据；`SESSION_FOR_SERVICE` 只在没有该 ECU 证据时作为兼容回退。
2. 非写类的普通服务路径在存在完整 OEM 序列时执行完整序列；`skipIdent` 的写入路径
   仍只建立目标会话，保持既有写事务帧序。
3. 功能序列自身包含 `10 xx` 时按包内命令逐字节执行，不再预先额外发送固定 `10 40`；
   `10 4F` 通过 `sessionKindForFrame()` 映射为 `routine2`，不再是死常量。
4. `0x81` 作为 KWP StartCommunication 进入可发帧集合，Mock/回放要求正响应 `C1`；
   不再因为“不是 UDS SID”而静默跳过。
5. 自动搜索在平台未知时先走公共 OBD 广播 VIN（`0x7DF` 的只读链路），平台确定后
   才从平台模块表选择 DME sysId，并从 `comm cat=0x10` 唯一地址表选择 CAN 对。
6. 平台无 DME、无唯一地址对或 VIN 未落定平台时，不发送固定 `0x0e01/0x7E0`，
   保持广播结果并失败关闭。DME sysId 与地址来自 `PLATFORM_DME`、
   `COMM_ADDR_BY_SYSID`，不从历史经验推断。
7. 本条不改变 ADR 0008：最终 KWP/UDS 协议族仍必须由当前连接、CAN 协议、精确
   `tx/rx` 作用域和完整在线正响应决定。平台 DME 选择只是已证明的地址目标选择，
   不是静态定族。

## Considered Options

- **保留固定 `40/85/03/81/4F` 服务会话表并覆盖逐 ECU 证据**：拒绝。它会让 981
  PASM 等只有 10 03 证据的模块收到没有记录支持的会话。
- **在功能序列前固定发 `10 40`**：拒绝。序列自身已有会话帧时会产生重复或错误帧序。
- **把 `81` 当作链路噪声丢弃**：拒绝。它与包内老代 KWP 原始序列逐字节不一致。
- **所有平台自动搜索固定 `0x0e01 at 0x7E0/0x7E8`**：拒绝。其它平台 DME sysId/CAN 对
  不同，且部分平台没有 DME。
- **平台未知时尝试所有平台的 DME 地址**：拒绝。这会把平台猜测隐藏在多帧探测中，
  无法区分真实回执和错误目标。

## Consequences

- 981 DME/PASM/EPS 等已有实车证据的路径保持原序列；非 9X1 平台在包内地址证据
  存在时可走各自 DME sysId/CAN 对，不存在时明确失败关闭。
- 会话日志需要区分逐 ECU 证据、完整 OEM 序列、固定回退和 sessionless 分支。
- 功能序列中的 `10 4F`、`0x81` 和显式会话帧进入真实执行与回归覆盖。
- 该变更仍不开放写入；写入发布还受 ADR 0010、0011、0012 和 #17 验收约束。

## 证据坐标

- `data/sysdata-comm.json`：805 sysId / 874 条 comm 记录；会话分布
  `10 03=706`、`10 89=210`、`10 85=2`、`10 86=5`。
- `data/sysdata-comm.json`：`0x0101` 序列含 `81 → 1A9A`；`0x0e01`、`0x0e13`、`0x0e23`
  等各有独立序列。
- `src/oem-enter-frames.js`、`src/coder.js`、`src/app.js`、`src/model-sysid-map.js`。
- 回归：`tools/verify-oem-session.mjs`、`tools/verify-oem-frames.mjs`、
  `tools/verify-oem-enter-vs-refdiag.mjs`、`tools/verify-issue19.mjs`、
  `tools/verify-zero-base-p0-fixes-20261222.mjs`。

## 关联 ADR

- ADR 0008：作用域化在线正响应裁决协议族；本 ADR 不回退到静态平台定族。
- ADR 0009：按需编码读取生命周期；本 ADR 不改变进入模块与编码分组读取边界。
- ADR 0010：真实写入仍要求原生绑定回执；本 ADR 不生成写资格。
