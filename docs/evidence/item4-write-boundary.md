# 执行项 4：写边界、例程/特殊功能与编程

本账本只读取参考包与当前代码，不执行真实写入、例程、特殊功能或编程。真实发布开关继续保持关闭。

## 普通写控制流

REA 对 `libPORSCHE_READWRITE.so`（SHA-256 `8f5aef6bf660b0b834dd85ab55e704760a21f7dde3e9d7e46ab96c6478583c7a`）的离线分析给出：

- `PorscheReadWrite@0x102e30` / `PorscheReadWrite9x7@0x102edc` 打开语言、通讯、文件和界面接口后进入 ECU 替换入口；相关搜索证据为 `ev_3e80a64d9e15bc165c9836d9464fac0b7f3a2e26a1b4355f7a9efae3b759e6c6`。
- `SysTemWriteData@0x10855c` / `SysTemWriteData9x7@0x11c060` 调用安全访问入口、平台写函数和版本写入；高层 Mcr 写路径还显式包含 `SendUdsReadSidPidCmdFor9x7`、`PorscheWriteSeedCodeMode`、`SendUdsWriteSidPidCmdFor9x7`。
- `PorscheWriteCodeEx@0x108d4c` / `PorscheWriteCode9x7@0x11adb4` 的实际调用序为“读取当前值 → `memcmp` → 仅当内容变化时发送写请求”。原函数没有在发送后再次读取；当前应用若执行写后回读，它是自有安全包装，不写成已观察到的参考步骤。
- `SendUdsWriteSidPidCmd@0x10ded4` / `SendUdsWriteSidPidCmdFor9x7@0x1184c4` 只负责构造 `2E/3B` 请求、复制数据并调用底层收发，返回长度调整结果；会话、备份、安全访问、回读和恢复不在该底层函数内。

当前 4,363 个模型文件形成 818,723 条 coding 记录：818,674 条带合法写服务，49 条仅读；写记录中 818,630 条具备字段/公式前置条件并进入当前自有安全包装分类，44 条因未证公式或阻断标记保持 `unproven`。每条记录保留平台、sysId、读/写 SID、LID、会话、安全模式、读帧、写帧模板、响应检查与恢复策略。

8 条自有增强继续单列为 `OUR_DESIGN`：78 保活与总上限、请求键 roundtrip、5 个写安全策略。它们默认关闭、无参考字节坐标、不计入参考行为统计。

## 例程与特殊功能范围

按当前 issue #25 / 产品范围决定，本 App 暂不实现特殊功能执行。账本只做静态隔离核对：1,595 个功能符号全部 `executable:false`，原因标为 `product-scope-deferred-issue-25` 并保留原 `CONTROL_FLOW_NOT_PROVEN`；67 个菜单项 0 映射，79 个已登记 RID 与 16 个 noRid 静态载体保持隔离。没有继续分析 `libPORSCHE_SPECF.so` 的单个研究样例，也不把特殊功能执行纳入执行项 4 的阻断范围。

## 编程与恢复边界

`python3 tools/build-programming-ir.py --check` 重新验证 11 平台、1,526 成员、1,522 解析、4 个畸形成员隔离、3,089 FlashRule、1,409 Action、28,378 DiagService。离线状态机保留 Pre → Erase/Flash → Post、失败后 Post 清理和零长度尾帧边界；真实传输入口仍零接线，`realExecutionEnabled=false`、`transportAttached=false`。

## 验证

- `python3 tools/audit-write-controlflow.py --domain all`：生成写/特殊/编程账本。
- `node tools/verify-item4-write-boundary.mjs --all`：17 项通过，覆盖写记录摘要、自有增强边界、缺会话/缺写服务/缺 LID/错位宽/未证公式/错 seed 宽度的零或安全发帧反例、issue #25 隔离和编程离线状态机。
- 生成器消费者契约最终覆盖 47 项；三域发布开关默认全部关闭。

## 边界

REA 结论是参考字节的离线证据，不是实车观察。未在某一包装中观察到写后回读，也不证明参考程序其它界面层绝无同类步骤；当前写后核验、自动恢复及额外策略按自有安全包装记录。真实写入、特殊功能和编程仍必须具备对应域发布资格与实车验证。
