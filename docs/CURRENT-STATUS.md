# 当前状态与待办

> **2026-12-31 QA/审计机制加固（工程环境与门禁，不改产品行为）**：
> ① 实车脱敏：恢复 `docs/realcar/2026-12-18-981-issue15-16-readonly.txt` 的脱敏字节
> （`33590fee` 数据重生成时误覆盖回原始 VIN；修复后 sha256 = `c43c1c39…` 与 sidecar 一致，不改写历史提交），
> 新增 `tools/verify-realcar-redaction.mjs`（sidecar 双 sha + 未掩码 VIN 文本/hex 扫描 + 合成 VIN 白名单逐字核对）入链。
> ② 禁词多渠：规则收敛到 `tools/wording-ban.mjs`；`verify-release-surface-words.mjs` 扫发布面与
> `--artifact` 工件（`build-android.sh`/`install-device.sh` 改为调用它，去掉内联 `grep || true`）；
> `verify-commit-wording.mjs` 查 HEAD + 未推送提交；`tools/check-wording.mjs` 供 issue/评论发布前自检。
> ③ `npm test` 改由 `scripts/run-gates.mjs` 驱动（`scripts/gate-steps.json` 步骤表，失败继续 + `GATES_SUMMARY`），
> 新增 `verify-gate-inventory.mjs`（孤儿门禁判红），孤儿脚本 `verify-write-truth-alignment.py` 更名 `xcheck-model-write-truth.py`，
> `verify-sysp-native-loader.py` 入表。
> ④ SKIP 统一严格开关：`verify-comm-timeouts` / `verify-catalog-frame-bytes` 的 SKIP 在
> `ALIGN431_REQUIRE_LOCAL_ASSETS=1` 下升级为 FAIL；`verify-acceptance-mode.mjs` 输出 `ACCEPTANCE_MODE=E0_FULL|E0_ABSENT`
> 两档机器行（缺席档 `byte_checks=not_verified`，不得声称字节核对通过）；`HANDOFF-V085` 删除机器路径约定。
> ⑤ `audit-release-surface.py --check` 入链（快照不符列 DIFF 退出 1）；独立 QA 留痕规范写入工程规范 §8，
> 本批验收记录 `docs/audits/2026-12-31-qa-mechanism-hardening-acceptance.md`。
> 全链 `npm test` 与独立 QA 结果见该验收记录；未 push、未发版。
> ⑥ 独立 QA 复核（提交 `95cbaac7`）发现并已修：两档不一致（`verify-reference-paths.mjs` 在
> `E0_ABSENT` 非严格档误判红 → 已修，缺席非严格 exit 0 / 严格 exit 1）；`verify-gate-inventory.mjs`
> 引用池过宽与无步数基线（注释即算登记、删步骤不红 → 已收窄 + `MIN_STEPS=107` 与关键 id 基线）；
> `run-gates.mjs` 子集输出标 `scope=subset` 且 `--only` 缺参退出 1；脱敏门禁补
> `originalSha256==redactedSha256` 且文件含 VIN 形态的不自洽判红（VIN 缺席的无操作脱敏仍放行）。
> ⑦ 干净 clone 严格档全链暴露 1 处新引入的可移植性问题并已修：`audit-release-surface.py` 账本原先把
> 本机 ignored 离线产物与本机 ignored 生成器计入 `sources/summary`，`--check` 在主树绿、干净 clone 红。
> 现改为**可发布面口径**（顶层 `data/*.json` 仅计 git 跟踪或可由跟踪 `.gz` 还原者；生成器候选只认 `tools/` 入库文件），
> 证据快照重生成（`top=47 sync=4432 identical=4432 dynamic=3`，sha256=`179298680838b6cd…`），
> `verify-item4-release-surface.mjs` 常量同步为 47/19/8/20、4432、sources=47。
> 严格档 `npm run test:full` 仍要求本机 gitignored `ref/` 反编译件（`ref/reverse/ghidra/...`，不在交接参考包内），
> 因此严格档只在主树验收；干净 clone 走容错档 `npm test`（参考包经 `PORSCHE_REF_ROOT` 得 `E0_FULL`，`SKIP_REF` 按设计跳过）。

> **2026-12-31 Python 门禁环境可移植化（工程环境，不改产品行为）**：全链中的
> python3 门禁此前依赖创建机的绝对路径 venv，交接包跨机同步后失效（曾致
> `verify-programming-ir`、`verify-vehicle-identity-profiles` 因缺 capstone/unicorn
> 报错）。`npm test` 链首现经 `scripts/ensure-python-venv.mjs` 探测仓库自带的
> `.venv` 并自愈重建（capstone 5.0 系 + unicorn 2.1 系），再以
> `PATH="$PWD/.venv/bin:$PATH"` 运行整条门禁链；全部路径相对仓库根解析，换机后
> venv 失效会自动重建，无硬编码路径。依赖口径已收敛到仓库根 `pyproject.toml`
> （`uv.lock` 锁定精确版本），作为单一事实来源。主树与干净 clone（无 `.venv`
> 起步）全链均复现 exit 0。

> **2026-12-31 #39 蓝牙断连重连后旧模块页与退出日志模块名修复（离线实现，未实车复验）**：
> 复查 2026-12-30 实车记录后确认两处根因。其一，重连自检成功后新建的 `Coder` 默认
> `ecuName='DME'` 且没有原厂会话证据，旧模块页却仍留在导航栈顶，点击“读故障码”走
> `coder.enterSessionFor('ident')` 时因缺少会话字节证据 fail-closed；退出模块日志用
> `coder.ecuName` 打出“已退出 DME”，与当时页面不一致。其二，断连与自检只使读取会话
> 失效，没有清理失效的模块页。现已在 `src/app.js` 修复：`exitSystem` 优先取导航栈当前
> `sys` 层标题（并以进入模块时记录的显示名作回退）；连接自检重建 `Coder` 后若
> `moduleReadInvalidated` 成立，则将旧模块页退回系统列表并提示重新进入模块，不自动
> 重进、不发退出会话帧、不伪造会话证据；读/清故障码前增加 `moduleReadContextValid()`
> 检查，失效时提示退出并重新进入模块。新增
> `node tools/verify-issue39-reconnect-module-context.mjs`（12 项）并接入 `npm test`，
> 既有 `verify-issue22`、`verify-transport-close`、`verify-write-domain-gates` 通过。
> 尚未构建新 APK 或做 981 实车复验，[#39](https://github.com/StormEye818/porsche-coding-mobile/issues/39)
> 保持 open，等待实车确认重连后返回系统列表与退出日志模块名一致。

> **2026-12-30 981 Cayman 实车只读验证：#34 读码生效、#38 右后高度恢复（实车观察）**：
> 手动选择 `Cayman（981）` / `9X1`，ELM327 v1.4b（`ATSP6`，12.2 V），全程只读
> （请求 SID 仅 `10/18/19/1A/22/3E`，写类 0）。DME 对 `1800FF00` 返回
> `7E8 05 58 01 C4 18 21`，界面显示 1 个故障码 `U0418` 及原始码 `C418`、文本 ID
> `0x800003DE`、状态 `0x21`；#34 的 KWP 默认读码请求由跨变体推断升级为实车观察，
> 未再发送 `18004000` 或 `190289`。PASM `220000` 返回 25 字节，界面 5 项含右后高度
> `-1.75 mm`，#38 池尾记录恢复在本车展示确认。EPS `190289` 仍返回 2 个 UDS 故障码，
> 文本与状态与 2026-12-28 一致。观察到蓝牙断开重连后界面仍停留在旧模块页，此时点击
> 读码不发帧并 fail-closed 报“缺少会话字节证据”，退出重进模块后正常（已登记
> [#39](https://github.com/StormEye818/porsche-coding-mobile/issues/39)，P3，fail-closed 已保护读码路径）；
> #36 座椅与 #6 编码失败块本轮未覆盖。本轮日志未记录 APK 摘要。已于 2026-12-30 回写 GitHub issue 并关闭
> #34、#38。证据见
> [981 Cayman #34/#38 只读实车记录](./realcar/2026-12-30-981-cayman-issue34-38-readonly.md)。

> **2026-12-30 #38 测量池抽取循环边界修复（离线数据）**：排查 981 PASM
> `PASM_9x1_a2_1` 缺少右后高度后，确认根因不是变体过滤，而是
> `tools/build-package-runtime.py` 的 base 探测与导出循环把 `ce - mp - 16` 当作开区间
> 终点，裁掉测量池最后一条完整 16 字节记录。统一改为 `i + 16 <= pool_len`
> （`measure_record_range()`），并同步 `tools/audit-read-measure-coding.py` 独立重算器。
> 重新生成 14 平台测量数据：总记录 `572,514 → 575,493`（+2,979；其中 49 个单字段
> 变体整组恢复、15 个 base 重选池各补回池尾记录）。981 PASM `22 00 00` 现定义偏移
> `5/7/9/11` 四轮高度，右后字段 decodedOffset `8724906`、公式 `0xF000261C`；
> `BCM_hinten` 两条池尾记录恢复。新增
> `python3 tools/verify-issue38-measure-pool-bounds.py`（17 项）并接入 `npm test`；
> 测量分组读取、item4 读取/测量/编码与发布面门禁、e2e/全链路审计通过。未改 DSN
> 身份、变体、过滤、写入路径、安全访问或 ELM327 只读边界；新数据进入 APK 的实车
> 展示仍待构建后只读确认。证据见
> [issue #38 测量池抽取](./evidence/issue38-measure-pool-bounds.md)；
> 原 PASM 对照见 [981 PASM 数据流过程与当前实现对照](./evidence/2026-12-29-pasm-data-stream-reference-vs-current.md)。

> **2026-12-29 参考文献对照：981 PASM 四轮高度与数据流读取（历史快照；根因已由
> 2026-12-30 #38 更正为测量池抽取循环边界）**：参考实现使用专用诊断
> 硬件直连总线时，先以公共 OBD `09 00/09 02` 读取 VIN，再读取网关，随后进入
> `0x755/0x7BF` 的 PASM；进入序列与当前 App 一致。其 `22 00 00` 返回 25 字节
> ISO-TP 响应，四轮高度位于数据区 `5/7/9/11`。当前身份正确选中
> `PASM_PADM · PASM_9x1_a2_1`，但该变体的 `data/measure.json` 仅定义偏移 `5/7/9`，
> 因 `filterMeasuresForContext()` 精确按变体过滤而隐藏右后高度。参考实现还会保持会话
> 并连续轮询，当前 ELM327 路径为用户点击一次只读一帧。下一步先核对参考包的数据流
> 选择键，不能未经证据直接把变体改成 `PASM_PADM_9x1_a2_1`，也不能把参考硬件的约
> 20 Hz 时序写成 ELM327 等价要求。详见
> [981 PASM 数据流过程与当前实现对照](./evidence/2026-12-29-pasm-data-stream-reference-vs-current.md)。
> 已在 [#38](https://github.com/StormEye818/porsche-coding-mobile/issues/38)
> 登记为 P2 bug；连续刷新和网关阶段仍是该问题之后的证据核对项。

> **2026-12-28 #34/#35/#36/#6 只读实车复验结果**：使用
> `50969b27a20ca6165ab9f92d11fe848c78e49ba3b985cec013214a27c67dde88`，
> 手动选择 `Cayman（981）` / `9X1`，全程请求 SID 仅为 `10/18/19/1A/22/3E`。
> #34：DME 不再误发 `190289`，只发一次 `18004000` 并收到 `7F 18 12`；协议选择修复通过，
> 但该 DME 仍未接受默认 KWP 读码请求，issue 保持 open，下一步需证据化实际只读路径。
> #35：EPS `190289` 正响应，界面正确展示 `U012002`、`U012085`、上下文文本 ID、
> 故障类型和 `0x28` 两位状态；离线与实车证据闭合，已回写并关闭。
> #36：驾驶员侧座椅向 `0x0519/0x0302` 实际发送 9 次 `221409`，全部 `NO DATA`；UI
> 正确显示“已发帧但无有效应答”，但没有绑定或身份，issue 保持 open，下一步先复核候选
> 消费条件与实际路由，不扩大试发。
> #6：`0550/0551` 返回 NRC33、`060A` 返回 NRC22，字段均显示“未读（不可用）”、
> 批量写入禁用，且没有自动发送 `27`；当前 Cayman 上的 UI 修复通过，#6 仍待 Boxster
> 适用模块最终复验。`0623/0635` 是通用数据中的全景天窗/车顶遮阳帘组，不是 981
> Cayman/Boxster 可选配置，只作为失败显示样本，不解释为车辆缺少配置。
> 记录与反例见
> [981 Cayman 手动选择实车只读工作](./realcar/2026-12-28-981-cayman-issues-34-35-36-6.md)。

> **2026-12-28 实车后的实现收口**：#36 的 `cat=0x30` A/C 已按参考导出器原有边界
> 收回到离线家族默认，不再进入生产 `bind-plan`。`0x0e4c/0x0e4e` 保留请求键，但运行时
> 候选重新归零，进入模块前不发 `221409`；此前“未发帧”和“已发帧无有效应答”的提示
> 区分继续保留。#34 已将实车 `18004000 → 7F1812` 加入回归，确认单发失败且不回退；
> 参考 DME 专用库 `E1_DME_EDC17_GenerateReadinessCode@0x1a6a8` 后，KWP 默认已改为
> `1800FF00`：该函数在 `0x1a8d2..0x1a8e8` 发送 VA `0x6d7ac` 的 `05 04 18 00 FF 00`，
> 且 GAG rec#932 给出相同帧。该证据仍属跨变体推断，981 DME 是否接受待只读实车确认。
> #35 保持关闭；#6 的功能证据
> 有效，是否必须等待 Boxster 一次最终展示复验仍按验收范围决定。包含以上收口的新调试
> APK SHA-256 为 `0e39008f7e7e414afd9074530c44331e657de2ff2ebfc8b301992dee0d116f9d`；
> 尚未安装或用于新的实车验证。

> **2026-12-24 #34 DTC 协议族证据覆盖修复（历史快照；实车状态以顶部 2026-12-28 为准）**：当前 ECU 的
> 正响应服务改为累计保存，后来的共享 `22 → 62` 不再抹去先前 `1A → 5A` 的 KWP 专有
> 证据。选择顺序为逐 sysId 精确行或显式协议族、实际成功的 `18/19` 读码证据、
> KWP 专有 `1A/21` 正响应、仅有共享 `22` 时的 UDS 兼容回落；没有正响应证据仍
> fail-closed。981 DME 离线回放只发 `18004000`，不重演误发 `190289`；EPS 回放继续
> 发送 `190289` 并逐字节解析已记录的 UDS 载荷。新增
> 离线读码闭环继续补齐：KWP 读码不再允许空传输；只有完整 `58 <count>` 正响应且
> 声明数量、descriptor 条长、实收记录一致时才解码，明确 `58 00` 显示零故障码。
> `58 00` 携带记录、声明两条只收一条、`NO DATA` 与 NRC 均保持失败，且不会改发
> `190289`。相关回归通过：`verify-issue34-dtc-protocol-family` 25 项、smoke 375 项、
> 端到端 125 项、格式解析审计 84 项与发布面 9 项。
> DME 是否接受 `18004000` 仍无实车观察，保持 #34 open，待新 APK 只读复验；证据与反例见
> [DTC 协议族证据优先级](./evidence/issue34-dtc-protocol-family.md)。

> **2026-12-24 #35 故障码上下文语义收口（历史快照；实车复验见顶部 2026-12-28）**：`data/dtc.json` 升
> schemaVersion 4，按 sysId 高位族与 descriptor 第 4 字节导出 151 条路由，覆盖
> `PORSCHEDTCMAP.BIN` 的 120 个映射块；导出的 50,320 个查表键全部落到有效 TCODE，
> 保留 50,870 条 TCODE 原文与 48 条通用故障类型。format 2 固定保留六位原始码，
> 可由两字节表示的映射另留四位 format 1 别名；因此 `008004 → 0x80000C87 →
> 旋转环，故障` 与 `0001 → 0x80003246 → 基本设置缺失或错误` 可同时成立。运行时必须
> 携带当前 sysId、变体和 descriptor；没有上下文时返回 `no-module-mapping`，不再用
> 全局 `preferredRaw` 或“全表唯一”跨 ECU 猜描述。3,392 个目录六位码中，2,638 个由
> 至少一条可达路由映射；其余 754 个没有包内可达映射，保留缺失原因，不猜文本。
>
> 对旧验收口径的纠正：EPS descriptor 的实际路由键是 `0x53`，不是 `0x01`。
> `PORSCHEDTCMAP.BIN:0x2FA8B` 把 `C12002` 映射到 `0x80000BE4`（“与发动机控制单元
> 无通信”）；旧口径引用的 `0x1A53` 属于另一个映射块的键 `0x01`，得到
> `0x80000177`（“与发动机控制单元通信”）。`C12085` 两条路由都为
> `0x800001B2`（“检查 PSM 控制单元故障记忆内容”）。另经控制流核对和只读执行回放，
> `GetSysDtcStaInfo` 所调 `GetDtcStaData/GetDtcStaID` 读取 `RESETSPEFUNMENU.BIN` 后返回
> 打包的 32 位值；该值不是 TCODE 或 `TEXT_CN` 文本 ID，例如受控输入得到
> `0x6AC50103`。因此没有把这些值解释成逐 ECU 状态文案。`0x28` 仍按 UDS/KWP 标准位
> 解码；其中四项与 `TEXT_CN` 精确文案对齐并携带文本 ID，其余四项明确标为协议标准
> 译文。未知协议继续返回 `unknown-status-mapping`。详见
> [DTC 上下文映射与状态边界](./evidence/issue35-dtc-context-and-status.md)。
>
> 验证：`verify-issue35-dtc-semantics` 21 项通过，覆盖 EPS 实车回传载荷、原生路由、
> format 1/2 同块键宽、状态文案文本 ID、描述缺失原因、UDS/KWP 状态与 UI 接线。

> **2026-12-25 #36 座椅 CAN 探针候选接入（历史快照；实车结果见顶部 2026-12-28）**：纠正
> “参考包没有座椅路由”的上一结论。`0x0e4c` 的 SYS_DATA comm `cat=0x30` 子记录
> `0x12E30` 同时携带 `22F1A2/22F189/22F1DF` 与 `1089`，其 A/C 字段复算为
> `0x0519/0x0302`；乘客侧 `0x0e4e` 为 `0x04EF/0x0303`。生产生成器现只接纳同一
> `cat=0x30` 子记录内含 `0x10` 会话帧的地址组，39 个缺少 `cat=0x10` 的 ECU 因此
> 获得记录级探针候选。候选保持 `bindDirect=false`，必须由 ELM327 实发 `221409`、
> 收到候选应答 ID 的实际回帧后才建立 adapter roundtrip；跨代推导仍隔离在
> `bind-plan-derived.json`。界面现区分“无权威路由，未发帧”与“已发帧但无有效应答”。
> 新 APK 上的驾驶员侧只读绑定、身份和至少一项版本读取仍待实车，#36 保持 open。

> **2026-12-25 #6 离线收口完成（历史快照；当前车实车结果见顶部 2026-12-28）**：981 Boxster 已实际命中
> `BCM_hinten_9x1_VR12` 与 `BCM_vorne_9x1_Basis_VR12`；软顶编码是 VR12 引用的
> `0x04B2`，`0x04B8` 不在该变体请求计划中。失败读块现在按当前模块会话缓存，重开零发帧；
> 只有显式重试未读取项才重发，仍失败时保持字段未读，成功后才恢复投影。读取失败的字段
> 不再生成批量变更，NRC22/33/72 固定显示条件不满足、受保护或通用编程失败的解释边界。
> 恢复页和提交入口共用成功读取凭据，页面或内存注入、复制、改写且没有当前凭据的备份会在
> 会话、安全访问和写帧之前被拒绝。新增生命周期门禁 18 项、未读控件门禁 6 项，并生成
> [变体级 DID 静态请求清单](./evidence/issue6-variant-did-requests.md)。这些结果属于模拟与
> 离线回归；#6 保持 open，关闭仍只差新 APK 在 Boxster 上确认 `060A/0623/0635/0550/0551`
> 的未读展示和只读安全边界。原始实车观察见
> [981 Boxster #6 按需读取只读复核](./realcar/2026-12-24-981-boxster-issue6-ondemand-read.md)。
> 完整 `NODE_OPTIONS='' npm test` 退出码 0；新调试 APK SHA-256 为
> `50969b27a20ca6165ab9f92d11fe848c78e49ba3b985cec013214a27c67dde88`，构建与反例记录见
> [Issue #6 生命周期与 NRC 边界](./evidence/issue6-nrc-and-lifecycle.md)。

> **2026-12-24 #35 故障码语义映射首轮（历史快照；已由顶部 schemaVersion 4 收口取代）**：`data/dtc.json` 升
> schemaVersion 3，在 50,870 条原文上加入 `PORSCHEDTCMAP.BIN` 的 156 条精确原始码→
> 文本 ID 映射和 `TCODES_CN.GAG` 的 48 条故障类型。`C12002 → 0x80000177`（与发动机
> 控制单元通信）、`C12085 → 0x800001B2`（检查 PSM 控制单元故障记忆内容）已由 EPS
> 实车回传载荷离线回归；同码多文本无精确映射时保持 ambiguous，不任取首条。运行时会
> 保留原始码、故障类型和状态；UDS `0x28` 解为 `confirmedDTC + testFailedSinceLastClear`
> （已确认的 DTC、最后一次清除后测试失败），故障类型 `0x85` 通用表无条目时保留未知。
> 新增 `verify-issue35-dtc-semantics` 13 项并接入 `npm test`；完整 `npm test` 退出码 0。
> 新 APK 上的界面文案仍待实车只读复验；逐步 ECU 的自定义状态文案表未冒充已对齐。

> **2026-12-24 实车只读发现并登记 #34（当时只记录；后续修复见顶部状态）**：981 Cayman 手动选择
> `Cayman（981）` / `9X1` 进入 DME（`0x0e01`、`0x7E0/0x7E8`）后，实车已观察
> `1089 → 50 89` 与 `1A9F → 5A 9F ...「P200」`；点击只读的“读故障码”后，App 误选了
> `190289`，ECU 返回 `7F 19 11`（NRC `0x11`，服务不支持），界面显示读取失败。代码路径
> 推断为原厂序列 `22F19E → 62...` 把 `lastReadSid` 记为 `0x22`，随后被
> `resolveDtcFamily` 归一为 UDS；实际影响先限定在本次 DME，其他模块尚未普查。
> 本轮未点击清码、写入、执行器、例程或编程入口，读取尝试未出现写类请求，也未把原始
> VIN 写入仓库或问题记录。问题和复现帧见
> [#34](https://github.com/StormEye818/porsche-coding-mobile/issues/34)。

> **2026-12-24 实车读码发现并登记 #35（语义解码待接通）**：EPS `0x0e45` 对 UDS
> `190289` 返回 11 字节有效载荷 `59 02 FF C1 20 02 28 C1 20 85 28`；当前界面能显示
> `U012002`/`U012085` 与原始状态 `0x28`，但中文均为“(无描述)”。参考包
> `PORSCHEDTCMAP.BIN` 已把原始码 `C12002/C12085` 分别映射到文本 ID
> `0x80000177`（与发动机控制单元通信）/`0x800001B2`（检查 PSM 控制单元故障记忆内容）；
> `TCODE_CN` 又存在同码多文本，不能任取首条。状态描述需按 ECU 走
> `RESETSPEFUNMENU.BIN → TEXT_CN`；通用 UDS `0x28` 位义为 confirmedDTC +
> testFailedSinceLastClear，但最终文案须以 EPS 变体状态表为准。故障类型 `0x02` 有通用表项，
> `0x85` 未查到，必须保留原值并区分各类缺失原因。本轮只登记、不改代码；详见
> [#35](https://github.com/StormEye818/porsche-coding-mobile/issues/35)。

> **2026-12-24 实车配置确认：座椅记忆为真实缺口，登记 #36（历史观察；探针候选接入见顶部）**：车主确认本车 14 向座椅
> 带座椅记忆。驾驶员侧 `0x0e4c` 实车尝试却在任何 CAN 帧之前
> `LIVE_MAP_NO_NATIVE_REPORT` fail-closed；生产绑定计划为 `mode=0x1002、n=0`、
> `cands/pairs/truth=[]`，只有 9 个请求键，没有 ELM327 可执行的权威 CAN 路由。
> `bind-plan-derived` 的跨代/表 A 候选标为 `notForRuntime`，不能试发。故它不是“未装备
> 无应答”，而是实际功能缺口；同时 UI 应区分“未发送：绑定证据缺失”与“已发送：
> 无应答”。详见 [#36](https://github.com/StormEye818/porsche-coding-mobile/issues/36)。

> **2026-12-24 审计修复项实车只读覆盖补充**：同一台 981 Cayman / `9X1`、APK
> `c4c53050…65421` 上补齐：① `elm-first` VIN 策略实车走 `0900 → 0902 → 1003 →
> 22F190` 分支（原始 VIN 响应仅在库外，入库摘录已脱敏/省略）；② DME 版本信息
> 17/17 个唯一块成功、失败 0；③ DME 数据流 `21 10` 一次请求返回 82 字节并刷新同组
> 76 项；④ 当前 schemaVersion 5 的 EPS `0x0e45` 视图经 `221409 → [77C] 7F2231`
> 绑定并以 `EPS_A2_3` 闭合；⑤ EPS 的 UDS 读码 `190289` 正响应并显示 2 个故障码，
> 没有清码，进一步把 #34 限定到 DME 协议族/读码请求选择。驾驶员侧座椅在发帧前
> fail-closed（车主确认本车 14 向记忆座椅，故是证据缺口 #36），倒车摄像头 `221409`
> 无应答；车主确认本车未装备后摄像头，因此该无应答符合配置预期。二者仍均不记作已绑定。
> 全程请求 SID 仅
> `09/10/19/1A/21/22/3E`，写类 0。记录见
> [审计修复项只读覆盖补充](./realcar/2026-12-24-981-audit-readonly-coverage.md)。

> **2026-12-24 执行项 5：最终严格整链验收通过**：代码基线 `aab18de4`，在干净隔离工作区完成 `npm ci`、同步、普通完整回归与 `ALIGN431_REQUIRE_LOCAL_ASSETS=1` 严格档；最终 `npm run test:full` 退出码 0。首轮严格档出现一次不可复现的嵌套 78 保活子进程瞬态失败，隔离严格复跑 5/0、P1/P2 21/0；补强诊断输出后完整严格档通过。离线工程审计执行项 0–5 均已收口，真实写入/例程/特殊功能/编程仍关闭。实车覆盖为 981 `9X1` 的已记录子集，`#6` Boxster、`#17` 写发布和 `#25` 特殊功能边界保持 open。报告见 [2026-12-24 最终严格整链验收](./audits/2026-12-24-final-strict-acceptance.md)。

> **2026-12-24 执行项 4 已收口**：路由/会话/seed-key、读取/测量/编码、写/例程/特殊功能/编程、UI/发布面四个独立账本均已落盘，新增门禁分别为 21、12、17、9 项；生成器消费者契约最终 `count=47`。写账本覆盖 818,674 条写记录，特殊功能按 issue #25 当前范围保持 0 可执行，真实写入/例程/特殊功能/编程仍关闭。执行项 5 随后完成，严格结果见上条。总览见 [执行项 4 收口](./evidence/item4-closure.md)。

> **2026-12-24 执行项 4：读取/测量/编码字段账本闭合**：独立审计器从 14 平台原始 `ALLDATA.BIN` 重算 818,723 条 coding、66,197 条 identity、369,057 个唯一键和 572,514 条测量记录；与 4,363 个运行时模型文件逐字段、逐偏移对账。新增门禁 12 项，实跑测量分组、Coder 读取帧、五种公式族编解码及不可逆公式拒写；全部静态记录保持 `canWrite=false`。证据见 [执行项 4：读取、测量与编码字段账本](./evidence/item4-read-measure-coding.md)。

> **2026-12-24 执行项 4：协议/安全独立账本闭合**：`tools/audit-protocol-security.py` 从原始 `SYS_DATA`、GAG 和原生密码库重算 721 条路由/110 owner、805 comm ECU、874 条 comm 记录、506 个唯一 cat10 pair、45 个含会话帧的 cat30 探针 pair、625 个 bind-plan ECU、457/451 静态 pair 及 204 provider/1,208 向量。新增 `verify-item4-protocol-security` 22 项，并把账本交叉断言接入 bind-plan、会话和 provider 三个既有门禁；缺 requestKey、错地址、无会话、伪造 verified、错向量、错 seed 宽度和未知 0x1D state 均 fail-closed。证据见 [执行项 4：路由、会话与 seed/key 独立账本](./evidence/item4-protocol-security.md)。

> **2026-12-24 ELM327 车辆识别策略接入**：真实连接创建的 Coder 启用显式 `elm-first`：优先经真实 ELM327 地址设置与诊断收发执行恢复出的 VIN 选择树，成功时 VIN 来源记为 `elm-policy:<分支>`；未证或失败时记录原因并继续现有保守链。两条 CAN 路线、固定 17 字节与中间 NUL、原地址恢复、成功来源和未证回退均有门禁；39 条原生向量、23 条线上帧、406 条平台 profile 与五组生成器消费者契约已登记，完整 `npm test` 退出码 0。复合脚本队列和缺地址旧式队列保持未证，脱敏捕获只证明结构和长度。审计执行项 2 按 ELM327 可证范围收口；未证队列的保守回退标为 `adapter-owned` fail-closed，不宣称全部参考行为等价。详见 [ELM327 车辆识别策略与运行时边界](./evidence/vehicle-identity-elm-policy.md)。

> **2026-12-23 DriveLinks 原生遗留边界闭合**：逐指令确认 `Xml_GetDriveLinksAddress@FILE:0x18a0c` 以 `u8 rowCount + u8 candidateCount + candidateCount×u4 + rows` 读取块，`0x28D3` 的 `0x14/0x01/0x003005EE` 走原厂普通路径，20 行转 active/verified；`Xml_GetDriveLinksData@0x18b74` 按记录自身 mode 分派，不要求行/记录 mode 相等，0x1001/0x1002 为 `u16 count + count×14B`。schemaVersion 5：有效唯一行 3,063、verified 3,036、invalid-record-header 27、placeholder12、inferred/ambiguous 0；92 条旧 MAP 范围外块已分类为35系统、1015 verified+6 placeholder。bind-plan 重生，PDK 不变，见 [DriveLinks 原生遗留边界闭合](./evidence/431-drivelinks-native-boundary.md)。

> **2026-12-23 从零审计 F-04：自有行为边界落盘**：新增机读清单 `src/own-design.js`，单列 8 条 `OUR_DESIGN` 行为（78 保活与总上限、ELM/串口请求键 roundtrip、5 个额外写安全策略），逐项记录启用条件、退出开关、无参考包字节坐标且不计入 431 一致性统计。`confirmAdapterRequestKey` 未显式传 `ownDesignEnabled:true` 时返回 `LIVE_MAP_OWN_DESIGN_DISABLED`；两处 ELM 路径显式开启，证明仍标 `OUR_DESIGN`，不写 native live-map。`verify-own-design-boundary` 已接入 `npm test`，证据见 [OWN_DESIGN 行为边界](./evidence/431-own-design-boundary.md)。F-01 原生入口 `0x22450` 已从入口回放到 `-1/0x55/0xAA` 出口；交叉引用证明它是按当前系统 ID 重试并调用下层回调的通用发送层，并非身份请求选择器，完整调用者与回调等价仍待闭合，详见审计报告。

> **2026-12-23 从零审计修复①与②**：VIN 取值按 SYSP:+0x2a5bc 的 movs r2,#0x11 恢复固定17字节，保留原始NUL、拒绝短串；会话服务无当前ECU证据或未知kind时 fail-closed 零发帧，不再回退0x89。新增 verify-vin-fixed17（5项），运行时安全回归30项及 oem-session/fullchain/zero-base/smoke/e2e 全通过。原厂0x22450车辆识别分支重放仍待完成，见证据 431-vin-session-failclosed.md。

> **2026-12-23 DRIVELINKS v3 完整性与绑定字段收口**：原始 BIN 复算 209 个系统键、1,070 个有效目录块、10,746 次行出现（3,075 个唯一物理行）。经现有规则确认的有效 mode 为 3,043 个唯一行，另有 12 个 0xFFFF 占位位置显式保留、不再截断后续行；0x28D3 的 20 个结构推读行单列 inferred，不进入绑定。恢复 0x0B1D/0x0C1D/0x0D1D/0x0E1D/0x0F1D 的截断行。映射表 980 条原始形态对账为 976 已覆盖 + 2 结构补回但原厂消费路径未闭合 + 2 邻块串读伪条目；BIN 另有 92 条映射表范围外条目。v3 升 schemaVersion=4，原始载荷按 cmdptr 去重保留完整区间与哈希；0x1010 仍为不透明模板，0x1001/0x1002 未证数组不再冒充已解码。bind-plan 仅从 verified 行计算 mode/n/nMixed，requestKeys 只纳入 active 行并排除占位/未知/inferred；受影响 ECU 保持 bindDirect=false，PDK 0x0102 回归通过。新门禁 verify-drivelinks-v3-completeness.py 已接入 npm test 与生成器契约，证据见 [DRIVELINKS v3 完整性与绑定字段审计](./evidence/431-drivelinks-v3-completeness.md)。 从零全链路审计的首批差异与修复方案见 [2026-12-23 从零全链路审计](./audits/2026-12-23-from-zero-fullchain-audit.md)：车辆识别原厂分支、VIN固定17字节、会话无证回退和OWN_DESIGN边界均单列，未把首次严格全链的生成器接线失败写成全绿。

> **2026-12-22 全链路零基线复核与修复**：见
> [`2026-12-22 全链路零基线审计`](./audits/2026-12-22-fullchain-zero-base-audit.md)
> 与机读证据。当前仍**不能开放真车写入**：`Coder.writeRelease=false`、
> `specialWriteRelease=false`、`programmingWriteRelease=false` 三个发布域全部关闭。
> 已落地：请求键绑定拆为 native `0x100359` 与 `adapter-request-key-roundtrip` 两种证明，
> ELM/串口须闭合包内请求键行、寻址回执、221409 与实际 `frameId==rx`；9X7 恢复 LID；
> 执行器默认状态禁用并覆盖 ALL_ACTINFO 8 个唯一平台块、按当前平台/模块/变体投影；
> 204 个 seed/key provider 的 1208 条向量由包内 SO 在 Unicorn 中重放（覆盖全部 DRIVELINKS 使用 mode 与 3 个 0x1D state；修正 0x2C/0x36 公式）；DTC format 1/2 解码与
> GAG/SYS_DATA 请求证据；测量 14 平台/572,514 行与 compound 子项展开；逐 ECU 服务会话、
> 老代 KWP `81`、平台化自动搜索；registry 未决项 14→0 且门禁对未决 fail-closed。
> F-11 已按包内真实结构拆成“车型→平台 / 平台→模块→变体→记录 / 当前 ECU
> DSN 运行时变体”三段并落地关系图；静态记录仍不可写，只有当前 DSN `recordRef`
> 与关系图完全闭合的内存副本才通过写资格。F-09 已把 107 个 DSN 引用公式全部接入
> 受限 CALC/SYSP VM（789/789 平台模块条目、`0x7F/0x8F/0xFF01` 分派和 SO 回放向量）；
> F-05 写流运行证明已扩展为 18 场景 / 141 帧，覆盖 5 类全部可写记录（818,674 条写记录）与
> 短/长数据、批量、恢复事务，独立 `.so` 副本反例已接入；F-15 编程数据链和离线状态机
> 已闭合（#27），真实编程执行仍关闭；仍未闭合：F-08 特殊功能 0 executable（#25）。
> 详见审计报告顶部状态表。
> 本轮架构决策记录：[ADR 0010](./adr/0010-native-binding-write-eligibility.md)
> 原生绑定写入资格、[ADR 0011](./adr/0011-so-oracle-seedkey-proof.md) SO seed/key 重放、
> [ADR 0012](./adr/0012-evidence-registry-quarantine-gate.md) 证据 registry 隔离门禁、
> [ADR 0013](./adr/0013-platform-scoped-diagnostic-ir.md) 平台域诊断 IR、
> [ADR 0014](./adr/0014-evidence-driven-service-sessions.md) 证据驱动态会话与自动搜索、
> [ADR 0015](./adr/0015-platform-domain-ownership-and-runtime-variant-proof.md)
> 平台域归属与运行时变体证明分离、[ADR 0016](./adr/0016-calc-formula-vm-and-record-isolation.md)
> CALC 身份公式 VM 与记录级隔离、[ADR 0017](./adr/0017-package-bound-programming-ir-and-offline-state-machine.md)
> 包内编程 IR 与离线状态机、[ADR 0018](./adr/0018-request-key-binding-proof-for-adapter-transports.md)
> 请求键绑定证明分层、[ADR 0019](./adr/0019-write-release-domains.md) 写发布按能力域隔离。
> [ADR 0020](./adr/0020-package-bound-runtime-write-proof.md) 包绑定写流运行证明的必要性。
> **#25 分域写闸已落地**：`coding`（`2E/3B`，17/27 由调用域声明）、`special`
> （`2F/31/11/14`）和 `programming`（`34/36/37`）各有独立开关且互不放行；
> `17/27` 缺显式域即拒绝；菜单例程、`execRoutine`、`runSequence`、执行器与清码均在
> 首个会话/诊断帧前检查 `special`。`tools/verify-write-domain-gates.mjs` 22/22 通过。
> 该闸门不表示 F-08 特殊功能控制流已实现：1,595 符号/67 菜单仍保持隔离，#25 继续 open。
> **当前产品范围**：不建议在本 App 内实现特殊功能执行，也不在本 App 执行真实编程/刷写；
> `specialWriteRelease=false`、`programmingWriteRelease=false` 持续关闭。#25 作为包内审计/
> 未支持能力缺口保留，不再阻塞 coding 域；#27 的真实刷写同样不在当前发布范围。
> **2026-12-23 #29 / F-01 981 Cayman 实车只读验收通过**：APK
> `0328c06424c34f75681e895c34b208c4d376de0a9d2f5d57b7c99964b4ff2fab` 上验证
> DME measured `0x7E0/0x7E8` 与 BCM_hinten 非标准 `0x70D/0x777`；两者均只发实际
> `221409` 并以真实 `7E8/777` 回帧建立 adapter proof。实车发现并修复了
> `0x0000xxxx / 0xFF00xxxx / 0x0010xxxx / 0xFF60xxxx` 请求键归一缺口；当前 1,709 个
> 已声明 runtime 键全部可归一，238 个空键行保持 fail-closed，门禁 25/25。
> BCM 同时确认 #2 流控 `模式1 FCSH=70D` 可收齐 `22F1A2` 并识别 `050018`；全程
> 写类请求 0 条。记录见
> [`2026-12-23 981 Cayman F-01 只读验收`](./realcar/2026-12-23-981-f01-binding-accept.md)。
> **2026-12-23 写流运行证明预热**：手工选车型与自动识别车型经 `platformForModel()`
> 得到平台后，立即在后台启动全 App 唯一的 `ensureRuntimeWriteProof()`；无平台证据的
> 车型不启动。首屏 `loadAll()` 不承担该任务；`enterSystem()` 在生成写资格 profile 前
> 仍等待证明完成，证明内容、SHA 绑定、运行开关与 fail-closed 语义均未改变。
> `tools/verify-write-proof-prewarm.mjs` 固定手工/自动两条接线与这一安全边界；性能与
> 下一版 APK 实车确认由 #30 跟踪。证明本身的必要性见 ADR 0020。
> **2026-12-23 #30 实车验收通过**：APK
> `5a7c8b903cdf8421f1076bedb7b70029900d0434e10da5acb5e9d31bdb1cc4ef` 在 981 Cayman
> 选完车型后 `11:36:33.021` 立即启动全局证明；DME 身份完成到首次模块可进入从对照
> 35.816 秒降至 24.963 秒，缩短 10.853 秒（约 30.3%）。证明总成本仍约 35.873 秒，
> 未做平台子集缩减；写类请求 0 条。证据见
> [`2026-12-23 981 Cayman 写流证明预热验收`](./realcar/2026-12-23-981-first-module-prewarm-accept.md)。
> **2026-12-23 数据流按同一请求整组读取**：数据流页面按平台、模块、变体、`readSid`、
> `pid` 将测量项归为请求组；每页只装完整组，点一次「读取本组」执行一次 `readBlock`，
> 同一应答数据区按各定义的 `byte/bit/bitsize` 与公式解码后刷新组内全部项。翻页或切换
> 页面后忽略旧请求结果；单项字段越界只显示该项原始字节，不丢弃同组有效字段。
> `tools/verify-measure-group-read.mjs` 覆盖分组边界、真实 992 定义的同缓冲区解码、
> 重复定义刷新、整组分页与 UI 接线，已接入 `npm test`；静态/模拟验证不代表真车逐组实读验收。
> **2026-12-23 数据流整组读取实车只读验收通过**：APK
> `2f331e97cfc793d7376b577593ab30f03f56709d738c294180e60db71e448e26` 在 9X1 平台
> `PASM_PADM · PASM_9x1_a2_1` 上，`22 0000` 在当前 trace 只发送一次，收到一条 25 字节
> 正响应后一次更新组内 4 项；独立复算的 5.0 V、-0.11 mm、-1.11 mm、-0.77 mm 与界面
> 一致，其他组保持未读，无写类请求及业务 WARN/ERROR。结论仅覆盖该模块/组，见
> [`2026-12-23 数据流整组读取实车只读验收`](./realcar/2026-12-23-dataflow-group-read-accept.md)。
> **2026-12-23 顶部 OBD 适配器电压显示**：状态栏在蓝牙状态旁增加独立 `OBD 12.6 V`
> 数值徽标；连接自检的 `ATRV` 结果先填入，之后仅前台每5秒刷新，后台暂停、回前台立即
> 刷新，断开/切换模拟清空，失败显示 `OBD -- V`。诊断命令在 ELM 半双工时序队列中优先，
> 未开始的 `ATRV` 低优先级任务不得挡在诊断请求前；已在途的 `ATRV` 不抢占并限制为1秒超时。
> `Elm327.sendIsoTp` 多帧整段仍占一个高优先级任务，内部帧间不能插入电压命令。
> `verify-adapter-voltage` 覆盖解析、5秒节拍、前后台、清理与高低优先级排序（21/21）；
> 完整 `npm test` 退出码0，Android Gradle 构建成功并已无线覆盖安装。APK SHA-256
> `7a4300cb78bcba086f0dec0028ed224097b17f13535e855528b18179bed34805`，包内 bundle
> `5bd23bda4d0e69135fb7efa2602780b41ce36ff67d70f066f0a083694b3a45eb`。
> **2026-12-23 PDK 模块绑定修复（#31）**：原始 `PORSCHE_DRIVELINKS.BIN` 实际存在
> `0x0e02`/`0x0e44` 目录项与 magic `0x0102` 块，两行请求键为
> `0x00000192/0x00000196`；原厂 `Xml_GetDriveLinksAddress@0x18a0c` 只特判
> `0x1D`，普通块不按 magic 排除。根因是 v3 导出器只收 `0x0304/0x0000`。
> 修复后 `drivelinks-v3` / `bind-plan` 已重生，`0x0e02` 绑定候选
> `0x71E/0x788`、`0x0e44` 绑定候选 `0x753/0x7BD` 均带请求键；继续执行
> F-01 的 `221409 + 实回帧 + adapter proof`，不需要新增只读 observed ADR。
> 缺请求键时也会明确提示“未发送 221409”，不再误报普通通讯失败。外部放大器
> `0x76F/0x7D9` 仍按三次实际探针 NO DATA 与车辆未装备结论排除。原包证据见
> [`431 PDK / 选档杆 DRIVELINKS 0x0102 块证据`](./evidence/431-pdk-drivelinks-0102.md)。
> **2026-12-23 #31 请求键修复实车只读验收通过，残留变体身份未决**：981 Cayman 上
> 原生层实际对 `0x71E/0x788` 与 `0x753/0x7BD` 各发一次 `221409`，分别收到
> `[788] 7F2212` 与 `[7BD] 7F2212` 真实回帧并完成绑定；两地址随后都完成
> `1089→1A9F→1089`，原有缺键/未发探针故障消失。新残留是 Tiptronic `1A9F` 返回
> `42 10`、选档杆返回 `01 00`，身份规则均 `unresolved/no-match` 并 fail-closed；
> 这不等于 PDK 编码/数据已可读，已另立
> [#33](https://github.com/StormEye818/porsche-coding-mobile/issues/33) 跟踪；#31 已回写并关闭。证据见
> [`2026-12-23 #31 PDK 请求键实车验收`](./realcar/2026-12-23-issue31-pdk-binding-accept.md)。
> **2026-12-23 #33 根因修复并通过新 APK 实车只读验收**：431 `DSN.BIN` 已明确保存
> Tiptronic 记录 `0x1EC75 / setPtr 0x1EE6D` 的规则 `0x42 10 → PDK_A3_ohne_Quersperre`，
> 选档杆记录 `0x23223 / setPtr 0x2327A` 的规则 `0x01 00 → WH`。原始 CALC
> `GetIDENTICAL @0x27090` 在 Unicorn 中回放六条向量，输出正是 `0xHH HH` 文本。缺陷是 JS
> 值解码返回数组、身份比较却期望 DSN 字符串；现在仅对已证 16 位 `A_BYTEFIELD / IDENTICAL /
> HighLow=1` 格式化为 `0xHH HH`，其他宽度仍保留原数组、不猜格式。
> `verify-issue33-pdk-identity` 15/15、`verify-calc-formula-vm` 30/30、issue13 规则 71/71
> 通过；原包证据见 [`431 DSN 字节字段身份规则`](./evidence/431-dsn-bytefield-identity.md)。
> 完整 `NODE_OPTIONS='' npm test` 退出码 0，Android Gradle 构建成功；新 APK SHA-256
> `31223f59cc652cab28afc79a45521d0270a3c13bc025f092756c3bd2bd8114c2`，包内
> `app.bundle.js` SHA-256 `1e0c6a15b1f24769be7d5ef16b77e3791060f3b6426593dd636b3bce1074c6fc`，
> 与 Web/Android/iOS 产物一致。新 APK 安装后于 21:06 在 981 Cayman 实车只读复验：
> Tiptronic `5A 9F 42 10` 精确命中 `PDK_A3_ohne_Quersperre`（规则 `0x42 10`，记录
> `0x1EC75`），选档杆 `5A 9F 01 00` 精确命中 `WH`（规则 `0x01 00`，记录 `0x23223`）；
> 两模块均记录“使用已选变体”，无写类请求或业务 ERROR。证据见
> [`#33 PDK 变体身份实车验收`](./realcar/2026-12-23-issue33-pdk-identity-accept.md)。
> **2026-12-23 App 切后台触发蓝牙 SPP 关闭（#32）**：用户上滑回桌面后，蓝牙插件的
> `handleOnStop()` 无条件调用 `stopAll()` 并关闭 RFCOMM socket；此前一次 `forced:sniff`
> 尝试已经退回 `active`，不是 close 原因。App 的读取轮询收到 `Not connected`，但全
> `src/` 没有 `closed` 消费者，返回 App 后仍保留就绪状态；首次写入失败又被候选探测当成
> 普通无应答，连续两轮重放 11 个候选并误报“通讯失败”。这不是 #31、#2 或 F-01 的问题；
> 修复必须让传输关闭成为终止错误，首个失败即中止、失效 readiness 并提示重新连接自检。
> 若要切后台后保持连接，应另按 Android 后台限制和插件生命周期策略立项评估。证据与代码定位见
> [`2026-12-23 981 Cayman App 切后台触发蓝牙 SPP 关闭`](./realcar/2026-12-23-981-bluetooth-background-disconnect.md)。
> **#32 修复已落地，2026-12-23 19:14–19:15 实车验收通过**：`BtPort` 把读取/写失败收敛为
> `TRANSPORT_CLOSED` 终态，关闭后写调用不触达原生插件；`Elm327` 立即终止在途命令并拒绝
> 后续命令；`LinkDoctor.onPortClosed` 上抛非预期关闭；App 注册唯一处理器并立即失效
> readiness、模块缓存、导航与操作入口，首个 transport error 不再补发 `221102` 或换候选。
> 蓝牙插件补丁同时保证输出流异常返回失败、关闭后的连接从连接表移除。
> APK `2f331e97cfc793d7376b577593ab30f03f56709d738c294180e60db71e448e26` 实车上滑后
> socket 关闭，旧 trace `bde54746` 只记录一次断开并立即失效；关闭窗口零候选探测、零
> `221102`、零诊断发帧。返回后主动重新自检生成新 trace `ca687dd7` 和新蓝牙连接，PASM
> `220000` 再次一次读取更新 4 项，读数与断开前不同，排除旧缓存。前台保持窗口约 4 分钟，
> 至 Activity 退后台才关闭；后台保活仍不在本次范围。证据见
> [`2026-12-23 #32 实车验收`](./realcar/2026-12-23-issue32-background-close-accept.md)。
> **实车验收边界**：当前仅有 981/982 Cayman 可做真车验证；其他车型只做包内静态字节、
> 模拟与回放对齐，不得标成真车已验证。**历史边界：2026-12-24 前 #6 等待 981/982
> Boxster 实车，不能用 Cayman 硬顶结果替代；同日已完成 Boxster 只读样本，当前状态见顶部。**

> **2026-12-22 #28 OBD 初始化前置门**：真车“自动搜索/手动选择”改由独立 OBD
> 就绪状态控制，不再用 `coder != null` 判断。连接自检开始、断开、重连、失败、退出模拟
> 或模拟切真车时立即失效旧状态；只有 L1–L4 必需层全部通过才恢复真车入口，模拟模式在
> Adapter/Coder 建立后直接放行。UI 禁用与 `autoSearch`/`onSelect`/`pushModel` 业务二次
> 拒绝共用 `src/obd-readiness.js` 单一口径；拦截发生在任何车辆诊断帧之前。

> **2026-12-22 F-15/#27 编程数据链与离线状态机**：`LSCWHL` 全量解析 11 份
> `*_FLASHCMDS.BIN`（1,526 个 zlib XML 成员；1,522 解析、4 个同成员按
> 775:50 精确隔离），覆盖 3,089 条 FlashRule、1,409 条 Action、28,378 条
> DiagService；`libPORSCHE_PROGRAMMING.so` 的 5 个导出入口和 18 个命令/头模板
> 逐字节绑定。`src/programming-ir.js` 仅执行 `offline-replay` 状态机，覆盖
> Pre → Erase/Flash → Post、响应门、清理路径和负变异；真实编程执行保持关闭，
> `Coder.writeRelease=false` 不变。决策见 ADR 0017。

> **2026-12-22 F-11/#24 包内关系闭合**：`data/model-variant-relations.json` 已由当前
> `MENU.BIN`、`model-bindings.json`、14 个 `*_ALLDATA.BIN`、`DSN.BIN` 和解密
> `JOB.BIN` 生成。25 个车型中 21 个平台唯一可证，4 个 `UNKNOW` 车型保持未决；
> 14 平台 740 模块、4,363 变体、818,723 编码记录和 66,197 身份记录全部保留
> 原始/解码坐标。3,582 个变体链接 708 个 DSN 物理记录，628 个变体链接 5,560 条
> JOB ECU/件号记录。静态文件删除统一 `modelAmbiguous:true`，改为显式平台域关系；
> 只有当前 DSN `recordRef` 与关系图逐字段一致的内存副本才能通过 `canWrite()`。
> ADR 0015 与 `node tools/verify-model-variant-relations.mjs`
> （`MODEL_VARIANT_RELATIONS_PASS count=115`）共同约束该路径；
> `Coder.writeRelease=false` 未改变。

> **2026-12-22 F-09/#26 包内公式闭合**：`data/ident-rules.json` 现为 schema 4，107 个
> DSN 引用公式全部带受限 VM 或值编解码元数据，`tools/ident-rules-stats.json` 为
> 69 IDENTICAL / 4 TEXTTABLE / 9 CALC_EXPRESSION / 24 CALC_SYSP / 1 CALC_EMPTY，
> `formulaCoverage=789/789`、`affectedModuleEntries=0`。9 个表达式、`0x7F` 20 个
> 已引用分派、`0x8F000001/2`、`0xFF010001/2` 的语义由包内字节和
> `tools/calc-formula-so-vectors.json` 回放；`0x8F000002` 的 `03022123` 回执作为
> 显式 `runtimeCommands` 输入，缺少时只隔离对应 selector/rule。全套 COMPUCODE /
> SPECALC / Formel96 / FormelFloat 在 EXPRESS 中存在，但 DSN 107 个引用中为 0；
> 它们不在本次身份链路闭包内。校验：`node tools/verify-calc-formula-vm.mjs`。

> **2026-12-22 981 Cayman 实车只读回归**：在 APK
> `98b5495f26a7b12695a0953f834c53ebeff67583487b90e43d393428b5a95a3b` 上手动选择
> `Cayman（981）`、OBDLink MX+、`ATSP6`；DME/PASM/EPS/BCM_hinten 四个模块均完成
> 身份规则首命中与运行时变体选择，分别落到 `SDI9_1_981_3_4L_EU5`、
> `PASM_9x1_a2_1`、`EPS_A2_3`、`BCM_hinten_9x1_GT4`；无公式错误、`metadata-error`、
> `运行时关系未闭合` 或写类 SID。记录见
> [`2026-12-22 981 实车只读复核`](./realcar/2026-12-22-981-f09-f11-readonly.md)。

> **2026-12-22 981 Cayman BCM_hinten 版本信息与设码按需读取**：同一 APK
> `98b5495f26a7b12695a0953f834c53ebeff67583487b90e43d393428b5a95a3b`、
> `Cayman（981）` / `9X1` 下复核 `BCM_hinten_9x1_GT4`。版本信息页按需读取
> 36 个唯一身份/版本块：成功 13、失败 23（`NRC 0x22` × 20、`NRC 0x72` × 3），
> 未访问编码块；`0x22F190` 与 `0x22F180` 各 20 字节 VIN 载荷已按 ADR-0005
> 对中段 10 字节做 CAN 帧级脱敏。规则编码中“扰流器参数”仅读 `0x04A1` 69 字节、
> “外部照明数据”仅读 `0x04A0` 30 字节，两次均 1/1 成功且身份记录未读取；再次进入
> 扰流器参数无新增读帧，命中本会话缓存。全程无写类 SID，`Coder.writeRelease=false`
> 未改变；该日 `#6` 仍等待 981/982 Boxster（12-24 已完成只读复核，见顶部）。记录见
> [`2026-12-22 BCM_hinten 版本信息与设码按需读取`](./realcar/2026-12-22-981-bcm-version-ondemand-read.md)。

> 最后核对：2026-12-21，`develop`（本批基于 `c3439249`；零基线审计后的 P0-01/P0-03、
> P1-01～P1-06、P2-01/P2-02 修复已落入工作树，真实链路写发布保持关闭）。12-15
> 真车复测：issue #3 整组 NRC31 已消除并关闭（981 三模块），残留块转入 #6；见
> [`docs/realcar/2026-12-15-981-issue3-nrc31-accept.md`](./realcar/2026-12-15-981-issue3-nrc31-accept.md)。
> 零基线审计的 P0-01/#10、P0-02/#8、P0-03/#11、P0-04/#9 已关闭；仍不能宣称
> 全链路已与 431 完全对齐。2026-12-18 实车只读复核：#15/#16 规则编码显示与批量编辑
> 复核通过并关闭，证据见
> [`docs/realcar/2026-12-18-981-issue15-16-accept.md`](./realcar/2026-12-18-981-issue15-16-accept.md)。
> #13/#14 981 EPS/DME 进入路由代码与自动回归已修（`fix/issues-13-14` `50272910`，
> PR #18）。12-18 实车只读复核：**#14 通过并关闭**（KWP `1A9F → 5A9F`，无 `22F1A2`，
> 读取 45/45）；#13 入口通过（`0x0712/0x077C`）但变体裁决仍未识别（保持 open）。
> 2026-12-19 已完成 #13 通用身份规则修复：12-18 实车原始三帧自动复现
> `Steering_Control_Unit/EPS_A2_3`，完整回归通过；尚未在新构建的 981 实车上复测，
> issue 保持 open。
> 证据见 [`docs/realcar/2026-12-18-981-issue13-14-accept.md`](./realcar/2026-12-18-981-issue13-14-accept.md)；
> 身份裁决日志口径与自动搜索发帧观察转入 #19。
> 2026-12-19 #20 自动阶段完成：新增唯一的 `ProtocolResolver`，静态记录/模块统计只提供
> 探测顺序提示，最终协议族只取当前连接、CAN 协议、精确 `tx/rx` 作用域下的完整在线正响应；
> 缓存、一次流控地址对回落、只读命令白名单与 `unknown_family` fail-closed 已接入
> `app.js`、`module-identity-read.js`、`coder.js` 和自动搜索。设计见
> [ADR-0008](./adr/0008-scoped-online-protocol-resolution.md)。至少一个 KWP ECU 和一个
> UDS ECU 的只读实车原始记录尚未入库，因此 #20 保持 open。
> 2026-12-20 981 实车只读复测已补齐上述原始记录：DME 以 KWP `P200` 命中
> `SDI9_1_981_3_4L_EU5` 并读满 45/45；PASM 以 UDS `PASM/000003` 命中
> `PASM_9x1_a2_1` 并读满 8/8。EPS 同时唯一命中 `EPS_A2_3`、15/15 成功；BCM_hinten
> 命中 GT4 并进入，但仍有 NRC22/NRC33 残留。#5 实车验收通过并关闭；对拍 431 原始
> DSN/通信数据后，#13 仍有简单规则旁路、静态统计过滤和首命中语义差异，#20 仍不能把
> 固定 `1A9F/22F1A2` 预探测视为所有模块的 431 通用配方，两者保持 open；#19/#6 继续
> open。证据见
> [`docs/realcar/2026-12-20-981-protocol-identity-accept.md`](./realcar/2026-12-20-981-protocol-identity-accept.md)。
> 2026-12-21 按 431 核心结构完成重构后，使用新 APK 在 981 Cayman 3.4 上只读复验：
> DME 为 `1089 → 1A9F → 1089` 并读满 45/45；PASM 为
> `3E00 → 22F19E → 22F1A2 → 22F1DF → 1003` 并读满 8/8；EPS 地址发现仅发单帧
> `221409`，进入为 `3E00 → 22F1A2 → 22F19E → 22F1DF → 1003` 并读满 15/15。
> 全程无写类 SID，#13/#20 关闭。证据见
> [`docs/realcar/2026-12-21-981-oem-recipe-reaccept.md`](./realcar/2026-12-21-981-oem-recipe-reaccept.md)。
> 2026-12-21 继续处理 #19/#22：#19 自动搜索按本次原厂进入序列的身份证据判族，
> 981 KWP DME 不再发送 `221102/221101`；#22 按
> [ADR-0009](./adr/0009-on-demand-coding-read-lifecycle.md) 将编码读取从进入模块后移到
> 具体编码分组：进入模块 0 个 coding blocks，点具体编码分组只读取该组唯一块；
> `BCM_hinten_9x1_GT4` 的 29 个编码块累计按组读取，身份/版本页首次打开时再读
> 36 个唯一块。缓存绑定连接代际、车型、模块与当前 `tx/rx`，断开、重连或切换模拟后
> 必须重新进入模块，不能复用旧车数据。2026-12-21 981 实车只读复验：#19 自动搜索
> `kwp`、零 `221102/221101`、`1A90` 读 VIN 成功，手动 DME DSN 规则首命中
> `DME_BDE_Continental · SDI9_1_981_3_4L_EU5`、无 `mismatch`；`2151` 回 `NRC 0x12`
> 导致车名缺失为既有 ECU 行为。#22 进入 `BCM_hinten` 零编码帧，版本信息首次 36 块
> （13 成功 / 23 失败），重开复用 0 帧，显式重试只重读 23 个失败块；编码分组按组读
> 1 块、重复进入命中缓存；断开重连后旧缓存拒绝、重新进入再读。两项脱敏证据已落盘并
> 推送（`ea4becc3`），待 PR 合并后关闭；982 为可选跨平台复验。
> #6 已登记等待一台可用 Boxster 实车；Cayman 硬顶结果不替代 Boxster 复核。
>
> 本文件是当前状态的唯一入口。`HANDOFF.md`、`TAKEOVER*.md`、
> `GAP-INVENTORY-20261112.md` 等保留为历史记录、取证过程和方法说明；
> 其中出现的历史“待办”不得直接计入当前待办。

## 0.1 2026-12-17 编码数值单位与范围

编码物理值的单位、范围和写前校验收口已完成，计划见
[`docs/PLAN-编码值单位与范围-20261217.md`](./PLAN-编码值单位与范围-20261217.md)，
决策见 [`ADR 0007`](./adr/0007-physical-value-range-presentation.md)。

- 批量编辑、列表、详情、兼容详情卡、确认/结果提示和回读共用同一显示模型；可信单位
  固定在输入框右侧，范围在桌面端位于输入框左侧、窄屏移至下一行。
- 单项详情、批量编辑与兼容详情卡共用同一个控件模型和渲染器：同一字段在三处使用一致
  的数字框/下拉框、单位后缀、范围描述、当前值格式和无障碍关联；仍保留单项写入与
  批量写入两种操作流程。
- 物理定义范围只取源数据已证明的 `physicalMin/physicalMax` 或公式边界，不用原始位宽
  补造，也不宣传为车辆安全范围；缺失时明确显示“范围未提供”。
- 单条写入、批量写入与 `Coder.applyChange` 共用同一校验：公式不支持、无法无损回环、
  原始值不可表示或超出物理定义范围时拒写；单位/范围缺失只提示元数据缺口。
- 不修改 `data/`、通信帧、读写服务、seed/key、识别流程或写事务顺序。
- 功能门禁 `tools/verify-coding-value-presentation.mjs` 已接入 `npm test`；全量
  `npm test` 退出码 0。

## 0.2 2026-12-17 模拟模式 UDS 身份帧 `22F1A2`

981 模拟模块的 `22F1A2` 原先没有专用身份分支，落入通用编码块回退，返回固定重复
字节。身份裁决因此得到可打印乱码并判 `mismatch`，模块按 fail-closed 不加载编码项。

- 模拟适配器优先返回本次进入模块时喂入的当前模块识别串；没有当前串时才回落到
  模拟拓扑中的 DSN。显式 `blocks[0xF1A2]` 注入仍保留优先级。
- 没有身份证据时返回空应答，不制造乱码或伪造身份。
- 只修改模拟适配器，不修改真车身份读取、裁决器、fail-closed 或写闸门。
- 新门禁 `tools/verify-mock-identity.mjs` 覆盖配置 DSN、通用模拟路径、跨车型同地址
  优先级、无证据行为及 981 全部 48 个模块的模拟识别串裁决，并已接入 `npm test`。

## 0. 2026-12-15 零基线审计修复状态

审计依据：[`docs/audits/2026-12-15-fullchain-reset-audit.md`](./audits/2026-12-15-fullchain-reset-audit.md)
与同目录机读证据。该报告不以真车记录替代包内证明，当前不能宣称“全链路已与 431 对齐”。

本批已落地：

- **真实链路分域写发布闸**：`writeRelease`、`specialWriteRelease`、
  `programmingWriteRelease` 默认全为 `false`，分别只授权 `coding`、`special`、
  `programming`。`17/27` 必须显式声明域，SID/域错配即使三开关全开也拒绝；特殊入口在
  首个会话帧前拒绝，关闭时零诊断帧。离线 `MockAdapter` 仍可执行演示和回放。
  #8、#9 与 F-01/#29 已关闭；真实发布仍需 F-08 控制流闭合和独立写发布评审，
  产品代码继续不打开任何一个发布开关。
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
- **P1-01（公式与编解码）**：`src/value-codec.js` 分离 `BaseDataType`/`DataType`，
  支持 `IDENTICAL / LINEAR / TEXTTABLE / SCALE-LINEAR / TAB-INTP`、大小端、BitMask、
  ASCII/UNICODE2/UTF8/bytefield、有符号与浮点类型；写路径做物理值→原始值→再解码
  round-trip，未知类型/多义文本映射保持 raw-only 并拒绝写入。
- **P1-02（模型归属）**：`data/model-map.json` 不再使用 `isDefault` 吸收规则；
  运行时只保留 14 个平台 canonical 目录、4,363 个变体文件和 818,723 条编码记录。
  F-11/#24 后，文件改用显式平台域 `ownership`/`ownershipRequired`，不再统一写
  `modelAmbiguous:true`；静态记录仍零可写，当前 DSN `recordRef` 与关系图闭合的
  内存副本才通过运行时证明。
- **P1-03（静态/派生地址分离）**：`data/bind-plan.json` 只保留 `commCat10` 静态 pair；
  派生候选独立到 `data/bind-plan-derived.json`（`notForRuntime:true`）。625 个 sysId
  全部有静态覆盖或显式隔离登记；132 个高风险 sysId 中 runtime 116、fail-closed 隔离 16、
  未处置 0。
- **P1-04（特殊功能序列）**：`tools/build-function-sequences.py` 改为纯符号隔离清单
  （1,595 个符号，`executable:0`、`cmds:[]`）；菜单实现映射不绑定未证明命令。
  `src/function-sequence.js` 在会话/总线前拒绝未证明序列，裸 `31 xx` 不再猜参数。
- **P1-05（DTC）**：`tools/export-dtc-table.py` 从 `PORSCHE_CN.GGP!TCODE_CN.GAG`
  重建 50,870 条 code/description 并保留 raw/decoded 坐标；`tools/export-dtc-descriptors.py`
  从包内 sysData 读取真实 8 字节 descriptor（643 sysId / 597 default / 46 变体消歧）。
  运行时按 `entryLen/headerLen/count` 切记录；包内实际存在的 format 1（3B/条：2B DTC+
  status）与 format 2（4B/条：3B DTC+status）已解码，其余 format 仍只显示原始记录；
  无 descriptor 时不猜固定 3B 记录。
- **P1-06（包内重建与 provenance）**：`tools/package_container.py` 按 `libDEVICEID.so`
  `keygen@0x70D4 / andr_memfread@0x7758` 重算 YZJM 并全量字节比较；模型、测量、DTC、
  actuator 与 `coding-v2` 平台索引均带原始/解码 SHA、偏移和记录坐标。
  `tools/build-actuators.py` 的执行器目录现在由当前 `ALL_ACTINFO.BIN` 的 8 个唯一平台块
  和 `DSTREAM_CN` 独立重建（不读取 git 历史或上一版 `data/actuator.json`），逐条保留
  名称组件 origin；9x1 兼容文件为 2,505 条，并按精确模块映射投影。
- **P2-01（默认 78）**：默认 `engineeringKeepalive=false`；收到 `7F xx 78` 时原请求
  只发一次、不补 `3E00`，以 `CodingError(nrc=0x78)` 和回读核验收口；只有显式工程开关
  才启用旧 `OUR_DESIGN` 续等。
- **P2-02（测量页）**：14 个平台的 575,493 条测量 IR 全部生成（`data/measure/<platform>.json`；
  9X1 保留 `data/measure.json` 兼容别名；issue #38 补齐池尾记录），DSTREAM compound 名称已按子项展开；移除数据层
  `view.groupCap`/`pages` 截断，页面按当前/已选变体投影并由 `src/measure-page.js` 按请求组
  稳定分页，一次读取刷新组内全部测量项。
- 新回归入口 `node tools/verify-p0-reset-fixes.mjs` 已接入 `npm test`。
- 新回归入口 `node tools/verify-p1-p2-reset-fixes.mjs` 已接入 `npm test`，覆盖上述
  P1/P2 数据、包内字节复算与消费者行为。

已闭合：

- **P0-02 seed/key 证明链（#8）**：204 个 provider / 1208 条向量由包内 SO 的 Unicorn 重放生成；
  DRIVELINKS 使用的 57 个 mode 和 3 个 mode 0x1D rec+4 state 全部绑定，修正
  `mode:0x2C/0x36` 的 JS 公式（`XOR_CONST_POST`）；`data/drivelinks.json` 为
  966/1070 条 `modeVerified=true`（104 条 mode 0x00 无 case）；遗留 2 字节
  `algo:A/9x7GW` / `algo:B/9x7GW` 与未证宽度继续 fail-closed。

仍未闭合：

- **P0-04 写流运行证明（#9，已关闭）**：期望帧由 GAG/SO 原始字节生成并加 SHA-256 摘要；
  当前覆盖 18 场景 / 141 帧、5 类 818,674 条可写记录、短/分段/长数据、批量与恢复事务，
  独立 `.so` 副本篡改反例已接入。F-05 已闭合，但不构成真车写入授权。

边界说明：

- P1-05 只对包内实际存在的 format 1/2 完成解码；其余 format 分支仍只保留记录边界，
  不得写成“12 种 DTC 语义已全部解析完成”。
- 平台归属只证明车型→平台；平台内具体变体必须由当前 ECU 的 DSN 证明选择。
  4 个平台未决车型及任何缺失/冲突关系继续失败关闭，不能据此开放写入。

#9 与 F-01/#29 已关闭；#25 的分域写闸已落地，但 F-08 特殊功能控制流和独立写发布评审
仍未完成，真实车辆传输层保持 fail-closed。

## 1. 当前产品问题

旧产品 issue 表中的 #6 仍有效，但不能替代上述零基线审计结论。以下 issue
已登记为 GitHub issue：

| ID | 问题 | 当前状态 | 验收边界 |
|---|---|---|---|
| #8 | F-04：seed/key provider 剩余 `mode:0x1D`、未证 provider/宽度与独立 QA | P0；2026-12-22 修复并关闭：204 providers / 1208 条 SO 重放向量；57 个 DRIVELINKS 使用 mode + 3 个 0x1D state 全部绑定；修正 `mode:0x2C/0x36`；966/1070 modeVerified | 缺 state/冲突/未知 state 保持 fail-closed；遗留 `algo:A/9x7GW`、`algo:B/9x7GW` 与未证宽度不得绕过；独立 QA/干净 clone 终验通过 |
| #9 | F-05：写流运行证明扩展到记录级覆盖 | P0；2026-12-22 修复并关闭：18 场景 / 141 帧；5 类 818,674 条可写记录全覆盖；短/分段/长数据、批量/恢复、9X7 特殊 LID 与独立 `.so` 副本反例通过 | KWP/UDS、3B/2E、1/2 字节 LID、9X7 special、长短数据、恢复/批量事务；独立环境终验通过；`writeRelease=false` 不变 |
| #17 | 普通编码写发布保持 fail-closed：coding 域独立评审跟踪 | P2；2026-12-23 收敛范围。special/programming 不在当前产品范围；#25 审计缺口与 #6 局部读失败均不再全局阻塞整个 coding 域；当前只跟踪 coding 独立写发布评审与显式 `writeRelease` 决策 | 三域开关默认全关闭且互不放行；#6 读失败块因写前备份读取失败继续逐记录拒写；独立评审通过前不得改变 `writeRelease`；已闭合项不得回归 |
| #24 | F-11：闭合静态车型→变体归属与 `modelAmbiguous` 写资格闸 | P1；2026-12-22 修复：关系图与运行时严格证明落地，包内/离线及 981 Cayman 实车只读复核通过；`writeRelease=false` 保持关闭 | 25 车型/14 平台/740 模块/4,363 变体/818,723 编码/66,197 身份全量坐标闭合；3,582 DSN + 628 JOB 变体选择器；4 个无平台车型与任何关系/DSN 冲突继续 fail-closed |
| #25 | F-08：特殊功能 SPECF 控制流与模板闭合（1,595 符号 / 67 菜单） | P2（`priority: p2`、`status: deferred`、`area: special-functions`）；2026-12-22 分域写闸已落地（ADR 0019，22/22）；2026-12-23 产品决定当前不推进特殊功能执行，Issue 保留为包内审计/未支持缺口，非 coding 发布阻塞 | 函数 VA/字节范围/分支/模板/参数来源逐项闭合；未证明项继续隔离；不得用关键词或裸 `31` 猜命令；`specialWriteRelease` 保持关闭，普通编码开关不得放行 `2F/31/11/14` |
| #27 | F-15：编程/刷写状态机与 11 份 `*_FLASHCMDS.BIN` 数据链（`libPORSCHE_PROGRAMMING.so`） | P1；2026-12-22 修复并关闭：11 份容器/1,526 成员/3,089 规则/1,409 Action 全量入 IR；5 个 SO 导出与 18 个模板字节绑定；离线 Pre→Erase/Flash→Post 状态机及正反向量闭合；4 个坏 XML 成员精确隔离；完整 `npm test` 退出码 0 | 真实编程执行仍关闭、`programmingWriteRelease=false`；不以通用 `3B/2E` 冒充刷写；不做 981/982 Cayman 真实刷写验收 |
| #26 | F-09：CALC 身份公式 VM（原 530/789 平台模块条目受影响） | P1；2026-12-22 修复并关闭：107/107 DSN 公式具备 `identityRuleSupported`，789/789 模块条目无公式缺口；981 Cayman 实车只读回归通过；`0x8F000002` 的外部 `03022123` 回执保持显式输入边界 | 表达式/位运算/ASCII/HEX/`0x7F`/`0x8F`/`0xFF01` 与 SO 回放闭合；单条公式缺失或不可用只隔离对应 selector/record/rule；981/982 Cayman DSN 路径零回归；真实写入闸不变 |
| #28 | OBD 初始化完成前禁止自动搜索与手动选择（模拟模式除外） | P3；2026-12-22 修复并关闭。独立就绪状态与 L1–L4 完整通过判据落地；UI 禁用和自动搜索/手动选择/程序化落定三层拒绝对齐；与 #27 一起完成完整 `npm test`，退出码 0 | 初始化中、失败、断开、退出模拟和切换真车均失效旧状态；阻挡路径零诊断帧；模拟 Adapter/Coder 建立后立即放行 |
| #29 | F-01：请求键绑定回执与真实写入地址资格闭合 | P1；2026-12-23 修复并关闭：native `0x100359` 与 adapter roundtrip 分层；实车修复并覆盖低 16 位补零及 `0xFF00/0x0010/0xFF60` 包内请求键空间；门禁 25/25；981 Cayman 上 DME measured 与 BCM 非标准地址只读验收通过 | ELM/串口不得伪造 native；adapter proof 必须绑定请求键行、CAN 对、ATSH/ATCRA、221409 和实际 `frameId==rx`；与 #2/ADR-0004 流控链互补；三个写发布开关保持不变 |
| #30 | 写流运行证明首次进模块阻塞：前移到车型/平台确定后预热 | P3；2026-12-23 修复并实车关闭：手工与自动车型落定后后台预热；981 Cayman 上证明启动至身份完成并行隐藏 10.910 秒，首次模块等待 35.816→24.963 秒；门禁 10/10 | 车型选定/识别后立即开始；无平台证据不启动；只前移执行时机，不改变 F-05 内容、SHA、当前进程铸造、三域写闸与 fail-closed；全局证明总成本仍约 35.8 秒 |
| #31 | PDK `0x0e02/0x0e44` DRIVELINKS 0x0102 块被导出器漏解 | P2；**2026-12-23 请求键修复实车只读验收通过，已回写并关闭**。981 Cayman 上 `0x71E/0x788`、`0x753/0x7BD` 均真实发送 `221409` 并从对应 rx 收到 `7F2212`，完成绑定与原厂 `1089→1A9F→1089`；缺键/未发探针现象消失，详见 `docs/realcar/2026-12-23-issue31-pdk-binding-accept.md` | 请求键导出与 F-01 绑定边界不变；新残留为两模块 `1A9F` 载荷 `42 10`/`01 00` 未命中变体身份规则，继续 fail-closed 且不猜默认变体，另立 #33 跟踪 |
| #32 | App 切后台触发蓝牙插件关闭 SPP：返回后失效连接未收敛并重复探测全部候选 | P1；**2026-12-23 代码修复后实车验收通过，已回写并关闭**。新 APK 上滑退后台后只记录一次明确断开，关闭窗口零候选重放/零发帧；主动重连后新 trace、新 socket，只读读取恢复且读数更新，详见 `docs/realcar/2026-12-23-issue32-background-close-accept.md` | 端口关闭进入终态；Elm/App 立即失效连接、readiness、按钮与当前操作；fatal transport error 不补帧、不换候选；返回 App 明确提示重新自检；后台保活另立 ADR/需求，不改 F-01/流控/写闸门 |
| #33 | 981 Cayman PDK 变体身份未识别：Tiptronic/选档杆绑定成功但 `1A9F` 载荷未命中规则 | P2；**2026-12-23 根因修复并通过新 APK 实车只读验收，回写后关闭**。431 DSN 原始规则与 CALC 机器码证明 `0x42 10 → PDK_A3_ohne_Quersperre`、`0x01 00 → WH`；JS 按原生格式输出并精确命中，两模块均“首命中/使用已选变体”。后续实车补测 Tiptronic 实际读取 `21 21 / 21 40 / 21 F5 / 21 11` 四组共40项，全部解码成功；详见 `docs/realcar/2026-12-23-issue33-pdk-identity-accept.md` | 仅格式化原生回放证明的 16 位 `A_BYTEFIELD` 布局；其他布局、未知值及 `unprogrammiert` 不走猜测兜底。补测中 Head_Unit 身份命中 `CDR31`，但三次 `21 24/25/03` 是编码块读，不是数据流；TVTuner/Verstaerker 的 `221409` 均 NO DATA，未进入。选档杆及 PDK `21 12/21 22` 未做数据流实测；真实写发布开关保持关闭 |
| #22 | 进入 BCM_hinten 预读全部 65 个 readBlocks，约一分钟；应拆分编码/身份读块并按需读取 | P2；**2026-12-21 已随 PR #23 合并（`0af33115`）关闭**。981 实车只读复验：进入 0 编码块；版本信息首次 36 块，重开复用 0 帧，显式重试只重读 23 失败块；编码分组按组读 1 块、同组重进 0 帧；断开重连旧缓存拒绝、重进重新读取。2026-12-22 补充复核：版本信息 36 块（13 成功 / 23 失败），`0x04A1` / `0x04A0` 各 1 块、复进 0 帧，VIN 帧已脱敏 | 进入模块 0 个编码读块；具体分组只读该组唯一块并缓存；版本信息首次读 36 个身份唯一块，重开不自动重试，显式重试只读未完成块；连接变化后旧缓存不得复用；编码值、读写回滚和分类失败保持回归 |
| #19 | 981 DME 身份裁决日志仍报 mismatch，自动搜索仍向 KWP DME 发 22 服务请求 | P3；**2026-12-21 已随 PR #23 合并（`0af33115`）关闭**。自动搜索 `kwp`、零 `221102/221101`、`1A90` VIN 成功；手动 DME DSN 规则首命中且无 mismatch；`2151` 回 NRC12 为既有 ECU 行为 | 身份裁决日志与变体分派一致；KWP DME 自动搜索不发 22 请求；UDS DME 仍走 `1003/22F1A2`；不改写闸门与 `data/` |
| #6 | 981 Boxster 已只读命中 `BCM_hinten_9x1_VR12` 与 `BCM_vorne_9x1_Basis_VR12`：软顶 `04B2` 可读，`04B6/0623/0635/060A` 为 NRC22，`0550/0551` 为 NRC33；NRC 不用于武断判定装备 | P2；**离线生命周期、NRC 展示、防恢复注入与变体级 DID 请求清单已收口，保持 open 待新 APK 实车只读确认**；新 APK 确认失败字段不再显示伪“否”后关闭 | 新 APK 不改只读边界；核实 `060A/0623/0635/0550/0551` 的未读展示、失败缓存和零自动解锁，记录 APK SHA-256、实际变体、原始 NRC、结果摘要和发送 SID |

已关闭：

- #27 / F-15 编程数据链与离线状态机：11 份 `LSCWHL` 共 1,526 个 zlib XML 成员，1,522 个解析、4 个同名坏 XML 按 775:50 隔离；3,089 条 FlashRule、1,409 条 Action、28,378 条 DiagService 全量入 [programming-ir.json](../data/programming-ir.json)。`libPORSCHE_PROGRAMMING.so` 5 个导出入口与 18 个命令/头模板逐字节绑定；离线状态机覆盖 Pre→Erase/Flash→Post 正例、清理与负向边界；ADR 0017 与 `verify-programming-ir` 35/35 通过。真实编程执行继续关闭，`Coder.writeRelease=false` 不变。
- #28 OBD 初始化前置门：自动搜索/手动选择改由独立 `src/obd-readiness.js` 状态控制；L1–L4 全部成功才放行真车，模拟 Adapter/Coder 建立后放行；连接自检开始、失败、断开、退出模拟和切换真车均失效旧状态；UI 与 `autoSearch/onSelect/pushModel` 双层拦截；`verify-obd-init-gate` 19/19 通过。
- #20 / 协议族裁决通用化：按 431 核心结构删除固定 `1A9F/22F1A2` 预探测和静态定族路径，进入模块直接执行各 sysId 的 `OEM_ENTER_SEQS`；地址候选发现只使用原厂 `221409` 单帧，`n=0` 直接绑定（DME 直绑不发，PASM/EPS 各发一帧）；2026-12-21 981 实车只读复验 DME/PASM/EPS 通过——DME `1089 → 1A9F → 1089`、PASM `3E00 → 22F19E → 22F1A2 → 22F1DF → 1003`、EPS `3E00 → 22F1A2 → 22F19E → 22F1DF → 1003`，读取分别 45/45、8/8、15/15，全程无写类 SID。见 [验收记录](./realcar/2026-12-21-981-oem-recipe-reaccept.md)。
- #13 / 模块身份规则收口：简单规则与 `#` 组合规则统一进入 DSN 引擎，删除 `module-family` 过滤，按 `moduleOrder → record → variant → rule` 首命中；2026-12-21 新 APK 实车 EPS `_EPS_#000005#nein` → `0x21FC3` → `EPS_A2_3`，15/15 成功。见 [验收记录](./realcar/2026-12-21-981-oem-recipe-reaccept.md)。
- #21 / 模块逆向闭合台账：保持关闭（`NOT_PLANNED`）。当前 `dsn-module-sysids` 已证明 9X1 的 56 条 DSN 模块引用 = 48 个运行时模块 + 8 个 `sysIdLow=0x00` 的无独立 sysId 子模块（`RaceApp` + 7 个 `BV_*OBD`），`unresolved=[]`；如需把多份生成物汇总成单张审计矩阵，另开低优先级文档 Issue，不重开本项。
- #5 / R-07 PASM 变体识别：431 `DSN` 记录 `0x2049D` 的 `000003#PASM` 唯一命中 `PASM_PADM · PASM_9x1_a2_1`；2026-12-20 981 实车 8/8 读块成功并关闭。见 [验收记录](./realcar/2026-12-20-981-protocol-identity-accept.md)。
- #12 读码失败提示与 NRC 文案：代码与纯模型/回归已修，GitHub issue 于 2026-12-17 关闭；本状态表不再把它计为待实车项，也不据此追认额外实车验收。
- #14 981 ECM/DME 进入失败（混合候选统计覆盖 KWP 证据）：2026-12-18 实车只读复核通过——协议族 kwp，`1A9F → 5A9F「P200」`，进入期间未发 `22F1A2`，分派 `DME_BDE_Continental · SDI9_1_981_3_4L_EU5`，读取 45/45（编码块 28/28、身份记录 17/17）；已关闭，遗留观察转 #19。见 [验收记录](./realcar/2026-12-18-981-issue13-14-accept.md)。
- #16 HighLow=1 多字节字段字节序解释：2026-12-18 实车只读复核通过（`-4 步骤` / `360 步骤` / `120 km/h`），已关闭；见 [验收记录](./realcar/2026-12-18-981-issue15-16-accept.md)。
- #15 规则编码批量编辑页物理值预填/TEXTTABLE 下拉/未触碰行校验：2026-12-18 实车只读复核通过（默认显示、未改动批量写入、下拉往返、触碰后写闸门三项），已关闭；见 [验收记录](./realcar/2026-12-18-981-issue15-16-accept.md)。
- #10 / P0-01 身份未识别后的默认变体回退：已删除默认填充并加入重进模块只读回归，已关闭。
- #11 / P0-03 越界值静默位掩码截断：可表示性已改为构帧不变量，已关闭。
- #3 / R-06 `2200xx` 编码 DID 整组 NRC31：2026-12-15 真车复测验收通过并关闭——DID 高字节真值生效（`22F1F0 → 62F1F0`），IC 56/56、BCM_hinten 29/35、BCM_vorne 41/56 正响应，编码块层面 0 个 NRC31；残留 NRC22/NRC33 块转入 #6。见 [验收记录](./realcar/2026-12-15-981-issue3-nrc31-accept.md)。
- #2 / R-05 非标准 CAN 地址流控：2026-12-01 于 OBDLink MX+ 实车验收通过（模式 1 生效，身份 `050018`），见 [验收记录](./realcar/2026-12-01-981-BCM-hinten-fc-accept.md)。
- #4 Android 12+ 蓝牙运行时权限闪退：修复提交 `ffb27ee`，2026-11-30 完成推送、真机验收并关闭 issue。

关联文档：

- [`docs/adr/0006-separate-read-completeness-from-write-eligibility.md`](./adr/0006-separate-read-completeness-from-write-eligibility.md)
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
| D-5 | 枚举 `maxText` 异常值 | 平台 canonical `data/models` 现值 13,188/13,188 与位宽规则一致；18,407 为旧多车型副本口径，历史“34 条”不再清洗 |

现行全链审计以 `npm run audit:align431` 为准。当前机读账本为
`41 baseline + 82 added = 123` 行，全部为 A；该结果只证明现有审计账本闭合，
不替代真实发布仍需的原生回执与独立写发布评审，也不开放真实车辆写入。

以下内容同样不得再直接当作当前待办：

- `TAKEOVER.md` §5 中的 mode/变体历史剩余清单；后续均已收口，该节只保留方法论。
- HANDOFF 中过去的“未装机、未推 git、等待真机验证”等阶段性状态；是否仍成立必须回看后续提交和实车记录。
- `GAP-INVENTORY-20261112.md` 的 A/B/C/D 统计；该文是当时快照，不是当前计数。

## 4. 更新纪律

1. 新增当前问题时，先更新本文件，再在对应专业文档中追加现场证据。
2. 历史文档保留原文；已失效结论在顶部指向本文件，避免破坏取证时间线。
3. 只有验收条件满足后才从本文件移除问题。
4. 不使用旧文档中的历史计数代替现行命令输出。
