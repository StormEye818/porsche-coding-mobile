# #36：座椅模块的 CAN 路由缺口与 cat=0x30 家族默认边界

## 缺口与行为影响

981 驾驶员侧座椅 `0x0e4c` 与乘客侧座椅 `0x0e4e` 只有 SYS_DATA comm `cat=0x30`
记录。生产 `bind-plan` 保存两侧各 9 个 DRIVELINKS 请求键，状态为
`mode=0x1002, n=0`，但没有可作为逐车型 CAN 路由使用的候选。因此进入座椅模块时
不能发送 `221409`，也不能把未发帧写成“ECU 无应答”、绑定成功或车辆未装备。

## 原始证据

- `data/sysdata-comm.json#0x0e4c` 来自 decoded `PORSCHE_SYS_DATA.BIN:0x12E1F`。
  两个含会话帧的 `cat=0x30` 子记录位于 `0x12E30/0x12E3E`，`raw=0xA3206040`，
  按 A>>5、C>>5 得到 `0x0519/0x0302`。
- `data/sysdata-comm.json#0x0e4e` 的对应记录来自 `0x12F40`，子记录位于
  `0x12F51/0x12F5F`，`raw=0x9DE06060`，解为 `0x04EF/0x0303`。
- 这两个数值是记录中的编码字段，参考导出器
  `tools/export-sysdata-comm.py` 已明确标注 A/C 是家族默认地址，同低字节可跨代复用，
  **不能直接当成按车型地址**；逐车型地址必须另有 CAN 路由证据。
- 两侧原始帧组确实包含 `1089` 和 `22F1A2/22F189/22F1DF`，这只能证明这些命令帧与
  A/C 字段位于同一记录组，不能单独证明 A/C 是该车可直接寻址的 CAN 路由。

## 2026-12-28 实车反例

在 2015 Cayman / `9X1`、APK `50969b27…67dde88` 上，临时候选规则向
`0x0519/0x0302` 实发 9 次只读 `221409`，9 次均为 `NO DATA`，没有来自 `0x302`
的有效回帧。界面正确显示“已发帧但无有效应答”，没有绑定、身份裁决或版本读取。

该结果推翻了“同一子记录含会话帧即可把 A/C 提升为逐记录运行时路由”的推断，并与
参考导出器原先的家族默认警告一致。无应答只能限定为这 9 个请求在本次车辆状态下未
形成可证回帧；不能据此写成座椅未装备、其它地址不存在或绑定成功。

## 当前实现

- `tools/export-bind-plan.py` 已停止把 `cat=0x30` A/C 导出为生产 pair/provenance；
  `data/bind-plan.json#0x0e4c/#0x0e4e` 保留请求键，`pairs=[]`、`cands=[]`，
  均无 `bindDirect`。
- `src/bind-plan-rows.js` 与 `src/live-map.js` 只接受 `truth` 或本代 `commCat10`
  静态来源；即使离线材料把 `cat=0x30` 重新标成静态来源，运行时也返回零行。
- `data/bind-plan-derived.json` 中的跨代和表 A 候选继续是 `notForRuntime=true`，
  不能转入生产计划。
- `src/app.js` 与 `src/probe.js` 保留结构化失败原因：无权威路由明确显示“未发送
  221409”；实际发帧且全部无有效回帧时显示“已发帧但无有效应答”和候选地址。

## 验证与剩余证据缺口

- `node tools/verify-issue36-seat-routing.mjs`：14 项通过，覆盖原始 A/C 与帧组留存、
  生产计划零候选、注入家族默认为静态来源仍被运行时拒绝、derived 隔离和两种失败提示。
- `node tools/verify-bindplan-runtime-contract.mjs`：28 项通过，生产静态账本恢复为
  412 ECU / 418 pair；`node tools/verify-request-key-binding.mjs`：27 项通过。
- #36 保持 open，但下一步不是扩大候选或试发 derived 地址。需要取得该车系座椅模块的
  逐车型 CAN 路由，或由参考控制流证明 `cat=0x30` 字段还须经过哪些可得变换、会话前置
  与车型匹配；在此之前零发帧 fail-closed。
- 全程没有开放写入、执行器、例程或特殊功能。
