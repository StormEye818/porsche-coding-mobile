# 技术架构

本文说明 Porsche Coder 的分层、主要数据流和目录边界。功能操作见
[用户指南](USER-GUIDE.md)，构建流程见 [开发指南](DEVELOPMENT.md)。

## 技术栈

| 层 | 技术 |
|---|---|
| 前端 | HTML / CSS / JavaScript，使用 esbuild 打包 |
| iOS 容器 | Capacitor 8 + Swift 插件 |
| Android 容器 | Capacitor 8 |
| 诊断协议 | KWP / UDS，ISO-TP 多帧，按记录中的服务成帧 |
| 数据 | 按平台、模块和运行时确认变体懒加载 JSON，关系与原始坐标可回查 |

## 分层结构

```text
用户界面
  └─ src/app.js                    页面、选择流程、功能编排
      ├─ variant.js / probe.js     车型、变体、模块身份识别
      ├─ ownership.js              平台域归属与当前 DSN 变体证明
      ├─ write-alignment.js        写入路径与运行时证据判定
      └─ coder.js                  会话、读、写、安全访问、回读事务
          ├─ schema.js             字段解码、编码、位宽和可写性
          ├─ seedkey-*.js          seed/key 算法与分发
          └─ elm327.js             适配器命令与诊断消息
              ├─ port-channel.js   平台 × 接头类型的通道分流
              ├─ mfi-port.js       iOS MFi 外部配件通道
              ├─ bt-port.js        Android SPP / BLE 通道
              └─ mock-adapter.js   模拟模式与测试重放
```

### 识别层

`variant.js` 和 `probe.js` 负责根据 VIN、模块身份和车型数据确定当前变体。
识别结果不完整时必须中止进入模块，不能猜成相邻年款或变体。

`model-bindings.json` 与 `MENU.BIN` 证明车型所属平台；
`model-variant-relations.json` 将平台内的模块、变体、记录坐标和 DSN/JOB 选择器串起来。
平台内变体由当前 ECU 的 DSN 正响应选择，不能把平台候选改名成静态车型归属。

### 事务层

`coder.js` 负责逐 ECU 进入会话、读取、写入、安全访问和回读。
读写服务由每条编码记录携带：读服务使用 KWP/UDS 对应标识符，
写服务只接受受支持的写 SID。

### 安全与证据层

`schema.js` 校验字段位宽、值域和可写性。`write-alignment.js` 检查车型、模块记录、
地址和会话家族是否具备运行时写入证据。`seedkey-*.js` 按模块记录的算法参数
选择 seed/key 实现；无法确定时抛错并阻止写入。

`coder.js` 的真实传输写发布按 `coding`、`special`、`programming` 三个域独立控制。
普通编码、特殊功能和未来编程各有开关且默认关闭；`17/27` 安全访问必须由调用方显式
声明域，特殊入口在第一个会话帧前校验 `special`。该边界见 ADR 0019，门禁为
`tools/verify-write-domain-gates.mjs`。

## 数据流

### 构建期数据流

```text
src/ + data/
  ├─ npm run sync
  │   ├─ esbuild → www/app.bundle.js
  │   ├─ 复制 data/ → www/data/
  │   └─ 更新 Capacitor 配置
  └─ npx cap sync / copy
      ├─ Android assets/public/
      └─ iOS App/public/
```

`data/` 是唯一源数据。`www/` 和原生 `public/` 是可重建产物，不回写源目录。

### 运行时诊断流

```text
选择车型 / 自动读取 VIN
  → 变体与模块身份识别
  → 选择适配器通道（MFi / SPP / BLE / 模拟）
  → 建立 ECU 会话
  → 读取字段或执行写事务
  → 回读校验
  → 更新界面并记录失败状态
```

普通读取和写入都通过 `Coder` 构造记录级请求，不根据 ECU 名称猜测服务或地址。
模块混用 KWP 和 UDS 时，由当前编码记录的读写 SID 决定帧构造。

## 目录结构

```text
porsche-coder/
├── src/                        前端、协议和数据模型源码
│   ├── app.js                  主应用逻辑
│   ├── coder.js                会话、读写、安全访问和回读事务
│   ├── schema.js               参数校验、字段编解码
│   ├── variant.js              车型/变体识别
│   ├── ownership.js            平台域归属与运行时变体证明
│   ├── probe.js                模块候选与身份匹配
│   ├── oem-enter-frames.js     原厂进模块帧序
│   ├── oem-session-table.js    逐 ECU 会话表
│   ├── write-alignment.js      写入路径对齐与运行时证据
│   ├── programming-ir.js       431 编程离线 IR、分块计算与回放状态机
│   ├── seedkey-*.js            安全访问算法和分发
│   ├── elm327.js               ELM327 AT 命令与诊断消息
│   ├── port-channel.js         平台与接头类型分流
│   ├── mfi-port.js             iOS MFi 通道
│   ├── bt-port.js              SPP / BLE 通道
│   ├── link-doctor.js          连接自检
│   ├── adapter.js              适配器识别
│   └── mock-adapter.js         模拟适配器
├── data/                       受版本控制的诊断源数据
├── scripts/                    构建、部署和完整测试入口
├── tools/                      数据构建、审计与门禁
├── ios/App/                    iOS 工程与 Swift 插件
├── android/                    Android 工程
└── docs/                       用户、开发、架构、安全和证据文档
```

## 证据与当前状态

诊断行为不以 README 描述代替证据。现行状态和已知问题见
[当前状态](CURRENT-STATUS.md)；全链路判据和帧序证据见：

- [全链路真实对齐](ARCH-全链路真实对齐-20261120.md)
- [431 Linkmap 证据](evidence/431-linkmap-20261120.md)
- [431 Post-entry 证据](evidence/431-postentry-20261120.md)
- [431 全车型静态证据](evidence/431-static-allmodels-20261120.md)

静态证据、模拟回放和真车结果必须保持边界。缺少证据的路径应拒绝写入，
不得用相邻车型、默认服务或合成成功应答补洞。
