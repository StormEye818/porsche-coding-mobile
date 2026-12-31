# Porsche Coder agent guide

Porsche Coder 是离线运行的保时捷诊断与编码应用。本仓库的目标是让连接、
车型/模块识别、会话、身份、seed/key、读写和特殊功能按保时捷 431 的实际行为
工作，并保持静态证据、模拟回放和真车结果的边界。

本文件记录截至 2026-11-30 的仓库级记忆和操作约定。开始任务时，以当前 Git、
代码和权威文档为准；若本页与实时状态冲突，更新本页并说明差异。

## Start here

任何任务先读 [`docs/CURRENT-STATUS.md`](docs/CURRENT-STATUS.md)。它是当前问题、
待办和产品状态的唯一入口。

按任务读取相应材料：

| 任务 | 必读 |
|---|---|
| 构建、测试、数据同步 | [`docs/DEVELOPMENT.md`](docs/DEVELOPMENT.md)、[`docs/DEVELOPMENT-BUILD-SYNC.md`](docs/DEVELOPMENT-BUILD-SYNC.md) |
| 架构、协议、模块边界 | [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) |
| 写入、seed/key、车辆安全 | [`docs/SAFETY.md`](docs/SAFETY.md) |
| 验收、证据入库、发版 | [`docs/工程规范-验收文档与发版面.md`](docs/工程规范-验收文档与发版面.md) |
| 431 证据和全链判据 | [`docs/DEEP-DIVE-PLAN-431-EXHAUSTIVE.md`](docs/DEEP-DIVE-PLAN-431-EXHAUSTIVE.md)、[`docs/ARCH-全链路真实对齐-20261120.md`](docs/ARCH-全链路真实对齐-20261120.md)、[`docs/evidence/`](docs/evidence/) |
| 领域术语 | [`GLOSSARY.md`](GLOSSARY.md) |
| 交接包全局结构 | [`../00-START-HERE.md`](../00-START-HERE.md)、[`../PROJECT-STRUCTURE.md`](../PROJECT-STRUCTURE.md) |

`HANDOFF.md`、`TAKEOVER*.md`、`GAP-INVENTORY-20261112.md` 和根目录的日期化审计
报告是历史记录。查具体踩坑时定向搜索；其中的“待办/未完成”只有同步到
`docs/CURRENT-STATUS.md` 后才属于当前工作。

## Current snapshot

2026-11-30 核对时：

- 工作分支为 `feature/9x7-9x1`，HEAD 为 `e918345`；最新提交只更新状态文档。
- `docs/CURRENT-STATUS.md` 记录的产品代码基线为 `73e9b98`。
- 当前没有未关闭的 P0；有两项 P1 GitHub issue：
  - #2 / R-05：OBDLink/ELM327 在非标准 CAN 地址下缺少自动自定义流控地址；手工
    `STCFCPA 70D,777` 可绕过，应用尚未产品化。
  - #3 / R-06：`BCM_hinten_9x1_GT4` 已命中身份，但 `2200xx` 编码 DID 整组返回
    NRC31；读取服务和 DID 集仍需证据。
- #4 Android 12+ 蓝牙运行时权限闪退已在 `ffb27ee` 修复、真机验收并关闭。
- 发布版本使用 `v0.8.x` tag；`package.json` 仍是 `0.2.1`，两者不是同一版本口径。
- 在工作区写本文件时，`GLOSSARY.md` 有用户未提交的术语补充。保留用户改动，
  不把它误计入 HEAD 或发布状态。

以上是快照，不是永久事实。报告状态、创建 release、修改当前问题前重新核对 Git、
`docs/CURRENT-STATUS.md` 和相关 issue。

2026-12-15 差异说明：#2 已于 2026-12-01 实车验收关闭；#3 的 NRC31 已于
2026-12-15 真车复测消除（DID 高字节真值生效），残留 NRC22/NRC33 块登记为
`docs/CURRENT-STATUS.md` #6。快照其余条目以 CURRENT-STATUS 为准。

## Non-negotiable safety and evidence

### 实际运行硬件

- 目标运行硬件是 **ELM327 兼容的蓝牙 OBD 适配器**。开发、验证和发布均不得假设存在
  专用诊断仪、VCI 盒、专用 CAN 卡或其它专用硬件。
- 参考包内原生函数只作为离线行为 oracle。它们的硬件接口、连接器识别和厂商 DLL
  回调不能直接成为 JS 运行前提。
- JS 运行时只消费 ELM327 上能够真实观测和执行的事实：AT 命令回执、实际下发的
  ATSH/ATCRA/流控设置、ISO-TP 收发帧、帧 ID、正/负响应、NRC、超时与截断。
- 原厂逻辑分支需要适配 ELM327 时，应实现 ELM327 自己的传输适配层；硬件层差异标为
  `adapter-owned`，不得伪造专用硬件返回值，也不得因缺少专用硬件而停掉可实现功能。

写入路径默认 **fail-closed**。车型、模块记录、地址、会话家族、可写 SID、LID/DID、
位宽或 seed/key 证据任一不足时，停止写入并给出现象与修复提示。

- 每条编码记录决定读 SID、写 SID、标识符和会话；按记录执行，不按 ECU 名称猜服务。
- 标准写事务是：进入会话 → 备份 → 按需安全访问 → 单项写 → 同一标识符回读 → 比对。
- seed/key 算法或参数不可确定时拒写；不猜 key、不暴力尝试、不向错误计数器连写。
- 模拟模式证明交互和模拟协议；真车结论需要真车证据。模拟结果保持
  `state/provable=sim`，不得升级成真车 R 级事实。
- 自创安全增强标为 `OUR_DESIGN` 并默认关闭；要与 431 行为区分。
- 协议行为改动至少回放对应的实车/模拟向量。观测样本只证明已出现的帧，不补造成功应答。

431 行为无法直接落地时，先给出下列可审计的边界，再考虑动态探针：

1. 反编译失败：给函数地址、失败原因和反汇编兜底。
2. 加密区：给算法、密钥和为何当前工具链不可解。
3. 包外硬件：给包内全部调用边界指令，证明行为确实落在该边界之外。

负扫描结论必须列明搜索文件全集和字节形态；否则“0 命中”不能证明目标不存在。

## Architecture map

```text
index.html + src/
  → esbuild → www/app.bundle.js + 内联入口页
data/
  → npm run sync → www/data/
www/
  → Capacitor copy/sync → Android/iOS public/
```

- `src/`：运行时 JavaScript。`app.js` 编排 UI；协议层由 `coder.js`、
  `elm327.js`、`isotp-tx.js` 实现；识别由 `variant.js`、`probe.js` 和地址/绑定
  模块实现；安全由 `schema.js`、`write-alignment.js`、`seedkey-*.js` 和
  `routine-gate.js` 实现。
- `data/`：受版本控制的诊断源数据。车型变体在 `data/models/`。
- `tools/`：数据生成器、审计器、门禁、回放向量和独立 QA。
- `scripts/`：同步、完整测试、Android/iOS 构建与装机入口。
- `docs/`：当前设计、安全、验收规则、实车记录和 431 证据。
- `www/`、`dist/`、Android/iOS `public/`、原生构建缓存是产物；修改先落在源文件。
- `tmp-analysis/`、`analysis/` 中的部分文件是中间分析材料，不能代替 `data/` 或证据账本。

关键运行链是：连接 → 车型/VIN → 静态候选与单帧探针 → 请求键绑定 →
按 ECU 会话/身份 → 变体裁决 → seed/key → 读/写/例程 → 回读与失败分类。
请求键与 CAN 地址不是同一个对象；真实绑定以回帧和请求键上报为准。

## Working rules

1. **定位当前真值。** 先查 `docs/CURRENT-STATUS.md`、相关专业文档和
   `tools/align431-rows.json`/证据 registry；历史文档只作定位线索。
2. **找到源头再改。** 行为改 `src/`，数据规则改 `tools/`，源数据改 `data/`，
   验收规则改 `docs/`。生成目录只由同步/构建命令更新。
3. **保持单一真值。** 数据由生成器产出时修改生成器和输入；新增运行时 JSON 时，
   同时登记到 `scripts/sync.mjs` 的运行时可达集合、消费者和契约门禁。
4. **同步写入文档。** 新当前问题先更新 `docs/CURRENT-STATUS.md`，再在专业文档
   追加现场证据。历史报告保留时间线；失效结论用顶部指针导向当前状态。
5. **保存验收证据。** 审计、PRD、实车记录和门禁依赖继续进入 Git。发版清洗只处理
   公开 bundle、HTML 和安装包中的内部术语/绝对路径，不清除证据文档。
   实车材料入库前按 ADR-0005 对 VIN 脱敏：17 字节中下标 `3..12` 共 10 字节替换为
   ASCII `*`（CAN 帧同步写 `0x2A`），例如 `WP0**********0962`；原始捕获留在受控
   存储，并登记原始/脱敏后 SHA-256 与规则 ID。
6. **先确认授权。** 普通本地修改、测试和构建可直接进行；push、tag、release
   属于外部不可逆动作，需用户明确授权。

不要在发布面写第三方逆向工具名、内部路径或取证术语。改代码注释时也按
`verify-forbidden-words` 的发布扫描规则写中性描述。

## Build and test

安装依赖：

```bash
npm ci
```

完整同步会重建 bundle、入口页、`www/data/` 和 Capacitor 配置。数据或原生包相关
改动使用：

```bash
npm run sync
```

只改前端源码时，可只重建 bundle 并复制到 Android/iOS 静态目录；最后确认三份
`app.bundle.js` 字节一致。同步会整目录重建 `www/data/`，同一工作区一次只运行一个
同步进程。

本机沙箱注入了会拦截批量删除的 Node shim。在此环境运行同步或全链测试时清空该变量：

```bash
NODE_OPTIONS='' npm run sync
NODE_OPTIONS='' npm test
```

`npm test` 是日常回归链（由 `node scripts/run-gates.mjs` 按 `scripts/gate-steps.json`
逐条执行并输出 `GATES_SUMMARY`），`npm run test:full` 是缺少本地真值资产也必须判红的严格
验收档（`ALIGN431_REQUIRE_LOCAL_ASSETS=1`）。全链耗时较长，使用足够的前台超时或后台任务并保留完整输出；不要用中途
摘要代替退出码。新增 `tools/verify-*` 必须登记到步骤表或被他处引用（`verify-gate-inventory` 判红）；
发布面/提交信息/issue/评论的禁词统一用 `tools/wording-ban.mjs` 口径（issue/评论发前用
`node tools/check-wording.mjs` 自检）；实车证据脱敏由 `verify-realcar-redaction` 把关。

Android 必须使用 Java 21。优先设置 `JAVA21_HOME`：

```bash
export JAVA21_HOME=/opt/homebrew/opt/openjdk@21/libexec/openjdk.jdk/Contents/Home
export JAVA_HOME="$JAVA21_HOME"
bash scripts/build-android.sh
```

`invalid source release: 21` 表示 JDK 环境错误。`scripts/build-android.sh` 会主动
选择并校验 Java 21；直接运行 Gradle 前也必须显式导出 Java 21 的 `JAVA_HOME`。

iOS 构建和设备安装使用：

```bash
bash scripts/install-device.sh --build-only
bash scripts/install-device.sh
```

真机安装需要 macOS、Xcode、已配置的 Apple Developer 账号和物理设备。

## Verification

按改动面选择门禁，完成条件是相关门禁真实执行且退出码为 0：

- 任意改动：`git diff --check`，并检查 `git status --short`。
- 写入/seed-key/回读：`verify-write-gate`、`verify-runtime-safety`、
  `verify-fullchain`。
- 身份/绑定/寻址：`verify-native-report-honesty`、`verify-bindplan-runtime-contract`、
  `verify-identity-dsn-gate`、`verify-nrc-bind-failclosed`。
- 数据生成/消费：对应 `verify-*`、`npm run audit:align431` 和
  `verify-generator-consumer-contract`。
- 文档/发布面：相对链接、`verify-forbidden-words`、`git ls-files` 跟踪检查。
- 跨模块或收口：`npm test`，必要时 `npm run test:full`。

### 门禁更新触发

以下事实变化时，在**同一提交**更新对应门禁，并按
[工程规范 §4](docs/工程规范-验收文档与发版面.md) 接入 `npm test` 与审计：

- **行为变化**：`src/` 的运行时路径改变 → 更新对应 `verify-*` 断言。
- **契约变化**：`data/` schema、生成器输出或消费者字段改变 → 同步生成器、消费者、
  `verify-generator-consumer-contract` 和 `align431-rows.json`/registry。
- **证据变化**：E0 坐标、实车日志、回放向量、基线表格行号或被精确锚定的源码行移动
  → 同步锚点、`mustReplay` 与 registry；锚点优先改为动态定位。
- **验收面变化**：`www/data`、bundle、在册 `.md` 或发布面文本改变 → 跑对应一致性、
  禁词和跟踪门禁。
- **假绿暴露**：fixture、快照、文本命中或门外 e2e 使门禁误绿 → 收紧该门禁。

纯文档、构建脚本和 UI 文案不改变上述事实时，只跑相关门禁。

“全链对齐”的结论至少要求 E0 坐标、可执行向量、diff 为空、反例注入可转红，并在
干净 clone 中复现。测试全绿本身不等于车辆能力已经实车验证。

收口前确认：

1. 每项修改都有对应源文件/生成器/数据/文档的一致变更。
2. 选择的所有门禁退出码为 0，报告写明实际运行了哪些、未运行哪些及原因。
3. `git status` 中没有遗漏的 WIP；需要交付的生成文件已 tracked。
4. 涉及 clone 判据时，`npm ci` 后在干净 clone 重跑验收命令。

门禁只允许收紧。提高通过率不能靠删除断言、降低扫描下限、扩大白名单、跳过运行时
检查或把真实执行降级为文本存在检查。
