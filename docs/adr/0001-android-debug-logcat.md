# Android Debug Logcat 使用业务日志原文

Android Debug APK 需要能在 Logcat 中观察完整的保时捷诊断业务轨迹，以便排查连接、车型识别、模块进入、会话、读写和错误裁决。业务日志继续作为 UI 与 Logcat 的共同来源，并通过可替换的日志 sink 输出。

> 范围说明（2026-12-15）：本 ADR 只规定 Android Debug 构建在运行时的 Logcat 输出。
> 仓库内实车日志、回放向量、审计快照和测试 fixture 的持久化脱敏与回放校对边界由
> ADR-0005 决定。本 ADR 的“保留原文”不构成把原始 VIN 提交到仓库的授权。

## Status

Accepted

## Decision

- 仅 Android Debug 构建尝试将业务日志输出到 Logcat；Release 和 iOS 不输出 Logcat。
- 当前使用 Capacitor 的 console 桥，正文格式为
  `[PC][LEVEL][model=<车型数据集标识>][module=<模块记录标识>][trace=<traceId>] <原始业务消息>`。
- 缺少上下文时使用 `none`，对象存在但身份未定时使用 `unknown`。
- `traceId` 从一次连接尝试开始，持续到断开或下一次连接。
- VIN、适配器 MAC、seed/key 和安全访问载荷在运行时 Logcat 保留原文，不做脱敏；
  导出进仓库或其他持久化证据时按 ADR-0005。
- Logcat 是旁路调试设施，写入失败不得影响 UI 日志、连接或车辆诊断行为。
- 日志 sink 必须可替换，以便以后增加原生 Logcat 插件。

## Consequences

Debug Logcat 可能包含敏感车辆和诊断访问数据，因此不得通过配置让 Release 构建复用这条业务日志路径。`traceId` 用于关联一次本地诊断操作，不能与 ECU 诊断会话混用。
