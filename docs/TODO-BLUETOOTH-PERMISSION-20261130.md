# TODO：蓝牙运行时权限导致连接自检闪退

## 状态

- **已修复、已推送并关闭 issue。**
- 修复提交：`ffb27ee`。
- GitHub issue #4 状态：`CLOSED / completed`，关闭时间 2026-11-30。
- 影响平台：Android 12+。
- 实测设备：`TB350FU`，Android `targetSdk=36`。
- 触发操作：点击「连接自检」。
- 当前处置：应用层统一权限守卫 + `patch-package` 插件原生 fail-closed 补丁；不再依赖手工 `pm grant`。

## 现象

未授予蓝牙运行时权限时，点击「连接自检」会导致 App 进程闪退：

```text
FATAL EXCEPTION: CapacitorPlugins
java.lang.SecurityException:
Need android.permission.BLUETOOTH_CONNECT permission
AdapterService getBondedDevices
```

## 根因

- Manifest 已声明 `BLUETOOTH_CONNECT` 和 `BLUETOOTH_SCAN`，声明本身没有问题。
- Android 12+ 仍需要用户授予运行时权限。
- `BtPort.discover()` 在 SPP 路径直接调用 `getPairedDevices()`，调用前没有请求或校验蓝牙权限。
- 当前第三方插件实现的 `getPairedDevices()` 自身也没有像 `scan()`、`connect()` 一样检查权限。
- 插件 Java 方法在 Capacitor 插件线程抛出的 `SecurityException` 不会被 JS 侧 `try/catch` 捕获，最终由 Android 进程终止。

相关位置：

- `src/bt-port.js`：`BtPort.discover()` 的 SPP 分支。
- `node_modules/@ascentio-it/capacitor-bluetooth-serial/android/src/main/java/com/bluetoothserial/plugin/BluetoothSerialPlugin.java`：`getPairedDevices()` 缺少权限检查。
- `android/app/src/main/AndroidManifest.xml`：权限已声明。
- `src/link-doctor.js`：上层只能包装可返回的插件错误，无法捕获原生线程崩溃。

## 修复要求

- [x] 在调用 `getPairedDevices()` 前调用插件权限 API，例如 `checkBluetoothPermissions()`，或使用 Capacitor 统一的运行时权限流程。
- [x] 兼容插件返回 `{ granted: true }` 和布尔 `true` 两种结果。
- [x] 权限拒绝时抛出明确的 `PortError`，不得继续调用 `getPairedDevices()`。
- [x] 权限拒绝后停留在 App 内并显示可操作提示，不允许闪退。
- [x] 权限请求被永久拒绝时，提示用户前往系统“应用权限”手动允许。
- [x] 检查 SPP 连接路径是否也需要同一权限前置守卫。
- [x] 对第三方插件做本地持久补丁，使 `getPairedDevices()` 自身 fail-closed，并修正授权后 `checkBluetoothPermissions()` 的回调分流。

## 回归测试

- [x] 权限已授予：调用权限 API 后只调用一次 `getPairedDevices()`，设备列表正常返回。
- [x] 权限拒绝：`getPairedDevices()` 调用次数必须为 0，`discover()` 返回 `BT_PERMISSION_DENIED`。
- [x] 权限 API 自身报错：转换为可读 `PortError`，不得继续进入原生设备读取。
- [x] SPP 不可用时的既有插件降级逻辑不回归。
- [x] 模拟 Browser / 测试插件时测试夹具继续正常运行。

## 真机验收

- [x] 撤销两项蓝牙权限后首次点击「连接自检」，系统弹出附近设备权限请求。
- [x] 选择拒绝后 App 进程保持运行，并显示“蓝牙权限未授权”及系统设置路径。
- [x] 再次操作时能重新请求权限；进入永久拒绝状态后，界面持续引导用户到系统设置开启。
- [x] 选择允许后能读取已配对设备并继续原连接自检流程。
- [x] crash buffer 不再出现 `SecurityException ... getBondedDevices`。

## 验收证据

- 构建：`bash scripts/build-android.sh` 成功，Java 21，`app-debug.apk` 生成。
- 自动门禁：`node tools/verify-channel-gate.mjs`，68 passed / 0 failed。
- 设备：`HVA6FFSJ` / `TB350FU`，Android `targetSdk=36`。
- 拒绝：系统弹窗选择拒绝后进程 PID 保持存活，日志显示 `蓝牙权限未授权`，crash buffer 为空。
- 永久拒绝：权限标记为 `USER_FIXED` 后不再弹窗，应用显示完整“设置 → 应用 → Porsche Coder → 权限 → 附近设备”路径。
- 允许：手动恢复两项权限后再次自检，L1 成功读取已配对 `OBDLink MX+ 53935`，并继续进入 L2；当前未接适配器，L2 以可读 SPP 连接错误结束，crash buffer 为空。
- 验收结束时已恢复两项蓝牙权限为 `granted=true`。

## 临时恢复/复测命令

临时授权：

```bash
adb -s <SERIAL> shell pm grant cn.bigmiao.porschecoder android.permission.BLUETOOTH_CONNECT
adb -s <SERIAL> shell pm grant cn.bigmiao.porschecoder android.permission.BLUETOOTH_SCAN
```

恢复未授权以复测：

```bash
adb -s <SERIAL> shell pm revoke cn.bigmiao.porschecoder android.permission.BLUETOOTH_CONNECT
adb -s <SERIAL> shell pm revoke cn.bigmiao.porschecoder android.permission.BLUETOOTH_SCAN
```

检查 crash buffer：

```bash
adb -s <SERIAL> logcat -b crash -d -t 120
```

## 非目标

- 本轮不通过依赖手工 `pm grant` 作为最终交付方案。
- 本轮不扩大蓝牙扫描范围；发现仍只使用已配对设备。
- 本轮不修改诊断协议、车型数据或 ECU 读写行为。
