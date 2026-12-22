# 写发布按能力域隔离

普通编码写、特殊功能副作用和编程/刷写影响同一车辆的不同状态面。一个总闸只能表达
“是否允许写”，无法阻止打开普通编码写时顺带放行 `31/2F/11/14` 或未来刷写服务。
因此真实传输的写发布资格拆成三个互不推导的域。

## Status

Accepted（2026-12-22；`OUR_DESIGN` 发布控制；解决 #25 的分域闸门要求，不关闭
F-08 特殊功能控制流缺口）

## 背景

历史实现只有 `Coder.writeRelease`，并在 `uds()` 前用一个写类 SID 集合统一拦截。
这能保持默认只读，但存在两类后续风险：

- 打开编码写发布后，`2F/31/11/14` 和未来编程服务会被同一开关覆盖；
- 特殊功能在进入例程会话、执行器会话或安全访问前就会发 `10/17/27`，只在最终写帧
  检查无法保证关闭时零诊断帧。

包内三类链路的证据边界不同：

| 域 | 当前材料 | 证据入口 |
|---|---|---|
| `coding` | `2E/3B` 记录级编码写及恢复 | `src/write-alignment.js`、`src/coder.js`、`verify-write-gate` |
| `special` | `2F/31/11/14`、功能序列、例程、执行器、清码 | `libPORSCHE_SPECF.so` `.rodata` `0x3DFBB3` / `0x3DFA1A` 的 `10 40/31`、`10 03/4F` 模板；`docs/evidence/431-postentry-20261120.md` PE-45/46 |
| `programming` | `34/36/37` 及未来真实刷写 | `libPORSCHE_PROGRAMMING.so` 5 个导出、18 个模板；ADR 0017 与 `verify-programming-ir` |

`27/17` 是三个域共用的安全访问前置，SID 本身不携带能力域。

## Decision

1. `Coder` 默认保持三个独立开关，全部为 `false`：
   - `writeRelease`：兼容名，只授权 `coding`；
   - `specialWriteRelease`：只授权 `special`；
   - `programmingWriteRelease`：只授权 `programming`。
   不从车型、地址、`diagProfile`、Mock 或任何其他状态自动推导。
2. `assertWriteRelease()` 是真实传输发帧前的唯一域闸。固定 SID 与域映射为：
   - `2E/3B → coding`；
   - `2F/31/11/14 → special`；
   - `34/36/37 → programming`。
   SID 与显式声明的域不一致时，即使三个开关全开也拒绝，防止把 `2E` 标成
   `special` 或把 `31` 标成 `coding` 绕过闸门。
3. `17/27` 禁止仅按 SID 猜域。`securityAccess()`、`securityAccessEx()` 及直接
   `uds(17…) / uds(27…)` 都必须显式传 `domain`；缺失时 failure-closed。
4. 显式 `domain` 的 `10/21/22` 会话或读帧同样先检查该域。特殊入口在第一个诊断帧前
   检查 `special`：
   - `execRoutine`、菜单例程、`runSequence`；
   - 执行器驱动/回位、目录例程；
   - 清码按钮；
   - 协议层的 `routineControl`、`runRoutine`、轮询、`ioControl`、`clearDtc`。
5. `runSequence` 内原样回放的 `10/21/22/27/31/2F/11/14` 全部携带 `special` 域，
   关闭时不发送会话帧。
6. 普通编码的 `applyChange`、恢复和编码块写入只声明 `coding`；未知域、错域、
   缺 `17/27` 域和关闭域均在真实传输发帧前拒绝。
7. `MockAdapter` 仅用于离线模拟、门禁和回放。它不构成任何真实发布证据；域与 SID
   错配即使在 Mock 上也拒绝。
8. `programming-ir.js` 仍只执行 `offline-replay`，本 ADR 不引入真实编程传输入口。

## Considered Options

- **继续使用单一 `writeRelease`**：拒绝。无法单独发布或收回特殊功能和未来刷写。
- **按 `diagProfile` 或车型自动推断域**：拒绝。诊断资格不能代替写能力发布评审。
- **仅在最终写 SID 处分域**：拒绝。特殊功能会先发 `10/27` 会话帧，关闭时不能保证
  零诊断帧。
- **`17/27` 未声明时兼容归 `coding`**：拒绝。调用方遗漏域会把特殊解锁误记为编码写，
  打开编码写时即形成跨域旁路。

## Consequences

- 打开 `writeRelease` 只放行普通编码写，`special` 与 `programming` 继续保持关闭。
- 需要特殊功能发布的调用方必须显式声明 `special` 并独立评审；跨域冒用会被拒绝。
- `securityAccess` / `securityAccessEx` 调用点增加显式域参数，漏传属于协议错误。
- 真实发布默认仍为三关：`writeRelease=false`、`specialWriteRelease=false`、
  `programmingWriteRelease=false`。
- F-08 的 1,595 个符号、67 个菜单控制流闭合仍是独立工作；本 ADR 只证明发布闸不会
  串域，不代表特殊功能已经实现或允许真车执行。

## 证据坐标

- `src/coder.js`：`WRITE_DOMAIN`、`WRITE_SID_DOMAINS`、`assertWriteRelease()`、
  `applyChange()`、`_restore()`、`securityAccess()`、`securityAccessEx()`、
  `runRoutine()`、`ioControl()`、`clearDtc()`。
- `src/app.js`：菜单例程、`execRoutine`、`runSequence`、执行器、清码和编码恢复入口。
- `tools/verify-write-domain-gates.mjs`：三开关默认、域矩阵、跨域冒用、`17/27` 显式域、
  真实传输零帧和 Mock 离线边界。
- `libPORSCHE_SPECF.so:0x3DFBB3 / 0x3DFA1A` 与 ADR 0017 的编程模板坐标。

## 关联 ADR

- ADR 0010 / ADR 0018：地址绑定和真实写入资格；本 ADR 不降低其 fail-closed 条件。
- ADR 0017：编程 IR 与离线状态机；真实编程继续关闭。
- ADR 0006：读取完整性与写入资格分离。
