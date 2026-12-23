# 2026-12-23 981 Cayman App 切后台触发蓝牙 SPP 关闭（#32）

## 状态

Open / #32。该记录固定触发条件、设备日志证据与当前代码根因。连接生命周期修复已进入源码、
通过目标回归并完成 Android APK 构建；尚未做实车验收，因此 Issue 继续保持 open。
本记录已根据后续生命周期源码复核，修正 `020ab964` 中把 socket 关闭归因给蓝牙省电切换的初判：
socket 的直接关闭者是蓝牙插件自己的 `handleOnStop() → stopAll() → disconnect()`。
本轮不修改 ECU 协议、地址表、F-01 请求键绑定或任何写发布开关。

## 证据来源

原始设备日志留在受控存储，不提交 Git：

- 主证据：`../logs/realcar-20261223/06-pause-device-dump.logcat`
- 大小：15,162,151 字节
- SHA-256：`e0a3d957d0a5a643e8e3cb5f3f6d098f975177fdfa0282ddd013f8fd661ea2fc`
- 较早快照：`../logs/realcar-20261223/05-bluetooth-idle-send-failure-device-dump.logcat`
- 较早快照大小：14,898,721 字节
- 较早快照 SHA-256：`a8b1df43c772162375582120dfbd95c9f50c9d42c0b15ef68514b177b605829b`

两份文件是同一设备日志缓冲的先后快照；后者包含完整故障区间和暂停前追加的设备日志。下表偏移均指主证据文件的
0 基字节偏移。摘录中的接头地址已使用设备日志自身的 `xx:xx:xx:xx:50:47` 形式；本记录不含 VIN。

| 0 基字节偏移 | 证据 | 含义 |
|---:|---|---|
| `12349010` | `11:49:43.168 << 77E065003003201F4` | 最后一条成功 ECU 回帧 |
| `12379572` | `11:49:46.904 ... active[0] → forced:sniff[2]` | 蓝牙栈尝试一次省电模式切换 |
| `12380191` | `11:49:46.928 ... pending[5] → active[0]` | 切换未进入 sniff，链路回到 active |
| `12380681` | `11:49:46.929 ... hci_status=36` | HCI 状态十进制 36，即 `0x24` |
| `12414446` | `11:49:49.877 ... swipe-up ... cn.bigmiao.porschecoder/.MainActivity` | 用户从 App 上滑返回桌面 |
| `12435404` | `11:49:49.959 setFocusedAppLw ... com.tblenovo.launcher` | 桌面成为焦点 App |
| `12485430` | `11:49:50.561 PowerHalWrapper: state: 0` | Porsche Coder Activity 进入后台状态 |
| `12498608` | `11:49:50.613 BluetoothSerialService: disconnected` | 插件连接线程发现 socket 已关闭 |
| `12498678` | `11:49:50.613 ... bt socket closed, read return: -1` | RFCOMM socket 已真实断开 |
| `12501050` | `11:49:50.624 ... Exception during read` | 后续原生读取明确返回 `Not connected` |
| `13630631` | `11:51:04.074 Capacitor/BluetoothSerialPlugin: 1003` | 关闭 74 秒后，App 首次再次写入 |
| `13630796` | `11:51:04.079 ... Failed to send data to the device` | 第一次写失败 |
| `13699573` | `11:51:09.329 ... ATSP6` | 第一次候选遍历开始 |
| `13715271` | `11:51:10.216 ... 候选 11 个全部无应答 ... 通讯失败` | 第一次错误归因 |
| `13843936` | `11:51:25.099 ... 候选 11 个全部无应答 ... 通讯失败` | 第二次错误归因 |

`hci_status=36` 是十六进制 `0x24`。AOSP 的 HCI 错误枚举把 `0x24` 定义为
`LMP_PDU_NOT_ALLOWED`，把 `0x22` 定义为 `LMP_RESPONSE_TIMEOUT`。该次 `forced:sniff`
尝试在 `11:49:46.928` 已回到 `immediate:active[0]`；socket 在 3.7 秒后才因 App 进入后台而关闭。
因此它能说明这一次 sniff 尝试失败，不能作为随后 close 的根因，也不能证明链路进入休眠。

## 时间与重试事实

- 最后成功回帧在 `11:49:43.168`；蓝牙栈约 3.7 秒后尝试 `active → forced:sniff`，随后退回 active。
- `11:49:49.877` 上滑返回桌面，`11:49:50.561` App 进入后台；`11:49:50.613` socket 关闭，
  原生 JS 读取轮询在 `11:49:50.624` 收到 `Not connected`。
- 用户之后再回到 App，直到 `11:51:04.074` 才再次写；从 socket 关闭到首次写失败约 74 秒。
- `11:51:04` 至 `11:51:25`，App 共向插件发起 51 次写：退出会话 `1003` 1 次、
  `ATSP6/ATST0F/ATSTFF` 6 次、两轮候选的 `ATSH746/221102` 44 次。
- 两轮候选各 11 个，最终都输出“候选 11 个全部无应答（来源 bind-plan），通讯失败”。
  这些命令没有任何一次离开失效 socket，所以“无应答”和“车辆/VCI/模块装备”提示都不成立。

## 代码根因

1. 蓝牙插件的 `BluetoothSerialPlugin.handleOnStop():464-469` 在 App 进入后台时无条件执行
   `getService().stopAll()`；`BluetoothSerialService.stopAll():199-201` 调用
   `disconnectAllDevices():50-57`，`disconnect():64-77` 对仍连接的 socket 执行 `socket.disconnect()`。
   这是本轮 socket close 的直接触发者，不是 Android 蓝牙协议栈因休眠独立关闭。
2. `src/bt-port.js:167-172` 的 SPP 读取轮询捕获关闭异常后停止轮询并调用 `onClosed()`；
   `src/bt-port.js:371-381` 也实现了 `closed` 订阅和去重发射。
3. 当前运行树的 `src/elm327.js:61` 只订阅端口 `data`；全 `src/` 没有端口 `closed` 消费者。
   因此读取层虽然知道断开，`Elm327`、`Coder`、`src/obd-readiness.js`、页面和连接徽标都不知道。
4. `src/bt-port.js:205-212` 在写失败时发射同一个 `closed` 事件，并抛出 `BT_SPP` PortError。
   `src/app.js:728-736` 在寻址命令失败后仍尝试补发 `221102`；`src/app.js:818` 捕获候选异常后
   返回 `null`，外层 `src/app.js:831-842` 继续遍历全部候选。
5. App 只在显式连接、断开、重连、失败和模拟切换时调用 `obdReadiness.invalidate()`；
   初始化完成后的插件后台断开没有生命周期入口，App 回到前台后也没有重新校验连接。
6. 相邻的插件缺陷：`BluetoothSerialService.java:372-384` 捕获输出流 `IOException` 后吞掉，
   `BluetoothSerialService.write():110-124` 仍可返回 `true`。本次现场因 `isConnected=false`
   先在服务层返回失败，没有走到该分支；修复时必须同时确认写异常不能伪装成成功。

## Issue 边界

- #31 是 PDK 模块请求键缺失，错误发生在发送 `221409` 前；本项连 AT 命令都无法写出，且影响任意模块。
- #2 是命令已到 ECU 后的 ISO-TP 流控地址不匹配；本项没有命令成功写入失效 socket。
- #29 / F-01 依赖请求键行、CAN 对、寻址与回帧证明；本项在传输层已经失败，尚未进入该判定。
- #28 提供 L1–L4 readiness 与 UI/业务双闸；本项补充初始化完成后的被动 socket 关闭失效路径，
  需要扩展其门禁，但根因仍是新登记的 #32，不据此重开 #28。
- #17 跟踪普通编码写发布评审；本项不改变三个写发布开关。

## 修复方案

1. 先按当前插件策略实现安全闭环：App 进入后台即视为连接终止；端口关闭进入终态并保留稳定错误码，
   后续 `write` 立即失败，原生插件调用数为 0。
2. `Elm327` 监听端口 `closed`，新命令立即返回 typed fatal transport error，不再把写失败转换成等待超时或 `NO DATA`。
3. App 在端口建立时注册唯一关闭处理器，立即失效连接代际、模块缓存和 OBD readiness，刷新按钮、徽标与当前操作。
4. App 回到前台时重新检查连接终态；若连接在后台关闭，明确提示“返回 App 后蓝牙连接已断开，请重新连接自检”。
5. `probeAddressFor` 对 fatal transport error 立即向上传播；不得补发 `221102`、换下个候选或输出普通“通讯失败”。
6. 如产品要求切到桌面/锁屏后仍保持 SPP，应单独立项评估 Android 后台执行限制、前台服务和插件
   `handleOnStop()` 策略，并形成 ADR；不能用隐藏重连或复用旧连接绕过生命周期边界。
7. 更新蓝牙插件补丁，保证输出流异常向 Capacitor 拒绝、关闭连接从连接表清理；JS 侧轮询继续作为第二道检测。

## 本轮实现

- `src/port-channel.js` 新增 `TRANSPORT_CLOSED` / `TransportClosedError`，与连接尝试失败和 ECU
  `NO DATA`/超时分离。
- `src/bt-port.js` 在 SPP/BLE 读取关闭或写失败后保存终态错误；之后 `write` 直接拒绝，
  不再调用原生插件。显式 `close` 不触发非预期关闭回调。
- `src/elm327.js` 订阅端口 `closed`，在途命令在 20ms 轮询窗口内终止，后续命令在
  `port.write` 前直接返回 `TRANSPORT_CLOSED`。
- `src/link-doctor.js` 在端口建立前挂生命周期监听，以 `onPortClosed` 向 App 上抛并去重；
  `doctor.close()` 的显式关闭保持静默。
- `src/app.js` 注册唯一关闭处理器：立即失效 connection-read session、OBD readiness、
  模块缓存、导航与按钮；`needLink()` 在终态拒绝旧 `Coder`。候选寻址收到 fatal transport
  error 立即上抛，不补发 `221102`、不换候选，也不再改写为普通通讯失败。
- 蓝牙插件补丁修两处原生问题：输出流 `IOException` 不再被吞成写成功；无论 socket 是否仍报
  connected，关闭流程都会清掉连接表条目。
- 保持插件 `handleOnStop → stopAll` 的当前后台断开策略；切后台保活不属于本轮修复，后续如
  产品需要应单独评估 Android 后台限制、前台服务并补 ADR。

### 验证与构建

- `node tools/verify-transport-close.mjs`：16/16。
- `node tools/verify-channel-gate.mjs`：68/68；`verify-obd-init-gate`：19/19。
- `smoke-fixes`：375/375；`e2e-flow`：125/125；相关写闸、身份、绑定与后续门禁通过。
- Android Gradle 构建成功；插件输出流异常与连接表清理改动已实际通过 Java 编译。
- APK：`android/app/build/outputs/apk/debug/app-debug.apk`，161,634,954 字节，
  SHA-256 `340f5bae6f80801d673e4312dbe528fd6f5f44c8c093ba774aee45f4b5d7e3b9`。
- `www`、Android、iOS 三份 `app.bundle.js` 均为
  `4a9a8b025205da44d0fb98a752591a323c28f5e565725ec9234fdfc92771e48a`。

## 验收

- [ ] 模拟读取 `Not connected`：关闭事件触发、readiness 失效；随后写操作零原生调用。
- [ ] 模拟写 `Failed to send data to the device`：走同一关闭终态，不再重试候选。
- [ ] 注入首条命令写失败：`221102` 补发数与后续候选数均为 0，不出现“候选 N 个全部无应答”。
- [ ] UI 与业务入口统一显示蓝牙连接已断开，不能继续显示已连接或放行车型选择。
- [ ] 重新自检创建新连接代际，旧 Coder、旧 readiness 与旧模块缓存均不复用。
- [ ] 插件输出流异常不再被吞为成功；关闭后的连接表无残留。
- [ ] 981 Cayman 实车切到桌面再返回：连接按插件当前策略关闭，返回后只给一次明确断开提示，无候选重放；重新自检后只读恢复。
- [ ] 单独测试保持 App 前台长时间静置，确认不存在另一条蓝牙协议栈自行断开路径。
- [ ] 相关门禁与完整测试通过；三个写发布开关保持 `false`。
