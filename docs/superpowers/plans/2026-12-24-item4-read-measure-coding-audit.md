# 第四项：读取、测量与编码字段级审计 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 对读取记录、测量投影和编码解析逐字段建立原始数据→生成结果→运行时行为的闭环，修复任何偏移、位宽、公式、SID、单位或投影偏差。

**Architecture:** 一个 Python orbiter 从原始 ALLDATA/GAG/DSN/coding 源重新构键，不调用生产生成器；结果与 `data/measure.json`、`data/models/**`、`src/schema.js` 和 UI 投影逐字段对账。任何不支持的公式或记录只隔离自身并保持只读。

**Tech Stack:** Python 3、GAG codec/XML、Node ES modules、现有 formula VM、MockAdapter、门禁脚本。

**Spec:** 从零审计执行项 4 的读取/测量/编码范围；代码基线 `824eeb74`。

---

## 文件结构

- Create `tools/audit-read-measure-coding.py`：独立重算三域账本。
- Create `docs/audits/2026-12-24-item4-read-measure-coding-evidence.json`：逐记录结论、源坐标与反例摘要。
- Create `tools/verify-item4-read-measure-coding.mjs`：消费账本并实跑 Coder/编解码器。
- Modify `tools/build-package-runtime.py`（当前 `measure.json`/模型包生产生成器）、`tools/build-coding-did-truth-extra.py`、`tools/fix-models-did-highbyte.py`、`tools/recompute-models-did.py`、`src/value-codec.js`、`src/coding-value.js`、`src/measure-page.js`：只在独立重算发现偏差时修改；若入口职责发生变化，先在证据账本登记新的实际生成器坐标。
- Modify `package.json`、生成器契约、状态/证据文档。

## Task 1: 读取记录字段账本

**Files:** Create audit script/evidence/gate skeleton.

- [ ] **Step 1: 写全量账本单元**

每个读取记录固定字段：`recordId/sourceArtifact/sourceOffset/readSid/lid/did/requestBytes/expectedResponseHeader/fieldOffset/bitSize/bitMask/dataType/formula/unit/currentConsumer`。

- [ ] **Step 2: 从原始数据重算读取请求**

按记录 SID 生成原始请求字节，不调用 `src/schema.js`；将当前 `schema.js`/`feature-catalog.js` 输出与账本逐字节比较。公式仅允许已有 `src/calc-formula-vm.js` 支持的 AST；缺公式记录隔离并继续输出原始字节。

- [ ] **Step 3: 注入反例**

分别篡改 SID、LID、位宽、字段偏移、结束符；断言请求字节或解码结果转红，且错误不污染其它记录。Run:

```bash
python3 tools/audit-read-measure-coding.py --domain read
node tools/verify-item4-read-measure-coding.mjs --domain read
node tools/verify-calc-formula-vm.mjs
node tools/verify-coding-did-integrity.mjs
```

Expected: 正例逐字段相等；每个变异命中对应字段；不支持公式保持隔离。

## Task 2: 测量投影与物理值

**Files:** Modify `tools/audit-read-measure-coding.py`, `tools/verify-item4-read-measure-coding.mjs`; only modify generator/consumer for proven deviations.

- [ ] **Step 1: 独立展开平台、变体、复合子项**

从原始 GAG/ALLDATA 源重算每个平台/变体的测量记录；输出总数、重复键、SubIndexNum 展开、单位与公式覆盖。不得用当前 `data/measure.json` 计数当期望值。

- [ ] **Step 2: 与运行时投影比较**

调用生产枚举函数时覆盖全部14平台；选未确认变体断言不跨变体展开，选已确认变体后逐行比较名称、源坐标、请求帧、单位、公式和子项。

- [ ] **Step 3: 运行既定测量门禁和新增账本**

```bash
python3 tools/audit-read-measure-coding.py --domain measure
node tools/verify-item4-read-measure-coding.mjs --domain measure
node tools/verify-measure-group-read.mjs
node tools/verify-fullchain-audit.mjs
```

Expected: 原始重算与运行时投影一致；未确认变体零行；复合子项不丢。

## Task 3: 编码字段与写资格

**Files:** Modify audit script/gate and only proven faulty generators/consumers.

- [ ] **Step 1: 独立重算编码记录**

每条输出 `recordId/sourceOffset/readSid/writeSid/lid/fieldOffsets/bitSize/mask/formulaKind/encode-invertibility/writable/currentGate`。

- [ ] **Step 2: 验证公式往返与资格**

对每个可逆公式用包内向量/VM做 encode→decode 往返；不可逆、缺位宽、缺写服务、身份记录或未证投影必须 `canWrite=false`。不因 `writeRelease` 为 false 就跳过数据正确性断言。

- [ ] **Step 3: 反例注入**

篡改公式、位宽、写 SID、LID 高字节、变体归属；断言 `canWrite`/准备写入的字节转红且不发帧。

```bash
python3 tools/audit-read-measure-coding.py --domain coding
node tools/verify-item4-read-measure-coding.mjs --domain coding
node tools/verify-write-gate.mjs
node tools/verify-coding-did-v2-evidence.mjs
```

Expected: 所有记录有可写或隔离原因；真实写发布开关保持 false。

## Task 4: 接入总门禁并收口

**Files:** Modify `package.json`, `tools/generator-consumer-contracts.json`, `docs/CURRENT-STATUS.md`, 审计报告；Create `docs/evidence/431-item4-read-measure-coding.md`.

- [ ] **Step 1: 接入独立门禁**

`npm test` 在现有 measure/coding 门禁前运行 `node tools/verify-item4-read-measure-coding.mjs --all`；生成器契约登记 Python 账本与消费者。

- [ ] **Step 2: 完整回归**

Run: `NODE_OPTIONS='' npm test`

Expected: 退出码 0；证据账本摘要随生成物哈希固定。

- [ ] **Step 3: 提交**

每域偏差修复单独提交；最后文档提交：

```bash
git commit -m "docs(audit): close read measure coding field evidence"
```

