# OWN_DESIGN 行为边界与 431 统计排除

本证据关闭从零审计 F-04：我方安全适配可以保留，但必须有机器可读身份、启用条件、退出开关，并且不得计入与参考包一致的行为数量。

## 机读清单

`src/own-design.js` 导出 `OWN_DESIGN_BEHAVIORS` 与 `ownDesignInventoryView(runtime)`。当前 8 条：

- `adapter-request-key-roundtrip`：ELM/串口无 native `0x100359` 接口时，用请求键行、ATSH/ATCRA、`221409` 和实际 `frameId==rx` 建立自有只读证明。
- `pending-keepalive-78`：仅在 Coder 实例显式 `engineeringKeepalive=true` 时，收到 `7F xx 78` 后按 2500 ms 节拍补 `3E00`。
- `pending-keepalive-deadline`：上述自有分支的 60000 ms 总等待上限。
- `write-safety-range`、`write-safety-level`、`write-safety-addr-state`、`write-safety-auto-restore`、`write-safety-span`：`SAFETY` 中 5 个额外写策略。

每条固定 `design: OUR_DESIGN`、`oemByteCoordinate: null`、`includedInAlignmentStats: false`、`defaultEnabled: false`，并逐项给出实现坐标、启用条件和退出开关。整数、非负、字段位宽可表示性、记录写 SID/LID 等构帧不变量不在此清单内，始终生效。

## 运行时退出开关

- `confirmAdapterRequestKey(raw, evidence)` 只有显式收到 `evidence.ownDesignEnabled === true` 才评估 roundtrip；省略或 false 返回 `LIVE_MAP_OWN_DESIGN_DISABLED`，不返回 bound、不写 live-map。
- `src/app.js` 的 `sweepAndMap` 与 `probeAddressFor` 是当前仅有的两处 ELM 显式开启点；证明仍带 `proof.design='OUR_DESIGN'`、`proof.behaviorId='adapter-request-key-roundtrip'`、`binding.source='adapter-request-key-roundtrip'`，与 `native-0x100359` 分离。
- 78 保活由 `engineeringKeepalive=false`（构造器默认）关闭；5 个额外写策略由 `SAFETY.*=false` 默认关闭并通过 `setSafety(...)` 单独开关。

## 统计与反例

`node tools/audit-align431.mjs --own-design-only` 输出：

```text
OWN_DESIGN_INVENTORY kind=own-design-behavior-inventory entries=8 enabledByDefault=0 includedInAlignmentStats=0 excludedFrom431=8
```

正式 `audit-align431` 汇总单列 `431一致性统计 A=<A>/<总行数> includedOwnDesign=0 excludedOwnDesign=8`；这 8 条不进入参考包一致性的分子或分母。

`tools/verify-own-design-boundary.mjs` 实跑以下反例：缺退出开关时适配器证明零绑定；显式开启后仍标 `OUR_DESIGN` 且 live-map 为空；未知行为 ID 返回未启用；5 个额外写策略默认全关且逐项显式开启才进入启用态；Coder 默认 `engineeringKeepalive=false`。门禁已接入 `npm test`。

验证结果：`tools/verify-own-design-boundary.mjs` 9 项通过，`tools/verify-request-key-binding.mjs` 27 项通过；`NODE_OPTIONS='' npm test` 完整退出码 0，包含 sync、全链、写闸门、两次确定性 align431 审计及最终证据/编程门禁。正式 align431 汇总在修正 U-2 子目录文档门禁后实跑为 `A=123/123`，`includedOwnDesign=0 excludedOwnDesign=8`；本次未开放任何写发布域。

## F-01 阶段边界

同日用 Unicorn 从 `libPORSCHE_SYSP.so:0x22450` 入口执行到 `-1/0x55/0xAA` 出口，并用交叉引用确认 12 个调用者传入的是系统 ID。该函数是按 ECU token 重试并调用下层构造/发送回调的通用调度层，不能单独证明身份请求选择。上述回放仅用于校正 F-01 范围，不计作 F-01 完成，也未提交替代 JS 状态机。
