# 开发指南

本文面向开发者和维护者，说明环境准备、构建、测试、数据同步和发版检查。
运行时模块关系见 [架构说明](ARCHITECTURE.md)。

## 环境要求

| 工具 | 用途 | 约束 |
|---|---|---|
| Node.js / npm | 前端打包、测试和工具脚本 | 使用仓库锁文件安装依赖 |
| Python 3 | 部分数据构建和门禁脚本 | 随仓库脚本调用 |
| JDK 21 | Android Gradle 构建 | 必须为 Java 21 |
| Android SDK | Android 构建 | 设置 `ANDROID_HOME` / `ANDROID_SDK_ROOT` |
| macOS + Xcode | iOS 构建和真机安装 | 真机安装还需 Apple Developer 账号 |

Android 工程不能使用 Java 17。shell 中的 `JAVA_HOME` 指向错误版本时，
Gradle 可能报 `invalid source release: 21`；这是环境错误，不是源码错误。

本机 Homebrew JDK 21 示例：

```bash
export JAVA21_HOME=/opt/homebrew/opt/openjdk@21/libexec/openjdk.jdk/Contents/Home
export JAVA_HOME="$JAVA21_HOME"
```

## 安装依赖与本地同步

```bash
npm ci
npm run sync
```

`npm run sync` 会：

1. 用 esbuild 从 `src/app.js` 生成 `www/app.bundle.js`。
2. 生成 `www/index.html`。
3. 重建 `www/data/`。
4. 从 `data/` 复制运行时 JSON。
5. 更新 Capacitor 配置。

完整的数据目录关系、全量同步场景和并发限制见
[构建同步细节](DEVELOPMENT-BUILD-SYNC.md)。

只修改前端源码时，不需要重拷大型车型数据。应只重建 bundle，
再复制到 Android/iOS 静态目录，并确认三份 bundle 字节一致。

## 测试

```bash
npm test
```

完整回归包含数据同步、静态门禁、端到端流程、协议逐帧重放、
运行时安全、写闸门和 431 对齐审计。测试依赖已入库的真值表和证据文件。

需要单独复跑时，优先从当前状态和对应门禁文档确认入口：

- [当前状态](CURRENT-STATUS.md)
- [工程规范](工程规范-验收文档与发版面.md)
- [全链路架构](ARCH-全链路真实对齐-20261120.md)

常用单项检查：

```bash
node tools/verify-reference-paths.mjs
node tools/verify-channel-gate.mjs
node tools/verify-write-gate.mjs
node tools/verify-forbidden-words.mjs
npm run audit:align431
```

需要解析 431 原始证据的工具会自动查找 `ref/`、同级
`02-431-original/` 或旧布局 `porsche-mapper/ref/`。交接包被移动到其他目录后
无需改脚本；自定义布局时设置证据根目录：

```bash
export PORSCHE_REF_ROOT=/path/to/02-431-original
node tools/verify-reference-paths.mjs
```

## Android 构建

统一入口：

```bash
bash scripts/build-android.sh
```

脚本会：

1. 查找并验证 JDK 21。
2. 执行 `npm run sync` 和 `npx cap sync android`。
3. 扫描发布面的敏感词和内部术语。
4. 运行 Gradle 构建。
5. 检查 `app-debug.apk` 是否生成。

直接使用 Gradle 时，先显式切换到 JDK 21：

```bash
export JAVA_HOME=/opt/homebrew/opt/openjdk@21/libexec/openjdk.jdk/Contents/Home
export ANDROID_HOME=/opt/homebrew/share/android-commandlinetools
export ANDROID_SDK_ROOT="$ANDROID_HOME"
(cd android && ./gradlew assembleDebug)
```

## iOS 构建

打开工程：

```bash
npm run ios
```

构建或安装到已连接 iPhone：

```bash
bash scripts/install-device.sh --build-only
bash scripts/install-device.sh
```

安装脚本会同步 Web 产物、检查发布面、验证物理设备、构建 Xcode 工程，
并在需要时安装到设备。首次运行前需在 Xcode 登录 Apple Developer 账号。

## 数据与生成目录

- `data/` 是源数据，受版本控制。
- `www/data/` 是浏览器/WebView 运行时副本，生成且被忽略。
- Android 和 iOS 的 `public/data/` 是包内静态副本，生成且被忽略。

禁止反向覆盖，也禁止直接修改生成目录；修改应落在 `src/`、`data/` 或工具脚本中。
禁止并发运行多个 `npm run sync`。

## 发版检查

发版前至少执行：

```bash
npm test
bash scripts/build-android.sh
node tools/verify-forbidden-words.mjs
```

iOS 真机产物使用 `scripts/install-device.sh --build-only` 构建。

发布检查遵循以下原则：

1. 公开 bundle、HTML、安装包和 README 可以清洗第三方工具字样与绝对路径。
2. 审计、PRD、验收矩阵和历史证据不得因发版清洗退出 Git。
3. 只改发布资产，不改应用运行逻辑。
4. 发版脚本已经内置发布面泄漏扫描；扫描失败必须中止。
5. 发版前确认工作区、生成配置和新增依赖均已进入 Git 跟踪。

详细入库约束见 [工程规范](工程规范-验收文档与发版面.md)。

## 提交前自检

```bash
git status --short
git diff --check
```

文档或代码涉及安全、协议、证据或发版时，还应运行对应门禁。
不要在门禁未执行时宣称“全部通过”；验收结论以命令输出为准。
