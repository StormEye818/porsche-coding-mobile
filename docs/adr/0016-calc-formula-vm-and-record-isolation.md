# CALC 身份公式 VM 与记录级隔离

DSN 身份公式不只有 `IDENTICAL` 和 `TEXTTABLE`。431 的 `GetCalcFormSidPid`
会在查 `EXPRESS.GAG` 之前先分派一批高字节公式，并把无类型前缀的正文交给
`ResultCalcFromScript`。把未知公式当成整个平台的 `metadata-error`，会让一条
无法从当前响应计算的公式阻断同平台其他物理记录，这是 F-09/#26 的根因。

## Status

Accepted（2026-12-22；`Coder.writeRelease=false` 保持不变）

## 背景与包内证据

- `libPORSCHE_SYSP.so:0x2B4B0` 的 `GetCalcFormSidPid` 先取
  `(SID + DID) & 0xFFFF` 查当前响应，再按公式分派：
  `0x7F` → `GetSpeDsnCalcInfo @ 0x2B74C`，`0x8F` →
  `GetSpeDsn1A87CalcInfo @ 0x2BAF8`；`0xFF010001/2` 在
  `0x2B602/0x2B656` 有独立分支；其余公式才查 `EXPRESS.GAG`。
- `PORSCHE_CN.GGP!EXPRESS.GAG` 的 107 个 DSN 引用公式此前只识别出 73 个
  typed 公式；其余 34 个由 9 个无类型表达式、20 个 `0x7F`、2 个 `0x8F`、
  2 个 `0xFF01` 和 1 个空脚本组成。
- `libPORSCHE_CALC.so:0x20B88` 的 `ResultCalcFromScript` 解释受限表达式，
  支持 `ASCII/HEX/string/INT`、算术、位运算、比较、`if/else`、`switch` 和
  `x.bitN`。`x` 与 `x1` 都取 `response[byteOffset]`，`x2` 起顺序后移。
- `GetCalcFormSidPid` 在 `0x2B54E` 先清零 `0x200` 字节响应暂存区；因此公式
  读取超过 `responseLen`、但仍在 512 字节暂存区内的字节时得到 `0x00`。JS VM
  复现该清零语义；超过 512 字节或非法负下标仍失败关闭，不能复现 C 越界读取。
- `GetSpeDsn`（`libPORSCHE_READWRITE.so:0xF3BAC`）在
  `libPORSCHE_READWRITE.so@0x21ADCA` 追加 8 个原始字节后调用 MD5；
  `MyMd5DecryptString @ 0x1058BC` 以大写十六进制输出。这里的 8 字节只以
  `5f 46 75 63 6b 55 73 61` 的字节坐标进入证据与实现，不在发布面写入内部拼写。
- `0x8F000002` 在完成 `buffer[19] & 8` 的 HSA 判断后，调用
  `libPORSCHE_COMM.so:0x13240` 的 `PorscheSendCommandByIDEX`，命令字节为
  `03 02 21 23`（`libPORSCHE_SYSP.so@0x5721B`）；返回值有效且响应 byte[3]
  等于 `0x18` 时为 `Sondermodell`，否则为 `kein Sondermodell`。

## Decision

1. 生成器把无类型表达式编译为有节点/深度上限的 JSON AST；运行时不解析源文本、
   不使用 `eval` 或 `new Function`。未知语法保持 fail-closed。
2. 值编解码和身份公式使用两个独立能力位：
   `codecSupported` 只表示 `value-codec` 能读写物理值；
   `identityRuleSupported` 表示身份规则 VM 能消费该公式。新增 CALC 公式不得
   误标为测量/编码值可编解码。
3. `0x7F` 的 28 个跳转表分支、`0x8F000001/2`、`0xFF010001/2` 和空脚本都写入
   `vm` IR，并携带 `libPORSCHE_SYSP.so` 的 VA、文件偏移、哈希和指令字节。
4. `0x8F000002` 需要额外现场响应的部分通过 `runtimeCommands` 显式输入；
   缺少 `03022123` 回执时只报告 selector/record 级
   `formula-runtime-command-unavailable`，不伪造响应，也不阻断其它记录。
5. 每个 selector 按原始顺序解码。某条后续 selector 公式不可用时，只用已解出的
   前缀继续执行不需要后续字段的规则；需要缺失字段的规则记入
   `skippedRules`。若没有安全命中，返回 `unresolved/formula-unavailable`，
   不再返回会让整候选范围失效的 `metadata-error`。
6. 首命中仍遵循 `moduleOrder → record → variant → rule`；真实写入仍受
   `Coder.writeRelease=false`、原生绑定和运行时变体证明约束。

## Considered Options

- **直接用 `eval` 执行 EXPRESS 文本**：拒绝。输入来自二进制包，无法保证语法
  边界和浏览器 CSP 兼容性。
- **把高位前缀统一剥掉再查低 16 位**：拒绝。`0x7F/0x8F/0xFF01` 各自走不同的
  原生分支，语义并不相同。
- **任一公式缺失就返回整平台 `metadata-error`**：拒绝。这会让同平台其它 ECU
  记录失去裁决机会，且与本次隔离目标冲突。
- **给 `0x8F000002` 猜一个 HSA/Sondermodell 响应**：拒绝。响应来自独立通信函数，
  只能由真实回执或模拟输入提供。

## Consequences

- 107 个 DSN 引用公式均有 `identityRuleSupported=true`；789 个平台模块条目无
  公式覆盖缺口，`0x8F000002` 外 106 个可由当前响应直接计算，另 1 个需要显式
  `03022123` 回执。
- 公式失败的影响范围限定在对应 selector/record；后续记录仍可被正常裁决。
- 新增/变更公式时需要重新运行 `tools/build-ident-rules.py`、
  `tools/calc-so-oracle.py`（有 Unicorn 时）与
  `node tools/verify-calc-formula-vm.mjs`。
- 本决策不改变真实写入发布闸；`Coder.writeRelease=false` 继续保持。

## 证据坐标

- `data/ident-rules.json`：`schemaVersion=4`，107 个公式条目，含 `origin` 或
  `dispatchOrigin` 与 `vm`。
- `tools/calc-formula-so-vectors.json`：30 条表达式、32 条覆盖 `0x7F` 跳转表全部
  28 分支的向量、6 条 `0x8F000001`、3 条 MD5 向量；记录 4 个 SO 的 SHA-256、
  大小和原始字节。
- `tools/calc-so-oracle.py`、`tools/verify-calc-formula-vm.mjs`。
- `tools/ident-rules-stats.json`：`formulaCoverage.moduleEntries=789`、
  `affectedModuleEntries=0`、`formulaRuntimeDependencies=[0x8F000002]`。

## 关联 ADR

- ADR 0012：证据未决项的隔离与 fail-closed 原则。
- ADR 0013：数据类型/公式能力须按真实消费者声明；本 ADR 将其细分为
  `codecSupported` 与 `identityRuleSupported`。
- ADR 0015：运行时变体证明仍要求当前 DSN 首命中与关系图闭合。
