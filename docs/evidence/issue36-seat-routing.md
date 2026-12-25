# #36：座椅模块的记录级探针候选

## 缺口

原先把生产 CAN 候选限制为 SYS_DATA comm `cat=0x10`。981 驾驶员侧座椅
`0x0e4c` 与乘客侧 `0x0e4e` 只有 `cat=0x30` 记录，因此 `bind-plan` 虽保留
9 个请求键，却没有任何可发送 `221409` 的地址。界面只能显示笼统的“通讯失败”，
而且实际未发任何诊断帧。

## 观察与控制流核对

- `data/sysdata-comm.json#0x0e4c` 来自 decoded `PORSCHE_SYS_DATA.BIN:0x12E1F`。
  首个 `cat=0x30` 子记录给出 `0x0200/0x0226`；之后两个子记录均给出
  `raw=0xA3206040`，即低 16 位 A=`0xA320`、C=`0x6040`，按 A>>5、C>>5 得
  `0x0519/0x0302`。后两个子记录的 decoded offsets 为 `0x12E30` 与 `0x12E3E`。
- `0x0e4e` 的对应记录来自 decoded `PORSCHE_SYS_DATA.BIN:0x12F40`；候选为
  `0x04EF/0x0303`，坐标 `0x12F51` 与 `0x12F5F`。
- 同一地址组的帧逐字节为 `22F1A2`、`22F189`、`22F1DF` 与 `1089`，另有
  `A00F00FF00FF` 链路帧。它们不是跨代地址推导，而是原厂同一子记录内的
  地址与进模块序列。`0x0200/0x0226` 等旁组只有 `26C0...`/`A00F...`，不含
  `0x10` 会话帧，因此不进入本次 ELM 探针候选。
- **推断**：该地址组可作为 ELM327 的只读探针候选。ELM327 只能观察
  `ATSH/ATCRA` 回执、实际回帧 ID 与响应体；这些静态字节不能证明座椅 ECU
  已在目标车辆上应答。

## 当前实现

- `tools/export-bind-plan.py` 只从“同一 `cat=0x30` 子记录组包含非脚本 `0x10`
  会话帧”的 A/C 字段生成 `commCat30-enterPair`。已有 `cat=0x10` 地址对的 ECU
  不叠加该替代项；本规则为 39 个缺少 `cat=0x10` 候选的记录 ECU 补齐探针候选。
- `data/bind-plan.json#0x0e4c` 与 `#0x0e4e` 现分别为
  `0x0519/0x0302`、`0x04EF/0x0303`，保留 9 个请求键和 `mode=0x1002,n=0`，
  但均 `bindDirect=false`。候选仍须发送 `221409`，实际回帧 ID 等于候选 rx 后
  才能由 adapter roundtrip 建立绑定。
- `bind-plan-derived.json` 中的跨代与表 A 候选保持 `notForRuntime=true`。反例：
  把生产 pair 的 `rxSource` 改为 `crossgen` 后，`bindPlanRuntimeRows()` 返回零行。
- `src/probe.js` 统一生成失败提示：无权威路由明确写“未发送 221409”；已发探针且
  凭据失败写“已发帧但无有效应答”并列出候选。`src/app.js` 不再把两者合并成
  普通“通讯失败”。

## 验证与边界

- `node tools/verify-issue36-seat-routing.mjs`：18 项通过，覆盖两侧地址、原始
  子记录帧组、9 个请求键、运行时静态行、删除请求键与伪装 derived 的 fail-closed
  反例，以及两种界面失败提示。
- `python3 tools/audit-protocol-security.py` 从原始 `PORSCHE_SYS_DATA.BIN` 与
  `GAG_COMMAND.GAG.bin` 独立复算：45 个 cat30 会话 pair 中 39 个进入没有 cat10
  替代项的生产计划。账本现为 451 ECU / 457 个静态 pair。
- 这些结果表明座椅模块已从“确定无路由、发帧前停止”变为“有记录级候选、可按
  adapter roundtrip 绑定”。它们不证明本车会应答，也不证明后续身份、版本、编码
  或测量读取成功；这些结论必须来自新 APK 在真实 ELM327 上的只读捕获。
- 全程没有开放写入、执行器、例程或特殊功能。#36 在新 APK 实车复验前保持 open。
