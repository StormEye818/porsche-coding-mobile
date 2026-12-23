# 2026-12-23 981 Cayman #29 / F-01 实车只读验收

## 环境

- 时间：2026-12-23 08:56:00.867–08:57:32.664（本地时间）。
- 车辆：981 Cayman；App 内选择 `Cayman（981）`，平台 `9X1`。
- 适配器：OBDLink MX+ `53935`，经典蓝牙 SPP；`ELM327 v1.4b`、电压 `12.2V`；
  协议 `ATSP6`（CAN 11bit/500k）。
- 平板：`HVA6FFSJ`（`TB350FU`）。
- 源码基线：`develop` `6214cd4e`，捕获树包含本次
  `0x0000xxxx / 0xFF00xxxx / 0x0010xxxx / 0xFF60xxxx` 请求键归一修复；该修复随后单独提交。
- APK SHA-256：`0328c06424c34f75681e895c34b208c4d376de0a9d2f5d57b7c99964b4ff2fab`。
- `app.bundle.js` SHA-256：`a741f930711a10e63faca167e255d32134a571bcd0985a37f946b54d9f361749`。

## 请求键普查与发现

当前 `data/bind-plan.json` 经 `bindPlanRuntimeRows()` 展开为 1,947 条 runtime 行：

- 1,709 条声明了请求键：`0x0030` × 1,434、低 16 位补零 `0x0000` × 245、
  `0x0010` × 22、`0xFF00` × 4、`0xFF60` × 4；
- 238 条无请求键继续作为显式 fail-closed 行。

首轮实车在 DME 的 `0x0000054A` 行出现一次 `LIVE_MAP_REQUEST_KEY_REQUIRED`，
随后第二条完整请求键才绑定成功。旧请求键归一仅接受 `0x0030/0xFF60` 与严格的 4 位低
16 位，遗漏了包内现有的 `0x0000` 补零、`0xFF00` 和 `0x0010` 形态。

修复后：

- 低 16 位补零形态只在显式声明 `kind=request-key` 时归一为 `0x0030xxxx`；裸数值
  `0x54A` 仍拒绝；
- 包内已出现的四个完整请求键空间统一识别，完整 32 位范围比较使用无符号上下文；
- `verify-request-key-binding` 增加全部 runtime 键归一断言，当前 25/25。

## DME：measured 地址 `0x7E0/0x7E8`

- `0x0e01` 首条 runtime 行：请求键 `0x0000054A`（归一 `0x0030054A`）、
  `source=truth`、`e0Coord=PORSCHE_SYS_DATA.BIN:0xF3D2`、CAN `0x7E0/0x7E8`。
- 修正版日志先记录“按包内请求键行执行单帧 22 14 09 绑定确认”，随后只有一次实际探针：
  `221409` → `[7E8] 7F2212` → `✅ ECM/DME → 0x7E0/0x7E8`。
- 修正版日志中 `LIVE_MAP_REQUEST_KEY_REQUIRED` 为 0，首条低 16 位请求键不再被跳过。
- 绑定后流控为 `模式1 FCSH=7E0`；原厂序列 `1089 → 1A9F → 1089` 执行完成，
  `1A9F` 识别 `P200`，首命中 `DME_BDE_Continental · SDI9_1_981_3_4L_EU5`。

## BCM_hinten：非标准地址 `0x70D/0x777`

- `0x0e23` 首条 runtime 行：请求键 `0x003004FF`、`source=truth`、
  `e0Coord=PORSCHE_SYS_DATA.BIN:0x1191E`、CAN `0x70D/0x777`。
- 实际探针：`221409` → `[777] 7F2231` → `✅ 后端电子设备 → 0x70D/0x777`。
- #2 / ADR-0004 流控链正常：`模式1 FCSH=70D`。
- `22F1A2` 收到 `777 10 09 62 F1 A2 30 35 30` 与连续帧
  `777 21 30 31 38 A2 30 35 30`，重组识别 `050018`，首命中
  `BCM_hinten · BCM_hinten_9x1_GT4`。

## 边界与结论

- 全程只读：业务日志中 `>> 11/14/17/27/2E/2F/31/3B` 写类请求为 0。
- 本轮未读取 VIN；无新增 VIN 脱敏项。
- 981 Cayman 覆盖了 measured 地址和 `rx != tx+8` 的非标准地址两类 F-01 路径；
  DME 首条低 16 位补零行与 BCM 首条完整请求键行均经过 `221409 + 实际 frameId` 确认。
- 三个写发布开关继续全部关闭；本轮关闭的是 #29 / F-01 的实车只读地址绑定验收，不是
  真实写入或 F-08 特殊功能发布。

## 证据

- 入库业务日志：`docs/realcar/2026-12-23-981-f01-binding-accept.txt`，58 行，
  SHA-256 `88ff8ee416b6c1d98655af721f390217c851f2e5e71936820b95b738a33e1961`。
- 修正版连续原始捕获（不入库）：
  `../logs/realcar-20261223/02-981-f01-binding-fixed.logcat`，
  SHA-256 `bb935d8ae36d161b9b019eaf4fdd6e1621344651bb4c63cca68c54cfef78c57c`。
- 修正版设备缓冲导出（不入库）：
  `../logs/realcar-20261223/02-981-f01-binding-fixed-device-dump.logcat`，
  SHA-256 `8a413da2bb4f28d807b2deb0739eadb7edcbb9f8b53adc3b39cd991377952ea6`。
- 发现缺陷的首轮日志（不入库）：
  `../logs/realcar-20261223/01-981-f01-binding.logcat`，
  SHA-256 `a1574980022d69ea987f969158aae5ce9e4039f30d7c501f0362a14ea21f194b`。
