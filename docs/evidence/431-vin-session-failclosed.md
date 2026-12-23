# VIN 固定17字节与会话证据 fail-closed

## 原厂字节

libPORSCHE_SYSP.so：415,272 字节，SHA-256 a1e81fe9ade6f9a016d997988568253d92f778e9b0a43822da8e98b1af6082ca。文件/虚拟地址 0x02a4b4 起为车辆 VIN 读取函数体；0x02a5bc 原始字节 11 22，Capstone 解码 movs r2,#0x11，长度固定 17。该坐标与当前验证器独立哈希读取。

## 实现修复

- src/coder.js readVehicleIdentity：VIN 键只从响应数据区取原始17字节，长度不足17不赋值为 VIN；不再删除中间 NUL，不再以 >=11 接受短串；车名键仍独立按文本处理。
- src/coder.js sessionForService/enterSessionFor：只允许七种已知 SERVICE_KINDS；当前 ECU 的 OEM 序列含目标会话时选它，有 oemSession 上下文时用它，调用方显式 opts.session 时标 explicit-caller；三者都没有时抛 SESSION_EVIDENCE_MISSING 且零发帧，删除未知 kind 回落0x89。_lastSessionEvidence记录 kind/session/source。

## 验证

- `tools/verify-vin-fixed17.mjs`：覆盖原厂哈希/字节、UDS 中路 NUL 原样保留、截短 VIN 拒绝和 KWP 只取固定长度。
- `tools/verify-runtime-safety.mjs`：覆盖无证据零发帧、未知 kind 拒绝和显式会话走真实方法。
- 会话、全链与端到端相关回归均已复跑；执行入口以仓库 `package.json` 的 test 脚本为准。
- 原厂车辆识别分支0x22450不在本证据范围，仍待离线重放；本文件只关闭审计F-02与F-03。
