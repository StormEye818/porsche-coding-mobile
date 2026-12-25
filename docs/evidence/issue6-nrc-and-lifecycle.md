# Issue #6：按需编码失败、NRC 边界与恢复凭据

## 缺口与行为影响

981 Boxster 的 ECU 会明确拒绝部分编码与身份读块。旧页面虽在结果区显示失败，却可能把未成功读取的字段沿用为零值并显示成确定枚举；编码组重开后还会自动重发失败读块。另一个恢复入口缺口是只检查备份对象的表面字段，页面或内存注入的记录也可能被当成恢复来源。

本轮把三个方面收敛到同一条边界：读取失败只保存失败结果，不产生字段值；正常浏览和重开只复用当前模块会话中的结果，只有用户显式重试未完成项才重发读块；恢复只接纳由成功整块读取签发且仍与读取时一致的备份。真实写入发布域继续默认关闭。

## 证据与结论类型

| 结论 | 类型 | 参考证据坐标 | 当前实现位置 | 可执行反例 |
|---|---|---|---|---|
| 编码与身份/版本读取由实际界面选择触发，读块原语只负责读，不定义自动重试策略 | 推断；参考控制流边界见 ADR-0009 | `Porsche_CodingInterface@0x10240`、`Coding_Config@0x1562c`、`PorscheReadSysCodeData@0xf6a50` | `src/app.js:readBlocksForItems`、`ensureCurrentIdentityBlocksLoaded`；`src/coding-read-session.js` | 同一失败组连续打开两次，第二次仍发 `readBlock` 即失败；显式重试一次只允许增加一次目标读调用 |
| 失败字段不能成为默认值或写入输入 | 观察加实现约束 | Boxster 原始观察见 [2026-12-24 只读记录](../realcar/2026-12-24-981-boxster-issue6-ondemand-read.md)；参考读取时序同上 | `src/app.js:readBlocksForItems` 每次先清空再投影；`src/rule-batch-edit.js:collectRuleBatchChanges` | 对真实 `0623/0635/060A` 记录注入已触碰值，收集结果必须为零变更且每项带未读取拒绝原因 |
| NRC22、NRC33、NRC72 只证明 ECU 拒绝类别，不能单独证明装备未装或允许自动解锁 | 观察的归类边界；车辆具体条件未证 | 实车回包见上述记录；机器分类见 `src/coder.js:NRC_REASON` | `src/read-diagnostics.js:READ_FAILURE_GUIDANCE`、`formatNrcGuidanceLines`、`formatReadBlockFailureEvent` | 将任一对应提示改成“已确认未安装”或自动发出 `27` 请求，展示门禁或只读调用门禁必须失败 |
| `BCM_hinten_9x1_VR12` 与 `BCM_vorne_9x1_Basis_VR12` 的请求集合必须从各自变体生成 | 观察命中变体；静态请求集合由数据推导 | `data/models/9X1/BCM_hinten__BCM_hinten_9x1_VR12.json`、`BCM_vorne__BCM_vorne_9x1_Basis_VR12.json` | `tools/generate-issue6-variant-did-requests.mjs`；生成结果 [DID 请求清单](./issue6-variant-did-requests.md) | 给 VR12 清单手工加入 `0x04B8`，`--check` 必须发现文件过期 |
| `OUR_DESIGN`：没有成功读取凭据、凭据被复制或备份内容被改写的记录不能进入恢复 | 离线模拟与实现约束；不是参考行为 | 参考读原语坐标同上；成功资格来自目标设备的实际回包和本进程读取完成事件 | `src/coding-backup-integrity.js`、`Coder._restore`、`src/app.js:restoreCoding` | 向 `coder.backups` 注入结构合法记录、复制已签发记录或改写其 `raw`，恢复入口必须在会话、安全访问和写帧前拒绝 |

## 实车观察与离线证明的分界

2026-12-24 的 Boxster 观察只证明车辆当时返回了哪些帧、NRC 和只读结果：`BCM_hinten_9x1_VR12` 的 `0x04B2` 软顶编码读取成功，`0x04B6/0623/0635` 为 NRC22；`BCM_vorne_9x1_Basis_VR12` 的 `0550/0551` 为 NRC33，`060A` 为 NRC22。`0x04B8` 不在 VR12 的编码记录或 `readBlocks` 中，不能继续作为该变体缺口。

新增 `tools/verify-issue6-lifecycle.mjs` 使用上述真实变体文件与已观察 NRC，通过受控读回调和内存缓存执行失败、重开、重试失败、重试成功、先成功后失败及恢复注入反例。这些结果是模拟证据，只证明当前代码路径和断言；它们不证明新 APK 的页面在目标设备上的实际显示。

## 验证与关闭条件

- `verify-issue6-unread-coding` 6/6：真实控件模型、HTML 和绕过控件后的写入收集。
- `verify-issue6-lifecycle` 18/18：真实 Boxster 变体与 NRC、失败缓存、显式重试、旧值清除、只读调用边界、恢复注入和 NRC 展示。
- `generate-issue6-variant-did-requests --check`：当前变体静态请求清单与生成结果一致；`BCM_hinten` 28 个唯一编码读块，`BCM_vorne` 23 个。
- 2026-12-25 执行 `NODE_OPTIONS='' npm test`，完整退出码 0；发布面来源账本随后按 4,434 个同步 JSON 重算，9/9 通过。
- 2026-12-25 从当前工作树构建 Android 调试包；Gradle 先遇到共享构建目录中的陈旧压缩资产条目，执行 `./gradlew clean assembleDebug` 后 190 个任务完成，退出码 0。

下一次实车输入的 APK：

- 路径：`android/app/build/outputs/apk/debug/app-debug.apk`
- 大小：161,835,749 字节
- SHA-256：`50969b27a20ca6165ab9f92d11fe848c78e49ba3b985cec013214a27c67dde88`
- 构建前提交：`15d987c7`，包含本轮工作树修改；Web、Android 静态目录和 iOS 静态目录中的 `app.bundle.js` 均为 1,447,007 字节，SHA-256 为 `7824112f04846d5ba26073a7eea2b193d3170d6d3a880a4698723ea129a21e26`。

Issue #6 仍保持 open。剩余验收是在目标设备上用包含本轮修复的新 APK 只读打开两台实际模块，确认 `060A/0623/0635/0550/0551` 的未读展示，记录 APK SHA-256、实际变体、原始 NRC、结果摘要和发送 SID。离线门禁通过或模拟回放通过都不能替代这一次实车确认。
