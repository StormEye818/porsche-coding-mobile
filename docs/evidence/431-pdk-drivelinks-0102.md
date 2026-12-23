# 431 PDK / 选档杆 DRIVELINKS 0x0102 块证据（#31）

## 结论

`0x0e02`（Getriebesteuerung_PDK）与 `0x0e44`（Waehlhebel）并非缺少
DRIVELINKS 绑定行。431 原始解密文件中两类数据都存在：

- 目录项指向各自的 blockKey 表；
- blockKey 条目指向 magic 为 `0x0102` 的 addrBlock；
- 每个 addrBlock 含 2 行，请求键分别是 `0x00000192` 与 `0x00000196`；
- 原厂 `Xml_GetDriveLinksAddress@libPORSCHE_FILE.so:0x18a0c` 只特判首字节
  `0x1D`，普通块不比较 magic，直接从 `addrBlock+4` 读取 count 与 11B 行。

#31 的根因是 `tools/export-drivelinks-v3.py` 自行把可接受 magic 限制为
`0x0304/0x0000`，把原包合法存在的 `0x0102` 块整块丢弃。修复按原厂行为
删除普通块 magic 白名单，保留 `0x1D` 特判与行 mode/指针边界；继续沿用
ADR 0018 / F-01 的请求键 roundtrip 证明；不需要新增“无请求键只读 observed”ADR。

## 原始文件身份

- `PORSCHE_DRIVELINKS.BIN`：118,172 字节，
  SHA-256 `439236a5488083f7a6f11f0b2709b3fa2eda1670ada5d02349e77ab859a3b8a8`。
- `libPORSCHE_FILE.so`：
  SHA-256 `80a4e5692adefa90a6bbf210bd6b9d5715eeb6410f3ee34f3bc25994e148bbab`。

## 目录与块字节

目录项：

- `0x0e02`：文件偏移 `0x0460`，blockOffset `0x146c`；
- `0x0e44`：文件偏移 `0x0468`，blockOffset `0x1497`。

`0x0e02` 的 blockKey 表从 `0x146c` 开始，count=7，blockKey
`0x0275–0x027b`，七项全部指向 addrBlock `0x14a70`：

```text
0x146c: 07 75 02 70 4a 01 00 76 02 70 4a 01 00 ...
```

`0x0e44` 的 blockKey 表从 `0x1497` 开始，count=2，blockKey
`0x4462–0x4463`，两项全部指向 addrBlock `0x14ad0`：

```text
0x1497: 02 62 44 d0 4a 01 00 63 44 d0 4a 01 00
```

两个 addrBlock 的普通 6B 块头与两行：

```text
0x14a70: 50 02 02 01 02 00 01 92 01 00 00 8c 4a 01 00 10 10
                             ^ idx=1  A=0x00000192  B=0x00014a8c  C=0x1010
0x14a81:                   02 96 01 00 00 bc 4a 01 00 10 10
                             ^ idx=2  A=0x00000196  B=0x00014abc  C=0x1010

0x14ad0: 37 02 02 01 02 00 01 92 01 00 00 ec 4a 01 00 10 10
0x14ae1:                   02 96 01 00 00 1c 4b 01 00 10 10
```

- 块头：`[u16 grp][u16 magic=0x0102][u16 count=2]`；
- 行：`[u8 idx][u32 A][u32 B][u16 C]`，即 v3 导出器的
  `idx/internal+flags/cmdptr/mode` 布局；
- A 是绑定入参/请求键；两行 flags=0，低 16 位必须按显式请求键补成
  `0x00300192/0x00300196`，不能当 CAN。

记录指针也逐字节落在合法记录头：

- `0x0e02` 行 1 → `0x14a8c`：`10 10 05 00`（mode 0x1010, n=0）；
- `0x0e02` 行 2 → `0x14abc`：`00 10 00 00`（mode 0x1000, n=0）；
- `0x0e44` 行 1 → `0x14aec`：`10 10 05 00`；
- `0x0e44` 行 2 → `0x14b1c`：`00 10 00 00`。

## 原厂解析器证据

`libPORSCHE_FILE.so!Xml_GetDriveLinksAddress @ 0x18a0c`：

```text
0x18a6c  ldrb r0, [TOKEN+0x360950]   ; 取 addrBlock 首字节
0x18a74  cmp  r0, #0x1d              ; 仅特判 0x1D state 头
0x18a76  bne  0x18a9c                ; 普通块不存在 magic 分支
0x18a70  add  r6, r8, #4             ; 非 0x1D：count 位于 addrBlock+4
...
0x18af0  r1 = r6-8                   ; 行内 A
0x18afc  r1 = r6-4                   ; 行内 B
0x18b0c  r1 = r6                     ; 行内 C
0x18b1c  r6 += 0xb                   ; 每行 11B
```

原厂没有“magic 必须是 0x0304/0x0000”这一判断。`0x0102` 是合法普通块头。

## 生成数据修复

- `tools/export-drivelinks-v3.py`：删除普通块 magic 白名单，与
  `Xml_GetDriveLinksAddress` 的普通块分支一致；并加入 `0x0E02/0x0E44` 锚点；
- `data/drivelinks-v3.json`：
  - 行 10,567→10,612；
  - 唯一行 3,008→3,015；
  - 记录 1,091→1,098；
  - `0x0e02`：7 blocks / 14 rows，请求键 `0x00000192/0x00000196`；
  - `0x0e44`：2 blocks / 4 rows，请求键相同；
  - 同批补回 `0x0c02/0x0c44/0x0d02/0x0d44` 的 0x0102 块。
- `data/bind-plan.json`：
  - `0x0e02`：CAN `0x071E/0x0788`（SYS_DATA `0x12AE8`），
    requestKeys `0x00000192/0x00000196`，blockOff `0x14a70`；
  - `0x0e44`：CAN `0x0753/0x07BD`（SYS_DATA `0x128E4`），
    requestKeys `0x00000192/0x00000196`，blockOff `0x14ad0`；
  - 当前 bind-plan sysId 623→625；静态真值 sysId 408→410；
    gen<0x14 真值配对 302→304，其中 rx≠+8 281→283；172→0 不变。
  - P1-03 高风险 sysId 130→132；runtime 114→116，fail-closed
    隔离保持 16，未处置 0。
  - 新增进入 bind-plan 的 sysId 是 `0x0d02/0x0d44`；
    新增进入高风险集的是 `0x0c02/0x0c44`，均由同批
    `0x0102` 块恢复后出现完整静态映射，不使用派生候选充数。

## F-01 与写安全边界

- `canonicalRequestKey({kind:'request-key', value:'0x00000192'})` 得
  `0x00300192`，`0x196` 同；
- 裸 CAN `0x071E/0x0753` 仍不能作为请求键；
- 运行时仍必须实际发 `221409` 并收到 `frameId == rx`，再由
  `confirmAdapterRequestKey()` 建立 adapter proof；
- 不开放 native 冒充、不做无条件直绑，也不改变三个写发布开关；
- 因为包内已闭合请求键，不需要新增 ADR；继续适用 ADR 0018。

## 门禁

- `node tools/verify-pdk-drivelinks-blocks.mjs`：30/30；
- `verify-bindplan-runtime-contract`：27/27；
- `verify-align431-static-truth`：21/21；
- `verify-align431-qa`：17/17（含两次完整 audit sha256 稳定）；
- `verify-u2-numbers`：数字 diff=0；
- `verify-request-key-binding`：25/25；
- 最终 `NODE_OPTIONS='' npm test`：退出码 0；
- 无请求键的 `0x1408` 继续保留 `requestKey:null` fail-closed 行。

## APK 产物

- 路径：`android/app/build/outputs/apk/debug/app-debug.apk`；
- 大小：161,622,425 字节；
- APK SHA-256：`1b0c7a524a0e2b90656941bdd80dea48ce607e93e797e27c49a13d3822c51dd6`；
- `www` / Android / iOS 三端 `app.bundle.js` SHA-256 均为
  `c2f212b32860ec4f5dd92d558be4a1ed3fba8573050d669aa68d8e3e078eed1b`。

## 仍待实车

当前尚未用新 APK 在 981/982 Cayman PDK 上验证 Tiptronic 与选档杆。
新包应分别向 `0x71E/0x788` 与 `0x753/0x7BD` 实际发送 `221409`：

- 有正确回帧：按 F-01 建立只读 adapter proof，继续身份裁决；
- 实际 NO DATA：才能进入 ECU 无应答/模块未装备的后续判断；
- 若 `221409` 有回帧但请求键或身份证明失败，继续保持 fail-closed。
