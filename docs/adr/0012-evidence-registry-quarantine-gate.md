# 证据 registry 未决即阻断，关联行隔离不得计为 A

证据 registry 的未决状态不能和绿色门禁同时存在。一个没有坐标、没有可复算命令或
无法在当前包内定位的条目必须阻断门禁；引用该条目的审计行只能标记为隔离
`quarantined`，不能继续显示为 A。

## Status

Accepted（2026-12-22；当前 registry 62 条，unresolved=0）

## 背景

旧门禁同时输出 `REGISTRY_UNRESOLVED=14` 和 `VERIFY_EVIDENCE_REGISTRY PASS`，退出码
仍为 0。14 条未决 registry 与 123 条 A 行没有建立关联，审计无法看到孤儿未决项；
同时部分账本行把 `quarantined`、`mapped:0`、`groupCap:0` 等“功能未实现”状态当作
通过条件。U1 的 `2566` 还被当成无定义数字，实际可以定位到
`PORSCHE_SYS_DATA.BIN:0x148BB` 的 routing owner `0x0A06`，十进制即 2566，语义
不是计数。

## Decision

1. registry 每条记录必须有真实文件、可解析坐标（offset/VA/recordId）、可执行
   `reproduceCmd`，且复算退出码为 0；`status` 只能为 `verified` 或 `unresolved`，
   `unresolved` 必须带 `failClosed` 和 `nextCarrier`。
2. `verify-align431-evidence-registry.mjs` 对任何 `unresolved` 条目返回非零，不允许
   出现 `unresolved>0 && PASS` 的组合。
3. `audit-align431.mjs` 读取 registry；所有关联未决 registry 的账本行标记为
   `quarantined`，不计入 A，并触发非零退出。
4. 每条 registry 坐标必须按主坐标行解析并区分 `.so` 的 `fileOffset` 与 `VA`；
   不能从同一行的其他十六进制文字猜测坐标。
5. U1 仅保留为“routing owner 十进制值 2566”的历史编号，禁止再作为设备数、记录数
   或能力计数使用。
6. 隔离不是通过：功能未实现、只实现一个平台、只有符号命中或未形成可执行向量时，
   只能标记为非 A 或隔离，不能使用 A。

## Considered Options

- **允许 unresolved 存在但 registry 输出 PASS**：拒绝。它会让未收口证据不进入
   CI 和发布判断。
- **只让关联行失败，忽略孤儿 unresolved**：拒绝。registry 本身就是证据账本，
   orphan unresolved 也必须阻断。
- **把未决原因删掉以让门禁变绿**：拒绝。删除会丢失下一载体和失败关闭边界。
- **把 quarantined 行继续计入 A 统计**：拒绝。隔离状态不能伪装成已完成。

## Consequences

- 任何新增未决证据都会使 registry gate 失败；必须补齐包内坐标和复算命令，或显式
  维持隔离状态。
- 当前 14 条历史未决记录已全部回填坐标，registry unresolved 为 0；123/123 A 只
  在这些证据和可执行门禁都通过时成立。
- 审计输出必须同时给出 registry unresolved 数、隔离行数、A/非 A 数和退出码，
  不能只用一句 PASS 收口。

## 证据坐标

- `data/align431-evidence-registry.json`。
- `tools/build-align431-evidence-registry.mjs`。
- `tools/verify-align431-evidence-registry.mjs`：`NO_UNRESOLVED_ENTRIES`。
- `tools/audit-align431.mjs`：`quarantinedByRegistry`。
- U1：`PORSCHE_SYS_DATA.BIN` 解码偏移 `0x148BB`，原始容器偏移 `0x148D9`，
  bytes `06 0a 00 00 01 02 01 ff 12 06 00 00 a7 02 00 00`。

## 关联 ADR

- ADR 0006：读取摘要和安全资格分别表达，不能用展示口径替代证据。
- ADR 0011：provider 向量同样必须有包内机器码重放证据，不允许 JS 自证替代。
