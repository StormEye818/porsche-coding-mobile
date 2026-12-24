# 执行项 4：UI 与发布面证据映射

发布面来源账本由 `tools/audit-release-surface.py` 从同步脚本、App 源码、功能目录和生成器契约重新读取并校验。

## 来源闭合

- 顶层 47 个运行时/离线 JSON：App 直接 fetch 19、功能目录 fetch 8、编译进源码或离线门禁 20；另有 2 个本机忽略的离线产物缺席，不计入干净 clone 缺口。
- `RUNTIME_REACHABLE` 与 `FEATURE_DATA_SOURCES` 为同一 12 项集合；其中 App 直接取 4 项，功能目录取 8 项。
- 递归同步集 4,432 个 JSON；`data` 与 `www/data` 逐文件 SHA-256 一致 4,432 项，缺失 0、差异 0、多余 0。
- 动态目录族：测量 14 文件、执行器 8 文件、模型 4,363 文件，均有生成器、消费者与字节一致证据。
- 未登记 0、幽灵 0。9 个没有活动生成器命中项的运行时文件明确标为入库源；没有把它们误写成由当前生成器重建。

UI 布局、文案、分页与自有交互不计作参考行为。账本只约束数据来源和最终协议帧。

## 真实消费者实跑

- 测量页：以 9X1 / ACC3 / ACC3_BaseSys 过滤真实 `measure.json`，成卡记录“调节角度 / 值”生成最终请求 `222555`，与读组格式化键一致。
- 执行器页：真实可驱动记录“标称扭矩输入”经平台/模块上下文过滤后仍在结果中，卡片构建成功，最终帧 `31010400` 符合 `31` 形制。
- 例程模板：`0x0404/0x03` 可静态显示并计算 `31030404`，但特殊功能映射仍 0 executable / 0 mapped，没有真实调用接线。

## 验证

- `python3 tools/audit-release-surface.py`：生成来源账本。
- `node tools/verify-item4-release-surface.mjs`：9 项通过。
- `node tools/verify-www-data-identical.mjs`、`node tools/verify-generator-consumer-contract.mjs` 在完整回归中继续执行；最终契约计数 47。

说明：本账本证明离线来源、同步产物和 UI 可见记录到静态帧的消费链一致；真实按钮执行、车辆接受性和副作用验证仍受发布域开关与实车评审约束。
