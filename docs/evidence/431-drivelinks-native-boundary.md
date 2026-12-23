# DriveLinks 原生遗留边界闭合（schemaVersion 5）

本文件关闭从零审计执行项 3 的离线取证。原始 BIN 仍是 `PORSCHE_DRIVELINKS.BIN`，118,172 字节，SHA-256 `439236a5488083f7a6f11f0b2709b3fa2eda1670ada5d02349e77ab859a3b8a8`；只以参考包字节和原生指令为依据。

## 原生块头：0x28D3 不是扩展头猜测

`libPORSCHE_FILE.so:Xml_GetDriveLinksAddress @ 0x18a0c`：

- `0x18a6c` 读取首字节并只与 `0x1D` 比较；`0x1D` 时在 `0x18a78..0x18a98` 保存 `+4` 的 state 并把后续偏移推进到 `+8`，普通块从 `+4` 开始。
- `0x18a9c..0x18ab4` 从当前偏移读 **1 字节行数**；`0x18ab8..0x18ac8` 把当前偏移 `+1` 交给 `Xml_GetSpecArray`；`0x18acc` 之后按该行数循环，每次读 11 字节行并从 `0x18b1c` 前进 `+0x0b`。
- `Xml_GetSpecArray @ 0x18348` 从源地址先读 1 字节候选数，再复制 count×4 字节，返回源地址 `+1+4×count`。
- 因而普通块的真实消费布局是 `[4B prefix][u8 rowCount][u8 candidateCount][candidateCount×u32][rowCount×11B]`。

`0x28D3` 原始字节在 `+4=0x14`、`+5=0x01`、`+6..9=00 EE 30 00`（u32 `0x003005EE`），原生读取得到 `rowCount=20`、`candidateCount=1`，候选数组后从 `0x28DD` 读 20 行至 `0x29AE`。这与指令路径逐项一致，故原 `inferred-layout` 降级撤销；两处目录引用（0x0B01 blockKey `0x017E/0x017F`）的 20 条唯一行进入 active，其记录均有效，绑定字段可参与 verified。

## 记录布局与行/记录 mode 分域

`libPORSCHE_FILE.so:Xml_GetDriveLinksData @ 0x18b74`：

- 入口从行给出的 `cmdptr` 读记录自己的 `u16 mode/tag/SpecArray`；`0x18c40` 起的分派对象是**记录 mode**。
- 记录 `0x1000` 在 SpecArray 后读 4×u32 四元组；记录 `0x1005` 读 u16 count 后读 count×u32。
- 记录 `0x1001/0x1002` 在 `0x18c56..0x18c6c` 读 `u16 count`，随后以固定 14 字节条目循环，直到 count 耗尽。长度由 count 决定，不以下一个 `cmdptr` 截断；原厂允许一个大记录覆盖后续记录的起始字节，每个 `cmdptr` 仍独立消费。
- 该函数没有把“行 mode”与“记录 mode”做相等比较。行 mode 与记录 mode 属于不同字段/枚举域；绑定模式、候选数 n 和载荷应按有效记录头读取，无效记录头才隔离。

修正后的唯一行状态：

| 状态 | 数量 | 含义 |
|---|---:|---|
| `verified` | 3,036 | active 行且记录 mode/SpecArray 头有效；包含行/记录 mode 相同或合法不同 |
| `invalid-record-header` | 27 | active 行但 `cmdptr` 指向的记录 mode 不属于原厂可分派值，保持 fail-closed |
| `placeholder-row` | 12 | 0xFFFF 占位，保持隔离 |

原 487 个 `ambiguous-mode-mismatch` 中，460 个唯一行有合法记录头并按记录自身 mode 恢复；27 个唯一行是 `0xFFFF` 非记录头，改列为 `invalid-record-header`。无剩余 `ambiguous` 或 `inferred`。

`0x1001/0x1002` 的 19 个唯一记录现保存 `countField` 与原始 `records14[]`（每项 14 字节），`decoder=count-u16-plus-records14`。0x1010 的 0x230 字节仍只保留原始模板，不宣称业务字段语义已解。

## 92 条旧 MAP 范围外目录项

旧 `DRIVELINKS-MAP.json` 是有限分析表，不是驱动器格式真值。原始 BIN 相对旧 MAP 的 92 条范围外目录项属于 35 个系统（0x05xx/0x06xx 为主），全部是普通块、无空块，共 1,021 行出现：1,015 个 active/verified，6 个 placeholder。它们在 schemaVersion 5 中已全部保留 owner、directoryOffset、blockKey、addrBlock、头和行；不因旧 MAP 未列而被删除。两条邻目录串读产生的 `0x0D02/0x7403` 仍只在 rejected diagnostics，不回到目录。

## 消费结果与边界

- `data/drivelinks-v3.json` 升为 `schemaVersion=5`：有效唯一行 3,063、行出现 10,715、占位唯一 12、inferred 0、有效记录 1,118。
- `data/bind-plan.json` 重新生成：29 个 ECU 的 `mode/n/requestKeys/bindDirect` 视图发生变化，全部来自有效记录或 0x28D3 已证行；`nMixed` 风险探针仍为 92，PDK 0x0E02/0x0E44 的请求键 `0x192/0x196` 与静态 CAN 不变。
- DriveLinks 独立完整性、PDK、绑定契约、静态路由真值和全链相关门禁已复跑通过；当前统计与退出码以仓库根状态页为准。
- 本提交是格式、原生读取与绑定字段修复；新恢复请求键的实际 ECU 应答仍须只读实车/既有捕获证明，不开放任何写入域。0x1010 业务模板语义不在本次闭合范围。
