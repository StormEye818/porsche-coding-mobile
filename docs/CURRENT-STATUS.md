# 当前状态与待办

> 最后核对：2026-11-30，代码基线 `635ddbe`。
>
> 本文件是当前状态的唯一入口。`HANDOFF.md`、`TAKEOVER*.md`、
> `GAP-INVENTORY-20261112.md` 等保留为历史记录、取证过程和方法说明；
> 其中出现的历史“待办”不得直接计入当前待办。

## 1. 当前产品问题

当前没有未关闭的 P0。以下 3 项均为 P1，并已登记为 GitHub issue：

| ID | 问题 | 当前状态 | 验收边界 |
|---|---|---|---|
| #2 / R-05 | OBDLink/ELM327 在非标准 CAN 地址下不会自动配置正确的流控地址 | 根因已定位；手工 `STCFCPA 70D,777` 可绕过，应用尚未产品化 | 新连接无需手工命令即可完整收到 `22F1A2` 的 `10 ... + 21 ...`；全程只用读取服务 |
| #3 / R-06 | `BCM_hinten_9x1_GT4` 身份已命中，但 `2200xx` 编码 DID 全部返回 NRC31 | 身份映射已完成；服务/DID 数据仍不可用 | 给出有证据的读取服务与 DID 集，不再整组 NRC31；无法确认时必须 fail-closed |
| #4 | Android 12+ 缺少蓝牙运行时权限，连接自检调用 `getPairedDevices()` 时闪退 | 已在本地修复并通过 `TB350FU` 真机验收；待提交并关闭 issue | 拒绝权限时进程不退出、`getPairedDevices()` 不被调用；授权后可继续自检 |

关联文档：

- [`docs/TODO-ELM327-FLOW-CONTROL-COMPAT-20261130.md`](./TODO-ELM327-FLOW-CONTROL-COMPAT-20261130.md)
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

## 3. 已退出当前待办的历史项

`GAP-INVENTORY-20261112.md` 的 D-1～D-5 是历史快照。现行
`tools/align431-rows.json` 中这些基线行均为 `verdict: A`，因此不再计入当前待办：

| 历史项 | 原问题 | 当前处置 |
|---|---|---|
| D-1 | 老代 KWP sessionless ECU 的 UDS 会话证据 | 已由原厂进模块序列和运行时门禁收口；sessionless ECU 不建立 UDS 会话 |
| D-2 | 例程 ID→功能语义 | 79/79 例程已有字节坐标，门禁 `D2_RID_79_79` |
| D-3 | `itemIds`、`coding-v2` 口径与 500 截断 | `itemIdsBackfill` 已落地，500 截断归零，门禁 `D3_ID_UNION` |
| D-4 | VIN 字符集主链/OBD 链口径 | 已统一为 `vinCharsetFilter`，门禁 `VIN_CHAIN_CONSISTENT` |
| D-5 | 枚举 `maxText` 异常值 | 现值 13873/13873 与原厂位宽规则一致；“34 条”为历史值，不再清洗 |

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
