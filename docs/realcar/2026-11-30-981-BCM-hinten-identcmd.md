# 2026-11-30 · 981「后端电子设备」进入失败诊断（v0.8.4）

## 状态

- **诊断结论：已定位；不依赖实车的部分已修复并验证。**
- **连续帧为何丢失仍待实车/抓包确认。**
- **原阻塞点是程序错误，不是车型识别错误，也不是 `0x70D/0x777` 地址错误。**
- 复现基线：`v0.8.4`（tag `1ee246d`）；当前工作区 HEAD `8618a04` 同样存在。
- 车辆：VIN `WP0AB2981FK180962`，2015 Boxster/Cayman 981。
- 操作：进入「后端电子设备」。

> 当前 `package.json` 的 `version` 仍为 `0.2.1`，这是陈旧的包字段，不能作为本轮版本判断依据。

## 用户可见症状

```text
寻址 → 后端电子设备  tx=0x70d rx=0x777
>> 22F1A2
<< 777100962F1A2303530
❌ 进入 后端电子设备 失败 —— identCmd is not defined
进入「后端电子设备」未完成 —— 留在当前页
```

## 根因链

这是“传输层半包被正确拒绝”与“上层日志变量越界”叠加造成的双重故障。

### 1. `22F1A2` 只收到 ISO-TP 首帧

实际原始应答只有：

```text
777 10 09 62 F1 A2 30 35 30
```

逐字节解释：

- `10 09`：首帧声明完整业务载荷为 9 字节。
- `62 F1 A2`：`22F1A2` 的正响应头和 DID。
- `30 35 30`：身份数据目前只收到 ASCII `050`。
- 缺少连续帧 `21 ...`；完整身份串应为 6 个字符、以 `050` 开头，例如 `050018` 一类已登记变体键。

按当前源码重放该原始帧：

```json
{
  "kind": "truncated",
  "expected": 9,
  "received": 6,
  "raw": "777 10 09 62 F1 A2 30 35 30"
}
```

`src/coder.js` 的截断保护是正确的：多帧未收齐时不能把半包继续当作身份串。

### 2. `identCmd` 在 `try` 内声明、在 `try` 外引用

`v0.8.4` 中：

- `src/app.js:2868` 在 `try` 内声明 `const identCmd`；
- `src/app.js:2893` 在同层 `try` 外引用 `identCmd`；
- `src/app.js:2880` 的空 `catch` 吞掉了上面的多帧截断异常；
- 截断错误被吞后 `dsn` 为空，代码进入最后一条 `else`，随即触发 `ReferenceError`；
- `enterSystem` 最外层 `catch` 再把该错误显示成“进入模块失败”。

当前 HEAD 对应位置为 `src/app.js:2907/2919/2932`。打包产物同样存在该问题，只是构建器把 `try` 内的变量重命名后，块外仍引用旧名。

### 3. 复现结果

使用当前源码动态调用真实 `enterSystem`，在 `22F1A2` 返回空身份串的场景下得到：

```text
calls: ["22F1A2"]
ok: false
detail: "identCmd is not defined"
```

与实车日志完全一致。

## 不应误判的部分

| 观测 | 结论 |
|---|---|
| DME `221102/221101/2151` 回 NRC `0x12` | 当前会话下这些 DID/子功能不被接受；不属于本次进模块根因 |
| `1A90` 正响应但数据全零 | 服务可达，但该路径没有返回有效 VIN |
| OBD `0902 @ 0x7DF` 返回 VIN | OBD 回退有效；VIN 和 2015 年款判断合理 |
| 后端 `221409` 回 `7F 22 31` | ECU 在场；`0x70D/0x777` 是静态证据地址，不是盲猜 |
| `bind-plan` 中的 `0x0e23` | 明确含 `0x070D/0x0777`，与本车探测结果一致 |

因此本轮不应改车型、不应改后端 ECU 地址，也不应把 `22F1A2` 半包强行拼成身份串。

## 影响

- 当前直接后果：任何 `22F1A2` 读取失败、空响应或截断，都可能被错误显示成 `identCmd is not defined`。
- 真实根因被掩盖，现场无法区分“无应答”“截断”“超时”“假提示符”。
- 目前是进入模块的阻塞问题；尚未观察到本路径触发写操作。

## 离线修复结果

- 身份读取已抽取到 `src/module-identity-read.js`；完整、截断、空应答均返回结构化状态。
- `enterSystem` 在身份读取非 `ok` 时中止进入，不再继续加载默认变体。
- 截断错误保留 `kind/message/expected/received/raw`，UI 显示真实原因。
- `tools/verify-module-identity-read.mjs` 使用真实 `Coder.uds` 回放完整、截断和空应答。
- Web、Android、iOS 的 `app.bundle.js` 已重建且三份一致；旧 `identCmd is not defined` 路径已从产物移除。
- 动态 `enterSystem` 复验结果：

```text
ok: false
title: 后端电子设备 身份读取失败
detail: 服务 22F1A2 多帧应答被截断：声明 9 字节，实收 6 字节
```

### 实车验证（2026-11-30）

- 修复版 APK 已安装到实车平板，重新连接自检成功。
- 进入「后端电子设备」时不再出现 `ReferenceError`，而是明确中止并提示身份应答截断。
- `22F1A2` 实车原始返回仍只有：

```text
777100962F1A2303530
```

- `ATSTFF`、`ATCFC1`、`ATCAF0/1`、`ATH1`、`ATS1` 后，连续帧仍未出现。
- 根因已定位：OBDLink 对 11 位 CAN 默认把流控发往 `RxID - 8 = 0x76F`，而 ECU 等待 `TxID = 0x70D`。
- 使用 OBDLink 原生 `STCFCPA 70D, 777` 配置自定义流控地址对，并启用 `ATCFC1 + ATCAF1` 后，连续帧正常到达。
- 完整身份串为 `050018`，精确命中 `BCM_hinten_9x1_GT4`。
- 后续编码块读取发送的 `2200xx` DID 全部返回 NRC 31，属于身份命中之外的另一项数据/服务不匹配。
- 全程没有执行任何车辆写服务。
- 详细记录见 `docs/realcar/2026-11-30-981-BCM-hinten-v084-vehicle.txt`。

离线验证：

- `verify-module-identity-read`：16/0
- `smoke-fixes`：376/0
- `e2e-flow`：127/0
- `verify-identity-dsn-gate`：18/0
- `verify-identity-e2e-positive`：16/0
- `boot-smoke`：通过

## 待办

| ID | 优先级 | 状态 | 待办 | 验收 |
|---|---|---|---|---|
| R-01 | P0 | 已完成 | 身份读取迁移到独立生产函数，消除 `identCmd` 越界引用 | 空响应、截断、异常三种路径均不再出现 `identCmd is not defined` |
| R-02 | P0 | 已完成 | 保留身份读取异常，记录 `error.kind/message/expected/received/raw`；移除空 `catch` | 页面明确显示“`22F1A2` 多帧应答被截断：声明 9 字节、实收 6 字节” |
| R-03 | P0 | 已完成 | 新增回归测试：输入 `777 10 09 62 F1 A2 30 35 30`，经过真实 `Coder.uds` 和生产身份读取函数 | 红测缺少生产函数；绿测 16/0，结构化 `truncated` 且无 `ReferenceError` |
| R-04 | P0 | 已完成 | 重建 `www/app.bundle.js` 并同步 Android/iOS 静态资源 | 三份 bundle 一致，产物中无 `identCmd is not defined` |
| R-05 | P1 | 根因已定位，待产品化 | 根因是 OBDLink 默认 `RxID - 8`；`STCFCPA 70D, 777` 可修复流控，应用尚未自动配置 | 代码按适配器能力下发自定义流控地址对，并在新连接上自动得到完整连续帧 |
| R-06 | P1 | 部分完成 | 实车 `050018` 已精确命中 `BCM_hinten_9x1_GT4`；后续 `2200xx` 编码 DID 全部 NRC31 | 身份映射已完成；仍需修复该变体的服务/DID 数据，避免读取无效 LID |
| R-07 | P1 | 已完成 | 固化“身份应答截断时中止进入”的产品语义，见 ADR 0002 | UI、状态机、日志三者一致，不再显示“未返回识别帧”掩盖“已返回半包” |
| R-08 | P2 | 已完成 | 将本次首帧截断样本纳入离线测试；既有实车样本继续由 e2e 回放 | 截断样本稳定 16/0；e2e 127/0，历史向量 diff=0 |

## 建议修复顺序

1. R-01～R-04、R-07、R-08 已完成，离线错误不再被二次掩盖。
2. 下一阶段只需实车/抓包确认连续帧是否缺失，完成 R-05。
3. 完整身份串确认后完成 R-06，验证 `050***` 精确命中变体。

## 相关文件

- `src/app.js`：身份帧选择、异常吞掉和越界引用。
- `src/module-identity-read.js`：身份读取、结构化和失败文案。
- `src/coder.js`：ISO-TP 重组与多帧截断拒绝。
- `data/bind-plan.json`：`0x0e23 → 0x070D/0x0777` 静态地址证据。
- `data/ident-registry.json`：`BCM_hinten` 的 `22F1A2` 身份请求与 `050***` 变体映射。
- `docs/realcar/2026-11-22-981-BCM-read-NRC31.txt`：同一车辆、同一模块的更完整历史现场。
- `tools/verify-module-identity-read.mjs`：Issue #1 的离线回归。
- `docs/adr/0002-abort-module-entry-on-truncated-identity.md`：中止进入模块的决策记录。
