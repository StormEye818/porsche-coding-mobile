# 431 身份规则消费端复核（#13 / #20）

- 日期：2026-12-21
- 目的：闭合 431 身份规则消费端的剩余语义：`IDENTICAL:MinMax` 变长文本、平台/模块记录选择、变体首命中、`MinStr`/`CmpVeInfo`，以及 DSN 三个身份锚点的原始字节。
- 范围：只读复核原始 431 产物；不修改 `02-431-original`，不在本任务修改生产运行时协议代码。

## 0. 输入文件与坐标口径

### 0.1 文件哈希（SHA-256）

| 文件 | SHA-256 |
|---|---|
| `libPORSCHE_CALC.so` | `40a4bf4ebff5da4f5d3093e469287881a1aee876b483416ef0bdc8d9e8edc543` |
| `libPORSCHE_SYSP.so` | `a1e81fe9ade6f9a016d997988568253d92f778e9b0a43822da8e98b1af6082ca` |
| `DSN.BIN` | `55e87f5aee37ac5e6a2566434c3e78b3cd3ce1fda86ce70fe9fda981d802291f` |
| `GAG_EXPRESS.GAG.bin` | `62fc3b7ee38ecf51d45493aab37e09722a83761ce5b129a48e5774217496ca2b` |

补充容器：`PORSCHE_CN.GGP` = `7caf1c27e475511e4a75db8fe92008684f5632eeb9fbb4484cbc16fa0eec7de3`；
`package_ir.formula_definition()` 从该容器的 `EXPRESS.GAG` 成员解析公式文本；
`GAG_EXPRESS.GAG.bin` 是同一成员的提取副本（仍需 `gag_codec` 去壳解码）。

实测命令：

```bash
cd ../02-431-original
shasum -a 256 \
  porche-v24.58/V24.58/libPORSCHE_CALC.so \
  porche-v24.58/V24.58/libPORSCHE_SYSP.so \
  decoded/DSN.BIN decoded/GAG_EXPRESS.GAG.bin \
  porche-v24.58/V24.58/PORSCHE_CN.GGP
```

### 0.2 地址口径（ELF VA 与 REA/Ghidra 地址）

本文以下函数地址一律使用 **ELF 虚拟地址（ELF VA）**，与 `nm -D` 和
`tools/disasm-elf.py` 实测一致。

REA/Ghidra 会话把同一个 ELF 以 `image_base = 0x10000` 加载（`mcp__rea__list_segments`
可见 `image_base="0x10000"`），因此同一函数在 REA 中的地址是 **ELF VA + 0x10000**：

```text
SYSP GetInfoFromBvAdd:  ELF VA 0x2C018  ↔  REA 0x3C018
SYSP GetInfoFromModeAdd: ELF VA 0x2C430 ↔  REA 0x3C430
CALC GetIDENTICAL:      ELF VA 0x27090  ↔  REA 0x37090
```

已用字节互证：`nm -D` 给出 SYSP `_Z16GetInfoFromBvAdd...` 为 `0x2c018`，文件在 VA
`0x2c018` 的字节是 `2de9f04f...`，而 REA `read_bytes(0x3c018)` 返回的也正是
`2de9f04f...`；REA `read_bytes(0x2c018)` 返回的是别的代码（`41f66210...`）。
**实施计划中 `0x2b4b0/0x2bdf4/0x2bfaa/0x2c018/0x2c430` 和 CALC `0x23f88` 是正确的
ELF VA，不需要改成 `0x3...`。**

### 0.3 目标函数（`nm -D` 实测）

| 库 | 符号（`nm -D` / `c++filt`） | ELF VA | REA 地址 |
|---|---|---|---|
| CALC | `ResultCalcFromOdxScript` | `0x23F88` | `0x33F88` |
| CALC | `GetIDENTICAL(std::string, unsigned char*, int, std::string&, int, int)` / `_Z12GetIDENTICALSsPhiRSsii` | `0x27090` | `0x37090` |
| SYSP | `GetCalcFormSidPid` / `_Z17GetCalcFormSidPid...` | `0x2B4B0` | `0x3B4B0` |
| SYSP | `MinStr` / `_Z6MinStr...` | `0x2BDF4` | `0x3BDF4` |
| SYSP | `CmpVeInfo` / `_Z9CmpVeInfo...` | `0x2BFAA` | `0x3BFAA` |
| SYSP | `GetInfoFromBvAdd` / `_Z16GetInfoFromBvAdd...` | `0x2C018` | `0x3C018` |
| SYSP | `GetInfoFromModeAdd` / `_Z18GetInfoFromModeAdd...` | `0x2C430` | `0x3C430` |
| SYSP | `GetOdxXmlDsnInfoEx` / `_Z18GetOdxXmlDsnInfoEx...`（模块记录调用方） | `0x2C644` | `0x3C644` |

CALC 其它 `GetIDENTICAL*` 导出（本次未走到的重载）：

```text
0x2E8B0 _Z13GetIDENTICALXSsSs
0x2EF44 _Z15GetIDENTICALAnsSsSsPhiiiRSs
0x302D4 _Z20GetIDENTICALAnsE1McrSsSsRSs
0x30FA0 _Z17GetIDENTICALInforSsRSsS_RiS0_S0_S_i
0x36900 _Z21GetIDENTICALInputInfoSsRSsSsi
```

复核命令：

```bash
cd ../02-431-original/porche-v24.58/V24.58
nm -D libPORSCHE_CALC.so | c++filt | grep -E 'GetIDENTICAL|ResultCalcFromOdxScript'
nm -D libPORSCHE_SYSP.so | c++filt | grep -E 'GetInfoFromBvAdd|GetInfoFromModeAdd|GetCalcFormSidPid|MinStr|CmpVeInfo|GetOdxXmlDsnInfoEx'

cd ../../../01-repo
python3 tools/disasm-elf.py ../02-431-original/porche-v24.58/V24.58/libPORSCHE_CALC.so 0x23f88 4
python3 tools/disasm-elf.py ../02-431-original/porche-v24.58/V24.58/libPORSCHE_CALC.so 0x27090 4
python3 tools/disasm-elf.py ../02-431-original/porche-v24.58/V24.58/libPORSCHE_SYSP.so 0x2c018 4
python3 tools/disasm-elf.py ../02-431-original/porche-v24.58/V24.58/libPORSCHE_SYSP.so 0x2c430 4
```

## 1. CALC：`IDENTICAL:MinMax` 变长字符串消费路径

### 1.1 调用链

```text
SYSP GetInfoFromBvAdd (ELF 0x2C018)
  └─ 对每个 selector 调用 GetCalcFormSidPid (SYSP 0x2B4B0)
       ├─ 用 (SID + DID/LID) & 0xFFFF 查 response map
       ├─ LoadScript(EXPRESS.GAG, formulaId) → 公式文本
       └─ formulaId 高字节非 0 → ResultCalcFromOdxScript (CALC 0x23F88)
            └─ IDENTICAL: → GetIDENTICAL (CALC 0x27090)
                 └─ LengthInfo=MinMax → MaxLength/MinLength/Termination 分支
                      └─ 得到 bitLength = len * 8 → GetX_Modify(..., byteOffset, bitOffset, buf)
```

反编依据：

- `GetCalcFormSidPid` 在 `0x2B4B0` 先计算 `(selector.sid + selector.did) & 0xFFFF`
  （汇编 `adds r0, r4, r5; uxth r0, r0`）作为 response map 键；对公式
  `0x80000819`（高字节 `0x80`）走 `LoadScript` + `ResultCalcFromOdxScript` 分支，
  传入 `responseBuf`、`responseLen`（`vector::end - begin`）、`byteOffset`、`bitOffset`。
- `ResultCalcFromOdxScript @0x23F88` 先执行 `if (responseLen < byteOffset) → 空结果`，
  然后按 `IDENTICAL:` 前缀分派到 `GetIDENTICAL`，参数保持不变。
- `GetIDENTICAL @0x27090` 从 `IDENTICAL:<LengthInfo>,...` 提取 `LengthInfo`；
  `LengthInfo == "MinMax"` 时进入变长分支。

### 1.2 公式 `0x80000819` 的源文本

`package_ir.formula_definition(0x80000819)` 解析出的 `sourceText`（来自
`PORSCHE_CN.GGP!EXPRESS.GAG`，与 `data/ident-rules.json` 一致）：

```text
IDENTICAL:MinMax,MinLength=5,BaseDataType=A_ASCIISTRING,MaxLength=26,BitMask=0,Encoding=ISO-8859-2,Termination=ZERO,Radix=10,DataType=A_UNICODE2STRING,Precision=null;
```

即 `MinLength=5`、`MaxLength=26`、`Termination=ZERO`。

复核命令：

```bash
python3 - <<'EOF'
import sys
sys.path.insert(0, 'tools')
from package_ir import formula_definition
f = formula_definition(0x80000819)
print(f['sourceText'])
print({k: f[k] for k in ('kind', 'lengthInfo', 'minLength', 'maxLength', 'termination')})
EOF
```

### 1.3 MinMax/ZERO 分支的逐句语义

Ghidra 化简后的关键控制流（`param_6 = byteOffset`，`param_4 = responseLen`，
`param_3 = responseBuf`，`DAT_001060c5 = "ZERO"`）：

```c
lVar3 = strtol(MaxLength);
lVar4 = strtol(MinLength);
if (lVar4 + byteOffset <= responseLen) {
    if (responseLen <= lVar3 + byteOffset)
        lVar3 = responseLen - byteOffset;
    // 此时 lVar3 = min(MaxLength, responseLen - byteOffset)
    if (strcmp(Termination, "ZERO") == 0) {
        if (lVar3 < 1) {
            lVar3 = 0;
        } else {
            end = lVar3 + byteOffset;
            lVar3 = 0;
            do {
                if (responseBuf[byteOffset + lVar3] == 0) break;
                lVar3++;
            } while (byteOffset + lVar3 < end);
        }
    }
    bitLength = lVar3 << 3;
    // GetX_Modify(bitLength, byteOffset, bitOffset, responseBuf)
} else {
    // 输出空串（失败）
}
```

逐项结论：

1. **字段起点**：从 `responseBuf[byteOffset]` 开始；`byteOffset` 同时传给
   `GetX_Modify` 做位提取。若 `responseLen < byteOffset`，`ResultCalcFromOdxScript`
   直接返回空结果。
2. **结尾 NUL 是否计入长度**：**不包含**。`Termination=ZERO` 时扫描到第一个 `0x00`
   即 `break`，循环变量停在 NUL 的下标上，`bitLength = 下标 * 8`。
3. **超过 `MaxLength`**：**截断到 `MaxLength`，不拒绝**。当
   `responseLen > MaxLength + byteOffset` 时 `lVar3` 保持为 `MaxLength`。
4. **缺少 NUL 但响应在 MaxLength 内结束**：只要 `MinLength + byteOffset <= responseLen`，
   扫描到 `min(MaxLength, responseLen - byteOffset)` 后正常退出，**接受全部可用字节**；
   没有“必须有 NUL”的检查。
5. **非 ZERO termination**：例如公式表中实际存在的 `END-OF-PDU`，只跳过 NUL 扫描；
   长度直接等于 `min(MaxLength, responseLen - byteOffset)`。
6. **`MinLength` 的位置**：只在扫描前检查可用字节数
   `MinLength + byteOffset <= responseLen`；若 ZERO 扫描在更早位置遇到 NUL，
   **不会**再要求 `lVar3 >= MinLength`。

### 1.4 与当前运行时实现的差异（供后续任务）

本次只做证据复核，不修改运行时；以下差异需由后续身份规则任务消费：

- `src/identity-rules.js` 目前对 ZERO termination 使用 `zeroAt + 1`（**把 NUL 计入长度**），
  而 431 使用 `zeroAt`（**不含 NUL**）。对实车 PASM `PASM\0` 样本，`decodePhysical`
  两种长度都会输出字符串 `"PASM"`，因此实车测试目前看不出差异，但位宽分别是
  40 bit（现状）和 32 bit（431）。
- 当前实现在 `length < minLength` 时失败；431 只在扫描前检查
  `responseLen - byteOffset >= MinLength`，NUL 提前出现时不会二次拒绝。
- 当前实现“没有 NUL 则取 tail 长度再截断到 MaxLength”与 431 的缺 NUL 分支一致，
  非 ZERO termination 的 `min(tail.length, MaxLength)` 也与 431 一致；
  需要对齐的是 ZERO 分支的 NUL 计数与 `MinLength` 后置检查。

## 2. SYSP：平台/模块、变体与规则消费顺序

### 2.1 平台与模块记录选择（`GetOdxXmlDsnInfoEx`，ELF 0x2C644）

`GetOdxXmlDsnInfoEx` 是当前 SYSP 中 `GetInfoFromBvAdd` 的直接调用方：

1. 打开 `DSN.BIN`，读取文件头 `u8` 平台索引条数；每条平台索引行为
   `[u8 id][u16 nameLen][name + NUL][u32 payloadOff]`。
   用 TOKEN 的 byte `0x2`（汇编 `ldrb [r4,#0x2]`）匹配平台 id，命中后取
   `payloadOff`；`local_44c == 0` 时直接终止。
2. 从 `payloadOff` 逐行读模块表，直到某行的首字节为 `0xFF`：

   ```text
   [u8 b0][u8 b1][u8 b2][u16 nameLen][name + NUL][u32 recPtr]
   ```

   以 TOKEN 的 byte `0x24`（汇编 `ldrb [r4,#0x24]`）匹配 `b2`，再用
   `b0/b1` 与 TOKEN 的 `param_2` / byte `0x63D` 做附加过滤；匹配行按**物理读取
   顺序**插入 `multimap<uchar, map<string,int>>`（键为 `b2`，值为
   `{moduleName → recPtr}`，一行一个节点）。
3. 对候选节点顺序遍历，逐个调用
   `GetInfoFromBvAdd(file, responseMap, recPtr, &variantName, &dsnText)`
   （REA 0x3CABA，`blx` 到 thunk `0x28340`）；若返回值等于 1，立即把
   模块名和变体名拼入输出并跳出循环；否则取下一个候选。全部不命中时走
   `_BaseSys` 兜底路径。

由此：平台行由 TOKEN 平台 id 选择；模块候选来自 DSN 该平台的物理模块表行；
模块层面也是**首个 `GetInfoFromBvAdd == 1` 的候选胜出**，后面的候选不再尝试。

> 注：候选集合是 libstdc++ 红黑树 `multimap`，等键（同一 `b2`）节点通过
> `_M_insert_equal` 插入并在遍历中按中序后继（`FUN_0005425c`）访问；
> 在当前 libstdc++ 实现下等键保持插入顺序，因此等于 DSN 物理行序。

### 2.2 变体顺序与首命中（`GetInfoFromBvAdd`，ELF 0x2C018）

`GetInfoFromBvAdd` 返回 `int`（0/1）：

1. 清空输出字符串，读取 `u8 selectorCount`，逐条读取 selector 记录：
   `[u16 nameLen][name][u16 SID][u16 DID/LID][u16 byteOffset][u8 bitOffset][u32 formulaId]`；
   每条调用 `GetCalcFormSidPid`，把结果字符串压入 `selectorValues`。
2. 接着读取 `u8 variantCount`，逐条读取变体记录：
   `[u16 nameLen][name][u32 setPtr]`。
3. 按变体在文件中的顺序逐个调用
   `GetInfoFromModeAdd(file, setPtr, selectorValues, &expected)`
   （REA 0x3C290）；汇编在 0x3C2B6 比较返回值 `cmp r4,#1`，等于 1 时在
   0x3C2DA 把当前变体名复制到输出，并在 0x3C2EE 把结果置 1，随后直接
   跳到函数收尾，**不再读取/评估后续变体**。
4. 全部变体不命中则返回 0；首个命中返回 1。因此同一输入命中多个变体时，
   431 只消费 DSN 物理顺序中的第一个，**不存在**“命中多个变体 → ambiguous”的路径。

### 2.3 值集规则顺序（`GetInfoFromModeAdd`，ELF 0x2C430）

- 在 `setPtr` 处读取 `u16 ruleCount`，随后按顺序读取 `ruleCount` 个
  `0x33` 字节值集项（每项 `u16 0x33` + `0x33` 字节字符串）。
- 每条规则依次执行：
  1. `MinStr(rule, selectorValues)` → 期望向量 `expected`；
  2. `CmpVeInfo(selectorValues, expected)`；
  3. 返回 1 时立即 `break`，返回 0 继续下一条。
- 汇编把比较结果放在 `r11`（初始 0），循环结束/命中后在 0x3C560 返回 `r11`：
  命中任一规则返回 1，否则返回 0。
- 因此值集内部也是**首条命中即停止**；匹配结果是布尔值，规则顺序不改变“命中”
  结论，但决定是否继续评估后续规则（跳过后续规则的副作用/越界风险）。

### 2.4 `MinStr` 与 `CmpVeInfo` 的精确语义

`MinStr`（ELF 0x2BDF4）：

- selector 向量为空或规则为空时输出空向量（随后 `CmpVeInfo` 必然失败）。
- 逐字符扫描规则，遇到 `#` 时把当前缓冲作为一段：
  - 缓冲非空：**原样保留为字面量**（大小写、空格、`ja`/`nein` 都原样保留，不做归一化）；
  - 缓冲为空：把**同序 selector 值**（当前 selector 索引）压入期望向量；
  - 每个 `#` 都把 selector 索引 +1，并清空缓冲；
  - 循环结束后，只有非空尾缓冲才追加为最后一段。
- **重要边界**：规则以 `#` 结尾时，末尾空段不会生成期望元素（例如
  `"A#B#"` → `["A", "B"]`，不是 `["A", "B", ""]`）。DSN 中实际有 46 条
  尾随 `#` 规则，其中 11 条的 selector 数 ≤2；例如 `0x48F20` /
  `Lenkstockschalter2_A2` 只有 1 个 selector，规则 `"Lenks.Modul  #"`，
  `MinStr` 得到 `["Lenks.Modul  "]`。
- `#` 数量多于 selector 数量时 `MinStr` 没有边界检查（会越界读取）；
  当前全量 DSN 9031 条规则中 `#` 数量均不超过该记录 selector 数（无样本触发）。

`CmpVeInfo`（ELF 0x2BFAA）：

- 期望向量为空 → 返回 0；
- 期望长度 > 实际长度 → 返回 0；
- 逐个元素比较：长度相等且 `memcmp` 相等（**精确、大小写敏感、不做 trim/子串匹配**）；
- 只比较实际向量的前缀部分，全部相等返回 1。即：
  `expected` 非空、`expected.length <= actual.length`、且每个 `expected[i]` 与
  `actual[i]` 完全相等。

> 当前 `src/identity-rules.js` 的 `splitRuleFields` 保留尾随空段，并用
> `actual[index]` 取代空段；对 `"Lenks.Modul  #"` 会得到 2 段并要求
> `actual[1]`，与 431 的 `MinStr` 首段字面量语义不同。这是后续身份规则任务
> 必须对齐的真实边界（当前 11 条尾随 `#` 且 selector ≤2 的记录会受影响）。

## 3. DSN 原始字节锚点

### 3.1 平台索引与模块表

`DSN.BIN` 中平台索引有两条 `9x1` 记录（id 不同、payload 相同）：

| 平台索引偏移 | id | name | payloadOff |
|---|---|---|---|
| `0x7A` | `0x0D` | `9x1` | `0x19B8C` |
| `0x85` | `0x0E` | `9x1` | `0x19B8C` |

`0x19B8C` 的模块表共 63 行，`0xFF` 哨兵位于 `0x1A165`。三个锚点模块行的原始字节：

```text
DME_BDE_Continental @0x19D09:
  00 00 01 14 00 44 4D 45 5F 42 44 45 5F 43 6F 6E 74 69 6E 65 6E 74 61 6C 00 7E D7 01 00
  → b2=0x01, recPtr=0x1D77E

PASM_PADM @0x19E37:
  00 00 13 0A 00 50 41 53 4D 5F 50 41 44 4D 00 9D 04 02 00
  → b2=0x13, recPtr=0x2049D

Steering_Control_Unit @0x19F3C:
  00 00 45 16 00 53 74 65 65 72 69 6E 67 5F 43 6F 6E 74 72 6F 6C 5F 55 6E 69 74 00 C3 1F 02 00
  → b2=0x45, recPtr=0x21FC3
```

### 3.2 三个锚点复算结果

| 平台/模块 | 记录 recPtr | 变体 / setPtr | 值集原始项（`u16 0x33` + 0x33 字节） | 规则 |
|---|---|---|---|---|
| `9X1/Steering_Control_Unit` | `0x21FC3`（3 个 selector，6 个变体） | `EPS_A2_3` / `0x22177`（count=1） | item @`0x2217B`: `33 00` + `_EPS_#000005#nein\0` + 零填充 | `_EPS_#000005#nein` |
| `9X1/PASM_PADM` | `0x2049D`（4 个 selector，10 个变体） | `PASM_9x1_a2_1` / `0x2072C`（count=1） | item @`0x20730`: `33 00` + `000003#PASM\0` + 零填充 | `000003#PASM` |
| `9X1/DME_BDE_Continental` | `0x1D77E`（1 个 selector，30 个变体） | `SDI9_1_981_3_4L_EU5` / `0x1DC11`（count=1） | item @`0x1DC15`: `33 00` + `P200\0` + 零填充 | `P200` |

校验命令（只读，不写 `data/ident-rules.json` 或 `tools/ident-rules-stats.json`）：

```bash
cd 01-repo
python3 tools/build-ident-rules.py --verify-anchor-only
node tools/verify-issue13-rules.mjs
```

本次实测输出：

```text
PASS 9X1/Steering_Control_Unit -> 0x21FC3 / EPS_A2_3 -> 0x22177 -> '_EPS_#000005#nein' (item @0x2217B)
PASS 9X1/PASM_PADM -> 0x2049D / PASM_9x1_a2_1 -> 0x2072C -> '000003#PASM' (item @0x20730)
PASS 9X1/DME_BDE_Continental -> 0x1D77E / SDI9_1_981_3_4L_EU5 -> 0x1DC11 -> 'P200' (item @0x1DC15)
EXIT=0

===== Issue #13 identity rules: 52 passed / 0 failed =====
```

`--verify-anchor-only` 仅读取 `DSN.BIN` 并解析原始字节，不调用写文件路径；
运行后 `git status --short` 中不会出现 `data/ident-rules.json` 或
`tools/ident-rules-stats.json` 的变化。

## 4. 结论分级

### 4.1 431 二进制直接证明

- `GetCalcFormSidPid` 以 `(SID + DID/LID) & 0xFFFF` 查 response map；
  `formulaId` 高字节非 0 时加载 `EXPRESS.GAG` 公式文本并调用
  `ResultCalcFromOdxScript`（`0x80000819` 走该路径）。
- `ResultCalcFromOdxScript` 先拒绝 `responseLen < byteOffset`；`IDENTICAL:`
  分派到 `_Z12GetIDENTICALSsPhiRSsii`。
- `GetIDENTICAL` 的 MinMax 分支：
  `responseLen >= byteOffset + MinLength` 才继续；长度为
  `min(MaxLength, responseLen - byteOffset)`；`Termination=ZERO` 时扫描首个
  NUL 且**不含 NUL**；非 ZERO 时跳过扫描；超过 `MaxLength` 截断而非拒绝；
  缺少 NUL 时接受可用字节；扫描后不二次要求 `>= MinLength`；最终长度乘 8 传给位提取。
- `GetOdxXmlDsnInfoEx` 按 TOKEN 平台 id 选择平台索引行，按 TOKEN 模块类别/过滤条件
  从该平台模块表收集候选，逐候选调用 `GetInfoFromBvAdd`，首次返回 1 即停止。
- `GetInfoFromBvAdd` 按 DSN 物理顺序读取变体，首次 `GetInfoFromModeAdd == 1` 即复制
  变体名并退出；后续变体不会被读取/评估，返回 1；无命中返回 0。
- `GetInfoFromModeAdd` 按值集顺序执行 `MinStr` + `CmpVeInfo`，首条命中即停止。
- `MinStr` 保留字面量、空段取同序 selector、每个 `#` 推进 selector 索引、尾随 `#`
  不产生空期望段。
- `CmpVeInfo` 是精确、大小写敏感的向量前缀比较：期望非空、期望长度不超过实际长度、
  逐元素长度和字节完全相等；不做子串/模糊匹配。

### 4.2 DSN/GAG 原始字节直接证明

- `DSN.BIN` 平台索引的 `9x1` 行（`0x7A`/`0x85`，payloadOff `0x19B8C`）与模块表
  物理行；三锚点模块行的字节、`recPtr`（`0x21FC3`、`0x2049D`、`0x1D77E`）
  逐字节一致。
- 三个记录中的变体名与 `setPtr`（`0x22177`、`0x2072C`、`0x1DC11`）以及值集首项
  `0x33` 字节原始载荷逐字节一致。
- `package_ir.formula_definition(0x80000819)` 从 `PORSCHE_CN.GGP!EXPRESS.GAG` 解析出
  `IDENTICAL:MinMax,MinLength=5,BaseDataType=A_ASCIISTRING,MaxLength=26,...,Termination=ZERO,...`，
  与上述二进制分支参数一致。

### 4.3 只有实车样本支持

- 981 PASM 实车 `22F19E` 返回 `62 F1 9E 50 41 53 4D 00`（`PASM\0`）、
  `22F1A2` 返回 `000003`，按 `000003#PASM` 命中 `PASM_9x1_a2_1`；431 的 MinMax/ZERO
  消费语义可以从这份响应推导出 `PASM`（长度 4），但**响应 map 的值如何构造**
  （由谁剥离 `62` 响应 SID、是否包含 DID 回显）不在本次 SYSP 消费端反编范围内，
  目前由实车日志与现有 `ARCH-身份规则模型` 的约定支持。
- 981 EPS 实车 `22F19E` → `_EPS_`、`22F1A2` → `000005`、`22F1DF` bit2=0 → `nein`
  命中 `EPS_A2_3`；981 DME KWP `1A9F` → `P200` 命中 `SDI9_1_981_3_4L_EU5`
  （见 `docs/realcar/2026-12-20-981-protocol-identity-accept.md`）。这些样本
  证明了选择的 selector 与期望规则一致，但不能替代 431 内部 map 构造代码。

### 4.4 仍未证明

- `GetOdxXmlDsnInfoEx` / `GetInfoFromBvAdd` 的 `response map` 由外部调用者构造；
  其键、值、是否剥离正响应 SID、超时/重试填充方式不在本次 SYSP 函数反编内。
- TOKEN 的 byte `0x2`（平台 id）、byte `0x24`（模块类别）、byte `0x63D` 和
  `param_2` 如何由车型/年款/模块表来源填充，未在本次反编中追踪；本次只证明了
  `GetOdxXmlDsnInfoEx` 内的比较与首命中逻辑。
- `multimap` 等键节点的顺序依赖 libstdc++ 的 `_M_insert_equal` + 中序后继实现；
  二进制证明了插入时点是 DSN 物理读取循环、遍历使用中序后继，未对其它 libstdc++
  版本做跨版本验证。
- `GetCalcFormSidPid` 的 `0x8F`/`0x7F`/`0xFF010001`/`0xFF010002` 特殊分支，
  以及其他 `GetIDENTICAL*` 重载和公式种类（非 MinMax 的 `Standar`、
  `LINEAR`/`TEXTTABLE` 等）不在本次锚点路径验证范围；特殊分支与 DSN 引用的
  CALC 表达式已在 §5（F-09/#26）补齐，其他未引用重载仍未覆盖。
- `MinStr` 在 `#` 数量大于 selector 数量时的行为（无边界检查）以及对空 selector
  向量的非法规则未在 DSN 样本中触发；运行时仍应 fail-closed，不能复现越界读取。

## 5. F-09/#26 公式 VM 补充（2026-12-22）

本节把上节“未覆盖特殊分支/公式种类”的剩余项按包内字节补齐：

- `libPORSCHE_SYSP.so:0x2B4B0` `GetCalcFormSidPid` 的实际分派先于
  `LoadScript`：`0x7F` → `GetSpeDsnCalcInfo @ 0x2B74C`（28 项跳转表
  `0x2B776`），`0x8F` → `GetSpeDsn1A87CalcInfo @ 0x2BAF8`，
  `0xFF010001/2` → `0x2B602/0x2B656` 独立分支。
- `0xFF010001` 复制 `byteOffset` 起至 NUL/`0xFF` 的响应片段，
  `GetSpeDsn @ libPORSCHE_READWRITE.so:0xF3BAC` 追加
  `libPORSCHE_READWRITE.so@0x21ADCA` 的 8 字节
  `5f 46 75 63 6b 55 73 61`，再经 `MyMd5DecryptString @ 0x1058BC` 输出大写 MD5。
- `0xFF010002` 原样复制 `byteOffset` 起 3 字节（`libPORSCHE_SYSP.so:0x2B656`）。
- `0x8F000001` 按 `GetSpeDsn1A87CalcInfo` 扫描 `06 50` / `0D 55` 标记并在未命中时按
  `response[6]` 选择 4 字节窗口，`FFFFFFFF` 特判为 `AAAA`。
- `0x8F000002` 读取 `response[19] & 8` 决定 `HSA`/`kein HSA`，并调用
  `libPORSCHE_COMM.so:0x13240` `PorscheSendCommandByIDEX`，命令字节
  `03 02 21 23` 位于 `libPORSCHE_SYSP.so@0x5721B`；只有回执 byte[3] 等于
  `0x18` 才得到 `Sondermodell`。该外部回执通过 VM 的 `runtimeCommands` 参数进入，
  不从既有响应猜测。
- 9 个无类型表达式通过 `ResultCalcFromScript @ libPORSCHE_CALC.so:0x20B88`
  在 Unicorn 中回放；`ASCII/HEX/x.bitN`、`HEX` 大小写、`(HEX)(...)` 写法与
  `x`/`x1` 字节索引均逐条对齐。
- `GetCalcFormSidPid` 在 `0x2B54E` 清零 0x200 字节暂存区；回放向量包含短响应
  读取，VM 在 512 字节内按零补齐，超出即失败关闭。
- 回放产物：`tools/calc-formula-so-vectors.json`（30 表达式 / 32 条覆盖全部 28 个
  `0x7F` 分支 / 6 个 `0x8F000001` / 3 个 MD5 向量），消费门禁：
  `node tools/verify-calc-formula-vm.mjs`。
- 107 个 DSN 引用公式的 `identityRuleSupported=true`，`789/789` 平台模块条目无
  公式缺口。`COMPUCODE/SPECALC/Formel96/FormelFloat` 在 EXPRESS 全表存在，
  但 DSN 引用集中为 0，不属于身份规则消费面；未来引用时 VM 保持 fail-closed 隔离。
