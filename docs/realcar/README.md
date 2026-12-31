# 实车 / 模拟应答回放样本（2026-11-20）

## 目的

这些文件不是用来「证明修复已通过」，而是用来**复现失败现场**。每次涉及 VIN 识别、车型分流、bind-plan 消费、候选解析、请求键绑定、会话或进模块帧序的修复后，验收都必须回放这些样本，确认：

1. 已观测帧的行为没有回退；
2. 已知失败形态没有再次出现；
3. 没有伪造样本里不存在的正响应。

实车材料入库前按 [ADR-0005](../adr/0005-realcar-evidence-redaction-and-replay.md)
对 VIN 脱敏：下标 `3..12` 共 10 字节替换为 ASCII `*`，CAN 帧对应字节同步写 `0x2A`，
例如 `WP0**********0962`。原始捕获留在受控存储，并登记规则 ID 与原始/脱敏后摘要。

## 脱敏门禁

`tools/verify-realcar-redaction.mjs`（已接入 `npm test`）校验：有 sidecar 的入库 `*.txt` 必须满足
sidecar 的 `redactedSha256` 等于文件当前 sha256、`ruleId=VIN_MID10_ASCII_STAR_V1`、
`vinByteIndices=3..12`，且文件内不得残留未掩码 VIN 文本或 CAN 十六进制字节；
合成 VIN 只能出现在门禁的显式白名单并逐字核对。

## 文件

| 文件 | 类型 | 用途 |
|---|---|---|
| `docs/realcar/2026-12-30-981-cayman-issue34-38-readonly.md` | #34/#38 实车只读验证 | 手动选择 981 / `9X1`：DME `1800FF00 → 7E8 05 58 01 C4 18 21` 返回 1 码 `U0418`；PASM `220000` 5 项含右后高度 `-1.75 mm`；EPS 两码回归一致；重连旧模块页 fail-closed 观察 |
| `docs/realcar/2026-12-30-981-cayman-issue34-38-readonly.txt` | 实车业务日志脱敏摘录 | trace `2f597ec2` / `6cb38410`，232 行 `[PC]` + 17 行 ISO-TP 续行；手动选型，未请求 VIN；请求 SID 仅 `10/18/19/1A/22/3E` |
| `docs/realcar/2026-12-30-981-cayman-issue34-38-readonly.redaction.json` | 脱敏清单 | 规则 ID、原始/脱敏后 SHA-256；本轮 `vinMatches=0`，原始捕获只在仓库外 |
| `docs/realcar/2026-12-28-981-cayman-issues-34-35-36-6.md` | #34/#35/#36/#6 实车只读工作 | 手动选择 981 / `9X1`：DME 改发 `18004000` 后 NRC12；EPS 两条故障码文本与状态通过；座椅候选实发 9 次 `221409` 均无应答；`0550/0551/060A` 失败字段均未读且无自动 `27` |
| `docs/realcar/2026-12-28-981-cayman-issues-34-35-36-6.txt` | 实车业务日志脱敏摘录 | trace `2523034f` / `27316fde`，222 行 `[PC]` + 8 行 ISO-TP 续行；手动选型，未请求 VIN；请求 SID 仅 `10/18/19/1A/22/3E` |
| `docs/realcar/2026-12-28-981-cayman-issues-34-35-36-6.redaction.json` | 脱敏清单 | 规则 ID、原始/脱敏后 SHA-256；本轮 `vinMatches=0`，原始捕获只在仓库外 |
| `docs/realcar/2026-12-24-981-boxster-issue6-ondemand-read.md` | 981 Boxster #6 按需只读复核 | Boxster 实际 VR12：软顶 `0x04B2` 与车顶控制台/后视镜/VTS 编码可读；`0623/0635/04B6/0550/0551/060A` 明确 NRC；BCM_vorne 21/36 与 Cayman 一致；发现失败分组仍显示默认值，issue #6 保持 open |
| `docs/realcar/2026-12-24-981-boxster-issue6-ondemand-read.txt` | 实车业务日志脱敏摘录 | trace `aeff6597`，317 行 `[PC]`；含 `22F190/22F180` 响应省略规则 |
| `docs/realcar/2026-12-24-981-boxster-issue6-ondemand-read.redaction.json` | 脱敏清单 | 规则 ID、省略的 VIN 响应请求、原始/脱敏后 SHA-256 |
| `docs/realcar/2026-12-24-981-audit-readonly-coverage.md` | 审计修复项只读覆盖补充 | 981 Cayman / `9X1`、schemaVersion 5 APK：F-01 VIN 策略路线、DME 版本 17/17 与数据流 `2110` 76 项、EPS 绑定和 UDS 读码 2 码；车主确认本车 14 向记忆座椅，驾驶员侧发帧前 fail-closed 是真实缺口 #36；倒车摄像头无应答因本车未装备而符合配置预期，不记作已绑定；无写类请求 |
| `docs/realcar/2026-12-24-981-audit-readonly-coverage.txt` | 实车业务日志脱敏摘录 | trace `76a295e8` / `152d71ce`，278 行 `[PC]`；文本 VIN 4 处打码，含 VIN 响应 5 条按 ADR-0005 省略；原始/脱敏后摘要见清单 |
| `docs/realcar/2026-12-24-981-audit-readonly-coverage.redaction.json` | 脱敏清单 | 规则 ID、省略请求、原始/脱敏后 SHA-256；原始捕获只在仓库外 |
| `docs/realcar/2026-12-23-981-bluetooth-background-disconnect.md` | #32 App 切后台触发蓝牙 SPP 关闭现场 | 上滑回桌面触发插件 `handleOnStop→stopAll→disconnect`；App 未失效连接，返回后两轮重放 11 个候选并误报通讯失败；含受控日志偏移、生命周期根因和后台保活决策边界 |
| `docs/realcar/2026-12-22-981-bcm-version-ondemand-read.md` | #22 BCM_hinten 版本信息与设码按需读取实车验收 | 981 Cayman、平台 `9X1`、OBDLink MX+；版本信息 36 个身份块（13 成功 / 23 失败，20×NRC22 + 3×NRC72）；`0x04A1` 与 `0x04A0` 各只读 1 块，扰流器复进 0 新帧；无写类 SID；`#6` 仍待 Boxster |
| `docs/realcar/2026-12-22-981-bcm-version-ondemand-read.txt` | 实车业务日志 | trace `a1516070`，139 行 `[PC]` 业务记录 + 34 行多帧续行；保留完整 ISO-TP 帧序；2 处 VIN 载荷按 ADR-0005 脱敏 |
| `docs/realcar/2026-12-22-981-bcm-version-ondemand-read.redaction.json` | 脱敏清单 | 规则 ID、VIN 中段 CAN 字节替换、`vinMatches=2`、4 个连续帧替换、原始/脱敏后 SHA-256 |
| `docs/realcar/2026-12-22-981-f09-f11-readonly.md` | F-09/#26、F-11/#24 实车只读验收 | 981 Cayman 手动选择 `Cayman（981）`、平台 `9X1`；OBDLink MX+；DME/PASM/EPS/BCM_hinten 身份首命中与变体均闭合；127 行 `[PC]` 业务日志；无写类 SID、无公式错误、无运行时关系未闭合 |
| `docs/realcar/2026-12-22-981-f09-f11-readonly.txt` | 实车业务日志 | trace `1e6e0c83`，127 行 `[PC]` 业务日志 |
| `docs/realcar/2026-12-22-981-f09-f11-readonly.redaction.json` | 脱敏清单 | 规则 ID、原始/脱敏后 SHA-256；本轮未读取 VIN，VIN 匹配数为 0 |
| `docs/realcar/2026-12-15-981-issue3-nrc31-accept.md` | issue #3 实车验收 | DID 高字节真值生效：三模块不再整组 NRC31（IC 56/56、BCM_hinten 29/35、BCM_vorne 41/56）；备份 29/35；残留 NRC22/NRC33 块分析（装备未安装/安全访问类） |
| `docs/realcar/2026-12-15-981-issue3-nrc31-read.txt` | 实车原始日志 | 读测试：三模块编码块读取，`22F1F0→62F1F0` 正响应，trace=a5957a34 |
| `docs/realcar/2026-12-15-981-issue3-backup.txt` | 实车原始日志 | 设码-备份所有编码（BCM_hinten），29/35 块备份成功，全程只读 |
| `docs/realcar/2026-12-15-981-issue3-ignition-retest.txt` | 实车原始日志 | 点火 ON 后重进 BCM_hinten，失败块与熄火状态逐块一致 |
| `docs/realcar/2026-12-18-981-issue13-14-accept.md` | issue #13/#14 实车验收 | 981 ECM/DME 进入走 KWP `1A9F → 5A9F「P200」`，未发 `22F1A2`，读取 45/45（#14 通过）；EPS 候选 `0x0712/0x077C` 入口通过但变体裁决未识别（#13 保持 open）；全程无写类 SID |
| `docs/realcar/2026-12-18-981-issue13-14-readonly.txt` | 实车业务日志 | trace=6710cedd，180 行 `[PC]` 业务日志（`>>` 仅 10/1A/21/22/3E） |
| `docs/realcar/2026-12-18-981-issue13-14-readonly.redaction.json` | 脱敏清单 | VIN 中段文本与 CAN 字节替换规则、原始/脱敏后 SHA-256 |
| `docs/realcar/2026-12-20-981-protocol-identity-accept.md` | issue #5/#13/#20 实车验收 | DME KWP 与 PASM UDS 在线定族；EPS `EPS_A2_3` 15/15、DME `SDI9_1_981_3_4L_EU5` 45/45、PASM `PASM_9x1_a2_1` 8/8；全程无写类 SID |
| `docs/realcar/2026-12-20-981-realcar-protocol.txt` | 实车业务日志 | trace=5b4aa148/0bfe5476，338 行 `[PC]` 业务日志，覆盖 BCM/EPS/DME/PASM |
| `docs/realcar/2026-12-20-981-realcar-protocol.redaction.json` | 脱敏清单 | VIN 中段文本与 CAN 字节替换规则、原始/脱敏后 SHA-256 |
| `docs/realcar/2026-12-21-981-oem-recipe-reaccept.md` | issue #13/#20 实车验收 | 431 原厂配方重构后：DME `1089→1A9F→1089`、PASM/EPS 按各自 OEM 进模块序列；DME 45/45、PASM 8/8、EPS 15/15；全程无写类 SID |
| `docs/realcar/2026-12-21-981-oem-recipe-reaccept.txt` | 实车业务日志 | trace=0a3c4c80，231 行 `[PC]` 业务日志，覆盖 DME/PASM/EPS；无 VIN、无写类 SID |
| `docs/realcar/2026-12-21-981-oem-recipe-reaccept.redaction.json` | 脱敏清单 | 规则 ID、原始/脱敏后 SHA-256；本次业务日志未命中 VIN |
| `docs/realcar/2026-12-21-981-issue19-22-accept.md` | issue #19/#22 实车验收 | #19 自动搜索 KWP 零 `22` 请求、手动 DME DSN 首命中；#22 进入零编码块、分组按需、版本信息重开零帧、显式重试只重读失败块、重连缓存失效；#6 仍待 Boxster |
| `docs/realcar/2026-12-21-981-issue19-autosearch.txt` | 实车业务日志 | trace=81c21d5a，连接、自动搜索与 DME 进入，49 行 `[PC]` 业务日志 |
| `docs/realcar/2026-12-21-981-issue19-autosearch.redaction.json` | 脱敏清单 | VIN 文本与 CAN 字节规则、原始/脱敏后 SHA-256 |
| `docs/realcar/2026-12-21-981-issue22-ondemand.txt` | 实车业务日志 | trace=81c21d5a，`BCM_hinten` 进入、版本信息首次/重开、编码分组按需读取 |
| `docs/realcar/2026-12-21-981-issue22-ondemand.redaction.json` | 脱敏清单 | 规则 ID、原始/脱敏后 SHA-256；该段未命中 VIN |
| `docs/realcar/2026-12-21-981-issue22-cache-retest.txt` | 实车业务日志 | trace=807e8b43，复测 APK 版本信息首次 36 块、重开 0 帧、显式重试 23 失败块 |
| `docs/realcar/2026-12-21-981-issue22-cache-retest.redaction.json` | 脱敏清单 | 规则 ID、原始/脱敏后 SHA-256；该段未命中 VIN |
| `docs/realcar/2026-12-21-981-issue22-reconnect-reentry.txt` | 实车业务日志 | trace=ab4ea845，断开重连旧缓存拒绝、重新进入 `BCM_hinten` 后重读 `2204A1` |
| `docs/realcar/2026-12-21-981-issue22-reconnect-reentry.redaction.json` | 脱敏清单 | 规则 ID、原始/脱敏后 SHA-256；该段未命中 VIN |
| `docs/realcar/2026-12-18-981-issue15-16-accept.md` | issue #15/#16 实车验收 | 981 BCM_hinten 规则编码扰流器参数块只读复核：默认物理值/单位/TEXTTABLE 标签正确；未改动批量写入、下拉往返、触碰后写闸门三项通过；日志无写类 SID |
| `docs/realcar/2026-12-18-981-issue15-16-readonly.txt` | 实车业务日志 | trace=3156adae，219 行 `[PC]` 业务日志（`>>` 仅 10/1A/21/22/3E） |
| `docs/realcar/2026-12-18-981-issue15-16-readonly.redaction.json` | 脱敏清单 | VIN 中段文本与 CAN 字节替换规则、原始/脱敏后 SHA-256 |
| `docs/realcar/2026-12-17-981-BCM_vorne-coding-backup.json` | 实车备份 | BCM_vorne 编码块 22/25 备份成功（22 份，365 字节）；0x060A 为 NRC 0x22，0x0550/0x0551 为 NRC 0x33，全程只读 |
| `docs/realcar/2026-12-01-981-BCM-hinten-fc-accept.md` | 修复版实车验收 | 新连接无手工命令：MX+ 上模式 1 生效，`22F1A2` 收齐 `050018`，命中 GT4；全程只读 |
| `docs/realcar/2026-11-30-981-BCM-hinten-identcmd.md` | 诊断交接 | 2015 981 进入「后端电子设备」时 `22F1A2` 多帧截断被 `identCmd` 作用域错误掩盖；含修复待办与验收项 |
| `docs/realcar/2026-11-30-981-BCM-hinten-v084-vehicle.txt` | 修复版实车只读记录 | 定位 OBDLink 默认流控地址错误；`STCFCPA 70D, 777` 后取得 `050018` 并命中 GT4 |
| `docs/realcar/2026-11-20-981-BCM-hinten-v080.txt` | 实车原始日志 | 2015 Boxster/Cayman 981，VIN `WP0**********0962`，进「后端电子设备」失败 |
| `tools/vectors/realcar-981-bcm-20261120.json` | 实车结构化向量 | 从原始日志逐帧抽出，标 `grade:E1 / sampleOnly:true` |
| `docs/realcar/2026-11-20-991-IC-sim-v080.txt` | 模拟原始日志 | 2016 911（991）模拟模式进 IC 失败（VIN 为模拟模式固定合成值，不关联真实车辆；合成值已在 `tools/verify-realcar-redaction.mjs` 白名单显式登记） |
| `tools/vectors/sim-991-ic-20261120.json` | 模拟结构化向量 | 模拟模式 VIN/车型识别成功、进 IC 失败的回放样本 |

## 观测到的共同失败

两份日志都出现：

```text
请求键缺失 → fail-closed（绑定入参必须是请求键）
候选全部无应答（来源 bind-plan），通讯失败
```

根因不是 431 E0 做法错，而是：

- 生成器写 `cands/pairs/requestKeys` 复数结构；
- 部分运行时读 `can/requestKey` 单数结构；
- `selectAddrRows()` 对真实 bind-plan 返回 0 行；
- 运行时落到旧 `ecu-addresses.json` tabB1 共享候选；
- 这些 fallback 候选被显式置 `requestKey:null`；
- 最后触发真车 live-map 的 fail-closed。

## 使用纪律

- 这些样本只能证明**观察到了什么**，不能证明样本里没出现的帧是成功的。
- 981 实车样本里，程序在发 `22 14 09` 之前就失败，因此没有 `0x070D/0x0777` 的正响应向量；任何回放都不得伪造它。
- 991 模拟样本只观测到 VIN/车型识别帧，不能拿它证明 IC 模拟进模块成功。
- 每次修复后的验收必须同时看：
  - 243/243 审计；
  - QA gate；
  - 本目录中的实车/模拟回放样本；
  - 注入反例仍可转红。

## 必要的后续门禁（本次未实现，因用户要求先不动手）

需新增真实数据而不是 fixture 的断言：

1. `selectAddrRows(realBindPlan,['0x0e23'])` 必须非空，且含 `0x070D/0x0777`；
2. `selectAddrRows(realBindPlan,['0x0e08'])` 必须非空，且请求键非空；
3. 模拟模式不得出现「请求键缺失 → fail-closed」；
4. 真车模式下，去掉原生上报或去掉请求键仍必须 fail-closed；
5. 回放上述两份向量时，观测帧必须与样本一致，且不得凭空新增样本中不存在的成功应答。
