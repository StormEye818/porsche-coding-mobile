# TODO：蓝牙运行时权限导致连接自检闪退

## 状态

- **待修复。**
- 影响平台：Android 12+。
- 实测设备：`TB350FU`，Android `targetSdk=36`。
- 触发操作：点击「连接自检」。
- 当前临时处置：已通过 `adb pm grant` 为设备上的已安装应用授予 `BLUETOOTH_CONNECT` 和 `BLUETOOTH_SCAN`；这不是代码修复。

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

- [ ] 在调用 `getPairedDevices()` 前调用插件权限 API，例如 `checkBluetoothPermissions()`，或使用 Capacitor 统一的运行时权限流程。
- [ ] 兼容插件返回 `{ granted: true }` 和布尔 `true` 两种结果。
- [ ] 权限拒绝时抛出明确的 `PortError`，不得继续调用 `getPairedDevices()`。
- [ ] 权限拒绝后停留在 App 内并显示可操作提示，不允许闪退。
- [ ] 权限请求被永久拒绝时，提示用户前往系统“应用权限”手动允许。
- [ ] 检查 SPP 连接路径是否也需要同一权限前置守卫。
- [ ] 评估是否对第三方插件做本地补丁，使 `getPairedDevices()` 自身 fail-closed；不要只依赖所有调用方自觉检查。

## 回归测试

- [ ] 权限已授予：调用权限 API 后只调用一次 `getPairedDevices()`，设备列表正常返回。
- [ ] 权限拒绝：`getPairedDevices()` 调用次数必须为 0，`discover()` 返回 `BT_PERMISSION_DENIED`。
- [ ] 权限 API 自身报错：转换为可读 `PortError`，不得继续进入原生设备读取。
- [ ] SPP 不可用时的既有插件降级逻辑不回归。
- [ ] 模拟 Browser / 测试插件时测试夹具继续正常运行。

## 真机验收

- [ ] 撤销两项蓝牙权限后首次点击「连接自检」，系统弹出附近设备权限请求。
- [ ] 选择拒绝后 App 进程保持运行，并显示“蓝牙权限未授权”的明确提示。
- [ ] 再次操作时能重新请求权限，或引导用户到系统设置开启。
- [ ] 选择允许后能读取已配对设备并继续原连接自检流程。
- [ ] crash buffer 不再出现 `SecurityException ... getBondedDevices`。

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
