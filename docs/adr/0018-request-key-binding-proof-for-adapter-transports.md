# 请求键绑定证明：原生回执与适配器 roundtrip 分层

原厂 431 的链路层在候选探针之后调用 `send(0x100359, 请求键A, 2)`，只有返回
`uxth==1` 才把请求键绑定到实际应答的 CAN 地址。当前 ELM/串口适配器无法调用这个
原生接口；如果把探针成功直接标成 native binding，会伪造原厂证据，如果永远停在
`observed`，ELM/串口真实写入又没有任何可达的地址资格路径。

## Status

Accepted（2026-12-22；补充并部分替代 ADR 0010 的适配器路径；`Coder.writeRelease=false`
保持不变）

## 背景与包内证据

- `libPORSCHE_LINK.so:0x18F62`：`n==0` 只跳过 `0xFF001409` 探针循环，后续
  `send(0x100359,A,2)` 仍执行。
- `libPORSCHE_LINK.so:0x18FAA/0x18FBC`：绑定请求号是 `0x100359`，入参是
  DRIVELINKS 行里的请求键 A（不是 CAN 地址），对返回值执行 `uxth(ret)==1`。
- `libPORSCHE_LINK.so:0x18FE2`：绑定失败补发 `22 11 02`；补帧响应不作为绑定成功依据。
- `PORSCHE_SYS_DATA.BIN` 的 comm/routing 与 DRIVELINKS 行提供请求键与候选 CAN 对的
  包内静态来源；请求键空间与 11-bit CAN 空间不可互换。

## Decision

1. 绑定结果必须带明确的 `bindingSource`，只允许两种证明：
   - `native-0x100359`：真实原生桥返回对应请求号与 `uxth==1`；
   - `adapter-request-key-roundtrip`：`OUR_DESIGN` 的适配器等价证明。
2. `adapter-request-key-roundtrip` 必须同时满足：
   - 请求键来自当前包的 runtime bind-plan 行（`truth` 或 `commCat10`，带原始坐标）；
     当前包实际出现 `0x0030/0xFF60/0xFF00/0x0010` 四个完整请求键空间，以及显式声明的
     `0x0000xxxx` 低 16 位补零形态；裸 CAN 数值和未声明低 16 位仍拒绝；
   - 计划 CAN 对来自同一行，观测 CAN 对与之逐字段相同；
   - `ATSH` 与 `ATCRA` 都有成功回执；
   - 实际发出并观测到 `22 14 09` 探针；
   - 实际回帧 `frameId == rx`，且不是从静态候选补出的 fallback。
3. 适配器证明不写 native live-map，不冒充 `source:'native'`；`reportNative()` 仍只接受
   原生回执。两种证明在返回值、日志和 `writeDeniedReason()` 中分别校验。
4. 真车进入模块时，`measured`/`table`/`n==0` 都不能跳过绑定确认；ELM/串口在 `n==0`
   下补做一次只读 `221409` roundtrip，这是 `OUR_DESIGN` 的安全确认，不冒充原厂探针序。
5. 缺请求键、把 CAN 当请求键、请求键行不一致、缺原始坐标、寻址回执失败、探针未观测、
   非 `221409`、观测 CAN 改行、`frameId != rx` 均 fail-closed。
6. `bindingConfirmed=true` 只表示地址绑定证明成立，不表示允许真实写入。真实写入仍受
   `Coder.writeRelease=false`、运行时变体证明、写流证明、独立写发布评审和实车验收约束。
7. 本证明不覆盖 ISO-TP 多帧流控配置。非标准 CAN 地址的物理寻址流控继续由 ADR-0004
   和已关闭的 #2 约束；`221409` 单帧 roundtrip 成功不等于 ECU 的长应答能收齐，后续
   `22F1A2`、seed/key 或回读若不能通过流控收到连续帧，仍按失败关闭。

## 实车只读验收

2026-12-23 在 981 Cayman 上以修正版 APK
`0328c06424c34f75681e895c34b208c4d376de0a9d2f5d57b7c99964b4ff2fab` 完成两项只读验证：

- DME measured `0x7E0/0x7E8`：包内首条请求键 `0x0000054A` 经显式归一为
  `0x0030054A` 后直接执行 `221409`，实际回帧 `[7E8] 7F2212`；
- BCM_hinten 非标准 `0x70D/0x777`：请求键 `0x003004FF` 执行 `221409`，实际回帧
  `[777] 7F2231`；随后 #2 流控 `模式1 FCSH=70D` 正常收齐 `22F1A2` 并识别 `050018`。

本轮实车首次暴露旧归一化遗漏低 16 位补零及 `0xFF00/0x0010` 形态的问题，因此门禁扩展到
25 项并检查全部 1,709 个已声明 runtime 键；238 个空请求键行继续 fail-closed。
业务日志写类请求为 0。记录见
[`2026-12-23 981 Cayman F-01 只读验收`](../realcar/2026-12-23-981-f01-binding-accept.md)。

## Considered Options

- **继续把探针成功标为 native bound**：拒绝。会伪造原厂 `0x100359` 回执。
- **只保留 native，ELM/串口永久 observed**：拒绝。无法为当前适配器建立可判伪的地址资格，
  真实写发布永远没有可行路径。
- **只看静态请求键→CAN 表，不发探针**：拒绝。静态行不能证明当前 ECU 在线且实际回帧来自
  该候选。
- **只用身份匹配代替绑定**：拒绝。身份文本与请求键→CAN 绑定是不同证据层，不能互相替代。

## Consequences

- 原厂 native 回执仍是原始证据；ELM/串口通过严格的请求键行 roundtrip 获得独立命名、
  可失败关闭的绑定证明。
- `writeDeniedReason()` 只接受两种明确来源，任意手写 `bindingConfirmed:true` 不再足够。
- 模块切换、断开、重连和会话失效会清空 `state.currentAddr`，旧绑定证明不可跨连接复用。
- 地址绑定通用性不把 OBDLink MX+ 的流控实车结论外推到所有 ELM327 固件；完整多帧链路
  仍需遵守 ADR-0004 的设备能力和回落边界。
- 真实车辆写入仍关闭；分域闸门见 ADR 0019，#17 继续跟踪写发布评审、F-08 特殊功能
  控制流与 #6 实车边界。

## 证据坐标

- `libPORSCHE_LINK.so:0x18F62/0x18FAA/0x18FBC/0x18FE2`。
- `src/live-map.js:confirmAdapterRequestKey()`、`reportNative()`、`observeProbeCandidate()`。
- `src/app.js:nativeProbeForRow()`、`sweepAndMap()`、`probeAddressFor()`、`writeDeniedReason()`。
- `tools/verify-request-key-binding.mjs` 与 `tools/verify-live-map-failclosed.mjs`。
- `docs/realcar/2026-12-23-981-f01-binding-accept.md` 与同名业务日志。

## 关联 ADR

- ADR 0010：原生回执的原始定义；本 ADR 保留 native 分支并新增 adapter 分层证明。
- ADR 0015：运行时变体和平台关系证明不变。
