# 2026-12-23 实车验收收尾

## 当日范围与环境

- 车辆：981 Cayman，App 平台 `9X1`。
- 适配器：OBDLink MX+ `53935`，经典蓝牙 SPP，`ATSP6`（CAN 11bit/500k）。
- 平板：`TB350FU`，Android 14；ADB 序列号 `HVA6FFSJ`。
- 安装包：`android/app/build/outputs/apk/debug/app-debug.apk`，调试版，
  161,622,425 字节，SHA-256
  `2f331e97cfc793d7376b577593ab30f03f56709d738c294180e60db71e448e26`。
  APK 内 `app.bundle.js` / `index.html` 与 Web 构建产物逐字节哈希一致。
- 全程只读验收；`Coder.writeRelease`、`specialWriteRelease`、`programmingWriteRelease`
  没有因实车验收而打开。

## 当日通过项

### 数据流按请求整组读取

- 模块 `PASM_PADM · PASM_9x1_a2_1`，请求 `22 0000`。
- 当前 trace 实际只发送一次 `220000`，收到一条 25 字节正响应后一次更新 4 项；
  其他组未刷新。
- 界面显示 5.0 V、-0.11 mm、-1.11 mm、-0.77 mm；独立重组与当前 9X1 公式复算
  逐项一致，无写类请求及业务 WARN/ERROR。
- 记录：[数据流整组读取实车验收](./2026-12-23-dataflow-group-read-accept.md)。

### #32 切后台断开收敛与重连

- 19:14:36 上滑退后台；19:14:37 原生蓝牙 socket 关闭；旧 trace `bde54746` 只记录一次
  断开 ERROR 和一次明确提示。
- 关闭窗口零候选探测、零 `221102`、零原生 AT/诊断命令；未再出现候选重放或普通通讯失败。
- 返回后用户主动重新自检，生成新 trace `ca687dd7` 和新 socket；PASM `220000` 一次读取
  更新 4 项，新读数 -0.22 / -1.14 / -0.89 mm 与断开前不同，排除旧缓存。
- 前台保持窗口约 4 分钟，从最后业务交互到上滑；至 Activity 退后台才出现 close，
  没有窗口内前台自发断开证据。后台保持 SPP 不在本次范围。
- 记录：[#32 实车验收](./2026-12-23-issue32-background-close-accept.md)。
- GitHub：已回写实车结论并关闭
  [#32](https://github.com/StormEye818/porsche-coding-mobile/issues/32)。

### #31 PDK 请求键绑定

- Tiptronic：原生日志真实写入 `ATSH71E → ATCRA788 → 221409`，收到 `[788] 7F2212`，
  完成 `0x71E/0x788` 绑定，流控模式 1 `FCSH=71E`，原厂 `1089→1A9F→1089` 三帧完成。
- 选档杆：真实写入 `ATSH753 → ATCRA7BD → 221409`，收到 `[7BD] 7F2212`，完成
  `0x753/0x7BD` 绑定，流控模式 1 `FCSH=753`，原厂序列三帧完成。两地址均有真实 ECU 响应。
- 修复前“缺请求键、未发 221409、误报候选无应答”的现象消失；无 `221102` 补发、无写类帧。
- 记录：[#31 PDK 请求键实车验收](./2026-12-23-issue31-pdk-binding-accept.md)。
- GitHub：已回写请求键验收通过并关闭
  [#31](https://github.com/StormEye818/porsche-coding-mobile/issues/31)。

## 新登记与保留边界

- 新 [#33](https://github.com/StormEye818/porsche-coding-mobile/issues/33)：PDK 绑定成功后的变体身份未决。
  Tiptronic `1A9F` 载荷 `42 10`、选档杆载荷 `01 00` 均未命中当前身份规则，保持
  `unresolved/no-match` 与 fail-closed。不能据此称 PDK 编码或数据流已可读，也不能把载荷截成
  「B」猜变体或回退旧识别串。该 issue 保持 open。
- [#6](https://github.com/StormEye818/porsche-coding-mobile/issues/6)：继续等待 981/982 Boxster；
  当日 Cayman 结果不能替代。
- [#17](https://github.com/StormEye818/porsche-coding-mobile/issues/17)：普通编码真实写发布继续
  fail-closed，等待独立评审、明确范围和授权；当日没有真实写入。
- [#25](https://github.com/StormEye818/porsche-coding-mobile/issues/25)：特殊功能控制流仍未闭合，
  当前产品不推进，保持 open 作为包内审计缺口。
- 收尾时 GitHub open：`#6`、`#17`、`#25`、`#33`；当日关闭 `#31`、`#32`。

## 证据与构建

- 新增功能门禁 `tools/verify-measure-group-read.mjs` 19/19；完整 `NODE_OPTIONS='' npm test`
  退出码 0，覆盖 smoke 375、e2e 125、全链演练 84、全车型 79、写入/身份/绑定及对齐审计。
- Android `scripts/build-android.sh`：Java 21，Gradle `BUILD SUCCESSFUL`，APK 压缩完整性通过，
  包内 bundle/html 与 Web 产物哈希一致。
- 实车现场原始材料保留在交接包 `logs/`（不提交 Git）：
  - `oncar-20261223-191115`：数据流整组读取；
  - `oncar-20261223-191607-issue32`：切后台、重连与恢复读取；
  - `oncar-20261223-191937-issue31`：Tiptronic / 选档杆只读探测与身份日志。
- 入库证据均为脱敏业务摘录；原始 logcat 中的适配器地址等现场信息不进入 Git。
