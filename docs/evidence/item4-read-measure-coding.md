# 执行项 4：读取、测量与编码字段账本

本账本由 `tools/audit-read-measure-coding.py` 从 14 个平台的原始 `ALLDATA.BIN`、公式源和当前运行时模型独立重算。每条记录进入稳定摘要哈希，完整字节坐标与字段继续保留在 `data/measure*`、`data/models` 和 `data/express-formulas.json`。

## 重算结果

| 域 | 原始重算 | 运行时对账 |
|---|---|---|
| 读取记录 | 818,723 条 coding、66,197 条 identity、369,057 个跨平台唯一 coding 键 | 4,363 个平台模型文件逐条命中；12,533 个平台级只读块与各变体 `readBlocks` 一致；13 个有 coding 池的平台由真实 Coder 生成账本中的读取帧 |
| 测量投影 | 14 平台、575,493 条记录；526,301 条公式可解码；347,833 个复合名已展开（2026-12-30 issue #38 补齐池尾记录后） | 14 个现测文件逐字段、逐原始偏移相等；9X1 73,699 条记录分为 16,130 个完整请求组，分组不截断 |
| 编码字段 | 818,723 条 coding 记录重算读/写 SID、LID、位宽、公式、可逆元数据和原始偏移 | 逐字段等于运行时模型；`identity` 记录恒只读；全部静态平台记录在缺当前 ECU 运行时 DSN 证明时 `canWrite=false` |
| 公式/写资格 | 五种受支持公式族经真实解码；可逆示例完成 encode→decode 往返，不可逆示例在写边界拒绝 | 未证公式保持 raw-only、`encodePhysicalValue` 拒绝且 `canWrite=false`；真实写发布开关保持关闭 |

逐条账本字段包括 `platform/module/variant/rawOffset/decodedOffset/readSid/pid-or-lid/writeSid/byte/bit/bitsize/formulaId/unitId/unit/codecSupported/requestHex`。证据 JSON 保存按平台计数、全域摘要哈希、代表样本和源文件 SHA-256，避免在 Git 中再复制份量级记录。

## 验证

- `python3 tools/audit-read-measure-coding.py --domain all`：重算并写出 `docs/audits/2026-12-24-item4-read-measure-coding-evidence.json`。
- `node tools/verify-item4-read-measure-coding.mjs --all`：12 项通过。
- 生成器消费者契约最终为 `count=47 external=3`。
- 门禁真实加载 922 MB 平台模型，逐条验证 818,723 条 coding 与 66,197 条 identity 均 `canWrite=false`；真实调用测量分组消费者、Coder 读取构帧、schema 写资格和 value-codec 编解码。

## 边界

离线字段一致只证明原始字节、公式定义和运行时投影一致。静态记录即使字段与公式具备写前置条件，也仍缺当前 ECU 的运行时 DSN 精确证明；真实读取能力、物理值单位和写入接受性仍需对应只读实车记录或受控写发布评审，不以本账本代替。
