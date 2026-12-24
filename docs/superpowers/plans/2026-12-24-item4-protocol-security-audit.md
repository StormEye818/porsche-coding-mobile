# 第四项：路由、会话与 Seed/Key Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 独立证明全部平台的请求键→静态 CAN、逐 ECU/逐序列会话与 seed/key provider 结论，并把每项映射到当前运行时代码。

**Architecture:** 一个 Python 审计器直接从原始 `PORSCHE_SYS_DATA.BIN`、GAG 和 ELF 重算，不导入生产生成器；Node 门禁验证运行时静态表与账本一致。未证项输出 `unproven` 并证明零发帧/拒算，不把统计候选升格为事实。

**Tech Stack:** Python 3、现有 `gag_codec`、ARM ELF/Unicorn SO oracle、Node ES modules、`Coder`/MockAdapter。

**Spec:** 从零审计执行项 4 的路由/绑定/会话/安全访问范围；代码基线 `824eeb74`。

---

## 文件结构

- Create `tools/audit-protocol-security.py`：独立重算路由、comm、会话、provider 矩阵并写 JSON 账本。
- Create `docs/audits/2026-12-24-item4-protocol-security-evidence.json`：逐 ECU 与 provider 结论。
- Create `tools/verify-item4-protocol-security.mjs`：读账本与生产消费者，注入缺键/错地址/无会话/错 key 反例。
- Modify `tools/build-oem-session-table.mjs`、`src/oem-session-table.js`：只修正与 fail-closed 不一致的过时说明，行为仍由生成器决定。
- Modify `tools/verify-bindplan-runtime-contract.mjs`、`tools/verify-oem-session.mjs`、`tools/verify-seedkey-provider-binding.mjs`：增加账本交叉断言。
- Modify `package.json`、`tools/generator-consumer-contracts.json`、审计与状态文档。

## Task 1: 建立原始路由与会话矩阵

**Files:** Create `tools/audit-protocol-security.py`; Create evidence JSON.

- [ ] **Step 1: 写原始重算断言骨架**

```python
ROUTE_FORMAT = struct.Struct('<IBBBBII')
row_count = len(raw_sys_data)
assert sha256(raw_sys_data) == '…'
```

路由记录必须从原始 BIN 重扫并和 `sysdata-routing.json` 双向相等；comm 子记录按 `GetCommData` 布局重新解析，不复用导出的 `tx/rx`。

- [ ] **Step 2: 生成逐 ECU 账本**

每 ECU 至少包含：`sysId`、`generation`、`requestKeys[]`、静态 CAN 对及 raw offset、comm 原始坐标、所有进模块序列、会话帧/flag、最终分类 `verified|placeholder|unproven`。

- [ ] **Step 3: 断言全量不变量**

固定当前原始包基线：721 条路由/110 owner、805 个 comm ECU、506 个 cat10 地址对、625 个 bind-plan ECU；每个静态 bind-plan pair（当前 418 对/412 ECU）必须能在该 sysId 的原始 routing 或 cat10 中以精确 tx/rx 找到。数字若变化必须由原始文件重算解释，不能只改常数。

- [ ] **Step 4: 验证生成表与运行时**

Run:

```bash
python3 tools/audit-protocol-security.py
node tools/verify-bindplan-runtime-contract.mjs
node tools/verify-align431-static-truth.mjs
node tools/verify-oem-session.mjs
node tools/verify-oem-frames.mjs
node tools/verify-oem-enter-vs-refdiag.mjs
```

Expected: 路由/会话断言通过；无会话证据的调用保持零帧拒绝，不出现 0x89 回落。

- [ ] **Step 5: 修正生成器过时说明并重生静态表**

`build-oem-session-table.mjs` 中“回退主会话 10 89”改为“返回 null，由调用者 fail-closed”。Run:

```bash
node tools/build-oem-session-table.mjs
node tools/build-oem-enter-frames.mjs
git diff -- src/oem-session-table.js src/oem-enter-frames.js
```

Expected: 只有说明文本变化；映射值若有变化必须停下追因。

- [ ] **Step 6: 提交**

```bash
git add tools/audit-protocol-security.py docs/audits/2026-12-24-item4-protocol-security-evidence.json tools/build-oem-session-table.mjs src/oem-session-table.js src/oem-enter-frames.js
git commit -m "audit(protocol): reconcile raw routing and session tables"
```

## Task 2: 独立重证 seed/key provider

**Files:** Modify `tools/audit-protocol-security.py`; Modify `tools/verify-item4-protocol-security.mjs`.

- [ ] **Step 1: 重新生成并固定 204/1208 矩阵**

Run:

```bash
python3 tools/seedkey-so-oracle.py
node tools/build-seedkey-provider-manifest.mjs
node tools/verify-seedkey-provider-binding.mjs
```

Expected: 204 providers、1208 vectors、29 项字节绑定通过；SO、manifest、向量三份 SHA 互相一致。

- [ ] **Step 2: 在账本列出每个 provider**

每条记录 `id/mode/state?/elfVa/size/functionSha/vectorCount/verified/currentResolver`；`0x1D` 记录 state 来源与缺少 state 时拒算结果。

- [ ] **Step 3: 注入反例**

通过临时内存/临时副本分别篡改函数字节、向量输出、provider mode、seed 宽度、0x1D state；断言 `seedKeyProviderVerified` 或实际 `securityAccessEx` 拒算并零发 key。不得修改受控原文件。

- [ ] **Step 4: 提交**

```bash
git add tools/audit-protocol-security.py tools/verify-item4-protocol-security.mjs docs/audits/2026-12-24-item4-protocol-security-evidence.json
git commit -m "audit(security): bind every seed-key provider to oracle evidence"
```

## Task 3: 接入门禁与收口记录

**Files:** Modify `tools/verify-bindplan-runtime-contract.mjs`, `tools/verify-oem-session.mjs`, `tools/verify-seedkey-provider-binding.mjs`, `package.json`, `docs/CURRENT-STATUS.md`, 审计报告；Create `docs/evidence/431-item4-protocol-security.md`.

- [ ] **Step 1: 接入独立门禁**

`package.json` 在现有协议/session/provider 门禁前运行 `node tools/verify-item4-protocol-security.mjs`；生成器契约登记 Python 审计器及消费它的 JS 门禁。

- [ ] **Step 2: 运行正反与完整回归**

```bash
node tools/verify-item4-protocol-security.mjs
NODE_OPTIONS='' npm test
```

Expected: 两命令退出码 0；缺失/错误证据注入必须转红。

- [ ] **Step 3: 更新状态**

文档写清：离线协议/安全矩阵闭合；新请求键仍需对应 ECU 只读回帧才能升级运行时能力，真实 key 接受性不因 oracle 通过自动宣称。

- [ ] **Step 4: 提交**

```bash
git add tools/verify-item4-protocol-security.mjs tools/verify-bindplan-runtime-contract.mjs tools/verify-oem-session.mjs tools/verify-seedkey-provider-binding.mjs package.json tools/generator-consumer-contracts.json docs/CURRENT-STATUS.md docs/evidence/431-item4-protocol-security.md docs/audits/2026-12-23-from-zero-fullchain-audit.md
git commit -m "docs(audit): close offline routing session and seed-key matrix"
```

