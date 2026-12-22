# 以包内 SO 机器码重放作为 seed/key provider 授权来源

seed/key provider 的 `verified` 不能只表示 JavaScript 实现能复算一组内置向量。
授权来源必须是包内 `libPORSCHE_ENTERSYSPASSWORD.so` 的机器码执行结果，并与函数
字节签名和向量逐项绑定；未被重放证明的 provider 或 seed 宽度继续失败关闭。

## Status

Accepted（2026-12-22；真实写入保持关闭）

## 背景

当前 manifest 包含 163 个 provider 和 880 条向量：130 个 ASAP variant 与 29 个
mode-dispatch。旧流程只用 JavaScript `computeVariantKey()` / `resolveKey()` 复算
`SEEDKEY-REGISTRY-SELFCHECK.json` 和 `SEEDKEY-MODE-MAP.json`，这只能证明 JS 与
内置样本一致，不能证明样本输出来自原厂机器码。SO 中实际存在对应函数；旧流程还
误报过 2 字节 seed 支持宽度，并漏掉了 4 个省略中缀的 ASAP 符号。

## Decision

1. `tools/seedkey-so-oracle.py` 使用 Unicorn 映射包内 SO，按 provider 的函数入口执行
   机器码，输入 seed 来自 manifest，输出写入 `tools/seedkey-so-oracle-vectors.json`，
   同时记录 SO artifact 哈希。
2. ASAP provider 绑定精确函数符号、VA、文件偏移、长度和函数字节 SHA-256；mode
   provider 绑定具体 `Porsche_Mode_X` 函数，并保留 `PORSCHESecurityModel` 分派函数
   的字节签名。
3. `tools/build-seedkey-provider-manifest.mjs` 以 SO oracle 输出为向量来源；只有
   JavaScript 实现逐条复算一致、函数字节签名一致、SO artifact 哈希一致的 provider
   才写入 `verified:true`。
4. `seedWidths` 只声明 oracle 向量实际证明的宽度。当前所有 provider 仅有 4 字节
   向量，因此只声明 `[4]`；2 字节、3 字节及其他未证宽度在 `mintBoundProvider()`
   入口拒绝。
5. `mode:0x1D` 的运行时 state 尚未完成 per-ECU 绑定，`algo:A/9x7GW`、`algo:B` 等
   未形成独立重放链的项继续列入 `unverifiable`，不得写入可写 provider。
6. 生成后的 manifest、内嵌到 `src/seedkey.js` 的绑定块和 oracle JSON 必须保持同一
   SO 哈希与向量逐字节一致；篡改任一向量、函数签名或 artifact 哈希都使门禁失败。

## Considered Options

- **继续用 JS 自检向量作为授权依据**：拒绝。JS 自检不能证明向量来自包内机器码。
- **把 2 字节 seed 写进声明以兼容旧测试**：拒绝。没有 SO 输出向量就不能声明支持。
- **依赖 JS 运行时 API 自证所有 provider**：拒绝。受控工厂只能验证 JS 复算，不能
  替代 SO 重放证据。
- **把 `PORSCHESecurityModel` 分派函数作为所有 mode 的唯一函数签名**：拒绝。每个
  mode 还应绑定实际执行的 `Porsche_Mode_X` 函数，避免分派变更隐藏在公共函数后面。

## Consequences

- 没有 Unicorn 的测试环境仍可使用已固化并校验哈希的 oracle 向量；重新生成时需要
  安装 `unicorn` 临时虚拟环境并执行 `tools/seedkey-so-oracle.py`。
- provider 数量从旧快照的 159/860 更新为 163/880；4 个符号中缀问题、重复
  `nonasap:*` 分类和虚假的 `[2,4]` 宽度声明已清除。
- 未证 provider、未证 seed 宽度和 `mode:0x1D` 保持失败关闭；这不构成 `writeRelease`
  的授权。
- 每次原厂 SO 或 manifest 输入变化都必须重新执行 oracle、重建 manifest 与运行时
  绑定块，并运行 `verify-seedkey-provider-binding`。

## 证据坐标

- `libPORSCHE_ENTERSYSPASSWORD.so`：`PORSCHESecurityModel` 与各 `ASAP1A_CCP_ComputeKeyFromSeed_*`、
  `Porsche_Mode_*` 符号。
- `tools/seedkey-so-oracle.py`、`tools/seedkey-so-oracle-vectors.json`。
- `tools/build-seedkey-provider-manifest.mjs`、`tools/seedkey-provider-manifest.json`。
- `src/seedkey.js`：`SEEDKEY_PROVIDER_BINDINGS`、`mintBoundProvider()`、
  `seedKeyProviderVerified()`。
- 回归：`tools/verify-seedkey-provider-binding.mjs`、`tools/verify-zero-base-p0-fixes-20261222.mjs`。

## 关联 ADR

- ADR 0006：seed/key 是写入资格链的一部分，读取完整性不能替代 provider 授权。
- ADR 0010：真实写地址仍必须取得原生绑定回执；本 ADR 只约束 provider 授权来源。
