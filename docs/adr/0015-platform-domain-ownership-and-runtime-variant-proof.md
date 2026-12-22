# 平台域归属与运行时变体证明分离

车型平台、平台内变体候选和当前 ECU 的实际变体是三个不同事实。431 包没有统一的
静态 `车型 → 唯一变体` 边；它先证明车型所属平台，再由当前 ECU 的 DSN 身份规则
或 JOB 件号选择变体。写入资格必须按这条真实链路取证，不能用一个永久
`modelAmbiguous` 布尔值代替关系。

## Status

Accepted（2026-12-22；只关闭包内关系与运行时写资格闸，`Coder.writeRelease=false`
保持不变）

## 背景与包内证据

- `libPORSCHE_SYSP.so` 的 `PorscheGetModelByVehicleId @ 0x2A340`、
  `PorscheGetVehiclePlatform @ 0x26344`、`PORSCHE_CN.GGP!TEXT_CN.GAG` 与
  `MENU.BIN` 只证明 `车型 → 平台`。25 个菜单车型中 21 个平台可证，4 个
  `UNKNOW` 车型继续未决。
- 981/982 Cayman/Boxster 四个菜单节点共享 `MENU.BIN@2738` 的系统选择节点；
  菜单节点不带 ALLDATA 变体名或变体偏移。`911（991）` 使用同平台另一系统选择节点，
  仍不包含唯一变体边。
- 14 个 `*_ALLDATA.BIN` 以平台为根，包含 4,363 个 `模块 → 变体 → 池 → 记录`
  关系；818,723 条编码记录和 66,197 条身份记录都带原始/解码坐标。该结构没有车型键。
- `DSN.BIN` 的身份记录按平台表、模块顺序、变体顺序和规则顺序选择变体。例如
  9X1 `Steering_Control_Unit` 的原始记录位于 `0x21FC3`，值集位于 `0x22177`，
  `_EPS_#000005#nein` 指向 `EPS_A2_3`。
- 解密后的 `JOB.BIN` 用 DBUSER 平台段保存 `PARTNUMBER → ECU-REFS(模块, 变体)`；
  它同样按平台段组织，不能单独给出某一车型的静态变体边。

## Decision

1. 三类事实分别建模，禁止互相替代：
   - `model → platform`：只有 SYSP、精确车型文本和 MENU 节点同时闭合才为
     `verified`；
   - `platform → module → variant → record`：由单一 ALLDATA artifact 和逐记录坐标
     证明；
   - `当前 ECU → variant`：由本次收到正响应的 DSN 规则唯一命中证明。
2. `tools/build-model-variant-relations.py` 生成
   `data/model-variant-relations.json`，记录 25 车型、14 平台、4,363 变体、
   818,723 编码记录、66,197 身份记录、MENU 节点哈希、ALLDATA 原始/解码坐标、
   DSN/JOB 选择器引用和复算命令。
3. 生成的平台记录使用显式 `ownership` 与 `ownershipRequired:true`，不再写统一
   `modelAmbiguous:true`。平台归属不表示某个静态变体已经获准写入。
4. 运行态只有同时满足以下条件才可在内存记录副本上附 `runtimeVariantVerified`：
   当前车型的平台归属为 `verified`；平台关系图存在当前模块/变体；当前地址态已
   验证；DSN 首命中模块、变体和 `recordRef` 与关系图一致。静态文件保持不可写。
5. `canWrite()` 校验关系键、平台、模块、变体和 `recordRef`。缺关系、错平台、
   错变体、空 `recordRef`、非包内 DSN 来源均失败关闭。JOB 件号目前作为关系证据
   保留，不单独开放写入资格。
6. 4 个无平台车型、跨车型共享变体和未进入 ALLDATA 目录的记录继续失败关闭。
7. 本决策不修改 `Coder.writeRelease=false`、seed/key 证明、写流运行证明和回读校验；
   开放真实发布仍需 #8、#9 与本批包内验收后的独立发布评审。

## Considered Options

- **给平台内每个变体硬编码一个车型**：拒绝。包内没有这个边，会把同平台车身或
  子车型的变体误归属。
- **删除 `modelAmbiguous` 后仅凭有写服务放行**：拒绝。平台存在、模块存在都不证明
  车上实际是哪个变体。
- **把 DSN 命中只当日志提示**：拒绝。命中记录是当前 ECU 变体的唯一运行态证据，
  必须进入写资格判定并与关系图逐字段核对。
- **把 JOB 件号与 DSN 互相替代**：拒绝。二者是不同的包内选择器；当前写资格仅接受
  与本次在线 DSN 正响应闭合的证明。

## Consequences

- 静态记录仍然零可写，但拒写原因从统一布尔值变为精确的“缺当前 ECU 运行时变体
  证明”；读取和人工查看不受影响。
- 运行时多一次 `data/model-variant-relations.json` 懒加载；加载或哈希/关系不闭合时
  写入失败关闭。
- 更新 `MENU/JOB/DSN/ALLDATA/model-bindings/ident-rules` 后必须依次运行关系生成器
  与 `verify-model-variant-relations`，否则门禁判红。

## 证据坐标

- `MENU.BIN`：981/982 Cayman/Boxster 模型节点 `2550/2597/2644/2691`，共同系统选择
  节点 `2738`。
- `DSN.BIN`：`0x21FC3` 记录、`0x22177` 值集；原始容器偏移各加 30 字节头。
- `JOB.BIN`：`DBUSER="9X1"` 段起于 `0x42`；每条 ECU 记录保存解密后绝对偏移。
- `data/model-variant-relations.json`、`data/models-catalog.json`、
  `data/models/**`。
- `src/ownership.js`、`src/schema.js`、`src/app.js`、`src/coder.js`。
- 门禁：`tools/verify-model-variant-relations.mjs`。

## 关联 ADR

- ADR 0006：读写完整性/写资格分离；ADR 0010 进一步要求原生绑定回执。
- ADR 0010：写资格继续要求真实地址绑定，不由本关系图替代。
- ADR 0013：ALLDATA 测量/执行器按平台域建模；本 ADR 将同一规则扩展到编码归属。
