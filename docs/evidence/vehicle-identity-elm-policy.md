# ELM327 车辆识别策略与运行时边界

目标运行设备是 ELM327 兼容的蓝牙 OBD 适配器。参考共享库只用于离线执行回放；JS 运行时只消费真实 AT 回执、寻址结果、ISO-TP 收发帧和诊断响应。

## 参考证据

- `libPORSCHE_SYSP.so`：SHA-256 `a1e81fe9ade6f9a016d997988568253d92f778e9b0a43822da8e98b1af6082ca`。
- `PorscheReadVehicleVin @ ELF VA 0x2a4b4`：REA Evidence `ev_360860ac43251af4633b3c53a32d48bb4c2965204dbf2bb1dc48c08e09490344`。
- `PorscheCommunicationPro` / `PorscheCanInitialize` 的传输返回语义另见 REA Evidence `ev_f87ef709f79b7cdd5303ccf97bbf945d24cb538cb8c1569e4b56b3d5d27de52c`、`ev_0806b66af5a833dcb21b1d5f7203506873755ad54b496d07818ea7be2c88bed9`。
- 执行回放必须标为受控输入，不等于实车观察。脱敏实车记录只验证帧结构、长度和回放自洽，不能提供原始 VIN 字节。

## 恢复出的选择分支

| 条件 | 请求序列 |
|---|---|
| 首次 CAN 配置成功 | `0900 → 0902` |
| 首次失败、第二次 CAN 配置成功 | `1003 → 22F190` |
| `0x0309` 调度返回 `0x55` | `1A9B → 2150 → 2151` |
| `0x0309` 返回 `0xAA` | `1A90` |
| 其他返回、`0x0608` 成功 | `1A90` |
| `0x0608` 失败、`0x0101` 成功 | `1A9A → 1A90` |

该选择树以 `src/vehicle-identity-policy.js` 表达。它不按 ECU 名称、车型印象或 DID 形态猜分支。

## ELM327 运行时

- `src/elm-vehicle-vin-runtime.js` 将两条 CAN 配置转换为真实地址设置：
  - `0xFBE0FD00 → 7DF/7E8`；
  - `0xE200EF40 → 710/77A`。
- `canInitialize()` 只在真实 `Coder.address()` 成功且地址就绪时返回可继续状态。
- `sendCommand()` 经真实 `Coder.uds()` 发送：正响应返回正长度，NRC/空响应返回负状态，传输关闭直接上抛。
- `runPolicy()` 执行期间只临时修改 `tx/rx/protocol`，不调用会清空会话和身份上下文的 `setAddress()`；结束后恢复原 ECU 地址。
- VIN 从与当前分支精确匹配的响应头之后读取固定 17 字节；保留中间 NUL，短载荷、错响应头返回空值。
- 测试值统一标为 synthetic fixture；带 `*` 的脱敏记录不参与 VIN 真实值验收。

`Coder.readVehicleIdentity()` 新增显式 `vehicleVinPolicy:'elm-first'` 模式：先经 ELM327 策略取 VIN；成功时记录 `elm-policy:<branch>`，未证或失败时记录原因并继续现有链。真实连接创建的 Coder 已启用该模式；模拟 Coder 与直接构造的默认值仍为保守模式。

## 系统队列边界

从原始 `PORSCHE_SYS_DATA.BIN` 恢复的系统 profile：

- `0x0608`：`1089 → 1A9F`，普通 ELM327 帧可执行。
- `0x0309`：含复合脚本 `flag 3`，不拆成猜测帧，保持 `VEHICLE_VIN_SYSTEM_DISPATCH_UNPROVEN`。
- `0x0101`：队列没有显式 CAN 地址，保持未证。

因此两条 CAN 路线成功时不依赖 dispatcher；两条都失败且 dispatcher 未证时，`elm-first` 记录未证原因并回到现有保守链。

## 验证

- `verify-vehicle-identity-native.mjs`：17 项通过，覆盖 39 条原生向量、23 条线上帧、六条调用者选择和受限状态机反例。
- `verify-vehicle-identity-wire.py`：23 条线上帧、10 个唯一载荷通过，`22140A` 缺项保持不补造。
- `verify-vehicle-identity-profiles.py`：406 条平台 profile、377 个系统、17 个唯一载荷通过。
- `verify-elm-vehicle-vin-runtime.mjs`：15 项通过。
- `verify-elm-vin-policy-integration.mjs`：7 项通过，覆盖两条 CAN 路线、17 字节提取、地址恢复、成功来源和未证回退。
- `verify-vin-fixed17.mjs`：5 项通过。
- `verify-runtime-safety.mjs`：30 项通过。
- `check-bundle.mjs`：通过。
- `verify-generator-consumer-contract.mjs`：`count=43 external=3`，五组车辆身份生成器均真实读取产物并执行消费者门禁，退出码 0。
- `npm test`：完整退出码 0。

## 剩余边界

- 复合脚本队列和缺少显式地址的旧式队列还没有 ELM327 可证执行方式。
- 当前捕获只覆盖 `0902` 多帧结构；`0900/1003/22F190` 的真实车辆覆盖需继续从受控记录或实车只读采集补齐。
- `elm-first` 未证时回退保守链属于适配策略，不把它计作参考行为等价。
