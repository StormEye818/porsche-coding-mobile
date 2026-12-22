# 原生绑定回执是写入资格的地址证据

地址候选能被探针问到，不等于这个候选已经被请求键绑定为可写对象。探针只证明该
地址上有 ECU 应答；写类服务会改变车辆状态，必须使用包内原厂绑定路径产生的回执
作为地址资格证据。当前真实链路继续保持 `Coder.writeRelease=false`。

## Status

Accepted（2026-12-22）；**原生分支继续有效，适配器路径由
[ADR 0018](./0018-request-key-binding-proof-for-adapter-transports.md) 补充**。
写入发布仍保持关闭，独立发布验收未完成。

## 背景与包内证据

`libPORSCHE_LINK.so` 的地址发现路径分为两段：

- `0x18F62` 的 `cbz` 只跳过 `0xFF001409` 探针循环，候选数为 0 时仍继续执行；
- `0x18FAA` 构造 `send(0x100359, A, 2)`，`0x18FBC` 对返回值执行 `uxth` 并与 `1`
  比较，只有相等才进入绑定成功分支。

因此，探针应答和绑定回执是两个不同的证据层。ELM/串口适配器可以观测 `221409`
应答，但当前没有等价的原生 `0x100359` 回执通道。

## Decision

1. `observeProbeCandidate()` 只产生 `observed`/`observed-static` 记录，不写入原生
   live map，不生成 `bindingUxth=1`、`source='native'` 或 `bindingConfirmed=true`。
2. `bindByRequestKey()` 必须同时满足：候选探针观测存在、`bindingUxth === 1`、
   `bindRequestId === 0x100359`、原生 report 的 CAN 地址和 `frameId` 有效。缺少任意
   一项都返回失败关闭结果。
3. `n === 0` 只表示不发送 `0xFF001409` 探针循环，不表示绑定已经成立。
4. 真实传输层写入要求 `state.currentAddr.bindingConfirmed === true`。模拟适配器可以
   用于离线回放，但不能把模拟结果当作真车绑定证明。
5. 请求键、CAN 地址、`frameId` 和原生回执不得互相替代；静态 CAN 候选不能写回
   live map。
6. 在原生回执接入前，ELM/串口的真实写入继续失败关闭；未来接入原生桥必须提供
   可复算的回执和反例测试，并另行完成写发布评审。

## Considered Options

- **把探针正响应当作绑定成功**：拒绝。它只证明候选可达，不能证明请求键与写目标
   CAN 地址已经按原厂绑定路径闭合。
- **使用静态 CAN 候选绕过原生回执**：拒绝。静态候选可以用于排序或探测提示，不能
  证明当前连接的写目标。
- **仅在 `n === 0` 时直接绑定**：拒绝。原厂路径在 `n === 0` 时仍执行 `0x100359`
  绑定调用。
- **由 JS 推断 `uxth=1` 写入 `source='native'`**：拒绝。来源字段必须是实际回执的
  投影，不能由探针成功推导。

## Consequences

- ELM/串口当前不能获得真实写入资格；这是安全失败关闭，不是可用性故障的静默绕过。
- 地址绑定日志会区分探针观测、静态候选和原生绑定，测试门禁覆盖探针伪造、错
  `frameId`、缺 report、缺请求键和 `n === 0` 分支。
- 写入资格比 ADR 0006 的原有规则更严格；它不改变读取完整性摘要，但属于写入资格
  变更，因此在开放 `writeRelease` 前必须完成独立安全评审和真车验收。

## 证据坐标

- `libPORSCHE_LINK.so`：`0x18F62`、`0x18F80`、`0x18FAA`、`0x18FBC`、`0x18FE2`。
- `src/live-map.js`：`observeProbeCandidate()`、`bindByRequestKey()`、`reportNative()`。
- `src/app.js`：`nativeProbeForRow()`、`tryAddr()`、`writeDeniedReason()`。
- 回归：`tools/verify-live-map-failclosed.mjs`、`tools/verify-native-report-honesty.mjs`、
  `tools/verify-nrc-bind-failclosed.mjs`、`tools/verify-zero-base-p0-fixes-20261222.mjs`。
- F-05 write proof：`src/write-runtime-proof.js` 与 `tools/write-expected-manifest.json`
  现覆盖 18 场景 / 141 帧、5 类 818,674 条可写记录（含短/分段/长数据、批量、恢复、9X7
  LID 特例），并把独立 `.so` 字节副本篡改纳入反例；该 proof 仍不能替代本 ADR 要求的
  原生 `0x100359` 绑定回执，因此不构成 `Coder.writeRelease=true` 的依据。

## 关联 ADR

- ADR 0006：分离读取完整性与写入资格；本 ADR 是其写入资格规则的安全收紧。
- ADR 0008：协议族仍由本次连接的作用域化在线正响应裁决；本 ADR 不改变协议族裁决。
- ADR 0018：新增 `adapter-request-key-roundtrip` 分层证明；它不冒充本 ADR 的 native
  `0x100359` 回执，且真实写入仍受 `Coder.writeRelease=false` 控制。
