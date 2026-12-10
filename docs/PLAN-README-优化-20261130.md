# TODO：README 信息分层

## 背景

当前 `README.md` 同时承载项目介绍、用户操作手册、故障排查、安装、安全说明、开发构建、技术架构和目录结构。内容本身大部分有效，但读者和更新频率不同，继续向 README 追加工程细节会降低可读性。

本待办只规划结构调整，不修改产品行为。

## 目标结构

- `README.md`：项目定位、功能概览、支持车型、快速开始、安装摘要、安全警告和文档导航。
- `docs/USER-GUIDE.md`：真车操作、模拟模式、自检排查、FAQ。
- `docs/DEVELOPMENT.md`：开发环境、构建、测试、数据同步和发版流程。
- `docs/ARCHITECTURE.md`：技术架构、目录结构、协议层和数据流。
- `docs/SAFETY.md`：写入闸门、seed/key 和风险说明。

现有 `docs/DEVELOPMENT-BUILD-SYNC.md` 可在拆分时并入 `docs/DEVELOPMENT.md`，或由后者链接引用。

## 待办清单

- [x] 统计 README 各章节的读者、更新频率和外部链接。
- [x] 创建 `docs/USER-GUIDE.md`，迁移操作流程、模拟模式、自检排查和 FAQ。
- [x] 创建 `docs/DEVELOPMENT.md`，迁移开发测试、构建、数据同步和发版内容。
- [x] 创建 `docs/ARCHITECTURE.md`，迁移技术架构和目录结构。
- [x] 创建 `docs/SAFETY.md`，迁移写入闸门、seed/key 和风险提示。
- [x] 精简 README，仅保留摘要与文档导航。
- [x] 更新仓库内所有指向 README 章节的链接。
- [x] 检查公开页面和发版脚本是否依赖 README 特定文本。
- [x] 运行 Markdown 链接检查及 `node tools/verify-forbidden-words.mjs`。
- [x] 确认迁移后的文档全部进入 Git 跟踪，不因目录整理丢失验收依据。

## 原 README 盘点

拆分前基线：264 行（按换行拆分统计）、6,426 个字符、26 个标题、
1 个外部链接；基线没有跨文档内部链接。

| 原章节 | 主要读者 | 更新触发 | 迁移位置 |
|---|---|---|---|
| 功能总览、支持车型 | 访客、车主 | 能力或车型数据变化 | README 摘要 |
| 适配器支持、连接矩阵 | 车主、支持人员、开发者 | 通道或文案变化 | README 摘要；细节在用户指南 |
| 操作流程、模拟模式 | 车主、操作者 | 交互流程变化 | `docs/USER-GUIDE.md` |
| 自检排查、常见问题 | 车主、支持人员 | 故障模式或提示变化 | `docs/USER-GUIDE.md` |
| 安装、开发与测试 | 开发者、维护者 | 工具链、脚本或测试变化 | `docs/DEVELOPMENT.md` |
| 技术架构、目录结构 | 开发者、审计人员 | 模块或数据流变化 | `docs/ARCHITECTURE.md` |
| 写入闸门、seed/key、风险 | 车主、开发者、审计人员 | 安全实现或门禁变化 | `docs/SAFETY.md` |
| 免责声明 | 全部读者 | 风险口径变化 | README 摘要 |

依赖检查结论：

- `tools/verify-channel-gate.mjs` 直接读取 README，要求其中保留
  “暂不支持”和“不盲扫 / 不扫周围”的通道事实。README 已保留对应摘要与通道矩阵。
- `src/port-channel.js` 的注释以 README 通道矩阵为同源说明；本次未删除该摘要。
- 公开页面和发版脚本未依赖 README 的标题编号、章节顺序或整段原文。
- 安卓/iOS 发版脚本只扫描发布面代码和 HTML，不读取 README。

## 执行记录

- 拆分后 README：116 行、2,668 个字符、11 个标题、11 个链接。
- 新增 4 份分层文档；`docs/DEVELOPMENT-BUILD-SYNC.md` 作为开发指南的详细同步说明继续保留。
- 相对链接与跨文档标题锚点检查：35 处，0 错误。
- `node tools/verify-channel-gate.mjs`：57 passed / 0 failed。
- `node tools/verify-forbidden-words.mjs`：退出码 0，作为结案理由命中 0。

## 验收

- README 只负责快速理解和导航，不再包含完整开发手册。
- 用户、开发者和审计人员可以分别从明确入口获取信息。
- 原有安全、构建、排障和证据链接不丢失。
- 不改变应用运行逻辑和发版产物。
