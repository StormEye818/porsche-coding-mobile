# 平台域诊断 IR 与精确运行态投影

测量数据和执行器目录必须按包内平台、模块、变体和记录坐标建模。运行态只能投影
当前平台、当前模块和已确认/已显式选择的变体；没有包内观测状态或唯一地址的条目
必须禁用，不能用默认值补齐。

## Status

Accepted（2026-12-22）

## 背景

`*_ALLDATA.BIN` 的测量池按平台和变体分布；旧 `data/measure.json` 只生成 9X1，UI
仅按平台和模块过滤，跨变体名称和 PID/公式发生重复。DSTREAM 的
`SubIndexNum=N#...` 不是损坏记录，而是可回查子项 ID 的复合显示名。

`ALL_ACTINFO.BIN` 头部有 14 个平台索引项，但指向 8 个唯一字节块（部分索引项
复用同一指针）；旧执行器目录只生成 9X1 且把未观测到的 `FF 00 00 00` 当作驱动
默认状态。

## Decision

1. 测量 IR 覆盖全部 14 个平台，使用 `data/measure/<platform>.json`；9X1 保留
   `data/measure.json` 顶层兼容别名。每个平台目录记录 artifact/decoded SHA、坐标、
   公式引用和变体信息。
2. `SubIndexNum=N#...` 按 DSTREAM 子项 ID 递归解析成 `nameParts` 和 `namePartIds`；
   同类复合名只存一份 `nameOrigins` 表，行内使用 `nameOriginRef` 去重，不能因为
   单文件体积超过限制而丢弃原始坐标。
3. 执行器目录按 ALL_ACTINFO 的每个唯一平台块生成 `data/actuator/<block>.json`；
   9X1 保留 `data/actuator.json` 顶层兼容别名，索引文件只记录 8 个唯一块。
4. 每条执行器记录保存精确 `runtimeModules`，由 `(平台, SID, 地址, chain)` 映射到
   模块标签。运行态按当前平台/模块/已选变体匹配，禁止用名称子串替代精确投影。
5. `0x2F` 没有包内 measured 状态或 controlOption 的记录不生成可发送载荷，直接
   `driveDisabled=true`；动作按钮在事件处理时再次校验当前目录授权和包内状态。
6. 移除跨平台 GAG 快查和手动 DID；目录缺失、平台无块、模块无精确记录或地址未闭合
   时失败关闭，不默认回退到其它平台。

## Considered Options

- **所有平台共用一个执行器/测量目录**：拒绝。它会把同名但属于不同模块或变体的
  PID、公式和地址混在一起。
- **用 `FF 00 00 00` 作为无状态执行器的默认载荷**：拒绝。默认字节不是包内观测值，
  会把“没有证据”伪装成可执行动作。
- **只生成 9X1 数据并让其它平台退回静态空表**：拒绝。其它平台在包内有独立 ALLDATA
  和 ACTINFO 字节，静态对齐不需要实车。
- **把一个数百 MB 的单文件直接提交**：拒绝。平台分文件和 origin 去重能保持每个文件
  可传输、可校验，同时保留完整坐标。

## Consequences

- 数据目录会变多，但运行时只加载当前平台文件；9X1 兼容路径保持不变。
- 未选变体的测量页不展示跨变体重复项；无执行器块或无精确模块记录的平台显示禁用。
- 更新测量、执行器或包体后必须重新生成平台文件、索引和压缩兼容数据，并运行
  `verify-zero-base-p0-fixes`、`verify-catalog-frame-bytes`、`verify-p1-p2-reset-fixes`
  及 `verify-www-data-identical`。

## 证据坐标

- `*_ALLDATA.BIN`：14 平台测量池，总 575,493 行；当前可编解码 526,301 行，复合名
  展开 347,833 条（2026-12-30 issue #38 补齐池尾记录后）。
- `ALL_ACTINFO.BIN` 头部 `0x00..0xAD`：14 个索引项，8 个唯一块；9X1 顶层兼容
  目录 2,505 项。
- `data/measure/index.json`、`data/actuator/index.json`。
- `src/measure-page.js`、`src/actuator-context.js`、`src/app.js`。
- 回归：`tools/verify-zero-base-p0-fixes-20261222.mjs`、`tools/verify-catalog-frame-bytes.mjs`。

## 关联 ADR

- ADR 0009：编码块按需读取的生命周期不变；本 ADR 约束测量/执行器数据加载与投影，
  不把编码块预读移回模块入口。
- ADR 0014：服务会话由当前 sysId 证据选择；平台数据 IR 不自行决定协议族。
