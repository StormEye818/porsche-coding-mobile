# F-01 车辆识别原生重放 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

> **执行状态（2026-12-24）：** 执行项 2 已按目标设备边界收口。原生加载器、调用者/平台/系统执行回放、线上帧闭合、受限 JS 状态机和显式 `elm-first` 接入均已提交；Task 5 的“整体替换保守链”按根工作区硬件约束调整为“ELM327 可证分支优先，未证分支记录原因后 fail-closed 回退”，不把回退计作参考行为等价。五组生成器/消费者契约已登记并在完整 `npm test` 中通过，详见审计报告执行项 2 与 `docs/evidence/vehicle-identity-elm-policy.md`。

**Goal:** 把 `PorscheReadVIN`、`PorscheGetVinAndOdo`、`PorscheReadVehicleVin` 的原生身份请求分支编译成可验证 JS 状态机，并替换 `Coder.readVehicleIdentity()` 中没有原生证据的保守串行链。

**Architecture:** Python Unicorn 工具加载 SYSP、FILE、COMM 和 ENTERSYSPASSWORD 的原始代码，先记录三个调用者的系统 ID、GOT 回调、返回码与 COMM 层命令缓冲，再沿 `FromCmdIdToCmdBuff`/`PorscheCommunicationPro` 的真实原厂回调闭合到线上帧和响应分类，输出固定向量 JSON。JS 状态机只消费已翻译到线上帧的转换；遇到未录制的返回码、协议模式或超时继续 fail-closed。

**Tech Stack:** Python 3、Unicorn ARM Thumb、现有 `tools/lib_oracle.py`、Node ES modules、`src/coder.js`、MockAdapter、`tools/verify-vehicle-identity-native.mjs`。

**Spec:** `docs/audits/2026-12-23-from-zero-fullchain-audit.md` F-01；代码基线 `824eeb74`。

---

## 文件结构与职责

- Create `tools/sysp-native-loader.py`：为 SYSP 应用 `R_ARM_ABS32`、映射 GOT/BSS、执行初始化构造与 Open* 回调登记；不包含身份策略。
- Create `tools/vehicle-identity-native-oracle.py`：只运行三个身份调用者和 0x22450 调度层，写 `tools/vehicle-identity-native-vectors.json`。
- Create `tools/vehicle-identity-wire-oracle.py`：执行真实 FILE/COMM 回调，把命令 ID/COMM 缓冲翻译为线上帧并记录响应分类边界。
- Create `tools/vehicle-identity-native-vectors.json`：原始包哈希、函数字节、分支向量、GOT 依赖和逐操作轨迹。
- Create `src/vehicle-identity-native.js`：由向量驱动的受限状态机，导出 `identityTransition` 与 `runIdentityNative`。
- Modify `src/coder.js:readVehicleIdentity`：使用状态机替换保守链，保留 VIN 固定 17B 和已有上下文检查。
- Create `tools/verify-vehicle-identity-native.mjs`：向量、差分、反例和运行时接线门禁。
- Modify `package.json`：在 `verify-vin-fixed17.mjs` 后接入新门禁。
- Modify `tools/generator-consumer-contracts.json`：登记 oracle 生成器与 JS 消费者契约。
- Create `docs/evidence/431-vehicle-identity-native.md`：记录原生坐标、行为、验证和剩余实车边界。

## Task 1: 修正通用加载器的真实重定位

**Files:**
- Create: `tools/sysp-native-loader.py`
- Create: `tools/verify-sysp-native-loader.py`
- Modify: `tools/lib_oracle.py`

- [ ] **Step 1: 写加载器失败测试**

测试独立读取 `libPORSCHE_SYSP.so`，断言 `R_ARM_ABS32`、`R_ARM_GLOB_DAT`、`R_ARM_JUMP_SLOT`、`R_ARM_RELATIVE` 都写入映射内存，且 `token@0x66020` 的 GOT 槽指向 `BASE+0x66020`，不落到函数桩。

```python
assert reloc_type(0x66008) == 2
assert word(BASE + 0x6493c) == BASE + 0x64844
assert word(BASE + 0x64abc) == BASE + 0x66020
```

- [ ] **Step 2: 运行测试确认基线失败**

Run: `python3 tools/verify-sysp-native-loader.py`

Expected: 当前 `lib_oracle.py` 未处理 type 2，断言失败。

- [ ] **Step 3: 在加载器实现四类重定位和外部钩子表**

接口固定为 `SyspNativeLoader(so_path: Path, trace=False)`，公开方法 `call(va, args, timeout_us=20_000_000) -> int`、`read(va, size) -> bytes`、`write(va, data) -> None`、`register_hook(name, handler) -> None`。`call` 每次重置 stack/heap 后执行原始 VA 的 Thumb 入口；`register_hook` 保存名称到 handler 的唯一映射，执行到对应桩时把 `r0..r3/sp/lr` 字典传给 handler；无 handler 的未声明外部名称抛 `UnboundExternal`。

外部 libc/C++ 语义只实现实际命中的依赖；未实现名称记录后默认失败，不返回伪成功。

- [ ] **Step 4: 运行加载器测试**

Run: `python3 tools/verify-sysp-native-loader.py`

Expected: 所有重定位和 token GOT 断言通过。

- [ ] **Step 5: 提交**

```bash
git add tools/lib_oracle.py tools/sysp-native-loader.py tools/verify-sysp-native-loader.py
git commit -m "feat(oracle): load SYSP with real ARM relocations"
```

## Task 2: 执行三个身份调用者并生成向量

**Files:**
- Create: `tools/vehicle-identity-native-oracle.py`
- Create: `tools/vehicle-identity-native-vectors.json`
- Modify: `tools/sysp-native-loader.py`

- [ ] **Step 1: 在 oracle 中定义覆盖矩阵**

至少生成以下输入类别，每个向量固定系统 ID、协议模式、重试次数、下层回调返回序列和期望返回值：

```python
CASES = [
    {"caller": "PorscheReadVIN", "mode": 0x01, "retry": 1, "init": 0, "comm": 0x55},
    {"caller": "PorscheReadVIN", "mode": 0x10, "count": 1, "comm": 0xAA},
    {"caller": "PorscheReadVinAndGetVehicleID", "init": -1, "retry": 2, "comm": -1},
    {"caller": "PorscheReadVehicleVin", "callback": "missing", "retry": 1},
]
```

每个初层向量记录 `callerVa`、`callSiteVa`、`systemId`、GOT 名称、参数、token 读前/写后、返回码和 COMM 缓冲原始字节，并标 `wireComplete:false`。这些向量只证明原生分支顺序；Task 3 未闭合的条目不得进入 JS 状态机。

- [ ] **Step 2: 运行 oracle 并保存确定性输出**

Run: `python3 tools/vehicle-identity-native-oracle.py`

Expected: 退出码 0；相同原始 SO 连续运行两次输出 SHA-256 相同；不出现未登记 GOT 或未映射写入。

- [ ] **Step 3: 对每个直接调用点做反例注入**

对 12 个调用点逐一改变：系统 ID、回调结果、协议模式、重试次数、队列表索引。每类反例必须改变返回码、请求操作序列或产生明确 fail-closed；不能命中同一向量冒充覆盖。

- [ ] **Step 4: 固定原始证据摘要**

向量顶层写：

```json
{"schemaVersion":1,"artifact":{"name":"libPORSCHE_SYSP.so","sha256":"a1e81fe9ade6f9a016d997988568253d92f778e9b0a43822da8e98b1af6082ca","bytes":415272},"vectors":[]}
```

生成器从文件现算，不接受手填哈希。

- [ ] **Step 5: 提交**

```bash
git add tools/vehicle-identity-native-oracle.py tools/vehicle-identity-native-vectors.json tools/sysp-native-loader.py
git commit -m "feat(identity): record native identity branch vectors"
```

## Task 3: 闭合命令 ID、COMM 缓冲到真实线上帧

**Files:**
- Modify: `tools/sysp-native-loader.py`
- Modify: `tools/vehicle-identity-native-oracle.py`
- Modify: `tools/vehicle-identity-native-vectors.json`
- Create: `tools/verify-vehicle-identity-wire.py`
- Create: `tools/vehicle-identity-wire-oracle.py`

- [ ] **Step 1: 写线上帧差分测试**

对已观察的每个身份命令向量，测试要求同时存在：`caller/systemId`、`commandId`、COMM 缓冲、`FromCmdIdToCmdBuff` 调用参数、实际被 `PorscheCommunicationPro` 消费的线上帧、返回码及响应分类。缺任一字段即失败，不能把 COMM 缓冲当 UDS/KWP 线上帧。

- [ ] **Step 2: 把 dlsym 桩替换为可执行的原厂回调**

扩展加载器，把 `OpenDiagCommDll`、`OpenDiagReadFileDll`、`OpenPORSCHEEnterSysPassworddll` 登记的回调尽量解析到对应原始 `.so` 的导出实现；`FromCmdIdToCmdBuff` 对应 `libPORSCHE_FILE.so:0x17748`。只允许对包外硬件/lock 边界使用桩，并在向量的 `externalBoundary` 中列 VA、符号和参数。

- [ ] **Step 3: 生成 wireComplete 向量**

Run:

```bash
python3 tools/vehicle-identity-wire-oracle.py
python3 tools/verify-vehicle-identity-wire.py
```

Expected: 每类 KWP/UDS 成功路径具有真实线上帧；帧字节、保留/丢弃动作和响应分类均可与初层返回码关联。若某回调只能停在包外硬件边界，则该向量保持 `wireComplete:false` 并给出边界，不编译进状态机。

- [ ] **Step 4: 提交**

```bash
git add tools/sysp-native-loader.py tools/vehicle-identity-native-oracle.py tools/vehicle-identity-native-vectors.json tools/vehicle-identity-wire-oracle.py tools/verify-vehicle-identity-wire.py
git commit -m "feat(identity): bind native commands to wire frames and responses"
```

## Task 4: 编译受限 JS 状态机

**Files:**
- Create: `src/vehicle-identity-native.js`
- Create: `tools/verify-vehicle-identity-native.mjs`

- [ ] **Step 1: 写状态机 API 和行为测试**

```js
export function identityTransition(profile, event) {
  // profile 是从 vectors 构建的只读对象；event 是 {kind, value, response}。
  // 先按 [caller,state,eventKind,eventValue] 查表；缺键立即返回 stop(UNPROVEN)。
  // 命中后原样返回该向量记录的 {kind,request,retain,nextState,result}，不改写字节。
}
export async function runIdentityNative(adapter, profile, initial = {}) {
  // 每轮只调用 identityTransition；request 用 adapter.uds 发送，result 决定 retain/name/VIN。
  // 最多执行 profile.traceLength 步；缺少响应或未知事件即返回 ok:false, NATIVE_IDENTITY_UNPROVEN。
}
```

测试只从向量构造 profile；未知 `mode`、未知返回码、缺失回调或轨迹溢出必须返回 `{ok:false, reason:'NATIVE_IDENTITY_UNPROVEN'}` 且未发下一帧。

- [ ] **Step 2: 运行测试确认模块不存在**

Run: `node tools/verify-vehicle-identity-native.mjs`

Expected: `ERR_MODULE_NOT_FOUND`。

- [ ] **Step 3: 实现由轨迹构建的转换表**

转换键包含 `(caller,state,eventKind,eventValue)`；不得根据经验给 1003/22F190/1A90/2151 排序。请求字节、保留标记和成功/失败分支只来自向量。

- [ ] **Step 4: 对向量逐操作差分**

测试对每个原生向量调用 `runIdentityNative`，比较请求序列、保留/丢弃动作、最终 VIN/name/status。任意一步不同即失败，并打印首个不同操作。

- [ ] **Step 5: 运行定向测试**

Run: `node tools/verify-vehicle-identity-native.mjs`

Expected: 所有向量一致；反例全部 fail-closed。

- [ ] **Step 6: 提交**

```bash
git add src/vehicle-identity-native.js tools/verify-vehicle-identity-native.mjs
git commit -m "feat(identity): drive native request state machine from replay vectors"
```

## Task 5: 替换运行时保守链并固定回归

**Files:**
- Modify: `src/coder.js:readVehicleIdentity`
- Modify: `tools/verify-vin-fixed17.mjs`
- Modify: `tools/verify-runtime-safety.mjs`
- Modify: `tools/verify-fullchain-audit.mjs`
- Modify: `package.json`
- Modify: `tools/generator-consumer-contracts.json`

- [ ] **Step 1: 增加替换前失败断言**

在 `verify-vin-fixed17.mjs` 断言源码不再含“运行时分支无法离线复现”，且 `readVehicleIdentity` 调用 `runIdentityNative`。当前会失败。

- [ ] **Step 2: 替换保守链**

`readVehicleIdentity` 只负责设置当前 caller/profile、把 `uds()` 结果转成事件、合并 VIN/name。VIN 仍严格取 17 原始字节；未知事件直接结束并保留已有安全结果，不发猜测帧。

- [ ] **Step 3: 运行身份、VIN、会话与全链门禁**

Run:

```bash
node tools/verify-vehicle-identity-native.mjs
node tools/verify-vin-fixed17.mjs
node tools/verify-runtime-safety.mjs
node tools/verify-fullchain-audit.mjs
node tools/generator-consumer-contracts.mjs
```

Expected: 全部退出码 0；原保守链固定请求形状测试改为原生轨迹断言，不删除 VIN/失败关闭断言。

- [ ] **Step 4: 提交**

```bash
git add src/coder.js tools/verify-vin-fixed17.mjs tools/verify-runtime-safety.mjs tools/verify-fullchain-audit.mjs package.json tools/generator-consumer-contracts.json
git commit -m "fix(identity): replace conservative chain with native replay state machine"
```

## Task 6: 记录证据并保留实车边界

**Files:**
- Create: `docs/evidence/431-vehicle-identity-native.md`
- Modify: `docs/CURRENT-STATUS.md`
- Modify: `docs/audits/2026-12-23-from-zero-fullchain-audit.md`

- [ ] **Step 1: 写坐标与向量摘要**

证据列出三个调用者、12 个调用点、0x22450 GOT 依赖、分支状态、每类返回语义、生成命令与 SHA。不得把受控回调写成实车观察。

- [ ] **Step 2: 运行完整回归**

Run: `NODE_OPTIONS='' npm test`

Expected: 退出码 0；随后将 F-01 标为“离线状态机完成”，真实 ECU 覆盖另列实车状态，不自动标所有平台实车已验证。

- [ ] **Step 3: 提交**

```bash
git add docs/evidence/431-vehicle-identity-native.md docs/CURRENT-STATUS.md docs/audits/2026-12-23-from-zero-fullchain-audit.md
git commit -m "docs(audit): close F-01 offline native replay"
```

