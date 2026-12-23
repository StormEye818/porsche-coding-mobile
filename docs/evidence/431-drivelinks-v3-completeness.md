# 431 DRIVELINKS v3 完整性与绑定字段审计

> 后续更新：本文件保留 v4 阶段的取证时间线。`Xml_GetDriveLinksAddress/Data` 的后续逐指令复核已把 0x28D3 与 0x1001/0x1002 闭合，并把记录 mode 与行 mode 解耦；当前 schemaVersion=5、有效唯一行 3,063、verified 3,036，见 [DriveLinks 原生遗留边界闭合](./431-drivelinks-native-boundary.md)。本文件中的 inferred/opaque/487 mismatch 数量是历史快照，不再作为当前状态。

## 范围

本轮完成 DriveLinks 第一层“目录、块、行与记录证据无损登记”和第二层“绑定消费字段可验证、歧义项 fail-closed”，不解 0x1010 的业务模板语义。

原始文件：PORSCHE_DRIVELINKS.BIN，118,172 字节，SHA-256 439236a5488083f7a6f11f0b2709b3fa2eda1670ada5d02349e77ab859a3b8a8。

## 第一层结果

- 原始目录 209 个系统键；目录声明 1,072 条，接受 1,070 条，拒绝 2 条。拒绝项为 0x0F41 和 0x0F51 各多算的第 3 项，它占用相邻目录块的字节，解码出的 blockKey 为 0x8D02 / 0x7403，不能作为真实块。
- 产出 1,070 个目录块：普通头 1,064、0x1D state 头 4、扩展计数头 2。
- 行声明与实际读出一致：10,746 次行出现、3,075 个唯一物理行。经现有解析规则确认的有效 mode 为 10,675 次出现、3,043 个唯一位置；0xFFFF 占位为 31 次出现、12 个唯一位置。0x28D3 的结构推读另列 40 次出现、20 个唯一位置，不冒充原厂已验证有效行。
- 0x0B01 tag 126/127 指向的 0x28D3 块具有高度一致的扩展计数头形态：+4 为低 8 位计数 20、+5 为 flag 0x01、+6..+9 保留 auxU32=0x003005EE，20 条行从 +10 连续排列，最后一条起于 0x29AE，块止于下一个 addrBlock 0x29B9。这是本包唯一观察到的形态，按独立头类型登记；其他高字节不猜。但现有原厂 Xml_GetDriveLinksAddress 证据只描述了 0x1D 特例，尚未证明该扩展头进入原厂运行路径，因此这 20 行只标 inferred-layout，字节保留、请求键和绑定字段均不启用。
- 0xFFFF 行不再中断后续扫描。之前受影响的 10 个映射表地址块恢复出 20 个 0x1000 和 8 个 0x1010 有效唯一行，另在范围外 0x0602 保留 2 个占位位置。

与 DRIVELINKS-MAP.json 的 980 条对账：

| 分类 | 数量 |
|---|---:|
| 原脚本已覆盖 | 976 |
| 结构上补回、但原厂消费路径未闭合的目录项 | 2（均指向 0x28D3，仅 inferred） |
| 映射表串读邻块产生的伪条目 | 2 |
| 原始 BIN 中映射表范围外条目 | 92 |

因此原始目录对账为 978 条映射表条目的字节形态，加上 92 条范围外条目，共接受 1,070 条；其中 2 条只作结构推读。伪条目单独保留在 diagnostics.rejectedDirectoryEntries，不进入 ECU/块/行。

### v4 数据结构

data/drivelinks-v3.json 保留 ecu.blocks.rows 消费形态并增加：

- 每块 directoryOffset、header（类型、声明/实际行数、原始计数与扩展字段）。
- 每行 rowStatus、requestKeyEligible、recordBindingStatus、bindingFieldsVerified。
- 顶层 records 按 cmdptr 去重，保存原始区间、长度、SHA-256、原始十六进制以及结构化字段；行内 record 是紧凑视图。
- 0x1010 保留候选后的完整 0x230 字节原始载荷，仍标 decoded=false / opaque，未赋予 SID/LID 语义。
- 0x1001/0x1002 过去在相邻 cmdptr 处截断的 14 字节数组已撤下“已解码”标记，保留头、计数字段与原始区间，等待正式布局证据。decoded=true 只来自完整的 0x1000 四元组与 0x1005 u32 数组。

## 第二层结果

- 1,130 个唯一记录指针：1,118 个具备已知 mode 和可容纳的 SpecArray 头，12 个为 not-a-record 或无效头。stats.records 只计前者。
- 3,075 个唯一行中：2,556 个绑定字段 verified（行 mode、实读记录 mode 与候选头一致），20 个为 inferred-layout-unverified，487 个为 ambiguous-mode-mismatch，12 个为 placeholder-row。
- export-bind-plan.py 的 requestKeys 只从 active 有效行产生，占位、未知及 inferred 行不进入；mode/n/nMixed 只从 bindingFieldsVerified=true 的行计算。歧义记录不再是可用绑定视图的一部分。
- 0x0B01 的取证块集合保留 0x28D3=10451，但该块 inferred 行不增加绑定请求键；0x0B1D/0x0C1D/0x0D1D/0x0E1D/0x0F1D 补回此前被截断的 active 请求键，并按已验证记录重新计算 mode/nMixed。受影响 ECU 均保持 bindDirect=false。
- PDK 0x0E02/0x0E44 保持请求键 0x00000192/0x00000196、静态 CAN 候选及 fail-closed 绑定语义，不回退 #31。

## 自动门禁

python3 tools/verify-drivelinks-v3-completeness.py 不导入导出器，直接重读原始 BIN，检查目录/块/行集合、每种块头、原始载荷哈希、MAP 对账、无效记录隔离、inferred 行不进入绑定以及 v3 → bind-plan 的请求键与 mode/n/nMixed 一致性。该门禁已接入 npm test，并替换生成器契约中原先只检查锚点的消费者命令。

## 验证

验证过程与最终状态：

- 第一次严格 NODE_OPTIONS='' npm run test:full 到生成器契约时唯一失败是契约执行器只支持 node 入口，把 Python 校验器拼成 node python3；已增 node 透传入口并修正契约，独立生成器契约随后 PASS count=38。
- 第二次严格全链使用修正后的 inferred-layout 口径，跑到 QA 时前述同步、全链审计123/123、registry、PDK、绑定契约、静态真值、生成器契约均已通过；QA 暴露 bind-plan 的 nMixed 风险探针从132项降为124项。修复为：nMixed 同时考察全部 active 行的实读 n，n_value/mode 仍只从 verified 行取值，保证未知记录不被静默当作一致。同步后 QA 17/17 通过。
- 最终绑定修改后再次定向复跑：verify-drivelinks-v3-completeness.py 26项、PDK30/30、静态真值21项、绑定契约27项、www数据字节一致4434/4434、QA17/17均通过。两次严格整链的最终退出码均为1（分别为接线失败和 QA 风险探针回退）；修复后的最终代码通过上述分项复验，但不能写成已有一次最终整链 exit=0。
- 最终口径：有效唯一行3,043，inferred-layout20，0xFFFF占位12；inferred行不进入requestKeys、mode或n/nMixed取值。
