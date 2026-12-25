# 执行项 4：路由、会话与 seed/key 独立账本

本证据只由参考包原始字节、当前消费产物和真实运行时生成。控制流回放与合成反例均保持离线身份，不冒充实车观察。

## 原始字节来源

- `PORSCHE_SYS_DATA.BIN`，440,820 字节，SHA-256 `18dca0abdc181510beef8667146f9febac08857e05612a6bb87f8c474d7cc522`。
- `GAG_COMMAND.GAG.bin`，49,883 字节，SHA-256 `300c899617d1aa43b9f860dc2ebfbe0eb820a27b27f2e1b7362eb696ec29d4bc`。
- `libPORSCHE_ENTERSYSPASSWORD.so`，591,520 字节，SHA-256 `fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2`。
- provider manifest 摘要 `8812b4f0d68f7bcdfbdf14c638746191203e6ebabe4a9c029e109835ca4fd5a3`。

机读账本为 `docs/audits/2026-12-24-item4-protocol-security-evidence.json`，生成器 `tools/audit-protocol-security.py` 从原始字节重新扫描，不复用导出器的路由或 tx/rx 结果。

## 闭合矩阵

| 域 | 独立重算结果 | 运行时交叉断言 |
|---|---|---|
| 路由 | 721 条记录、110 个 owner、16 个代际、22 个锚点 | 与 `data/sysdata-routing.json` 逐条双向相等 |
| comm/会话 | 805 个 ECU、874 条记录、3,350 个命中命令、737 个有会话 ECU | 与 `src/oem-session-table.js` 和 `src/oem-enter-frames.js` 逐 ECU、逐序列、逐帧相等，共 803 个序列 ECU、3,350 帧 |
| cat10 地址 | 527 个原始子记录、506 个唯一 pair、499 个 ECU | 保留既有 cat10 精确地址证据；不再把唯一可执行来源限为 cat10 |
| cat30 探针地址 | 45 个同一子记录携带 `0x10` 会话帧的 pair、45 个 ECU | 39 个没有 cat10 的 ECU 将其作为 `commCat30-enterPair` 探针候选；均 `bindDirect=false`，仍须实际回帧绑定 |
| bind-plan | 625 个 ECU；451 ECU 的 457 个静态 pair；账本分类为 451 verified、287 placeholder、67 unproven | 所有 pair 均命中原始 comm 记录；删除 requestKeys 后 0x0E23 选择行归零；错地址不能命中原始记录 |
| seed/key | 204 个 provider、1,208 条向量、4 个未证条目 | 204 个 provider 全部能由 manifest 铸造并通过现场向量复核；伪造 verified、坏向量、错 seed 宽度和未知 0x1D state 均拒算且安全访问零发帧 |

`oemSessionFor()` 对无会话证据返回 `null`，`enterSessionFor()` 保持零诊断帧 fail-closed；68 个老代 sessionless ECU 不发送 UDS 会话帧。生成器注释已从“无证据回退 10 89”修正为“返回 null，由调用方 fail-closed”。

## 验证

- `python3 tools/audit-protocol-security.py`：重算并写出机读账本。
- `node tools/verify-item4-protocol-security.mjs`：22 项通过。
- `node tools/verify-bindplan-runtime-contract.mjs`：28 项通过，包含账本 457 pair 交叉断言。
- `node tools/verify-oem-session.mjs`：33 项通过，包含账本 737 会话交叉断言。
- `node tools/verify-seedkey-provider-binding.mjs`：30 项通过，包含逐 provider 账本交叉断言。
- 生成器/消费者契约登记 `tools/audit-protocol-security.py → 机读账本 → verify-item4-protocol-security.mjs`；执行项 4 全部账本登记后的最终契约为 `count=47 external=3`。

## 边界

离线矩阵只证明参考包字节、当前运行时投影和 fail-closed 反例一致。新恢复的请求键或地址仍需要对应 ECU 的真实只读回帧才能升级为实车已验证；provider 向量通过不代表真实 ECU 已接受 key，真实写入、特殊功能和编程开关保持关闭。
