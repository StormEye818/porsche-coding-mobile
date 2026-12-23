# 431 DSN 字节字段身份规则的原始语义与 #33

## 结论

#33 不是 DSN 缺少规则，也不是 `42 10` / `01 00` 无法解释。431 原始包已经给出精确映射：

- 9X1 `Getriebesteuerung_PDK`：`1A9F` 的 16 位字节字段 `42 10` → `PDK_A3_ohne_Quersperre`；
- 9X1 `Waehlhebel`：`1A9F` 的 16 位字节字段 `01 00` → `WH`。

缺陷在消费端表示形式：JS 值解码返回字节数组 `[0x42,0x10]`，后续却与 DSN 规则字符串
`"0x42 10"` 比较；`String([66,16]) === "66,16"`，因此必然 `unresolved/no-match`。

## DSN 原始字节

`decoded/DSN.BIN` SHA-256：
`55e87f5aee37ac5e6a2566434c3e78b3cd3ce1fda86ce70fe9fda981d802291f`，
与 `data/ident-rules.json.sourceSha256` 一致。

### Tiptronic `0x0e02`

- `9X1` 平台模块表中的 `Getriebesteuerung_PDK` 指向物理记录 `0x1EC75`。
- selector：`1A9F`，名称 `ASAMODXFileVersi_Version`，`byteOffset=1`、`bitOffset=0`、
  `formulaId=0x8000056E`。
- 变体顺序：`PDK`、`PDK_918S`、`PDK_A2`、`PDK_A2_ohne_Quersperre`、`PDK_A3`、
  `PDK_A3_ohne_Quersperre`、`PDK_A4`、`PDK_ohne_Quersperre`、`PDK_unprogrammiert`、`PDK_A5_CS`。
- `PDK_A3_ohne_Quersperre` 的 `setPtr=0x1EE6D`：u16 count=`1`，首项 u16 length=`0x33`，
  原始内容为 `30 78 34 32 20 31 30 00…`，即 `"0x42 10" + NUL + 零填充`。

### 选档杆 `0x0e44`

- `Waehlhebel` 指向物理记录 `0x23223`，selector 同为 `1A9F / byteOffset=1 / formula=0x8000056E`。
- 变体顺序：`WH`（`0x01 00`）、`WH_918S`（`0x02 00`）、`WH_unprogrammiert`（`0xFF FF`）。
- `WH` 的 `setPtr=0x2327A`：u16 count=`1`，首项 u16 length=`0x33`，
  原始内容为 `"0x01 00" + NUL + 零填充`。

## 原始 CALC 机器码回放

- `libPORSCHE_CALC.so` SHA-256：
  `40a4bf4ebff5da4f5d3093e469287881a1aee876b483416ef0bdc8d9e8edc543`。
- `EXPRESS.GAG` 公式 `0x8000056E` 的正文：
  `IDENTICAL:Standar,BitMask=0,BaseDataType=A_BYTEFIELD,BitLength=16,Encoding=Undefined,HighLow=1,Radix=10,DataType=A_BYTEFIELD,Precision=null;`。
- `tools/calc-so-oracle.py` 在 Unicorn 中调用原始导出函数
  `_Z12GetIDENTICALSsPhiRSsii @ 0x27090`。公式串和返回用的 `std::string` 对象由包内
  构造函数 `0xC689C` 建立；输入为正响应去掉响应 SID 后的 `[1A9F 回显][数据]`，
  `byteOffset=1`、`bitOffset=0`。
- 回放结果写入 `tools/calc-formula-so-vectors.json.identicalBytefield`：

| 去掉正响应 SID 后的输入 | 原始 GetIDENTICAL 返回值 |
|---|---|
| `9F 42 10` | `0x42 10` |
| `9F 01 00` | `0x01 00` |
| `9F 40 00` | `0x40 00` |
| `9F 41 10` | `0x41 10` |
| `9F 02 00` | `0x02 00` |
| `9F FF FF` | `0xFF FF` |

原始函数输出大写十六进制、仅首字节带 `0x` 前缀、字节间一个空格；DSN 值集保存的正是该文本。
原始二进制也含对应格式串 `0x%s`、`%02X`、` %02X`。

## 修复边界

- `src/identity-rules.js` 仅在已验证的布局
  `IDENTICAL / A_BYTEFIELD→A_BYTEFIELD / 16 bit / HighLow=1 / 两字节` 上，将解码结果表示为
  `0xHH HH`，再进入原有 `ruleMatches`；不改变规则、变体顺序、首命中语义或公式。
- 24 bit 等未回放证明的字节布局继续保留原始数组，不会猜测格式或误命中文本规则。
- 修复同样覆盖 DSN 中其余同布局记录：TVTuner、ASK、CDR31、Waehlhebel/PDK 等共 15 个物理记录；
  不影响 `CALC_EXPRESSION`、`CALC_SYSP_*`、字符串和数值 selector。
- `tools/verify-issue33-pdk-identity.mjs` 固定六条原始机器码向量、两条 DSN 原始规则、
  两个实车响应的精确命中与单字节负变异，并接入 `npm test`。

## 实车证据状态

2026-12-23 的旧 APK 实车日志已经证明两个地址真实返回 `5A 9F 42 10` 与 `5A 9F 01 00`；
当时因上述表示缺陷显示 `unresolved/no-match`。修复已通过完整 `npm test` 并构建新 APK：
SHA-256 `31223f59cc652cab28afc79a45521d0270a3c13bc025f092756c3bd2bd8114c2`，
包内 bundle SHA-256 `1e0c6a15b1f24769be7d5ef16b77e3791060f3b6426593dd636b3bce1074c6fc`。
新 APK 随后在 981 Cayman 实车上只读复验通过：Tiptronic 精确命中
`PDK_A3_ohne_Quersperre`（规则 `0x42 10`、记录 `0x1EC75`），选档杆精确命中 `WH`
（规则 `0x01 00`、记录 `0x23223`），两模块均显示使用已选变体。现场材料见
[`#33 PDK 变体身份实车验收`](../realcar/2026-12-23-issue33-pdk-identity-accept.md)。
