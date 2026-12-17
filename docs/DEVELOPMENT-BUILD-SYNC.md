# 开发构建：源码、运行时数据与同步

## 目的

本文说明 `data/`、Web 运行时目录和 Android/iOS 静态副本的关系，以及何时需要执行全量数据同步。它不是 Issue #1 的现场报告，而是长期有效的开发构建说明。

## 数据目录

| 路径 | 角色 | Git 状态 |
|---|---|---|
| `data/` | 车型、模块、变体、参数和映射的源数据 | 受版本控制 |
| `www/data/` | 浏览器和 WebView 实际读取的运行时副本 | 生成目录，被忽略 |
| `android/app/src/main/assets/public/data/` | Android 包内静态副本 | 生成目录，被忽略 |
| `ios/App/App/public/data/` | iOS 包内静态副本 | 生成目录，被忽略 |

当前实测规模：

- `data/`：约 1.4 GB，4645 个文件。
- `data/models/`：约 666 MB，4588 个车型模块变体文件。
- `www/data/`：约 747 MB。

源数据与运行时副本不能反向覆盖。修改必须先落在 `data/`，再同步到生成目录。

## Android 构建必须使用 Java 21

Android Gradle 工程的编译目标要求 Java 21。shell 中存在 `JAVA_HOME=17` 或其它版本时，
直接运行 Gradle 会报：

```text
error: invalid source release: 21
```

本机已安装 Homebrew JDK 21：

```bash
export JAVA21_HOME=/opt/homebrew/opt/openjdk@21/libexec/openjdk.jdk/Contents/Home
export JAVA_HOME="$JAVA21_HOME"
```

构建脚本会优先使用 `JAVA21_HOME`，否则自动查找本机 JDK 21，并校验主版本确实为 21。
即使当前 shell 的 `JAVA_HOME` 指向其它版本，也会被跳过。

```bash
bash scripts/build-android.sh
```

需要直接运行 Gradle 时：

```bash
export JAVA_HOME=/opt/homebrew/opt/openjdk@21/libexec/openjdk.jdk/Contents/Home
export ANDROID_HOME=/opt/homebrew/share/android-commandlinetools
export ANDROID_SDK_ROOT="$ANDROID_HOME"
(cd android && ./gradlew assembleDebug)
```

`android/app/build` 位于同步盘时，旧机器或旧构建残留的
`intermediates/project_dex_archive` 分片可能与新构建并存，增量 D8 合并会报
`duplicate classes`（例如 `androidx.appcompat.resources.R$drawable`）。
`scripts/build-android.sh` 在 Gradle 前会定向清理该目录；直接运行 Gradle 遇到时
执行 `(cd android && ./gradlew clean assembleDebug)`。

## `npm run sync` 做什么

`scripts/sync.mjs` 的普通执行路径会：

1. 用 esbuild 从 `src/app.js` 生成 `www/app.bundle.js`；
2. 生成 `www/index.html`；
3. 删除并重建 `www/data/`；
4. 从 `data/` 全量复制运行时 JSON，包括 `data/models/` 的全部变体；
5. 更新 Capacitor 配置文件。

其后仍需使用 Capacitor 把 Web 产物复制到 Android/iOS 静态目录。

因此，“重拷大型车型数据”不是删除源数据，也不是推断数据内容发生变化；它描述的是每次普通 sync 都会清空并重新填充数百 MB 的运行时副本。

## 何时需要全量同步

需要执行完整同步的场景：

- 修改了 `data/`、车型映射、模块参数、地址表或变体文件；
- 准备构建完整安装包；
- 需要验证 `data/` 与 `www/data/` 逐文件一致；
- 原生静态目录缺失或与 Web 产物不一致。

只修改前端源码、测试或文档时，不需要重拷车型数据。应只重建 `app.bundle.js`，再复制到 Android/iOS 静态目录。

## 必须遵守的约束

- 禁止并发运行多个 `npm run sync`；一个进程正在重建 `www/data/` 时，另一个进程可能读到半截目录。
- 不得把手动修改直接写进 `www/data/`、Android `public/data/` 或 iOS `public/data/`；这些修改会在下一次同步时丢失。
- 不得为了绕开安全删除护栏而把“先清空再复制”改成“只复制差异”；整目录重建用于避免陈旧中间文件残留。
- 若只重建代码产物，必须确认 Web、Android、iOS 三份 `app.bundle.js` 字节一致。

## 代码-only 更新建议

在没有修改 `data/` 的情况下，最小流程是：

```bash
./node_modules/.bin/esbuild src/app.js \
  --bundle --format=iife --platform=browser --target=es2022 \
  --minify=false --outfile=www/app.bundle.js

cp www/app.bundle.js android/app/src/main/assets/public/app.bundle.js
cp www/app.bundle.js ios/App/App/public/app.bundle.js
```

然后验证：

```bash
cmp -s www/app.bundle.js android/app/src/main/assets/public/app.bundle.js
cmp -s www/app.bundle.js ios/App/App/public/app.bundle.js
node tools/check-bundle.mjs
node tools/boot-smoke.mjs
```

`www/` 和 Android/iOS 的 `public/` 均被 `.gitignore` 排除。它们是可重建产物，不进入 Git diff；提交时应提交对应的源码、测试和生成脚本。

## 完整同步后的验证

- 检查 `data/` 与 `www/data/` 的顶层文件清单和内容一致。
- 检查 `data/models/` 文件数未被意外裁剪。
- 运行 `node tools/verify-www-data-identical.mjs`。
- 运行 `node tools/check-bundle.mjs` 和 `node tools/boot-smoke.mjs`。
- 准备发版时再执行 `npx cap copy` 或对应的 `npx cap sync`。
