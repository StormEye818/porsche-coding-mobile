# 当前状态与待办

> 最后核对：2026-12-15，`develop` HEAD `e1b4204f`（已合入 origin/main v0.8.5 全量：
> DID 高字节真值重建、阶段 2 补齐、写服务真值、fail-closed 收紧；本机全链门禁
> 通过，退出码 0）。12-15 真车复测：issue #3 整组 NRC31 已消除并关闭（981 三模块），
> 残留块转入 #6；见 [`docs/realcar/2026-12-15-981-issue3-nrc31-accept.md`](./realcar/2026-12-15-981-issue3-nrc31-accept.md)。
> 同日零基线全链审计发现新的 4 项 P0、6 项 P1、2 项 P2；本工作树正在按该报告修复，
> 尚未提交，真实链路写发布保持关闭。
>
> 本文件是当前状态的唯一入口。`HANDOFF.md`、`TAKEOVER*.md`、
> `GAP-INVENTORY-20261112.md` 等保留为历史记录、取证过程和方法说明；
> 其中出现的历史“待办”不得直接计入当前待办。

## 0. 2026-12-15 零基线审计修复状态

审计依据：[`docs/audits/2026-12-15-fullchain-reset-audit.md`](./audits/2026-12-15-fullchain-reset-audit.md)
与同目录机读证据。该报告不以真车记录替代包内证明，当前不能宣称“全链路已与 431 对齐”。

本批已落地：

- **真实链路写发布闸**：`Coder.writeRelease` 默认 `false`。真实端口在发帧前拒绝
  `11/14/17/27/2E/2F/31/3B` 写类 SID；离线 `MockAdapter` 仍可执行演示和回放。
  P1/P2 未闭合前，产品代码不设置 `writeRelease=true`。
- **P0-01**：读回后的零/多拟合不再落定默认变体；身份
  `mismatch/truncated/unknown` 或 `identityUnresolved` 时，即使全变体映射同构也不得
  自动选择，重进模块不会把默认值变成可写变体。
- **P0-02（行为闸已收口）**：`securityAccess`、`securityAccessEx` 和应用写入入口统一
  只接受 `verified === true`；精确名称命中不能绕过未验证 provider。
- **P0-03**：`injectField` 不再按位掩码截断；负数、非安全整数和超位宽值在构帧前拒绝，
  且 Coder 不再依赖可关闭的 `SAFETY.range` 才检查可表示性。`SAFETY.range` 仅保留为
  额外的 min/max 运营策略。
- **P0-04（运行授权已收口）**：`writeProfileFromAlignment()` 只接受当前进程由
  `verifyWriteBehaviorRuntime()` 实际运行 `Coder + MockAdapter` 后铸造的不可伪造证明；
  静态 13 项快照和复制/重建对象不能授权写入。生成器先重组 CAF0 物理分片，再校验
  逻辑业务帧。
- 新回归入口 `node tools/verify-p0-reset-fixes.mjs` 已接入 `npm test`。

仍未闭合：

- **P0-02 剩余证据绑定**：provider 目前仍以显式 `verified:true` 为该层契约；函数 VA、
  签名哈希、seed 宽度和包内输入/输出向量的强制绑定尚未覆盖全部生产 provider，归入
  P1-06 的统一包内 IR 一起完成。
- **P0-04 剩余包内期望帧绑定**：运行授权已经不再信任静态布尔，但期望帧仍由当前模板
  形态常量给出；从原始 SO/GAG 字节生成并校验期望帧的 package-proof 输入尚未重建，
  同归 P1-06。
- **P1-01～P1-06、P2-01、P2-02** 均未从审计关闭；在它们完成前保持真实链路只读。

## 1. 当前产品问题

旧产品 issue 表中的 #6/#5 仍有效，但不能替代上述零基线审计结论。以下 2 项
（1 项 P2 + 1 项待定级）已登记为 GitHub issue：

| ID | 问题 | 当前状态 | 验收边界 |
|---|---|---|---|
| #6 | 981 三模块残留块 NRC22/NRC33：BCM_hinten 6 块（装备未安装：天窗/敞篷车顶液压/玻璃车顶）、BCM_vorne 3 块 NRC22 + 12 块 NRC33（安全访问拒绝，0x02E4–0x02EC 等） | 证据已记录（[2026-12-15 验收记录](./realcar/2026-12-15-981-issue3-nrc31-accept.md)）；待评估是否按装备裁剪提示或补会话/安全访问前置 | 残留块不得静默当作失败；装备未安装类给出明确提示，安全访问类确认原厂前置条件 |
| #5 / R-07 | PASM（`0x755/0x7BF`）变体未识别，0 编码块却显示“就绪” | P2；变体证据与映射待补，当前按 fail-closed 不加载编码块 | 变体命中且编码块可读，或明确提示“变体未识别”；0 块时不得显示就绪 |

已关闭：

- #3 / R-06 `2200xx` 编码 DID 整组 NRC31：2026-12-15 真车复测验收通过并关闭——DID 高字节真值生效（`22F1F0 → 62F1F0`），IC 56/56、BCM_hinten 29/35、BCM_vorne 41/56 正响应，编码块层面 0 个 NRC31；残留 NRC22/NRC33 块转入 #6。见 [验收记录](./realcar/2026-12-15-981-issue3-nrc31-accept.md)。
- #2 / R-05 非标准 CAN 地址流控：2026-12-01 于 OBDLink MX+ 实车验收通过（模式 1 生效，身份 `050018`），见 [验收记录](./realcar/2026-12-01-981-BCM-hinten-fc-accept.md)。
- #4 Android 12+ 蓝牙运行时权限闪退：修复提交 `ffb27ee`，2026-11-30 完成推送、真机验收并关闭 issue。

关联文档：

- [`docs/TODO-ELM327-FLOW-CONTROL-COMPAT-20261130.md`](./TODO-ELM327-FLOW-CONTROL-COMPAT-20261130.md)
- [`docs/adr/0004-flow-control-mode1-with-fallback.md`](./adr/0004-flow-control-mode1-with-fallback.md)
- [`docs/realcar/2026-12-01-981-BCM-hinten-fc-accept.md`](./realcar/2026-12-01-981-BCM-hinten-fc-accept.md)
- [`docs/realcar/2026-11-30-981-BCM-hinten-identcmd.md`](./realcar/2026-11-30-981-BCM-hinten-identcmd.md)
- [`docs/TODO-BLUETOOTH-PERMISSION-20261130.md`](./TODO-BLUETOOTH-PERMISSION-20261130.md)

## 2. 工程与文档待办

### 2.1 实车回放门禁

[`docs/realcar/README.md`](./realcar/README.md) 记录以下 5 条门禁尚未实现。它们用于防止真实数据再次被
fixture 或合成帧假绿，不是额外的用户功能：

1. 真实 `bind-plan` 的 `0x0e23` 必须命中 `0x070D/0x0777`。
2. 真实 `bind-plan` 的 `0x0e08` 必须有非空请求键。
3. 模拟模式不得出现“请求键缺失 → fail-closed”。
4. 真车模式去掉原生上报或请求键后，仍必须 fail-closed。
5. 回放 981 实车和 991 模拟向量时，观测帧必须与样本一致，禁止补造成功应答。

### 2.2 README 信息分层

[`docs/PLAN-README-优化-20261130.md`](./PLAN-README-优化-20261130.md)
的 10 项清单已完成：

- README 仅保留项目定位、功能、车型、适配器摘要、快速开始、安装摘要、安全摘要和导航。
- 用户操作、开发构建、技术架构、安全边界分别迁入
  `USER-GUIDE.md`、`DEVELOPMENT.md`、`ARCHITECTURE.md`、`SAFETY.md`。
- README 依赖检查确认通道门禁仍读取到所需事实；Markdown 相对链接和锚点 35 处全部有效。
- `verify-channel-gate` 与 `verify-forbidden-words` 已通过。

本组只调整文档结构，不改变产品行为。

### 2.3 适配器流控矩阵实测（issue #2 后继）

issue #2 的验收已在 OBDLink MX+ 上完成
（[2026-12-01 记录](./realcar/2026-12-01-981-BCM-hinten-fc-accept.md)：模式 1 生效，
`050018` 命中 GT4，全程只读）。以下设备当前没有硬件，登记为后继待办；
代码与模拟 fixture 先行覆盖三条行为路径，硬件到位后按同一只读判据实测：

| 设备 | 关注点 | 判据 |
|---|---|---|
| vLinker MS（ELM327 v2.3，声称兼容 ST 命令集） | 模式 1 是否生效；地址对回落是否可用 | 同一只读身份读收齐 `10 ... + 21 ...`，业务日志 path 记录正确 |
| 通用 ELM327 v1.5 / v2.1 克隆 | 是否实现 `ATFCSM1` | 同上 |
| 无 ST 扩展的简化克隆 | 两条路径都不可用时是否明确告警 | 中止进模块，文案为“适配器可能不支持自定义流控” |

结果回写本文件，并同步 issue #2 的后续说明。

### 2.4 交接包证据路径可移植性

2026-12-01 收口：`tools/` 下 Python / Node 脚本不再依赖旧主机的
`/Users/se818/...` 绝对路径。脚本统一通过 `tools/reference_paths.py` /
`tools/reference-paths.mjs` 查找包含 `decoded/` 与 `analysis/` 的证据根目录，
默认支持 `01-repo/ref`、同级 `02-431-original` 和旧布局
`porsche-mapper/ref`；换目录或换用户名时也可显式设置
`PORSCHE_REF_ROOT`（兼容 `E0_ROOT`）。

交接包内两份 `ALL_ACTINFO.BIN` 均已按原始尺寸和 SHA-256 校验；解码副本
`10166472` 字节、原始 V24.58 副本 `10166502` 字节。`data/actinfo-modules.json`
只记录稳定的 `ref/...` 逻辑路径，不再写入主机绝对路径。

回归入口：

```bash
node tools/verify-reference-paths.mjs
```

该门禁扫描全部 `tools/**/*.py|mjs|js`，并已接入 `npm test`。

## 3. 已退出当前待办的历史项

`GAP-INVENTORY-20261112.md` 的 D-1～D-5 是历史快照。现行
`tools/align431-rows.json` 中这些基线行均为 `verdict: A`，因此不再计入当前待办：

| 历史项 | 原问题 | 当前处置 |
|---|---|---|
| D-1 | 老代 KWP sessionless ECU 的 UDS 会话证据 | 已由原厂进模块序列和运行时门禁收口；sessionless ECU 不建立 UDS 会话 |
| D-2 | 例程 ID→功能语义 | 79/79 例程已有字节坐标，门禁 `D2_RID_79_79` |
| D-3 | `itemIds`、`coding-v2` 口径与 500 截断 | `itemIdsBackfill` 已落地，500 截断归零，门禁 `D3_ID_UNION` |
| D-4 | VIN 字符集主链/OBD 链口径 | 已统一为 `vinCharsetFilter`，门禁 `VIN_CHAIN_CONSISTENT` |
| D-5 | 枚举 `maxText` 异常值 | 现值 18407/18407 与原厂位宽规则一致（v0.8.5 数据全量重算后条目 13873→18407）；“34 条”为历史值，不再清洗 |

现行全链审计以 `npm run audit:align431` 为准。当前机读账本为
`41 baseline + 202 added = 243` 行，全部为 A。

以下内容同样不得再直接当作当前待办：

- `TAKEOVER.md` §5 中的 mode/变体历史剩余清单；后续均已收口，该节只保留方法论。
- HANDOFF 中过去的“未装机、未推 git、等待真机验证”等阶段性状态；是否仍成立必须回看后续提交和实车记录。
- `GAP-INVENTORY-20261112.md` 的 A/B/C/D 统计；该文是当时快照，不是当前计数。

## 4. 更新纪律

1. 新增当前问题时，先更新本文件，再在对应专业文档中追加现场证据。
2. 历史文档保留原文；已失效结论在顶部指向本文件，避免破坏取证时间线。
3. 只有验收条件满足后才从本文件移除问题。
4. 不使用旧文档中的历史计数代替现行命令输出。
