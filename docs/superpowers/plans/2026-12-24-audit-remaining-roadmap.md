# 从零全链审计剩余工作 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在代码基线 `824eeb74` 上关闭审计执行项 2、4、5，使最终代码具有可复算的原始字节证据、当前实现坐标、执行反例和严格整链退出码 0。

**Architecture:** 先分别关闭车辆识别原生链、协议/安全、读取/测量/编码和写/例程/特殊功能四个独立子系统，再统一收口发布面与最终验收。每个子系统产出一个稳定 JSON 证据账本和独立门禁；没有证据的行为继续保持 fail-closed，实车验证只提升运行时能力结论。

**Tech Stack:** Python 3 + Capstone/Unicorn 离线原生回放、Node.js ES modules、现有 MockAdapter/Coder、仓库 `tools/verify-*.mjs|py` 门禁、`npm test`。

**Spec:** `docs/audits/2026-12-23-from-zero-fullchain-audit.md`，代码基线 `824eeb74`；当前状态同步提交 `f6114fbf`。

> **执行状态（2026-12-24）：** Task 1–4 已全部完成并合入 `develop`；执行项 5 已于基线 `aab18de4` 完成干净严格整链，`test:full` 最终退出码 0。收口结果见 `docs/audits/2026-12-24-final-strict-acceptance.md`。

---

## 范围检查与拆分

这些工作跨四个独立子系统，必须分别计划和提交：

1. `2026-12-24-f01-identity-native-replay.md`：执行项 2，车辆识别原生调用者、真实回调与 JS 状态机。
2. `2026-12-24-item4-protocol-security-audit.md`：执行项 4 的路由/请求键/会话与 seed-key。
3. `2026-12-24-item4-read-measure-coding-audit.md`：执行项 4 的读取、测量、编码字段级对账。
4. `2026-12-24-item4-write-boundary-final-audit.md`：执行项 4 的写/例程/特殊功能、UI/产物及执行项 5 最终整链。

前一份不完成不得标记后一份中依赖它的行为；每个子计划都有独立门禁与提交，不把所有修改塞进一个提交。

## 共同约束

- 原始包只读；临时内存补丁、受控 GOT 桩和合成输入必须写入证据账本并标为回放输入，不改原包、不冒充原厂观察。
- 每条结论必须同时包含参考包坐标、当前实现坐标、状态 `equivalent|deviation|own-design|unproven` 和可执行反例。
- `npm test` 通过只是回归前提；门禁的期望值不能从被测生成器反向复制，必须由原始 BIN/ELF 或固定向量独立计算。
- 发现与现有门禁冲突时先证明门禁判据本身是否正确；只允许收紧或订正为原生语义，不删除断言换绿。
- 真实写入、特殊功能和编程继续关闭；实车只读验证不能代替离线控制流证明。

## Task 0: 固定计划基线

**Files:**
- Modify: `docs/audits/2026-12-23-from-zero-fullchain-audit.md`

- [ ] **Step 1: 核对工作区与基线**

Run:

```bash
git status --short
git rev-parse --short HEAD
node tools/audit-align431.mjs --own-design-only
```

Expected: 工作区干净；代码基线仍包含 `824eeb74`；OWN_DESIGN 输出 `entries=8 includedInAlignmentStats=0`。若 HEAD 只因文档推进，记录新 HEAD 并保持代码基线不变。

- [ ] **Step 2: 为每个子计划建立执行分支或工作树**

每个计划从当前 `develop` 创建独立分支，分支名分别为 `audit/f01-native-identity`、`audit/item4-protocol-security`、`audit/item4-data-truth`、`audit/item4-write-boundary`。完成并验证后合回前一个基线分支；不要并行改同一文件。

## Task 1: 执行 F-01 子计划

**Files:** 以 `2026-12-24-f01-identity-native-replay.md` 为准。

- [ ] 完成该计划所有复选框、证据文档和提交。
- [ ] 更新执行项 2 状态前确认 `tools/verify-vehicle-identity-native.mjs` 正反例均通过。

## Task 2: 执行协议/安全子计划

**Files:** 以 `2026-12-24-item4-protocol-security-audit.md` 为准。

- [ ] 关闭离线路由/会话矩阵。
- [ ] 把 204 provider/1208 向量登记为独立证据并核对运行时 fail-closed。

## Task 3: 执行读取/测量/编码子计划

**Files:** 以 `2026-12-24-item4-read-measure-coding-audit.md` 为准。

- [ ] 关闭三套字段级账本及运行时投影门禁。
- [ ] 任何字段偏差先修生成器/消费者再更新账本。

## Task 4: 执行写边界与最终验收子计划

**Files:** 以 `2026-12-24-item4-write-boundary-final-audit.md` 为准。

- [ ] 关闭离线写边界矩阵；未关闭前保持三个写发布开关为 `false`。
- [ ] 最后执行一次严格整链；只有退出码 0 才更新执行项 5。

