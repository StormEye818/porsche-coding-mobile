# Issue #20 协议族裁决通用化 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让任意已完成精确地址绑定的 ECU 都通过当前连接会话、CAN 协议和 `tx/rx` 作用域下的完整在线正响应确定协议族，静态统计只提供探测顺序提示。

**Architecture:** 新增唯一的 `ProtocolResolver`，集中处理探测顺序、精确响应匹配、有界流控回落、缓存和诊断记录。现有统计与记录字段改造成纯提示；`app.js`、`module-identity-read.js`、`link-doctor.js` 和自动搜索不再各自决定最终协议族。

**Tech Stack:** ES modules、Node.js `node:test` 风格的仓库自检脚本、现有 `Coder`/`Elm327`/`MockAdapter`、`npm test` 源文件与运行门禁。

**Specification:** GitHub issue #20，以及 `docs/CURRENT-STATUS.md` 中 2026-12-19 登记的 #20 状态与验收边界。

> **执行状态（2026-12-20）：** Task 1–5 与 Task 6 的定向/完整自动回归已经完成；981 主车
> 已补齐 DME KWP 与 PASM UDS 实车证据，但 431 原始对拍显示固定两族预探测未覆盖
> 90/789 个模块引用，模块专用和会话前置配方尚未实现，#20 保持 open。早期 981 Boxster
> 与 982 的代表性交叉验证也未执行；下方复选框作为原始执行清单保留。

---

## 约束与边界

- 最终协议族只允许来自当前作用域下完整、精确匹配的在线正响应：
  - KWP：`1A9F → 5A 9F`
  - UDS：`22F1A2 → 62 F1 A2`
- `data/module-family.json`、`readSid`、`writeSid`、候选模块集合只提示先试 KWP 还是 UDS，不能产生最终 `family`。
- 单个同时含 KWP/UDS 记录的模块不再多数表决；候选集合含混合信号时不提供单一族提示，默认按 KWP、UDS 顺序探测。
- 一个 `ProtocolResolver` 实例只属于一个实时连接。缓存键包含连接世代、CAN 协议、`tx`、`rx`；新连接、新协议、新地址均不得串用。
- 一次 `resolve()` 最多应用一次流控地址对回落。已处于 `pair` 路径、原始日志回放或适配器明确不支持地址对时，不伪装成“回落成功”。
- 缓存只记录完整的精确正响应证据。NRC、空响应、可打印但形态不符、传输异常、截断均不得写入缓存。
- 缓存命中也必须在当前连接的作用域内重新读取身份；当次结果不再精确匹配时不得继续使用旧
  缓存，也不得退回静态统计定族。身份不完整时停止进入模块，保持 fail-closed。
- 所有候选均失败时返回 `unknown_family`，调用方不得进入 KWP/UDS 专属会话序列。
- 首个实现不自动插入 `10 xx` 会话前置步骤。需要会话前置的 ECU 应另建带实车证据的显式探测配方，不在这项通用修复里猜测。
- 不改 `data/`、`data/module-family.json`、车型地址表、写闸门、seed/key 或编码记录。
- 应用支持范围仍是仓库已覆盖的全部保时捷平台、车型和模块，不增加车辆 VIN、
  981/982 平台或具体配置白名单。当前可进行实车验证的车辆只有 981 Cayman 3.4、
  早期 981 Boxster 和一台 982；它们决定现场证据覆盖范围，不限制软件的数据驱动范围。

## 文件结构与职责

- 创建 `src/protocol-resolver.js`
  - 保存协议探测定义、精确响应匹配、纯提示排序、作用域缓存和 `ProtocolResolver`。
- 创建 `tools/verify-protocol-resolver.mjs`
  - 覆盖 #20 的完整矩阵、缓存隔离、流控回落、来源日志与只读命令约束。
- 修改 `src/routing-evidence.js`
  - 删除最终协议族函数；只保留地址探测判定与精确 `identityBootstrap` 地址匹配辅助。
- 修改 `src/module-identity-read.js`
  - 保留身份文本解析和失败文案；不再实现第二套协议探测、缓存或流控回落。
- 修改 `src/coder.js`
  - 为每个 `Coder` 实例持有 `ProtocolResolver`，提供统一的地址/协议读取与传输适配。
- 修改 `src/app.js`
  - 绑定地址后调用 resolver，再决定 `coder.family`、写资格上下文和会话序列。
- 修改 `src/link-doctor.js`
  - 连接自检证据改为带 `protocol/tx/rx/command` 的可选缓存种子，不再是其它 ECU 获取在线证据的前置条件。
- 修改 `tools/verify-issues13-14.mjs`
  - 保留 #13/#14 回归，但把静态族断言改为提示与在线裁决断言。
- 修改 `tools/verify-module-identity-read.mjs`
  - 保留截断、空响应和流控回退回归，改由统一 resolver 执行。
- 修改 `package.json`
  - 将新门禁接入 `npm test`。
- 创建 `docs/adr/0008-scoped-online-protocol-resolution.md`
  - 记录唯一裁决、缓存作用域、失败姿态和日志口径。
- 创建 `docs/realcar/2026-12-19-issue20-protocol-resolution.md`
  - 记录 KWP/UDS 两类 ECU 的只读实车证据。
- 修改 `docs/CURRENT-STATUS.md`
  - 自动门禁完成后更新 #20 状态；只有 KWP/UDS 实车证据齐全后才关闭。

### Task 1: 把静态协议族信号降级为纯提示

**Files:**
- Create: `src/protocol-resolver.js`
- Create: `tools/verify-protocol-resolver.mjs`
- Modify: `src/routing-evidence.js`
- Test: `tools/verify-protocol-resolver.mjs`

- [ ] **Step 1: 先写会失败的提示模型测试**

在 `tools/verify-protocol-resolver.mjs` 增加纯函数断言：

```js
const dmeFamily = protocolHints({
  modules: ['DME_BDE_Continental'],
  moduleFamily: readJson('data/module-family.json'),
});
assert.deepEqual(dmeFamily.order, ['kwp', 'uds']);
assert.equal(dmeFamily.hints.length, 0);
assert.equal(dmeFamily.mixed, true);
```

同时断言：

- `readSid=0x22` 只能生成 UDS 优先提示；
- `readSid=0x21` 只能生成 KWP 优先提示；
- 同一个记录集混有 KWP/UDS 时不看数量，输出无单一提示；
- 多个候选模块分别支持 KWP/UDS 时不按总数投票；
- 无任何静态信号时顺序固定为 `['kwp', 'uds']`。

- [ ] **Step 2: 运行新测试确认失败**

运行：

```bash
node tools/verify-protocol-resolver.mjs
```

预期：因 `protocolHints` 尚不存在而失败。

- [ ] **Step 3: 在 `src/protocol-resolver.js` 实现纯提示函数**

导出固定探测定义和提示函数：

```js
export const PROTOCOL_PROBES = Object.freeze([
  Object.freeze({ family: 'kwp', command: '1A9F', response: [0x5A, 0x9F] }),
  Object.freeze({ family: 'uds', command: '22F1A2', response: [0x62, 0xF1, 0xA2] }),
]);

export function protocolHints({
  readSid = null,
  items = null,
  modules = null,
  moduleFamily = null,
} = {}) {
  // 只收集带 confidence:'hint' 的信号；混族或单个混合模块不折叠为一个族。
}
```

所有返回值都带 `hints`、`order`、`mixed` 和 `moduleStats`。`order` 只是默认顺序或首个明确提示的顺序，不包含 `family` 字段。

- [ ] **Step 4: 删除能产生最终协议族的旧入口**

从 `src/routing-evidence.js` 删除 `summarizeModuleFamily`、`resolveDiagnosticFamily`、`resolveProbeFamily` 及对 `familyOfItems`/`familyOfReadSid` 的依赖。调用方改为显式使用 `protocolHints()`。

- [ ] **Step 5: 运行提示测试**

运行：

```bash
node tools/verify-protocol-resolver.mjs
```

预期：提示模型断言全部通过。

- [ ] **Step 6: 提交**

```bash
git add src/protocol-resolver.js src/routing-evidence.js tools/verify-protocol-resolver.mjs
git commit -m "feat(protocol): demote static family signals to hints"
```

### Task 2: 实现作用域化 `ProtocolResolver`

**Files:**
- Modify: `src/protocol-resolver.js`
- Modify: `tools/verify-protocol-resolver.mjs`

- [ ] **Step 1: 写失败测试，锁定公共接口**

为 resolver 定义假传输：

```js
const makeTransport = ({ tx = 0x7E0, rx = 0x7E8, canProtocol = 6, replies }) => ({
  address: () => ({ tx, rx, canProtocol }),
  flowControlPath: () => 'mode1',
  sendIdentity(command, timeoutMs) {
    const reply = replies.shift();
    if (reply instanceof Error) throw reply;
    return reply;
  },
  applyFlowControlPairFallback() {
    return { ok: true, pair: `${tx.toString(16)},${rx.toString(16)}` };
  },
});
```

对 `resolve({ tx, rx, canProtocol, hints, timeoutMs })` 断言返回：

```js
{
  family: 'kwp' | 'uds' | null,
  evidenceType: 'cache' | 'probe' | 'unresolved',
  attempts: [],
  cacheHit: false,
  identity: null | {
    status: 'ok' | 'empty' | 'truncated' | 'error',
    dsn: '',
    identCmd: '',
    body: [],
    error: null
  },
  logs: [],
}
```

- [ ] **Step 2: 运行测试确认 resolver 尚未实现**

```bash
node tools/verify-protocol-resolver.mjs
```

预期：因 `ProtocolResolver` 尚不存在而失败。

- [ ] **Step 3: 实现精确匹配和标识文本解析**

在 `src/protocol-resolver.js` 实现：

```js
export function matchIdentityFamily(command, body) {
  const probe = PROTOCOL_PROBES.find((item) => item.command === command);
  const bytes = Array.from(body || []);
  if (!probe || bytes.length < probe.response.length) return null;
  return probe.response.every((byte, index) => bytes[index] === byte)
    ? probe.family
    : null;
}
```

身份文本只在协议头精确匹配后，按 KWP 头长度 2、UDS 头长度 3 剥离；不得从失配响应或错误文本推导族。

- [ ] **Step 4: 实现缓存作用域**

`ProtocolResolver` 构造时创建私有 `connectionGeneration = Symbol()`。缓存使用复合键：

```js
`${String(connectionGeneration)}\u0000${canProtocol}\u0000${tx}\u0000${rx}`
```

提供 `resetConnection()`，清空缓存并轮换 `connectionGeneration`。每个新 `Coder` 创建新 resolver；即使同一 resolver 被重连复用，也必须调用该方法。

- [ ] **Step 5: 实现探测、缓存和唯一回落**

按以下顺序实现 `resolve()`：

1. 校验传输当前地址和 CAN 协议与入参完全一致，不一致直接 `unknown_family`，不发帧。
2. 若作用域缓存命中，返回 `evidenceType:'cache'`，并用缓存族读取一次当前身份；该读取同样经过公共流控恢复。当次没有再次得到精确正响应时，返回身份失败并中止进入模块；形态明确失配时删除该作用域缓存，不得回退到静态统计。
3. 未命中时按 `hints.order` 探测，每个族最多一次；默认顺序为 KWP、UDS。
4. 每次调用继续使用统一 `attempt()`：
   - 正常响应交给 `matchIdentityFamily()`；
   - 精确正响应返回 `evidenceType:'probe'` 并缓存族；
   - 截断时最多应用一次 `applyFlowControlPairFallback()`，随后只重试当前命令；
   - 原始回放、非 ISO-TP、已在 `pair` 路径或适配器明确不支持时不执行回落；
   - NRC、空、失配、异常不缓存。
5. 第二个候选沿用本次已经恢复的流控路径，但不得再次调用回落。
6. 全部失败返回 `family:null`、`evidenceType:'unresolved'`。

- [ ] **Step 6: 增加 #20 行为矩阵**

在门禁中逐项断言：

- KWP 首次精确命中，只发送 `1A9F`；
- 错误 UDS 提示下先试 `22F1A2`，失败后可试 `1A9F` 并最终得到 KWP；
- KWP 返回 `5A94...` 后继续 UDS，且 KWP 结果不缓存；
- `7F 22 12`、`NO DATA`、可打印错头、传输异常均不缓存；
- 两个候选均失败返回 `unknown_family`；
- 截断只触发一次流控回落，重试仍沿用同一命令；
- 原始回放模式不补发不存在的帧；
- 同一 resolver 中不同 `tx/rx`、不同 CAN 协议不命中；
- 新 resolver 或 `resetConnection()` 后旧缓存不命中；
- 全过程命令只来自 `PROTOCOL_PROBES.command`，没有 `2E/2F/31/3B` 等写类 SID。

- [ ] **Step 7: 运行 resolver 门禁**

```bash
node tools/verify-protocol-resolver.mjs
```

预期：`PROTOCOL_RESOLVER_PASS`，退出码 0。

- [ ] **Step 8: 提交**

```bash
git add src/protocol-resolver.js tools/verify-protocol-resolver.mjs
git commit -m "feat(protocol): add scoped online protocol resolver"
```

### Task 3: 统一身份读取和流控恢复

**Files:**
- Modify: `src/module-identity-read.js`
- Modify: `src/coder.js`
- Modify: `tools/verify-module-identity-read.mjs`

- [ ] **Step 1: 把旧回归改为 resolver 行为断言**

保留以下既有回归，但改为从 resolver 返回值检查：

- 完整多帧得到 `dsn=050018`；
- 首帧半包得到 `truncated`，保留声明长度与实际长度；
- `NO DATA` 得到 `empty`；
- 模式 1 失败后只回落到 `pair` 一次；
- 不支持 ST 地址对时明确失败，不冒充已经恢复；
- 标准 `0x7E0/0x7E8` 不触发回落。

增加源码断言：`src/module-identity-read.js` 不再定义第二套 `IDENTITY_FAMILY_PROBES` 或重复的流控回落循环。

- [ ] **Step 2: 运行旧门禁确认接线尚未统一**

```bash
node tools/verify-module-identity-read.mjs
```

预期：新增的“不得保留第二套裁决”断言失败。

- [ ] **Step 3: 给 `Coder` 增加 resolver 访问器**

在 `Coder` 上增加：

```js
getProtocolResolver() {
  if (!this.protocolResolver) {
    this.protocolResolver = createCoderProtocolResolver(this);
  }
  return this.protocolResolver;
}
```

`createCoderProtocolResolver()` 只提供传输适配：

- 当前 `{ tx, rx, canProtocol }`；
- `sendIdentity(command, timeoutMs)`，只允许白名单身份命令；
- `flowControlPath()`；
- `applyFlowControlPairFallback()`。

resolver 不直接 import `Coder`，测试通过注入假传输即可运行。

- [ ] **Step 4: 将 `readModuleIdentity` 改为 resolver 门面**

保留导出名称，改为：

```js
export async function readModuleIdentity(coder, familyHint, timeoutMs) {
  const hintDecision = typeof familyHint === 'string'
    ? { order: [familyHint, familyHint === 'kwp' ? 'uds' : 'kwp'], hints: [] }
    : (familyHint || { order: ['kwp', 'uds'], hints: [] });
  const resolved = await coder.getProtocolResolver().resolve({
    tx: coder.tx,
    rx: coder.rx,
    canProtocol: coder.protocol,
    hints: hintDecision,
    timeoutMs,
  });
  return {
    ...(resolved.identity || {}),
    family: resolved.family,
    evidenceType: resolved.evidenceType,
    attempts: resolved.attempts,
    cacheHit: resolved.cacheHit,
    logs: resolved.logs,
  };
}
```

该门面把 `identity` 对象的 `status/dsn/identCmd/body/error` 展开到顶层，保持现有 `app.js` 和回归脚本可读。`extractIdentityText()` 和 `identityReadFailureMessage()` 保留，但只负责显示与结构化结果，不再裁决协议族。

- [ ] **Step 5: 保持标识缓存安全**

仅当 resolver 返回精确正响应且得到非空身份文本时更新 `coder.identByCmd`/`coder.lastIdent`。身份文本为空时协议族证据可以失败保留，但不得污染标识缓存。

- [ ] **Step 6: 运行身份读取与 resolver 门禁**

```bash
node tools/verify-protocol-resolver.mjs
node tools/verify-module-identity-read.mjs
```

预期：两者退出码均为 0。

- [ ] **Step 7: 提交**

```bash
git add src/coder.js src/module-identity-read.js tools/verify-module-identity-read.mjs
git commit -m "refactor(identity): use one protocol resolution path"
```

### Task 4: 在地址绑定后接入全部运行链路

**Files:**
- Modify: `src/app.js`
- Modify: `src/link-doctor.js`
- Modify: `src/coder.js`
- Modify: `tools/verify-issues13-14.mjs`
- Modify: `tools/verify-runtime-safety.mjs`

- [ ] **Step 1: 先收紧接线断言**

在 `tools/verify-issues13-14.mjs` 断言：

- `app.js` 在 `setAddress()` 后调用 `readModuleIdentity()`/resolver；
- 最终 `coder.family` 和 `writeProfileFor(..., family)` 只使用 resolver 返回的 `family`；
- `unknown_family` 在 `enterSession()` 前返回；
- `familyDecisionFor()` 不再返回可被当作最终结果的 `.family`；
- `probeAddressFor()` 的静态族只用于选择地址探针命令，不写入最终协议族。

在 `tools/verify-runtime-safety.mjs` 断言自动搜索和模块进入都调用同一 resolver。

- [ ] **Step 2: 运行门禁确认旧接线失败**

```bash
node tools/verify-issues13-14.mjs
node tools/verify-runtime-safety.mjs
```

预期：新接线断言失败。

- [ ] **Step 3: 把 `familyDecisionFor` 改为纯提示入口**

将 `familyDecisionFor(label, tx, opts)` 改为 `protocolHintsFor(label, opts)`，只返回：

```js
{
  hints: [{ family, source, confidence: 'hint', detail }],
  order: ['kwp', 'uds'] | ['uds', 'kwp'],
  mixed,
  moduleStats,
}
```

删除 `familyFor()` 这类可能让调用方直接把提示当作裁决的快捷函数。

- [ ] **Step 4: 调整候选地址探测**

`probeAddressFor()` 继续允许用 `221409` 等地址探针完成地址绑定；该探针只证明地址/应答，不产生最终协议族。返回的 `probed.family` 删除，调用方只保留 `tx/rx/confidence/requestKey`。

- [ ] **Step 5: 重排 `enterSystem()`**

按以下顺序执行：

1. `await coder.setAddress(addr.tx, addr.rx, sys.label, { family: null })`
2. 取得 `protocolHintsFor()` 的提示。
3. `const identityRead = await readModuleIdentity(coder, hints, timeout)`。
4. 若 `identityRead.family` 为 null，记录 `unknown_family` 并返回 `false`。
5. 设置 `coder.family = identityRead.family`，再构造 `writeProfileFor(sys, currentModel, addr, family)`。
6. 记录 `identityRead.logs`：缓存命中、静态提示、实际命令、流控回落和最终来源。
7. 只有成功后继续身份文本裁决与 `enterSession()`。

删除当前先按统计写 `enterFamily`、再在失败后尝试纠正的分支。

- [ ] **Step 6: 把连接自检证据降级为同作用域种子**

`LinkDoctor.identityBootstrap` 保留为兼容字段，但结构明确为：

```js
{
  tx,
  rx,
  protocol,
  family,
  command,
  raw,
  body,
  source: 'link-doctor',
}
```

新 `Coder` 创建 resolver 后，只有 `protocol/tx/rx` 完全一致且 `command/body` 经 `matchIdentityFamily()` 验证为完整精确正响应时才 `seed()`。若连接自检只能提供未规范化的原始文本，则不写入种子，后续由 resolver 正常在线探测。种子不得直接传给 `protocolHintsFor()` 或写资格计算，也不能成为其它 ECU 获取最终协议族的前置条件。新门禁增加“不完整 seed 被拒绝”和“无 seed 仍可在线命中 KWP/UDS”两个断言。

- [ ] **Step 7: 统一自动搜索**

`autoSearch()` 在 `0x7E0/0x7E8` 绑定后调用同一个 resolver。删除对 `coder.detectIdentityFamily()` 的运行依赖；保留的方法如有外部兼容需要，只能委托 resolver，不能继续发送 `1A90`/`10 03 → 22F190` 的第二套定族流程。

- [ ] **Step 8: 保持模拟与 #13/#14 行为**

运行：

```bash
node tools/verify-mock-identity.mjs
node tools/verify-issues13-14.mjs
node tools/verify-identity-dsn-gate.mjs
node tools/verify-runtime-safety.mjs
```

预期：

- 981 KWP DME 仍以 `1A9F → 5A9F` 得到 KWP，不发送 `22F1A2`；
- 981 UDS 模块仍使用精确 `62 F1 A2` 证据；
- #13 EPS 地址链仍能发送原厂地址探针并完成绑定；
- 模拟适配器仍能裁决全部已支持模块；
- 所有退出码为 0。

- [ ] **Step 9: 提交**

```bash
git add src/app.js src/link-doctor.js src/coder.js \
  tools/verify-issues13-14.mjs tools/verify-runtime-safety.mjs
git commit -m "refactor(app): resolve protocol after exact address binding"
```

### Task 5: 收紧自动门禁和状态文档

**Files:**
- Modify: `package.json`
- Modify: `docs/CURRENT-STATUS.md`
- Create: `docs/adr/0008-scoped-online-protocol-resolution.md`

- [ ] **Step 1: 接入新门禁**

在 `npm test` 中把下列命令放在 `verify-issues13-14.mjs` 之前：

```json
"node tools/verify-protocol-resolver.mjs"
```

- [ ] **Step 2: 记录架构决策**

ADR 写明：

- 在线正响应是唯一最终证据；
- 静态统计只排序；
- 缓存作用域和失效条件；
- 一次回落规则；
- `unknown_family` fail-closed；
- 首个实现不允许未登记的会话前置步骤。

- [ ] **Step 3: 更新当前状态**

自动门禁全部通过后，把 #20 更新为：

- 统一 resolver 与自动矩阵已完成；
- 运行时已不再按单模块统计多数表决；
- 等待至少一个 KWP 和一个 UDS ECU 的只读实车记录；
- Issue 在实车证据入库前保持 open。

- [ ] **Step 4: 运行文档与安全门禁**

```bash
git diff --check
node tools/verify-forbidden-words.mjs
node tools/verify-runtime-safety.mjs
```

预期：全部退出码 0。

- [ ] **Step 5: 提交**

```bash
git add package.json docs/CURRENT-STATUS.md \
  docs/adr/0008-scoped-online-protocol-resolution.md
git commit -m "docs(protocol): document scoped online resolution"
```

### Task 6: 完整回归与两类 ECU 实车验收

**Files:**
- Create: `docs/realcar/2026-12-19-issue20-protocol-resolution.md`
- Modify: `docs/CURRENT-STATUS.md`

- [ ] **Step 1: 运行定向门禁**

```bash
NODE_OPTIONS='' node tools/verify-protocol-resolver.mjs
NODE_OPTIONS='' node tools/verify-module-identity-read.mjs
NODE_OPTIONS='' node tools/verify-issues13-14.mjs
NODE_OPTIONS='' node tools/verify-mock-identity.mjs
NODE_OPTIONS='' node tools/verify-runtime-safety.mjs
NODE_OPTIONS='' node tools/verify-write-gate.mjs
NODE_OPTIONS='' node tools/verify-fullchain.mjs
```

预期：全部退出码 0。

- [ ] **Step 2: 运行完整自动回归**

```bash
NODE_OPTIONS='' npm test
```

预期：退出码 0；保存实际命令、提交和工作树状态，不用中途摘要替代退出码。

- [ ] **Step 3: 执行 KWP 实车只读验证**

优先在 981 Cayman 3.4 上验证已有 KWP 证据的 DME（精确地址和既有证据以当次
连接为准）。记录：

- 当前连接会话标识；
- CAN 协议；
- 精确 `tx/rx`；
- 静态提示和实际探测顺序；
- `1A9F → 5A 9F` 完整正响应；
- 最终来源为 probe 或 cache；
- 全程无写类 SID。

- [ ] **Step 4: 执行 UDS 实车只读验证**

优先在同一台 981 Cayman 3.4 上验证已有 UDS 证据的 `BCM_hinten`（精确地址和
当次响应为准），使同一个 981 平台同时覆盖 KWP 与 UDS；不得为凑验收猜地址或猜
会话。记录与 KWP 相同的字段，并额外确认：

- KWP 候选未命中没有被缓存；
- UDS 正响应完整且形态精确；
- 进入模块期间未发送写类 SID；
- 日志能区分静态提示、真实探测和缓存命中。

- [ ] **Step 5: 用另外两台车做代表性交叉验证**

在早期 981 Boxster 上重复同一套只读协议裁决，比较它与 Cayman 的候选地址、
识别串、变体及流控路径差异；不得把 Cayman 的最终缓存复制给 Boxster。

在 982 上完成一轮独立的只读建档和模块进入验证，使用 982 自己的候选数据与精确
地址在线裁决，不预设“全车 UDS”。记录至少一个真实模块的完整正响应；若发现
KWP 与 UDS 同时存在，也按同一 resolver 规则分别记录。

这三台车只用于提供代表性真车证据，不能据此宣称所有车型年份、所有模块都已实车
覆盖，也不能据此缩减产品支持范围。

- [ ] **Step 6: 模拟流控截断矩阵**

自动测试已经覆盖回落；实车若自然出现截断，记录：

- 首次命令与截断长度；
- 唯一一次 `STCFCPA <tx>,<rx>` 或对应地址对回执；
- 同命令单次重试；
- 后续候选没有第二次回落；
- 最终成功或诚实失败。

不得为制造成功而补造观测帧。

- [ ] **Step 7: 写实车验收记录并更新状态**

只有 KWP 与 UDS 两类证据都有原始日志、精确地址、协议、命令和最终来源时，才把 #20 标为通过并关闭。验收记录明确区分：

- 自动矩阵证明的行为；
- 模拟回放证明的交互；
- 真车只读证明的现场结果。

- [ ] **Step 8: 最终检查与提交**

```bash
git diff --check
git status --short
NODE_OPTIONS='' node tools/verify-forbidden-words.mjs
```

确认无遗漏生成物后提交：

```bash
git add docs/realcar/2026-12-19-issue20-protocol-resolution.md \
  docs/CURRENT-STATUS.md
git commit -m "docs(realcar): record issue 20 protocol resolution acceptance"
```
