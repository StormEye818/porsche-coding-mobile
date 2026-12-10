# 蓝牙串口插件权限补丁

Android 12+ 的 `BLUETOOTH_CONNECT` 是运行时权限。第三方 `BluetoothSerial.getPairedDevices()` 在未授权时会从 Capacitor 插件线程抛出原生 `SecurityException`，JavaScript 无法捕获并会导致应用进程退出。应用层因此在所有 SPP 原生入口执行统一权限守卫；同时通过 `patch-package` 持久修补插件，使 `getPairedDevices()` 自身先检查权限，并在用户授权后继续原调用。补丁也修正了权限回调缺少 `checkBluetoothPermissions` 分支、误调用 `enable()` 的问题。该决定保留第三方插件并维持最小升级面，代价是升级插件时必须复核补丁是否仍适用；第二道防线用于保护未来新增或遗漏的调用方。
