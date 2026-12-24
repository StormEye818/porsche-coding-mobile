# 第四项写边界与最终整链 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 证明普通写、例程和特殊功能哪些具备原厂控制流等价证据，哪些必须保持隔离；随后完成发布面证据映射与执行项 5 严格整链收口。

**Architecture:** 离线构建“行为→原生坐标→参数来源→前置条件→帧/副作用→终止条件→当前发布资格”账本。没有完整轨迹的功能继续不可执行；最终验收只读取已固定账本和门禁，不改行为来追求绿色。

**Tech Stack:** Python ELF/Capstone/Unicorn、GAG/SYS_DATA 原始数据、Node ES modules、现有写闸门/编程IR/特殊功能隔离门禁。

**Spec:** 从零审计执行项 4 的例程/写入/特殊功能和 UI/产物，以及执行项 5；代码基线 `824eeb74`。

---

## 文件结构

- Create `tools/audit-write-controlflow.py`：从原始库与数据生成普通写/例程/特殊功能控制流账本。
- Create `docs/audits/2026-12-24-item4-write-controlflow-evidence.json`：每条轨迹/隔离原因。
- Create `tools/verify-item4-write-boundary.mjs`：验证账本、执行资格和零副作用反例。
- Create `tools/audit-release-surface.py`：UI/产物/data 来源与协议账本映射检查。
- Create `tools/verify-item4-release-surface.mjs`：消费来源证据并实跑 UI 到最终帧的发布面门禁。
- Create `docs/audits/2026-12-24-item4-release-surface-evidence.json`。
- Modify `tools/build-programming-ir.py`、`tools/build-routines-verified.py`、`tools/build-function-sequences.py`、`src/app.js`、`src/coder.js`：只在账本发现已证偏差时修改。
- Modify `package.json`、生成器契约、当前状态、最终报告和证据 registry。

## Task 1: 普通写控制流账本

**Files:** Create audit script/evidence/gate.

- [ ] **Step 1: 固定每条写记录输入**

每条记录含 `recordId/sysId/platform/variant/readSid/writeSid/lid/session/securityLevel/requestFrames/responseChecks/backup/readback/restorePolicy`，并标 `oem|own-design|unproven`。

- [ ] **Step 2: 从原始函数核对序列**

追 `PorscheReadWrite`/9x7 写包装及有关函数，确认会话→备份→安全访问→写→回读的每步是否来自原厂，哪些是 OWN_DESIGN。不得以 Mock 能构造同样的帧代替原厂控制流证明。

- [ ] **Step 3: 写闸门反例**

对缺会话证据、缺写服务、缺 LID、错位宽、未证公式、错 seed 宽度分别断言零写帧；仅在 Mock 的受控证明路径运行成功向量，三个真实发布域开关保持 false。

```bash
python3 tools/audit-write-controlflow.py --domain write
node tools/verify-item4-write-boundary.mjs --domain write
node tools/verify-write-gate.mjs
```

Expected: 每条原厂行为都有坐标，OWN_DESIGN 单列，未证项零帧。

## Task 2: 例程与特殊功能轨迹

**Files:** Modify audit script/gate; create ledger entries.

- [ ] **Step 1: 建立全符号状态表**

遍历当前函数/例程集合（当前审计基线 1,595 个特殊功能符号、79 个已登记 RID、16 个 noRid 静态载体）；每个符号输出 `executable:false` 原因：缺入口/缺参数/缺响应处理/复合脚本/外部依赖/仅菜单文案等。

- [ ] **Step 2: 先完成一个闭合样例再推广，不开放执行**

选 `libPORSCHE_SPECF.so:P9x1_TIP_Oil_Filling@0x47F14` 作为离线研究样例：记录所有分支、参数来源、`31 01/03/02` 帧和终止条件，输出 `research-only`。在账本和测试未覆盖所有正反路径前不得把 `executable` 改为 true。

- [ ] **Step 3: 与 UI 执行资格对账**

每个账本条目与 `data/function-sequences.json`、`data/special-function-map.json`、`src/special-catalog.js` 的投影逐项相等；任何 executable 项若缺完整轨迹即门禁转红。

```bash
python3 tools/audit-write-controlflow.py --domain special
node tools/verify-item4-write-boundary.mjs --domain special
node tools/verify-fullchain-audit.mjs
```

Expected: 当前隔离集合保持 0 executable/0 mapped；隔离原因比“未支持”更具体，且没有真车调用接线。

## Task 3: 编程与恢复高风险边界

**Files:** Modify audit script/gate; reuse `tools/build-programming-ir.py`.

- [ ] **Step 1: 核对 IR 全量来源**

独立断言 11 平台/1526 成员/1522 解析/4 隔离、3089 FlashRule/1409 Action/28378 DiagService 从原始 XML + CRC 重算；4 个畸形 XML 保留精确成员和行号。

- [ ] **Step 2: 核对离线状态机门禁**

`programming-ir` 继续只接受 `offline-replay`；真实传输入口零引用。Pre/Erase/Flash/Post、失败清理和零长度尾帧反例全部运行；不把它们接入 app。

```bash
python3 tools/build-programming-ir.py --check
node tools/verify-programming-ir.mjs
node tools/verify-item4-write-boundary.mjs --domain programming
```

Expected: 原始 IR 复算通过，真实执行入口仍关闭。

## Task 4: UI 与发布面证据映射

**Files:** Create `tools/audit-release-surface.py`, JSON evidence, `tools/verify-item4-release-surface.mjs`.

- [ ] **Step 1: 建立来源账本**

列出每个运行时 fetch/编译数据源、生成器、消费者、原始包坐标或 `own-design-ui` 标记；验证 `data` 与 `www/data` 中同步集逐字节相等、SKIP 集不入运行包、幽灵/未登记=0。

- [ ] **Step 2: 验证 UI 输出不等于 431 行为**

测量/执行器/例程页实跑三份真实记录的卡片与最终帧；UI 只证明数据来源与协议输出，不把布局、文案、分页算作431一致行为。

```bash
python3 tools/audit-release-surface.py
node tools/verify-item4-release-surface.mjs
node tools/verify-www-data-identical.mjs
node tools/verify-generator-consumer-contract.mjs
```

Expected: 来源映射闭合；OWN_DESIGN 接口独立统计；产物与源一致。

## Task 5: 汇总第四项并执行最终整链

**Files:** Modify `package.json`, `tools/generator-consumer-contracts.json`, `data/align431-evidence-registry.json` only if evidence schema requires, `docs/CURRENT-STATUS.md`, audit report; Create `docs/evidence/431-item4-closure.md` and `docs/audits/2026-12-24-final-strict-acceptance.md`.

- [ ] **Step 1: 检查所有子计划完成证据**

要求：F-01 门禁、协议/安全矩阵、读取/测量/编码账本、写边界账本、UI账本均退出码0且所列产品行均有四元结论。任一 `unproven` 若影响已开放行为或全量等价声明，不得进入最终收口。

- [ ] **Step 2: 接入聚合门禁**

在 `npm test` 中加入新门禁，运行：

```bash
node tools/verify-vehicle-identity-native.mjs
node tools/verify-item4-protocol-security.mjs
node tools/verify-item4-read-measure-coding.mjs --all
node tools/verify-item4-write-boundary.mjs --all
node tools/verify-item4-release-surface.mjs
node tools/audit-align431.mjs
```

Expected: 全部退出码0；对齐账本不含 OWN_DESIGN 或 quarantined 冒充 A。

- [ ] **Step 3: 在干净工作区执行严格整链**

```bash
git status --short
NODE_OPTIONS='' npm run sync
NODE_OPTIONS='' npm test
NODE_OPTIONS='' npm run test:full
```

Expected: 工作区无未提交 WIP；三条命令退出码均0。`test:full` 缺本地真值资产时仍必须判红，不能跳过。

- [ ] **Step 4: 记录最终结果**

最终报告记录提交 hash、原始包哈希、每条门禁退出码、scan set、OWN_DESIGN 数、未证/隔离数、实车证据与未做项。只有所有阻断项为零才把执行项5标完成；真实写入仍取决于三个发布开关和独立评审，不因审计全绿自动开放。

- [ ] **Step 5: 提交**

```bash
git add tools/audit-write-controlflow.py tools/audit-release-surface.py tools/verify-item4-write-boundary.mjs tools/verify-item4-release-surface.mjs docs/audits/2026-12-24-item4-write-controlflow-evidence.json docs/audits/2026-12-24-item4-release-surface-evidence.json docs/evidence/431-item4-closure.md docs/audits/2026-12-24-final-strict-acceptance.md package.json tools/generator-consumer-contracts.json docs/CURRENT-STATUS.md docs/audits/2026-12-23-from-zero-fullchain-audit.md
git commit -m "docs(audit): close item4 and strict final acceptance"
```

