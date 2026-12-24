# 2026-12-24 最终严格整链验收

## 结论

执行项 5 的离线严格验收通过。最终代码基线为 `aab18de4105755cff7be1f0483ae3abbb027c727`，严格档在干净隔离工作区完成，最终 `npm run test:full` 退出码 0。验收不改变任何发布开关：`writeRelease`、`specialWriteRelease`、`programmingWriteRelease` 仍全部为 `false`。

## 环境与执行序

- Node `v26.13.1`，npm `11.20.0`，Python `3.9.6`。
- 工作区基线 `audit/item5-strict-acceptance`，从与该提交相同的干净 `develop` 创建。
- 本地原始包通过 `PORSCHE_REF_ROOT` 提供；严格档设置 `ALIGN431_REQUIRE_LOCAL_ASSETS=1`，任一本地真值资产缺失会由 SKIP 升级为 FAIL。

| 步骤 | 结果 | 关键输出 |
|---|---:|---|
| `npm ci` | 0 | 147 包安装完成，`measure.json` 还原并通过 SHA-256 校验 |
| `NODE_OPTIONS='' npm run sync` | 0 | `SYNC_DATA_CONSISTENT top=47 app=19 catalog=8 compiled=20 localonly_absent=2 unregistered=0 ghost=0 diff=0 gitfacts=1` |
| 同一提交干净 `develop` 上 `NODE_OPTIONS='' npm test` | 0 | 执行项 4 合入后的普通完整回归通过 |
| 首轮严格档 `NODE_OPTIONS='' npm run test:full` | 1 | 在 P1/P2 门禁的嵌套 78 保活子进程出现一次瞬态失败；父断言当时未记录子进程状态 |
| 隔离严格复跑 | 0 | 78 保活子门禁 5/0；P1/P2 重置门禁 21/0 |
| 补充瞬态失败诊断后再次 `NODE_OPTIONS='' npm run test:full` | 0 | 完整严格档通过，无 SKIP 升级失败 |

首轮瞬态失败没有改变任何断言或产品行为。`tools/verify-p1-p2-reset-fixes.mjs` 仅增加子进程退出码、信号、启动错误和末尾输出，便于后续同类问题定位。

## 原始包身份

- `libPORSCHE_SYSP.so`：`a1e81fe9ade6f9a016d997988568253d92f778e9b0a43822da8e98b1af6082ca`。
- `PORSCHE_DRIVELINKS.BIN`：`439236a5488083f7a6f11f0b2709b3fa2eda1670ada5d02349e77ab859a3b8a8`。
- `libPORSCHE_FILE.so`：`80a4e5692adefa90a6bbf210bd6b9d5715eeb6410f3ee34f3bc25994e148bbab`。
- `PORSCHE_SYS_DATA.BIN` 解码副本：`18dca0abdc181510beef8667146f9febac08857e05612a6bb87f8c474d7cc522`。
- `GAG_COMMAND.GAG.bin`：`300c899617d1aa43b9f860dc2ebfbe0eb820a27b27f2e1b7362eb696ec29d4bc`。
- `PORSCHE_CN.GGP`：`7caf1c27e475511e4a75db8fe92008684f5632eeb9fbb4484cbc16fa0eec7de3`。
- `libPORSCHE_READWRITE.so`：`8f5aef6bf660b0b834dd85ab55e704760a21f7dde3e9d7e46ab96c6478583c7a`。
- `libPORSCHE_SPECF.so`：`e6ac6d3aeda6ca49749489f539549156dbd1628e37a75b9570d40863e9513634`。
- `libPORSCHE_ENTERSYSPASSWORD.so`：`fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2`。
- `libPORSCHE_PROGRAMMING.so`：`d8d7404b411de07fbb2129adfb1616fca239fd5311eabc237073d5a2a22550d6`。

## 扫描集与门禁结果

- 生成器消费者契约：`count=47 external=3 offline=2 runtime=14 gate=34`，退出码 0。
- 执行项 4 四域：协议/安全 21 项、读取/测量/编码 12 项、写/特殊/编程边界 17 项、UI/发布面 9 项。
- 数据规模：14 平台、47 个顶层运行时来源、4,432 个同步 JSON、4,363 个模型文件、818,723 条 coding、66,197 条 identity、572,514 条测量、818,674 条写记录。
- 路由与安全：721 条路由/110 owner、805 个 comm ECU、506 个唯一 cat10 地址对、204 个 seed/key provider、1,208 条向量。
- 身份链：39 条原生向量、23 条线上帧、六条 VIN 选择分支、406 条平台 profile/377 个系统。
- 写闸门：默认写闸 81 项、分域写闸 22 项均通过；三个真实发布域保持关闭。
- 传输/会话：传输关闭 16 项、OBD 初始化 19 项通过；无证据会话继续零帧 fail-closed。
- 特殊功能：1,595 个符号 0 executable，67 个菜单项 0 映射；按 issue #25 保留为当前产品不实施的隔离范围。
- OWN_DESIGN：8 条，均默认关闭、无参考字节坐标、不计入参考行为统计。

完整 `test:full` 还覆盖 smoke、E2E、全车型、运行时安全、身份、绑定、读写对齐、全量对账、QA、传输关闭、编程 IR 和编码证据等既有门禁；它们共同以严格进程退出码 0 收口。

## 未证、隔离与发布边界

- 编程 IR 的 4 个畸形成员保留精确隔离，不参与可执行状态机。
- 44 条写记录因公式或记录标记保持 `unproven`；所有静态记录仍缺当前 ECU 运行时 DSN 证明，保持只读。
- `0x0309` 复合脚本、`0x0101` 缺地址队列和其余未证 dispatcher 保持 `adapter-owned` fail-closed 回退，不冒充参考行为等价。
- 真实写入、例程、特殊功能、编程继续关闭；严格档通过不是写发布授权。

## 实车覆盖矩阵

| 范围 | 已有实车证据 | 覆盖结论与缺口 |
|---|---|---|
| 981 / `9X1` 基础连接与传输 | OBDLink MX+ 实车记录；流控、切后台关闭、重连、无候选重放、数据流恢复 | 仅覆盖已记录车辆和模块；其它 ELM327 兼容蓝牙固件没有同等实车矩阵 |
| 路由、身份与请求键绑定 | DME、PASM、EPS、BCM_hinten、PDK `0x71E/0x788`、`0x753/0x7BD` 等只读验收；12-24 在 schemaVersion 5 上复验 EPS `0x0e45 → 0x712/0x77C → EPS_A2_3` | 证明已测地址、请求键和身份规则；车主确认本车为 14 向记忆座椅，驾驶员侧 `0x0e4c` 发帧前 fail-closed 是真实绑定证据缺口 #36，不能按未装备解释；倒车摄像头 `221409` 无应答因本车未装备而符合配置预期，不记作已绑定 |
| 编码与版本读取 | 981 DME/ECM、BCM_hinten、BCM_vorne、IC、PDK 等只读记录；12-24 DME 版本信息补齐 17/17 唯一块成功、失败 0 | `#6` 仍等待 981/982 Boxster 对敞篷/软顶专属项复核；Cayman 结果不能替代 |
| 测量物理值 | PASM `22 0000` 请求组一次响应更新 4 项；12-24 DME `21 10` 一次请求返回 82 字节并刷新同组 76 项 | 只覆盖这些模块/组；其它测量组仍需各自实车观察，不能宣称 DME 409 项全部验证 |
| VIN 策略实车覆盖 | 12-24 `elm-first` 实车走 `0900 → 0902 → 1003 → 22F190` 分支；原始 VIN 响应留在库外，入库摘录按 ADR-0005 脱敏/省略 | 证明该策略分支、地址和回帧结构；复合脚本 `0x0309`、缺地址 `0x0101` 与未证 dispatcher 仍 fail-closed；脱敏 VIN 不用于推断车辆 |
| 写入、例程、特殊功能、编程 | 无真实写入/执行验收 | `#17` 编码写发布待独立评审；`#25` 特殊功能当前不推进；所有真实副作用能力保持关闭 |
| 其它 13 个离线平台 | 有离线原始包、模型、模拟与回放证据 | 尚未取得对应实车验收，不能据离线全绿宣称全平台实车通过 |

实车覆盖矩阵是验收边界清单，不用模拟或离线通过数填补空白。执行项 5 的离线工程审计已完成；产品发布仍按各写域开关、未闭环 issue 和目标车辆实车结果独立决定。
