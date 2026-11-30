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

- [ ] 统计 README 各章节的读者、更新频率和外部链接。
- [ ] 创建 `docs/USER-GUIDE.md`，迁移操作流程、模拟模式、自检排查和 FAQ。
- [ ] 创建 `docs/DEVELOPMENT.md`，迁移开发测试、构建、数据同步和发版内容。
- [ ] 创建 `docs/ARCHITECTURE.md`，迁移技术架构和目录结构。
- [ ] 创建 `docs/SAFETY.md`，迁移写入闸门、seed/key 和风险提示。
- [ ] 精简 README，仅保留摘要与文档导航。
- [ ] 更新仓库内所有指向 README 章节的链接。
- [ ] 检查公开页面和发版脚本是否依赖 README 特定文本。
- [ ] 运行 Markdown 链接检查及 `node tools/verify-forbidden-words.mjs`。
- [ ] 确认迁移后的文档全部进入 Git 跟踪，不因目录整理丢失验收依据。

## 验收

- README 只负责快速理解和导航，不再包含完整开发手册。
- 用户、开发者和审计人员可以分别从明确入口获取信息。
- 原有安全、构建、排障和证据链接不丢失。
- 不改变应用运行逻辑和发版产物。
