# TODO：非标准 CAN 地址下的 ELM327 流控兼容

> 状态：代码完成，MX+ 实车验收通过（2026-12-01）；待关闭 issue #2 与设备矩阵实测。
> 设计见 `docs/adr/0004-flow-control-mode1-with-fallback.md`。下方保留历史排查证据；
> 已证伪的旧方案集中在「不再采用」一节，勿再照做。

## 已确认问题

981「后端电子设备」使用：

- 诊断请求 ID：`0x70D`
- ECU 应答 ID：`0x777`
- 二者关系：`rx = tx + 0x6A`

ECU 返回 `22F1A2` 首帧后不发送连续帧：

```text
777 10 09 62 F1 A2 30 35 30
```

实车手工执行：

```text
STCFCPA 70D, 777
ATCFC1
ATCAF1
ATSTFF
ATSH70D
ATCRA777
```

后完整返回恢复：

```text
777 10 09 62 F1 A2 30 35 30
777 21 30 31 38 A2 30 35 30
```

身份串为 `050018`。

## 根因与影响面

- OBDLink FRPM 第 12 节：11 位 CAN 未配置自定义地址对时，自动流控发送 ID 为 `RxID - 8`。
  本车因此发往 `0x76F`，而 ECU 等待 `0x70D`。
- ELM327 模式 0 的自动 FC 地址在非 OBD 场景没有文档定义，实际沿用 OBD 的 +8 假设；
  模式 2 在 ELM327 上使用首帧自身 ID（`0x777`）、在 STN 上使用自动 ID，两者都打错地址；
  只有模式 1 能显式指定 FC 的 CAN ID。
- 这是全局问题，不是单模块问题。`data/bind-plan.json` 中有地址对的 623 个 sysId 里，
  510 个（82%）至少含一个非 +8 地址对；6339 个地址对中 3860 个（61%）非 +8；
  主导偏移为 `+0x6A`（3712 对、429 个 sysId）。

## 最终方案（ADR-0004）

### 1. 主路径：模式 1（物理寻址）

连接初始化（一次）：

```text
ATCFC1
ATCAF1
ATAL
ATFCSD 30 00 00        ← 只发 3 字节；8 字节在 OBDLink 上回 `?`（实车已证）
```

每次物理绑定：

```text
ATSH<tx>
ATCRA<rx>
ATFCSH<tx>
ATFCSM1                ← 必须在 FCSH 之后，回执必须 OK
```

不再发送 `ATFCSM2`，不再单独依赖 `ATFCSH`。

### 2. 功能寻址：切回模式 0

VIN 读取（`ATSH7DF`）与连接自检探测前：

```text
STCFCPC                ← 尽力清空地址对；非 STN 回 `?` 忽略
ATFCSM0
```

原因：功能寻址的应答者可能是 `7E8`–`7EF` 中任意一个，FC 必须按 `RxID - 8` 自动计算；
模式 1 的固定头会打错。切回物理寻址时使绑定缓存失效，重新下发流控配置。

### 3. 判定与回落

- 触发面：仅 ISO-TP（`ATSP6`–`9`）下进入模块的身份读（UDS `22F1A2`；KWP 家族
  `1A9F` 跑在同一 ISO-TP CAN 上）出现“首帧已到、载荷不齐”的截断时触发；
  `NO DATA`、NRC、错地址不触发。非 ISO-TP（协议 3–5）不参与。
- 回落：`STCFCPC` → `STCFCPA tx,rx` → 用同一超时重试身份读一次。
  不要求 `STI` 是 STN；`STI` 只用于文案与日志。
- 成功后：本连接记住该适配器走地址对路径，后续模块直接走地址对；断开即清。
- 仍失败：按 ADR-0002 中止进入，文案区分“适配器可能不支持自定义流控”；
  非截断失败维持原有分类。

### 4. 地址对生命周期

FRPM 硬约束：只要存在任何地址对，自动地址对生成就整体关闭；而功能寻址 VIN 依赖自动规则。

- 连接开始：尽力 `STCFCPC`，清掉上个会话可能残留的地址对。
- 每次切 auto：先 `STCFCPC`。
- 地址对模式每次绑模块：先 `STCFCPC`，再 `STCFCPA 当前 tx,rx`。

### 5. 日志与用户可见行为

- 业务日志记录：`ATI/STI`、模块 `tx/rx`、尝试路径序列（mode1 → pair）、
  关键回执（`ATFCSM1` / `STCFCPA` 是否 OK）、截断的 expected / received。
- 回落成功：只写一条业务日志，不弹窗。
- 回落仍截断：中止进模块，文案归因“适配器能力”，不伪装成普通超时。

## 不再采用

- `ATFCSM2`：ELM327 原厂为“FC ID = 首帧自身 ID”，STN 为自动 ID（`RxID - 8`），都给错地址。
- 8 字节 `ATFCSD`：规范为 1–5 字节，实车回 `?`。
- 只发 `ATFCSH`：仅模式 1 生效，模式 0 下是空操作，是当前代码的主要缺陷。
- 把 `STCFCPA` 作为 OBDLink 主路径：引入两套路径与地址对生命周期，且不覆盖通用 ELM327。
- 连接自检或任意只读截断时回落：前者需要不存在的普适多帧读，后者会混淆 ECU 自身截断。

## 落地状态

- [x] 设计定稿：ADR-0004、术语、本文档
- [x] `src/elm327.js`：`ATFCSD 30 00 00`、连接期 `STCFCPC`、物理 / auto / 地址对流控配置
- [x] `src/coder.js`：`address()` 下发物理流控、VIN 前切 auto、会话级路径记忆、缓存失效
- [x] `src/module-identity-read.js`：截断 → 回落 → 重试一次 → 分类文案
- [x] `MockAdapter` / e2e fixture：模式 1 生效、地址对生效、两者失败
- [x] 门禁：`npm test` 全量通过（2026-12-01）
- [x] MX+ 实车验收：模式 1 生效，`22F1A2` 收齐 `050018`，全程只读
  （[记录](../realcar/2026-12-01-981-BCM-hinten-fc-accept.md)）

## 验收

- MX+：新连接、无手工命令，`22F1A2` 收齐 `10 ... + 21 ...`，身份 `050018`，全程只读。
- 模拟：三条行为路径 fixture 的通过与转红符合预期。
- 设备矩阵：vLinker、通用 ELM327、无 ST 克隆在硬件到位后实测，
  登记见 `docs/CURRENT-STATUS.md` 后继待办。

## 来源

- OBDLink FRPM-F：8.8 `STCFCPA`/`STCFCPC`（p.37）、`ATFCSD`/`ATFCSH`/`ATFCSM`（p.15）、
  12.0 `RxID - 8`（p.58）、13.0 地址对关闭自动生成（p.60）。
- ELM327 数据手册（ELM327DSB / DSJ）：FC 模式表、模式 2 使用首帧 ID、FC 仅 ISO 15765-4 发送。
- 实车记录：`docs/realcar/2026-11-30-981-BCM-hinten-v084-vehicle.txt`。
- 第三方实测：Nissan Leaf 与 i-MiEV 使用 `ATFCSH` + `ATFCSD` + `ATFCSM1`；
  ScanDoc ELM327 v2.3 的 BMW 扩展寻址示例；evDash 明确 FC 必须发往物理请求 ID。
