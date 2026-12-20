# Issue #20 协议族在线裁决：自动验证与现场记录

## 状态

2026-12-19：统一 `ProtocolResolver`、作用域缓存、精确正响应匹配、一次流控地址对回落、
只读命令白名单和 `unknown_family` 失败关闭已实现并通过自动门禁。2026-12-20 已补齐
KWP 与 UDS 两类 ECU 的现场只读证据，但 431 原始对拍发现固定 `1A9F/22F1A2` 预探测不能
覆盖全部模块配方，因此 #20 保持 open；完整现场记录见
[`2026-12-20-981-protocol-identity-accept.md`](./2026-12-20-981-protocol-identity-accept.md)。

## 自动矩阵证据

- `node tools/verify-protocol-resolver.mjs`：提示模型、在线探测顺序、精确匹配、缓存隔离、
  截断单次回落、回放路径不补帧、传输异常不缓存和命令白名单。
- `node tools/verify-module-identity-read.mjs`：身份门面只委托 resolver，保留完整多帧、
  截断、空响应、标准地址无回落和流控地址对恢复回归。
- `node tools/verify-issues13-14.mjs`：静态统计只排序提示；混合候选不按数量多数表决。
- `node tools/verify-runtime-safety.mjs`：自动搜索与模块进入共用同一 resolver，最终 family
  不作为静态统计的返回值。

自动矩阵证明实现行为与反例，不替代现场总线记录。

## 实车验证边界

应用支持范围仍是仓库已经覆盖的全部保时捷平台、车型和模块，不按下列车辆建立 VIN、平台
或配置白名单。当前可用于现场验证的车辆只有 981 Cayman 3.4、早期 981 Boxster 和一台
982，它们只决定本轮真车证据的覆盖范围。

- 981 Cayman 3.4 为首选主验证车，目标是同车覆盖 KWP DME 与 UDS `BCM_hinten`。
- 早期 981 Boxster 用于检查同平台的地址、识别串、变体和流控差异，不复用 Cayman 的在线结论。
- 982 用于独立跨平台建档和至少一个真实模块的完整正响应验证，不预设全车均为 UDS。

上述记录只代表已测车辆和模块，不表示所有车型年份、全部模块均已完成实车验证。

## 现场只读字段

### KWP ECU

- 连接会话标识：`trace=0bfe5476`
- CAN 协议：ATSP6（CAN 11bit/500k）
- 精确 `tx/rx`：`0x7E0/0x7E8`
- 静态提示与实际探测顺序：KWP → UDS
- `1A9F → 5A 9F` 原始响应：`7E8065A9F50323030`，识别串 `P200`
- 最终来源（probe/cache）：`cache`（同连接/地址自检种子，当次精确响应复核）
- 写类 SID 计数（应为 0）：0

### UDS ECU

- 连接会话标识：`trace=0bfe5476`
- CAN 协议：ATSP6（CAN 11bit/500k）
- 精确 `tx/rx`：`0x755/0x7BF`
- 静态提示与实际探测顺序：UDS → KWP
- `22F1A2 → 62 F1 A2` 原始响应：`7BF100962F1A2303030`，识别串 `000003`
- KWP 候选未命中是否未进入缓存：UDS 首次命中后未尝试 KWP；未写入 KWP 缓存
- 最终来源（probe/cache）：`probe`
- 写类 SID 计数（应为 0）：0

上述 KWP 与 UDS 两组均有原始日志、精确作用域、命令、响应与最终来源，现场只读验收通过。
