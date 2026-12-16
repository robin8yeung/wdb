# WDB Windows 远程桌面（桌面镜像与控制）需求说明

- 文档版本：v0.3（草案，待评审）
- 更新日期：2026-12-16
- 文档性质：需求与版本规划，**不含实现代码**；协议、原生与打包的具体实现由开发角色落地
- 事实基线：仓库 `main` 当前源码（`package.json` 版本 `0.1.2`）；文中所有实现结论均给出 `src/`、`native/`、`scripts/`、`docs/`、`skills/` 位置
- 范围：**单一 MVP**（实时画面 + 键鼠控制同时达标）。原 V1/V2 拆分已废止，不再作为版本口径
- 性能数字：除已存在的录屏常量外，本文所有延迟/带宽/CPU 目标均为目标值，尚未实测，统一标注「待基准校准」

## 0. 结论摘要

| 项目 | 结论 |
| --- | --- |
| 命名定稿 | 会话入口 **`wdb desktop mirror`**；`wdb desktop status` 语义与退出码不变 |
| 观看端（已决策） | CLI 直接拉起内置窗口作为观看端；不要求另装 ffplay/mpv/VLC，不打开系统浏览器（方案与推荐见 §4.5） |
| 交付口径 | 只发布一个 **MVP**；「眼」（实时画面）与「手」（键鼠控制）**同时**是验收门槛，缺一不交付 |
| MVP 范围 | 主显示器 H.264 实时镜像 + 键鼠注入 + 会话生命周期/NDJSON 统计 + 与 `screenshot` 共用的坐标契约；录制为可选项，不作为门槛 |
| MVP 之后 | 文本剪贴板、多显示器选择、多人协作与接管、Agent 闭环；理由见 §6 |
| 主要风险 | ① 与现有"不提供实时视频串流"产品定位冲突（需维护者批准改口）；② 现有原生链路是"一次性进程 + 文件输出"，需新增常驻采集与逐帧传输；③ 观看端需要新增客户端宿主二进制，触及 npm/客户端打包策略；④ 输入注入的位置精度与丢焦风险；⑤ 双路采集（镜像 + `--record`）可行性未验证 |
| 待确认 | 控制默认是否开启（§9 D3）、观看端分发方式（D4）、观看端技术选型门槛（D5）；**本文不替维护者拍板** |

## 1. 背景与目标

### 1.1 现状定位（必须先承认的冲突）

仓库当前明确把"实时远程桌面视频串流"排除在定位之外：

- [AGENTS.md:3](../AGENTS.md#L3)：WDB「不是远程桌面视频串流产品」。
- [README.md:28](../README.md#L28)、[README.md:168](../README.md#L168)：截图与录屏用于观察和取证，**目前不提供实时远程桌面视频串流**。
- [docs/RECORDING.md:21](RECORDING.md#L21)：录屏功能用于调试取证，**不提供实时视频串流**。
- [docs/COMPETITIVE-ANALYSIS.md:88](COMPETITIVE-ANALYSIS.md#L88) 与能力矩阵 [:49](COMPETITIVE-ANALYSIS.md#L49)：WDB 无实时远程桌面播放器。

因此本需求不是"补一个小命令"，而是**产品定位的定向扩边**：定位仍以"设备调试通路"为主轴，远程桌面作为该通路的一个会话式能力加入，而不是转型为 VNC 类远控产品。定位表述的修改需维护者明确批准（§9 D1）。

### 1.2 用户诉求

用户 fork 本仓库，希望参考 scrcpy 增加 Windows 远程桌面：一条命令出现一个窗口，既能实时看屏，也能直接用键鼠操作远端，并把已有截屏、录屏命令纳入同一套语义。

### 1.3 目标

1. 在同一 CLI、同一端口、同一授权体系内提供"看得见且能操作"的桌面会话，不引入独立服务端口、独立账号或独立证书体系。
2. 用**一个 MVP** 打通"捕获 → 编码 → 传输 → 窗口渲染 → 输入回传 → 观察确认"的完整闭环，避免"只读先行、控制后置"造成的架构返工。
3. 与既有 `screenshot`、`record` 在坐标、显示器、权限与失败语义上对齐，而不是并行造一套。
4. 全程不降低现有安全边界：TLS pin-before-request、配对授权、helper 认证、普通用户/SYSTEM 分工、审计、失联释放输入。

### 1.4 非目标

- 不做公网中继、NAT 穿透、多级审批、细粒度 RBAC（沿用一期边界）。
- 不做音频采集/传输，不做视频会议类多人协作（MVP 之后议题）。
- 不替换、不内嵌、不分发 VNC/RFB 协议栈；不复用 scrcpy 的 Android ADB 通道。
- 不以浏览器作为观看端（已决策，见 §4.5）。

## 2. 命名定稿

### 2.1 结论

| 层级 | 定稿 | 说明 |
| --- | --- | --- |
| 命令组 | `desktop`（既有） | 已存在，语义为"桌面观察/会话" |
| 会话子命令 | `wdb desktop mirror` | 前台流会话，进入即开窗并开始镜像，Ctrl+C 或关窗结束 |
| 观看端 | 内置窗口（默认） | CLI 直接拉起窗口；不要求另装播放器，不打开浏览器 |
| 控制 | 默认值待确认（§9 D3） | 建议默认开启并提供 `--read-only`；无论默认值如何，注入都属于配对已授权的既有能力 |
| 无头输出 | `--output <path 或 ->` | 与窗口互斥，供 CI、取证与回归使用 |
| 录制 | `--record`（可选，非门槛） | 复用既有 `record` 任务录制服务端 MP4 |
| 保留备选 | `wdb mirror` | 仅在其他产品线抢占 `desktop` 命名时启用，MVP 不做别名 |

### 2.2 取舍理由（对照 `src/` 现有 CLI 风格）

1. **`desktop` 已被占用，且裸命令已有既定义**。[src/cli.js:417](../src/cli.js#L417) 中 `case 'desktop'` 映射为 `desktop.${words[0] || 'status'}`，即裸 `wdb desktop` 等同 `wdb desktop status`；帮助文本也在 [src/cli.js:456](../src/cli.js#L456) 与 [docs/CLI.md:90](CLI.md#L90) 固化了 `desktop status`。若让裸 `wdb desktop` 变成常驻视频会话，会让脚本和 Agent 现有调用从"毫秒级返回 JSON"变成"前台阻塞"，属于静默破坏性变更，因此**否决"裸 `wdb desktop` 即会话"**。
2. **子命令式分层是仓库主流风格**。`task list` 系列（[src/cli.js:452](../src/cli.js#L452)）、`windows focus` 系列、`ui tree` 系列、`record start`（[:427](../src/cli.js#L427)）、`app launch` 系列均为"命令组 + 动词"。`desktop mirror` 与 `record start` 同构，帮助排版无需新样式。
3. **"同名命令、两种模式"已有先例**。`shell --script` 是一次性任务，裸 `shell` 是交互 TTY（[src/cli.js:448-449](../src/cli.js#L448-L449)、[:488](../src/cli.js#L488)）。`desktop status`（任务式、`--json` 单信封）与 `desktop mirror`（前台流、`--json` NDJSON）复刻同一心智模型。
4. **流命令的输出契约可复用**。`forward` / `reverse` 已是前台流 + `--json` 输出生命周期 NDJSON + 错误走 NDJSON（[src/cli.js:547](../src/cli.js#L547)、[:638](../src/cli.js#L638)）。镜像按同一契约输出 `ready` / `stats` / `closed`，不新增全局开关。
5. **`wdb mirror` 作为首选名被否决**：它脱离 `desktop` 名词组，`mirror` 单独看不出镜像对象，且会让桌面相关命令分裂到两处。作为备选保留。
6. **`scrcpy-win` 被否决**：scrcpy 是他人项目名，进入命令名既误导归属，也不利于自研编码/传输演进。scrcpy 只允许出现在 README 的一句话定位中（"参考 scrcpy 的桌面镜像体验"）。

### 2.3 定稿帮助文案（按现有排版，缩进两格/四格）

```text
  wdb desktop mirror [--fps <1..60>] [--max-size <1920x1080>] [--read-only]
                     [--output <path 或 ->] [--record] [--json]
    Opens a desktop window and mirrors the primary monitor (H.264 over the paired WSS
    session). Mouse and keyboard in that window control the target unless --read-only.
    Closing the window ends the session. Ctrl+C closes it locally, idempotently.
    --json emits NDJSON lifecycle events, not one final envelope.
```

参数形态约束（由现有解析器决定，必须遵守）：

- [src/cli.js:19-36](../src/cli.js#L19-L36) 的 `parseArgv` 只支持"布尔开关"或"必须带值"两种形态，**不存在可选值参数**。`--read-only`、`--record`、`--json` 必须是纯布尔；不得设计 `--control [on|off]` 这类可选值写法。
- 新增布尔开关需登记到 [src/cli.js:16](../src/cli.js#L16) 的 `BOOL_OPTIONS`（`record`、`read-only`）。
- `--fps`、`--max-size`、`--output` 必须带值，并在 `desktopCommand`（[src/cli.js:399-432](../src/cli.js#L399-L432)）里按既有方式映射（数值走 `numberOption`）。`--output` 的值 `-` 表示 stdout。
- `desktop mirror` 不接受 `--detach`（流不能脱离前台）与 `--timeout`（不是任务）；误用返回 `INVALID_ARGUMENT`，与 `forward`/`reverse` 一致。
- 若最终确认"默认只读、`--control` 开启"（§9 D3 备选），开关名改为 `--control`，其余不变；MVP 只允许二者之一进入实现，不并存两个语义重叠的开关。

### 2.4 需要同步的改动点（CLI 帮助 / Skill / 协议文档 / 打包）

| 类别 | 位置 | 需改动内容 |
| --- | --- | --- |
| CLI 解析 | [src/cli.js:16](../src/cli.js#L16) | `BOOL_OPTIONS` 增加镜像相关布尔开关 |
| CLI 路由 | [src/cli.js:417](../src/cli.js#L417) | `desktop` 分组保留 `status` 默认；`words[0]==='mirror'` 走流分支，不进 `runTask` |
| CLI 流分支 | [src/cli.js:546-547](../src/cli.js#L546-L547) | 与 `forward`/`reverse` 并列新增镜像前台分支，返回 `streamExit` |
| CLI 错误输出 | [src/cli.js:638](../src/cli.js#L638) | NDJSON 失败事件需覆盖 `desktop mirror` |
| CLI 帮助 | [src/cli.js:456](../src/cli.js#L456)、[:433-477](../src/cli.js#L433-L477) | 增加 `desktop mirror` 行（含"开窗 + 控制"语义）与全局说明 |
| 能力广告 | [src/server.js:104](../src/server.js#L104)、[:111](../src/server.js#L111) | `health.streaming` 与 `info.capabilities` 增加镜像能力位 |
| 流能力 | [src/server-streams.js:13](../src/server-streams.js#L13) | `capabilities()` 增加镜像项；[:9](../src/server-streams.js#L9) 配额新增镜像类别 |
| 流协议 | [src/stream-protocol.js:33-39](../src/stream-protocol.js#L33-L39) | 新增流 kind 白名单与 open/opened 必填字段（**只写需求，见 §8**） |
| helper 能力 | [src/helper.js:11](../src/helper.js#L11)、[:15](../src/helper.js#L15) | helper 需广告镜像能力；`/stream/status` 返回能力集合而非仅 shell 可用性 |
| 操作路由 | [src/operations.js:86-88](../src/operations.js#L86-L88) | 镜像会话**不得**走 `helperRequest` 的一次性 `/execute` 任务通道 |
| 打包（服务端） | [scripts/prepare-server-payload.ps1:23-33](../scripts/prepare-server-payload.ps1#L23-L33)、[scripts/verify-package.ps1:25](../scripts/verify-package.ps1#L25) | 若新增服务端原生宿主，需加入 payload 编译/复制与必需文件清单 |
| 打包（客户端） | [packaging/npm/package.template.json](../packaging/npm/package.template.json)、[scripts/build-client-macos.sh:34-44](../scripts/build-client-macos.sh#L34-L44)、[scripts/verify-package.js:11-13](../scripts/verify-package.js#L11-L13) | 观看端宿主二进制如何进入客户端包（评审项 §9 D4）；**本轮不改** |
| 用户文档 | [docs/CLI.md:85-118](CLI.md#L85-L118) | 新增"桌面镜像"小节：开窗、参数、NDJSON 事件、控制边界、失败码 |
| 用户文档 | [docs/RECORDING.md:21](RECORDING.md#L21) | 删除"不提供实时视频串流"，改为指向镜像文档 |
| README | [README.md:28](../README.md#L28)、[:163](../README.md#L163)、[:168](../README.md#L168)、[:197](../README.md#L197) | 定位句、核心能力表、命令速查表补齐；scrcpy 仅保留一句定位 |
| 竞品分析 | [docs/COMPETITIVE-ANALYSIS.md:49](COMPETITIVE-ANALYSIS.md#L49)、[:88](COMPETITIVE-ANALYSIS.md#L88)、[:130](COMPETITIVE-ANALYSIS.md#L130) | 修正"无实时远程桌面播放器"的结论与选型建议 |
| 开发规范 | [AGENTS.md:3](../AGENTS.md#L3) | 产品定位句需维护者批准后调整（**不得由本需求单方面修改**） |
| Skill 主文件 | [skills/wdb/SKILL.md:3](../skills/wdb/SKILL.md#L3)、[:34-41](../skills/wdb/SKILL.md#L34-L41) | 能力清单与"桌面观察"流程加入镜像（开窗、只读/控制、锁屏失败语义） |
| Skill 索引 | [skills/wdb/references/commands.md:20-28](../skills/wdb/references/commands.md#L20-L28) | 命令族表新增镜像行与使用边界（无 TTY/无 GUI 环境如何处理） |
| Skill 参数 | [skills/wdb/references/cli.md:90-118](../skills/wdb/references/cli.md#L90-L118) | 参数与 NDJSON 语义、与截图坐标一致性 |
| Skill 流文档 | [skills/wdb/references/streaming.md:1-3](../skills/wdb/references/streaming.md#L1-L3) | 新增镜像会话小节（前台、不重连、不重放、控制释放） |
| 回归测试 | [tests/cli.test.js:255](../tests/cli.test.js#L255) 等 | 帮助/能力断言同步；新增参数校验与失败码用例 |

## 3. 现状实现边界（代码事实与复用判断）

### 3.1 Windows 会话隔离：SYSTEM 服务与桌面 helper 的分工（已确认现状）

| 角色 | 身份 | 职责 | 代码依据 |
| --- | --- | --- | --- |
| `WdbService` | LocalSystem（Session 0） | HTTPS/SSE/WSS 服务、任务与产物、授权、**仅代理**桌面操作 | [scripts/register-service.ps1:10-12](../scripts/register-service.ps1#L10-L12)、[native/ServiceHost.cs:10-11](../native/ServiceHost.cs#L10-L11) |
| `WdbDesktopHelper` | 安装时指定的桌面用户，`Interactive` + `RunLevel Limited`，登录时触发 | 桌面桥、UIA、输入、截图/录屏、用户态 shell | [scripts/register-service.ps1:20-25](../scripts/register-service.ps1#L20-L25)、[:30](../scripts/register-service.ps1#L30) |
| 桌面 API 位置 | 仅 helper 进程内 | Session 0 不做任何 GUI 工作；`SessionId==0` 直接判定桌面不可用 | [native/DesktopBridge.cs:20](../native/DesktopBridge.cs#L20)、[:81-86](../native/DesktopBridge.cs#L81-L86)、[native/CaptureHost.cs:22](../native/CaptureHost.cs#L22) |
| 路由 | SYSTEM → helper | 桌面类操作与普通用户 shell 由 `helperRequest` 转 loopback `127.0.0.1:18767`，带 `Bearer helper-secret` | [src/operations.js:23-41](../src/operations.js#L23-L41)、[:84-89](../src/operations.js#L84-L89)、[src/helper.js:6](../src/helper.js#L6)、[:26](../src/helper.js#L26) |
| helper 暴露面 | 仅 loopback | helper 不开放到 LAN；LAN 能力只在 SYSTEM 服务的 18766 | [README.md:83](../README.md#L83)、[src/helper.js:26](../src/helper.js#L26) |
| 身份校验 | 服务端强校验（交互 shell） | 要求 helper 身份等于 `installation.json` 的 `desktopUser` 且非提权 | [src/shell-sessions.js:26](../src/shell-sessions.js#L26)、[scripts/register-service.ps1:27](../scripts/register-service.ps1#L27) |

**对本需求的含义（必须保持）**：镜像的采集、编码与输入注入只能发生在 helper 进程内；SYSTEM 服务只做字节转发与授权，不调用任何桌面 API；无登录用户、锁屏、helper 未启动时必须显式失败，不得回退到 Session 0 采集或"提权后再试"。

### 3.2 截图（一次性、进程级、非流式）

- 调用链：CLI `screenshot`（[src/cli.js:416](../src/cli.js#L416)）→ 任务 → `runOperation` 命中 `desktop` 前缀转 helper（[src/operations.js:86-88](../src/operations.js#L86-L88)）→ helper `runOperation` 落到 `native()`（[:108](../src/operations.js#L108)）→ 每次操作**新起一个 PowerShell + `DesktopBridge.exe`**，请求 JSON 落盘、结果 JSON 读回（[src/operations.js:10-22](../src/operations.js#L10-L22)、[native/desktop.ps1:6-22](../native/desktop.ps1#L6-L22)）。
- 采集实现：GDI `CopyFromScreen`（整屏/显示器/区域）或 `PrintWindow`（窗口），PNG 落盘（[native/DesktopBridge.cs:248-264](../native/DesktopBridge.cs#L248-L264)）。
- 坐标契约：`virtual-desktop-physical` 物理像素，返回 `bounds`、`mapping`、`layoutId`；布局变化返回 `DISPLAY_CHANGED`（[:259-263](../native/DesktopBridge.cs#L259-L263)、[:60](../native/DesktopBridge.cs#L60)）。显示器枚举与 `layoutId` 哈希见 [:204-205](../native/DesktopBridge.cs#L204-L205)。
- 结论：**坐标契约与"主显示器/指定显示器"语义可复用**；GDI 逐次截图与每帧进程模型不适合 30fps 镜像。

### 3.3 录屏（DXGI + Media Foundation → MP4 文件）

- 调用链：`record.start` 任务（[src/cli.js:427](../src/cli.js#L427)）→ `runOperation`（[src/operations.js:107](../src/operations.js#L107)）→ `RecordingManager`（[src/recording-manager.js](../src/recording-manager.js)）→ `prepare` 选后端（[src/recording-backends.js:13-31](../src/recording-backends.js#L13-L31)）。
- 原生后端：spawn `native/bin/CaptureHost.exe`，请求 JSON 落盘（[src/recording-native.js:17-24](../src/recording-native.js#L17-L24)）。
- 采集/编码：DXGI Desktop Duplication → D3D11 VideoProcessor（可回退软件 BGRA→NV12）→ **固定 1920×1080 等比缩放补黑边** → Media Foundation H.264 写入 MP4（[native/CaptureDesktop.cs:42-45](../native/CaptureDesktop.cs#L42-L45)、[native/CaptureVideoProcessor.cs:21-33](../native/CaptureVideoProcessor.cs#L21-L33)、[native/CaptureMedia.cs:12-20](../native/CaptureMedia.cs#L12-L20)）。
- 固定参数与限制：码率 8 Mbps 常量（[native/CaptureMedia.cs:15](../native/CaptureMedia.cs#L15)）；fps 1..60、时长 1..3600 秒（[native/CaptureHost.cs:27](../native/CaptureHost.cs#L27)、[src/recording-manager.js:24-25](../src/recording-manager.js#L24-L25)）；无音轨（[native/CaptureHost.cs:32](../native/CaptureHost.cs#L32)、[docs/RECORDING.md:3](RECORDING.md#L3)）；**一个 helper 同时只允许一项录制**（[src/recording-manager.js:21](../src/recording-manager.js#L21)）。
- 交互方式：一次性进程；stdin 收到一行即停（[native/CaptureHost.cs:29](../native/CaptureHost.cs#L29)），**stdout 只在结束时输出一次 JSON**（[:36-37](../native/CaptureHost.cs#L36-L37)）；完成后用系统解码器全量解码校验（[native/CaptureMedia.cs:29-41](../native/CaptureMedia.cs#L29-L41)）。
- 已知失败面：锁屏、显示器切换、受保护内容、HDR/非 SDR 色彩空间、磁盘/产物配额（[docs/RECORDING.md:15](RECORDING.md#L15)、[native/CaptureDesktop.cs:12](../native/CaptureDesktop.cs#L12)、[native/CaptureHost.cs:31](../native/CaptureHost.cs#L31)）。

### 3.4 输入注入（MVP 的关键复用基础，现已可用但是任务式）

- 鼠标/键盘/文本：`SendInput` 注入，含按下/抬起、保持上限、取消时释放（[native/DesktopBridge.cs:306-313](../native/DesktopBridge.cs#L306-L313)）。
- 触摸：`CreateSyntheticPointerDevice` + `InjectSyntheticPointerInput`，最多 10 触点，时序在服务端执行（[:316-325](../native/DesktopBridge.cs#L316-L325)）。
- 前置约束：焦点抢占失败返回 `FOCUS_DENIED`（[:231](../native/DesktopBridge.cs#L231)）；坐标必须落在某显示器内（`INVALID_COORDINATE`，[:308](../native/DesktopBridge.cs#L308)）。
- 生命周期：输入任务靠客户端控制心跳维持租约，失联即取消并释放（[src/server.js:26](../src/server.js#L26)）；helper 在响应连接断开时写 `cancel` 文件（[src/helper.js:20](../src/helper.js#L20)）。
- 结论：**注入语义可完全复用**；缺的是"低延迟的持续输入通道"——现有每操作一次进程启动，无法支撑拖拽与连续移动。

### 3.5 流传输（同一端口，kind 白名单，严格 hello）

- 流种类目前为 `shell` / `forward` / `reverse` / `tcp`（[src/stream-protocol.js:33-39](../src/stream-protocol.js#L33-L39)），服务端能力广告 `interactiveShell` / `tcpForward` / `tcpReverse`（[src/server-streams.js:13](../src/server-streams.js#L13)）。
- `hello` 校验**版本号必须为 1 且各项限额严格相等**（[src/stream-protocol.js:51](../src/stream-protocol.js#L51)）；二进制消息上限 64 KiB、窗口 256 KiB、租约 5s/30s（[:3](../src/stream-protocol.js#L3)）。
- 字节流语义是"可靠 + credit 窗口"：credit 代表对端已写完，窗口满就暂停源（[src/stream-flow.js:10](../src/stream-flow.js#L10)、[:17](../src/stream-flow.js#L17)）；全局排队预算 64 MiB（[src/stream-channel.js:14](../src/stream-channel.js#L14)）。
- 握手拒绝浏览器 `Origin`、只允许指定子协议（[src/server-streams.js:17](../src/server-streams.js#L17)）。
- helper 侧只注册了 shell 工厂，端点为 `/stream/shell`（[src/helper.js:11](../src/helper.js#L11)）。

### 3.6 复用点与缺口汇总

| 能力 | 现状 | MVP 复用 | 缺口 |
| --- | --- | --- | --- |
| DXGI 采集 + D3D11 缩放 + MF H.264 | 已实现，输出到 MP4 文件 | 复用采集与编码管线 | 需要"编码后按帧输出"模式（现在只能写 MP4 容器） |
| 原生进程生命周期 | 一次性进程，stdin 停止，结束才出 JSON | 复用 Job 清理、父进程退出即停 | 需要常驻会话 + 逐帧 IPC |
| 坐标/layoutId/显示器 | 已实现 | 全量复用 | 需把编码缩放/补边比例回传客户端做反算 |
| 输入注入 | 已实现，任务式 | 复用鼠标/键盘/文本语义 | 需持久输入通道 + 频率限制 + 与镜像共用租约与控制权 |
| 流传输 | WSS 单端口，kind 白名单，credit 窗口 | 复用握手、授权、租约、审计 | 需要新 kind；需要"帧"语义与落后丢帧；64 KiB 上限对关键帧不足 |
| 能力广告 | `info`/`health` 有 `capabilities`/`streaming` | 复用字段 | 需新增镜像能力位，供客户端前置判断 |
| 截图 | 一次性 GDI/PrintWindow | 保留为静态取证，坐标同源 | 无需改造 |
| 录屏 | 任务式 MP4，单录制配额 | `--record` 直接复用任务与产物下载 | 与镜像并发采集的 GPU/并发上限未验证 |
| 观看端 | **无**（CLI 无 GUI，包内无播放器二进制） | 无 | 需新增客户端宿主窗口（§4.5） |
| 剪贴板 | **仓库内无任何剪贴板实现** | 无可复用 | MVP 之后新增原生能力 |
| 统计/审计 | 流审计有 `durationMs`/字节数（[src/server-streams.js:24](../src/server-streams.js#L24)） | 复用审计入口 | 需新增帧数、丢帧、kbps、输入事件、RTT |

## 4. MVP（实时画面 + 键鼠控制）

> 本节是整个交付的唯一范围口径。原 V1/V2 拆分作废；不设"先只读后控制"的版本门。推进顺序只以 §4.7 的内部里程碑表达。

### 4.1 目标与门槛

- 目标：一条命令 `wdb desktop mirror` 打开窗口，看到主显示器的实时画面，并能在同一窗口内用鼠标键盘操作远端，全程受既有授权与失联释放规则保护。
- **交付门槛（同时满足才可发布）**：
  1. 眼：连续实时画面可用，窗口由 CLI 直接拉起，不依赖外部播放器或浏览器。
  2. 手：键鼠注入可用，位置精度、焦点、坐标失效与释放行为符合 §5 的验收项。
  3. 会话可安全收尾：关窗、Ctrl+C、断网、撤销授权都能结束会话并释放输入与配额。
  4. 权限与失败语义明确：锁屏、helper 未就绪、能力缺失、控制占用都返回可判定的错误码，不静默降级。
- 录制（`--record`）是可复用能力的加分项，**不计入门槛**；若基准证明与镜像双路采集不可行，可不随 MVP 交付并显式说明。

### 4.2 用户场景

1. **人在 Mac 前远程操作 Windows 真机**：`wdb connect <ip>` → `wdb desktop mirror` → 窗口出现，直接点按钮、输文本，看到画面即时变化；需要留证时另跑 `wdb screenshot` / `wdb record start`。
2. **Agent 验证"操作真的生效"**：Agent 通过 `--json` 读取 `ready`（含 `layoutId`、分辨率、控制模式）与每秒 `stats`（fps/丢帧/输入事件数），配合 `screenshot` 与 `windows list` 判断结果，而不是仅凭命令成功。
3. **排障时确认焦点与覆盖层**：镜像画面 + `call windows.hitTest` 组合，判断点击是否被透明覆盖层吞掉；控件树不可用时以镜像继续人工排查。

### 4.3 功能项

| 编号 | 功能 | 要求 |
| --- | --- | --- |
| R1-01 | 会话入口 | `wdb desktop mirror` 前台运行；Ctrl+C 或关窗结束；结束即释放采集、编码、输入与配额，不残留进程 |
| R1-02 | 观看窗口（眼） | CLI 直接拉起内置窗口；不要求安装 ffplay/mpv/VLC，不打开系统浏览器；标题显示目标设备、分辨率与当前模式（只读/控制） |
| R1-03 | 采集范围 | 仅主显示器（`screens` 中 `primary:true`）；窗口/区域/跨屏拼接不在 MVP |
| R1-04 | 编码 | H.264、SDR、无音轨；等比缩放补黑边（与现录屏一致）；默认 1920×1080@30 |
| R1-05 | 参数 | `--fps`（1..60，默认 30）、`--max-size`（默认 1920x1080，下限 640x360）、`--output`（无头，代替窗口）、`--record`（可选）、`--read-only` 或 `--control`（取决于 §9 D3） |
| R1-06 | 鼠标（手） | 窗口内左/右/中键单击、双击、按下/抬起、滚轮、拖拽；坐标由客户端窗口坐标反算为远端虚拟桌面物理像素（含缩放与补边偏移） |
| R1-07 | 键盘与文本（手） | 组合键、按下/抬起、保持上限、Unicode 文本注入；IME 候选词与输入法流程不承诺 |
| R1-08 | 输入防护 | 单会话输入频率上限（鼠标建议 ≤120 次/秒，待基准校准）；超限丢最旧事件并计入统计；携带 `layoutId` 不符时拒绝注入 |
| R1-09 | 焦点与坐标门控 | 注入前目标窗口须取得前台，否则 `FOCUS_DENIED`；坐标越界 `INVALID_COORDINATE`；布局变化 `DISPLAY_CHANGED` |
| R1-10 | 控制权与释放 | 同一设备同一时刻仅一个可控制会话；第二个控制请求返回 `CONTROL_BUSY`，不静默双控；窗口关闭、Ctrl+C、断网、`disconnect`、`clients revoke`、任务取消都在 10 秒内释放全部按键与触点 |
| R1-11 | 生命周期与统计 | `--json` 输出 NDJSON：`ready`（显示器、分辨率、fps、编码参数、`layoutId`、mode）、`stats`（每秒 fps、kbps、丢帧、输入事件数与丢弃数）、`closed`（原因、时长、总帧数、总字节）。人类模式把关键行打到 stderr，不污染数据通道 |
| R1-12 | 关闭原因集合 | `viewer_closed`（用户关窗）、`client_interrupt`（Ctrl+C）、`viewer_crashed`（宿主异常退出）、`stream_interrupted`（网络/服务中断）、`display_changed`、`authorization_revoked`、`desktop_unavailable` |
| R1-13 | 与截图共用坐标契约 | 镜像 `ready.layoutId` 与 `screens`、`screenshot` 同源；换算参数（缩放比例、补边偏移、显示器 bounds）随 `ready` 下发，供双向换算 |
| R1-14 | 审计 | 每个镜像会话记录：客户端 ID、开始/结束时间、时长、帧数与字节数、输入事件数、结束原因；**不记录画面内容与输入内容** |
| R1-15 | 断线语义 | 与 `forward`/`reverse`、交互 `shell` 一致：断线即结束，不恢复、不重放、不自动重连 |
| R1-16 | 并发配额 | 单客户端 1 个镜像会话、全机 2 个（可配置，只读观看可共享配额）；超限 `RESOURCE_LIMIT`；镜像配额与 `RecordingManager` 的录制配额互不串用 |
| R1-17 | 录制（可选） | `--record` 在会话开始时提交既有 `record.start` 任务，结束时 `record.stop`；`recording` 事件返回录制任务 ID，产物走 `task get` + `pull`；录制失败不中断镜像但必须显式报告 |

### 4.4 MVP 明确不做（延后到 §6）

- 文本以外的剪贴板（图片/文件/富文本）；任何形式的剪贴板同步。
- 多显示器选择、跨屏拼接、单窗口镜像、区域裁剪、运行时切换显示器。
- 音频、HDR/广色域、远程光标渲染、画面滤镜。
- 多人同时控制与接管（MVP 单控制者）、多客户端协同标注。
- Agent 闭环（自动判定、录屏转用例）、内置 OCR。
- 无人值守/锁屏下的后台采集、自动解锁、会话切换、RDP 重定向。
- 本地 MP4 封装、内置录像按钮（录制走 `--record` 或独立 `record start`）。

### 4.5 观看端可行路径评估与推荐

**仓库现状约束（已核实）**

| 约束 | 事实 | 依据 |
| --- | --- | --- |
| CLI 形态 | Node.js CommonJS，生产依赖仅 `ws`；AGENTS 规定"无原生 npm 模块" | [package.json:23-25](../package.json#L23-L25)、[AGENTS.md](../AGENTS.md) |
| 内置媒体组件 | `vendor/ffmpeg/ffmpeg.zip` 实测**只含 1 个文件 `ffmpeg.exe`（约 105 MB），没有 ffplay.exe**；下载脚本也只查找并复制 `ffmpeg.exe` | 实测 `vendor/ffmpeg/ffmpeg.zip`；[scripts/fetch-ffmpeg.ps1:31-35](../scripts/fetch-ffmpeg.ps1#L31-L35) |
| 内置媒体组件的分发面 | 仅出现在 `with-ffmpeg` 的服务端包，按 `BUILD-INFO.json` 的 `ffmpegMode` 判断；npm CLI 包不含任何二进制 | [src/recording-backends.js:5-11](../src/recording-backends.js#L5-L11)、[packaging/npm/package.template.json](../packaging/npm/package.template.json) |
| macOS 客户端包 | 由脚本组装：Node 运行时 + 12 个 JS 文件 + docs/skills；校验器拒绝未登记文件 | [scripts/build-client-macos.sh:34-44](../scripts/build-client-macos.sh#L34-L44)、[scripts/verify-package.js:11-13](../scripts/verify-package.js#L11-L13)、[:38](../scripts/verify-package.js#L38) |
| Windows 原生工具链 | 已有 C# / .NET Framework 4.8 编译链；Media Foundation 解码经验已存在（用 SourceReader 全量解码 H.264 做校验） | [scripts/build-capture.ps1](../scripts/build-capture.ps1)、[native/CaptureMedia.cs:29-41](../native/CaptureMedia.cs#L29-L41) |
| macOS 原生工具链 | 仓库**无 Swift/ObjC 代码与构建链**，macOS 产物只有 JS 包 | [scripts/build-client-macos.sh](../scripts/build-client-macos.sh) |

**候选方案对比**

| 方案 | 形态 | 依赖与包体（估算，需实测） | 跨平台影响 | 结论 |
| --- | --- | --- | --- | --- |
| A 原生解码窗口 | Win：C# + Media Foundation + EVR；macOS：Swift + AVFoundation/VideoToolbox | Win exe 约 0.1–0.5 MB（.NET 4.8 系统自带）；macOS app 约 1–3 MB，需签名/公证 | 两套原生代码；macOS 需新建 Swift 构建链 | 备选（延迟最优） |
| B 系统 WebView + WebCodecs | 极薄宿主窗口（Win：WebView2；macOS：WKWebView）加载内置 HTML/JS，用 WebCodecs 硬解 H.264 并渲染 | 宿主约 0.1–1 MB + 共享 JS 约 50–100 KB；Win10 需 WebView2 运行时（Win11 自带），macOS 14 的 WKWebView 支持 WebCodecs | 解码/渲染逻辑一份，跨平台一致；UI 可复用 | **推荐** |
| C 内置 ffplay | 把 vendored 包扩展为 ffplay.exe，由 CLI 拉起 | 现状包内无 ffplay；GPL-3.0-or-later；仅 Windows 二进制；npm 包不携带；macOS 需另寻构建 | 实际是"隐藏安装第三方播放器"，供应链与许可评审成本高 | 不推荐（可作诊断兜底） |
| D 本地写 MP4 + 系统播放器 | 落到临时 MP4 交给 QuickTime/Media Player | 0 增量 | 播放器不跟随增长中的文件，不是实时 | 否决 |
| E 纯 JS 软解 | Node 内 JS 解码 H.264 再绘窗 | 0 增量 | 无窗口宿主，性能与维护不可行 | 否决 |

**推荐方案**

- 采用 **B（系统 WebView + WebCodecs 共享观看端）**：Windows 用 WebView2 宿主、macOS 用 WKWebView 宿主，加载同一份内置 HTML/JS；解码与渲染代码只有一份，两个平台都不要求用户另装播放器，也不打开用户浏览器（窗口是我们自己的宿主窗口）。
- **V1 是否 Windows 优先：是**。MVP 首发保证 Windows 客户端（复用现有 .NET 构建链，WebView2 在 Win11 自带、Win10 22H2 通常随 Edge 存在）。macOS 客户端使用同一命令与同一窗口形态，但因需新建 Swift 宿主与签名/公证链路，允许在 MVP 内**顺延**，且必须显式标注为限制。
- **降级门槛（写入验收）**：若基准显示首帧 > 2 s、或目标机群 WebView2 缺失导致失败率不可接受，则 Windows 侧切换到方案 A（原生 MF 窗口），macOS 窗口端顺延；**任何情况下都不得回退到 ffplay/mpv/VLC 或浏览器**。
- 分发建议（待评审，§9 D4）：观看端宿主二进制应随客户端包分发（npm 按平台可选二进制，或复用安装器形态），并在 `scripts/verify-package.js` 的必需文件清单中登记；macOS 经 npm 安装的文件不带 quarantine 属性，可避开 Gatekeeper 对未公证二进制的拦截，但仍需签名策略。

### 4.6 依赖与缺口

1. **原生常驻采集与逐帧输出（必须新增）**：现有 `CaptureHost` 只在结束时输出一次 JSON（[native/CaptureHost.cs:36-37](../native/CaptureHost.cs#L36-L37)），`Mp4Writer` 直接写 MP4 容器（[native/CaptureMedia.cs:12-20](../native/CaptureMedia.cs#L12-L20)）。需要把编码输出改为"交付给调用方"的形式，并保持关键帧间隔与码率可控。
2. **helper 内的镜像流（必须新增）**：helper 只注册了 shell 工厂（[src/helper.js:11](../src/helper.js#L11)），需新增镜像类别、会话生命周期与单会话控制权。
3. **服务端代理（必须新增）**：SYSTEM 服务只转发字节，不解码、不落盘；可复用 [src/stream-channel.js](../src/stream-channel.js) 的发送与预算，但**不能**套用 [src/stream-flow.js](../src/stream-flow.js) 的"可靠字节流 + 补发"语义（见 §8）。
4. **低延迟输入通道（必须新增）**：现有输入是"一次操作一个进程"（[src/operations.js:10-22](../src/operations.js#L10-L22)），无法支撑拖拽；需在会话内常驻输入路径，并复用既有租约与取消规则。
5. **协议元素（只描述，不实现）**：新增流 kind、帧封装、输入事件、统计消息、能力位，要求见 §8。
6. **观看端宿主（必须新增）**：见 §4.5；这是 MVP 唯一需要新增客户端产物的部分，也是打包评审的焦点。
7. **性能基线工具**：需要可复现的端到端延迟测量（屏幕计时器 + 客户端时间戳），否则 §5 的性能项不可信。

### 4.7 MVP 内部里程碑（不拆版本）

| 里程碑 | 内容 | 退出条件 |
| --- | --- | --- |
| M1 眼 | 常驻采集 + 逐帧输出 + 服务端转发 + 观看窗口（只读） | 单机可在窗口内稳定看到 1080p30 画面，首帧达标 |
| M2 手 | 持久输入通道 + 坐标反算 + 焦点门控 + 控制权与释放 | 拖拽、组合键、文本注入位置正确，失联 10 秒内释放 |
| M3 收敛 | 生命周期/NDJSON/审计/失败码/配额/断线语义 | §5 功能、权限、异常类验收全通过 |
| M4 交付 | 跨平台窗口、打包与签名评审结论、性能基线报告 | Windows 客户端可装可跑；macOS 状态显式标注；基线报告归档 |

### 4.8 风险

| 风险 | 影响 | 应对 |
| --- | --- | --- |
| 产品定位冲突 | 文档、Skill、竞品分析同时声称"不提供实时串流" | 一次性定位变更集中处理（§9 D1）；未获批前不得发布 |
| 观看端分发 | 需要客户端宿主二进制，与"npm 纯 JS、无原生模块"现状冲突 | 走打包评审（§9 D4）；先做 Windows 首发，macOS 显式标注；不引入第三方播放器 |
| WebView2 运行时缺失 | Win10 老环境起窗失败 | 启动前检测并返回 `VIEWER_RUNTIME_MISSING`，给出修复方式；不静默降级 |
| 双路采集（镜像 + `--record`） | 同一输出两路 Desktop Duplication，GPU 与并发上限未知 | 先实测；不可行则 `--record` 不随 MVP 交付并显式说明，**不得静默降级** |
| 输入误操作 | 远程注入可能点到生产环境关键操作 | 控制默认值待确认（§9 D3）；窗口标题显示控制状态；文档要求先观察再操作 |
| 输入延迟 | 双跳（客户端→SYSTEM→helper）叠加编码延迟 | 输入走控制通道而非视频通道；用 RTT 基线决定是否需要更近路径（§9 D7） |
| 与录屏配额互斥 | 现"一个 helper 只允许一项录制" | 镜像不占用 `RecordingManager` 配额；`--record` 仍受该限制 |
| helper 单点 | helper 崩溃/注销即中断 | 流断即结束、不自动重连；审计记录原因 |

## 5. MVP 验收标准

**通用记录项**：Windows 版本与 build、CPU/GPU、内存、网卡速率、客户端 OS 与 Node 版本、`wdb --version`、服务端 `info`（含 `capabilities`/`streaming`/`desktop`）、时间戳。性能项在千兆有线同交换机下测，与 Wi-Fi/跨网段结果分开记录，不得互相替代。

### 5.1 眼（画面与窗口）

| 编号 | 类别 | 验收项 | 通过要求 |
| --- | --- | --- | --- |
| M-A01 | 功能 | 一条命令出窗 | `wdb --device <addr> desktop mirror` 后 ≤1 s 出现窗口、≤2 s 出首帧（待基准校准）；无需任何额外安装 |
| M-A02 | 功能 | 无外部依赖 | 在未安装 ffplay/mpv/VLC 的干净客户端上通过；进程树中只有 wdb CLI 与内置观看端宿主，没有被拉起的第三方播放器或系统浏览器（核对命令行） |
| M-A03 | 功能 | 画面连续性 | 移动窗口、播放视频、滚动长页面时画面持续更新，无花屏、无长时间冻结 |
| M-A04 | 功能 | 参数生效 | `--fps 15`、`--max-size 1280x720` 生效并在 `ready`/`stats` 中反映；`--fps 0`、`--fps 61`、`--max-size 100x100` 返回 `INVALID_ARGUMENT` 且不建会话 |
| M-A05 | 功能 | 无头输出仍可用 | `--output -` 与 `--output <path>` 不经窗口即可产出可解码的 H.264 流，供 CI/取证使用 |
| M-A06 | 功能 | 运行时不缺失时明确失败 | 人为移除/禁用 WebView2 运行时后返回 `VIEWER_RUNTIME_MISSING`，提示修复方式，不降级为外部播放器或静默落盘 |

### 5.2 手（键鼠与控制）

| 编号 | 类别 | 验收项 | 通过要求 |
| --- | --- | --- | --- |
| M-A07 | 功能 | 鼠标动作 | 窗口内单击/双击/右键/中键/滚轮/拖拽全部生效；拖拽在 30 fps 下轨迹无断点，应用侧事件与画面一致 |
| M-A08 | 功能 | 键盘与文本 | 组合键（如 Ctrl+A、Ctrl+S）与中英文文本注入生效，逐字符比对一致；IME 候选词不纳入验收 |
| M-A09 | 精度 | 位置精度（100% 缩放） | 在测试窗口放置 20×20 像素目标方块，随机 10 次点击全部命中；误差 ≤ 1 物理像素 |
| M-A10 | 精度 | 位置精度（150%/200% 缩放） | 同一目标方块在 150% 与 200% 系统缩放下重复 M-A09，仍全部命中；证明补边与缩放反算正确 |
| M-A11 | 精度 | 多屏/DPI 坐标 | 多显示器 + 混合 DPI 环境下：镜像主屏时点击主屏正确；点击副屏区域被拒（`INVALID_COORDINATE`）而非误点主屏；DPI/布局变化后注入被拒（`DISPLAY_CHANGED`）并要求重新观察 |
| M-A12 | 异常 | 焦点门控 | 目标窗口无法取得前台时返回 `FOCUS_DENIED`，不向其他窗口注入（用两个测试窗口交叉验证） |
| M-A13 | 功能 | 控制权冲突 | 客户端 A 控制中，客户端 B 发起控制返回 `CONTROL_BUSY`，不出现双控（两个测试应用同时记录收到的输入） |
| M-A14 | 功能 | 控制权释放 | A 关窗后 B 重试成功；A 的按键在 5 秒内无残留按下状态 |
| M-A15 | 异常 | 失联释放 | 控制中拔网线/直接杀客户端进程，10 秒内所有按键与触点释放（目标机无持续按下、无拖拽锁死） |
| M-A16 | 权限 | 只读开关 | `--read-only` 时窗口不注入任何输入，`ready` 明确 mode；控制事件被拒绝并记录 |
| M-A17 | 权限 | 撤销即断 | `clients revoke` 后控制会话立即结束，后续注入被拒，审计记录 `authorization_revoked` |
| M-A18 | 权限 | 身份边界 | `--admin` 不适用于镜像；helper 身份与 `installation.json` 的 `desktopUser` 不一致时 `HELPER_UNAVAILABLE`，**不得**回退到 SYSTEM/Session 0 采集或注入 |
| M-A19 | 异常 | helper 未就绪 | 停止 `WdbDesktopHelper` 计划任务后返回 `HELPER_UNAVAILABLE`；服务端无任何桌面 API 调用记录 |
| M-A20 | 异常 | 锁屏/未登录 | 返回 `DESKTOP_UNAVAILABLE`；解锁后重发命令可恢复；期间无自动解锁、无黑屏假成功 |
| M-A21 | 异常 | 能力不匹配 | 新客户端连旧服务端（无镜像能力位）返回 `FEATURE_UNAVAILABLE`，不重试、不降级为"截图轮播" |
| M-A22 | 异常 | 并发配额 | 单客户端第二个镜像返回 `RESOURCE_LIMIT`；全机上限内可并存，超出被拒并给出上限值 |

### 5.3 会话收尾与坐标契约

| 编号 | 类别 | 验收项 | 通过要求 |
| --- | --- | --- | --- |
| M-A23 | 功能 | 关窗收尾 | 直接关闭窗口：3 秒内 CLI 退出码 0，NDJSON `closed.reason=viewer_closed`，helper 无采集/编码残留，配额释放，审计落盘 |
| M-A24 | 功能 | 宿主崩溃 | 强杀观看端宿主：CLI 在 3 秒内以 `viewer_crashed` 结束、退出码 1；无孤儿进程；再次启动成功 |
| M-A25 | 功能 | 本地中断 | Ctrl+C 关闭窗口并结束会话（幂等，不重复报错、不二次关闭崩溃） |
| M-A26 | 功能 | 断线语义 | 断网/服务重启以 `stream_interrupted` 结束，不自动重连、不重放；审计含原因 |
| M-A27 | 功能 | 坐标契约一致 | 镜像 `ready.layoutId` 与运行中 `wdb screenshot --json` 的 `layoutId` 相同；用 `bounds` 与换算参数抽查 3 点，还原误差 ≤ 1 像素 |
| M-A28 | 功能 | 录制可选路径 | 若交付 `--record`：NDJSON 出现 `recording` 事件并给出录制任务 ID，会话结束后 `task get` 成功、`pull` 得到可播放 MP4；若未交付，文档与 README 明确标注"不在 MVP 范围" |
| M-M01 | 性能 | 首帧 | `ready` → 首个画面 ≤ 2 s（P95，10 次），**待基准校准** |
| M-M02 | 性能 | 端到端延迟 | 静态桌面 P95 ≤ 80 ms、播放视频 P95 ≤ 200 ms（屏幕计时器对照法），**待基准校准** |
| M-M03 | 性能 | 输入 RTT | 局域网内输入事件到画面反馈 P95 ≤ 120 ms，**待基准校准** |
| M-M04 | 性能 | 带宽 | 1080p30 静态 ≤ 2 Mbps、典型动态 6–8 Mbps（与现录屏 8 Mbps 常量同量级），**待基准校准** |
| M-M05 | 性能 | 稳定性 | 连续 30 分钟 1080p30 + 周期操作：无中断、无内存持续增长（RSS 增幅 ≤ 150 MB）、丢帧率 ≤ 5%，**待基准校准** |
| M-M06 | 性能 | 资源占用 | 目标机编码占用 ≤ 1 个逻辑核等效；高频拖拽期间视频丢帧增幅 ≤ 5 个百分点，**待基准校准** |
| M-M07 | 性能 | 客户端基线 | Windows 客户端与 macOS 客户端（若同版交付）分别记录首帧、延迟、CPU；两平台数据不得互相替代，**待基准校准** |

> 性能数值在交付时用实测记录替换。未达标但机制正确时，必须显式列出"未达标 + 实测值 + 原因"，不得改口径或删除条目。macOS 窗口端若在 MVP 内顺延，M-M07 的对应行标注 `not-run` 并写明原因，不得用 Windows 结果替代。

## 6. MVP 之后（延后项与理由）

| 延后项 | 为什么不在 MVP | 前置条件 |
| --- | --- | --- |
| 文本剪贴板（双向） | 仓库**没有任何剪贴板读写实现**，需新原生能力；方向策略与泄密风险需单独评审；不阻塞"眼+手"闭环 | 原生剪贴板读写 + 方向/上限/审计评审 |
| 多显示器选择、跨屏拼接 | 采集后端已支持显示器序号，但会显著放大坐标、热插拔与混合 DPI 的验证面；MVP 先用主屏把坐标打准 | 坐标与布局变化处理稳定后 |
| 多人协作与接管 | 需要控制权仲裁、抢占与审计的新产品语义；MVP 先做单控制者 + 只读观看 | 控制权模型评审 |
| Agent 闭环 / 录屏转用例 | 依赖稳定会话与可信统计，且属自动化产品能力，不是通路本身 | 统计与录像产物稳定 |
| 音频、HDR、窗口级镜像 | 成本高、非"看+操作"闭环必需，且需要新的色彩/音频管线 | 独立需求 |
| 剪贴板以外的输入法/键位映射 | 涉及平台键位语义，易造成"看似可用实则错字符" | 独立需求 |

推进顺序建议（不是版本切分）：剪贴板 → 多显示器 → 多人协作 → Agent 闭环。具体排期由维护者决定。

## 7. 边界：本需求不触碰的部分

1. **协议**：不修改 `wdb.stream.v1` 的既有消息语义、`LIMITS` 数值与 `hello` 严格校验（[src/stream-protocol.js:3](../src/stream-protocol.js#L3)、[:51](../src/stream-protocol.js#L51)）；镜像所需元素只给需求与协商要求（§8）。
2. **TLS pin-before-request**：复用既有客户端传输与证书固定链路，不新增"先连后校验"的连接方式（[src/client-transport.js](../src/client-transport.js)、[docs/CLI.md:32](CLI.md#L32)）。
3. **helper 认证**：`helper-secret`、loopback-only、`Bearer` 校验不变（[src/helper.js:6](../src/helper.js#L6)、[:14](../src/helper.js#L14)）；不新增 helper 认证方式，不把 helper 暴露到 LAN。
4. **普通用户 / SYSTEM 权限边界**：镜像不提供提权路径，`--admin` 不适用；helper 仍是 `Interactive` + `Limited`（[scripts/register-service.ps1:22](../scripts/register-service.ps1#L22)）。
5. **签名与 hash 冻结的构建脚本**：三阶段 `Prepare → Package → Finalize`、BuildId 冻结与 `scripts/verify-release.ps1` 不改口径；新增原生二进制必须走既有 payload 流程（[scripts/prepare-server-payload.ps1:23-33](../scripts/prepare-server-payload.ps1#L23-L33)），不得安装后现场编译（[AGENTS.md](../AGENTS.md)）。
6. **`release/` 下已发布 EXE**：`release/0.1.0`、`0.1.1`、`0.1.2` 不得覆盖或重新打包；镜像只能进入新版本号与新 BuildId。
7. **客户端打包**：观看端二进制进入 npm/客户端包涉及白名单与校验清单（[packaging/npm/package.template.json](../packaging/npm/package.template.json)、[scripts/verify-package.js:38](../scripts/verify-package.js#L38)），属**需单独授权的打包变更**；本文只提要求，不擅自改脚本。
8. **任务与产物语义**：录制仍走既有任务/产物/保留/清理规则（24 小时、10 GB，[src/server.js:15](../src/server.js#L15)、[:69-70](../src/server.js#L69-L70)）；镜像会话本身不产生长期产物（除非 `--record`）。

## 8. 新增协议元素的需求与兼容/版本协商要求（不落实现）

**需要的元素**

1. 新的流 kind（暂记 `desktop`）：`open` 携带 `monitor`、`maxSize`、`fps`、`codec:"h264"`、控制模式；`opened` 返回显示器元数据、编码参数、`layoutId`、缩放/补边换算参数。
2. 帧通道：二进制消息需表达"一帧/一个访问单元"的边界，并明确"落后即丢帧"（不补发、不等对端消费）。现 `binaryMessageBytes` 64 KiB 与 256 KiB 窗口是终端/TCP 设计（[src/stream-protocol.js:3](../src/stream-protocol.js#L3)、[src/stream-flow.js:10](../src/stream-flow.js#L10)），关键帧通常超限，必须给出分片重组或提升上限的方案与理由。
3. 输入事件：客户端→服务端的鼠标/键盘事件需有独立消息类型、序号与丢弃语义（高频时允许丢弃最旧事件，但不得静默改变按键状态）。
4. 控制权：占用/释放/冲突（`CONTROL_BUSY`）需在协议层可表达，并与既有租约（`leaseTimeoutMs`）和"失联释放输入"规则一致。
5. 统计：每秒一条 `stats` 控制消息（fps、kbps、丢帧、输入事件数等），不得挤占视频带宽。
6. 能力位：`/v1/health.streaming`、`/v1/info.capabilities`、helper `/stream/status` 必须能表达"支持镜像 / 支持控制 / 可用显示器 / 最大分辨率 / 观看端运行时可用性"。

**兼容与版本协商（强制）**

- **旧客户端 → 新服务端**：必须无影响；旧客户端不会发新 kind。
- **新客户端 → 旧服务端**：先读 `info`，缺能力位直接 `FEATURE_UNAVAILABLE`，**不得**尝试 `open`；即使误发导致旧服务端回 `INVALID_STATE`，客户端也必须映射为 `FEATURE_UNAVAILABLE` 且不重试。
- **新服务端 → 旧 helper**：先探测 helper 能力，缺能力返回 `HELPER_UNAVAILABLE`；**禁止**回退到 Session 0 采集或注入、**禁止**降级为"截图轮播"。
- **版本化策略（二选一，评审决定）**：优先「不改 `hello` 限额与 `version`，只新增 kind 与能力位」；若必须改 `LIMITS` 或 `hello` 必填字段，则升级协议版本并同时支持 v1/v2 协商，旧版本行为保持冻结。
- **helper 协议**：`wdb.helper-shell.v1`（[src/stream-protocol.js:2](../src/stream-protocol.js#L2)）不得仅凭端点存在判断能力，必须新增能力广告。
- **配额**：镜像类别需在 [src/server-streams.js:9](../src/server-streams.js#L9) 的 limits 与 [:20](../src/server-streams.js#L20) 的 `claim` 中登记，与 shell/tcp/rule 分开计数。

## 9. 待确认项与开放问题

| 编号 | 问题 | 影响 | 建议（待确认） |
| --- | --- | --- | --- |
| D1 | 是否修改产品定位表述（[AGENTS.md:3](../AGENTS.md#L3)、[README.md:28](../README.md#L28)、竞品分析） | 不改会造成文档与功能自相矛盾 | 由维护者批准一次性定位变更：定位仍为"调试通路"，远程桌面作为会话能力 |
| **D2** | **观看端形态** | 已决策：由 CLI 直接拉起窗口 | **已决策（2026-12-16）**：不依赖 ffplay/mpv/VLC，不使用浏览器；方案选型见 §4.5，B 为主、A 为降级 |
| D3 | 控制默认是否开启 | 影响误操作风险与"手"的可用性 | 建议**默认开启控制并提供 `--read-only`**：① 与 scrcpy 一致；② 与既有一期授权模型一致（配对即授权，`wdb mouse`/`wdb key` 本来就能注入，默认值不构成权限扩张）；③ 若默认只读，MVP 的"手"变成需要额外开关的体验。反向意见：默认只读更适合"只想看"的场景。**标注为待确认，不替维护者拍板** |
| D4 | 观看端宿主二进制的分发方式 | npm 包现为纯 JS；`verify-package.js` 拒绝未登记文件 | 建议 npm 按平台可选二进制 + 校验清单登记；需打包评审与体积/许可报告 |
| D5 | 观看端技术选型的切换门槛 | B（WebView）与 A（原生解码）的取舍 | 建议以"首帧 ≤2 s、运行时缺失失败率可接受"为 B 的保留条件，不满足即切 A |
| D6 | `--record` 与镜像双路采集 | GPU/并发/稳定性 | 先做 30 分钟基准；不达标则不随 MVP 交付，并在文档显式标注 |
| D7 | 控制通道是否允许客户端直连 helper | 延迟 vs 安全边界（helper 仅 loopback） | 建议 MVP 保持双跳，用 RTT 基线决定是否需要更近路径 |
| D8 | 关键帧超过 64 KiB 时如何分片 | 直接决定协议改动量 | 优先"帧分片 + 帧边界标记"，避免提升 `LIMITS`（提升会破坏 `hello` 严格校验） |

## 附录 A：代码事实索引

| 结论 | 位置 |
| --- | --- |
| 裸 `wdb desktop` 等同 `desktop.status` | [src/cli.js:417](../src/cli.js#L417) |
| 帮助中 `desktop status` 已固化 | [src/cli.js:456](../src/cli.js#L456)、[docs/CLI.md:90](CLI.md#L90) |
| 布尔开关白名单 | [src/cli.js:16](../src/cli.js#L16) |
| 参数解析仅"布尔/必带值" | [src/cli.js:19-36](../src/cli.js#L19-L36) |
| 流命令 NDJSON 错误契约 | [src/cli.js:547](../src/cli.js#L547)、[:638](../src/cli.js#L638) |
| 桌面操作转 helper | [src/operations.js:86-88](../src/operations.js#L86-L88) |
| 每次桌面操作起进程 | [src/operations.js:10-22](../src/operations.js#L10-L22)、[native/desktop.ps1:6-22](../native/desktop.ps1#L6-L22) |
| 截图 GDI/PrintWindow | [native/DesktopBridge.cs:248-264](../native/DesktopBridge.cs#L248-L264) |
| Session 0 与锁屏判定 | [native/DesktopBridge.cs:81-86](../native/DesktopBridge.cs#L81-L86)、[:58](../native/DesktopBridge.cs#L58) |
| 坐标/layoutId 契约 | [native/DesktopBridge.cs:59-63](../native/DesktopBridge.cs#L59-L63)、[:204-205](../native/DesktopBridge.cs#L204-L205) |
| 输入注入实现 | [native/DesktopBridge.cs:306-325](../native/DesktopBridge.cs#L306-L325) |
| 焦点门控 | [native/DesktopBridge.cs:231](../native/DesktopBridge.cs#L231) |
| 录屏原生链路 | [native/CaptureHost.cs:22-37](../native/CaptureHost.cs#L22-L37)、[native/CaptureDesktop.cs:42-45](../native/CaptureDesktop.cs#L42-L45)、[native/CaptureMedia.cs:12-41](../native/CaptureMedia.cs#L12-L41) |
| 录屏单实例与时长/fps 上限 | [src/recording-manager.js:21-25](../src/recording-manager.js#L21-L25) |
| 录屏进程交互（stdin 停、末尾 JSON） | [native/CaptureHost.cs:29](../native/CaptureHost.cs#L29)、[:36-37](../native/CaptureHost.cs#L36-L37) |
| 流 kind 白名单与 hello 严格校验 | [src/stream-protocol.js:33-39](../src/stream-protocol.js#L33-L39)、[:51](../src/stream-protocol.js#L51) |
| 二进制上限/窗口/预算 | [src/stream-protocol.js:3](../src/stream-protocol.js#L3)、[src/stream-channel.js:14](../src/stream-channel.js#L14)、[src/stream-flow.js:10](../src/stream-flow.js#L10) |
| 流能力广告与审计 | [src/server-streams.js:13](../src/server-streams.js#L13)、[:24](../src/server-streams.js#L24) |
| helper 仅注册 shell 工厂 | [src/helper.js:11](../src/helper.js#L11) |
| 输入任务租约与取消 | [src/server.js:26](../src/server.js#L26)、[src/helper.js:20](../src/helper.js#L20) |
| `info` 能力与桌面/媒体状态 | [src/server.js:104-111](../src/server.js#L104-L111) |
| helper 计划任务与身份 | [scripts/register-service.ps1:20-25](../scripts/register-service.ps1#L20-L25)、[:27](../scripts/register-service.ps1#L27) |
| helper 身份强校验 | [src/shell-sessions.js:26](../src/shell-sessions.js#L26) |
| SYSTEM 不执行桌面 API | [native/ServiceHost.cs:10-11](../native/ServiceHost.cs#L10-L11) |
| 生产依赖仅 `ws` | [package.json:23-25](../package.json#L23-L25) |
| vendored FFmpeg 只含 `ffmpeg.exe`（无 ffplay） | 实测 [vendor/ffmpeg/ffmpeg.zip](../vendor/ffmpeg/ffmpeg.zip)；[scripts/fetch-ffmpeg.ps1:31-35](../scripts/fetch-ffmpeg.ps1#L31-L35) |
| ffmpeg 仅进 with-ffmpeg 服务端包 | [src/recording-backends.js:5-11](../src/recording-backends.js#L5-L11) |
| npm 客户端包文件白名单（纯 JS） | [packaging/npm/package.template.json](../packaging/npm/package.template.json) |
| macOS 客户端包仅 Node + JS | [scripts/build-client-macos.sh:34-44](../scripts/build-client-macos.sh#L34-L44) |
| 客户端包校验拒绝未登记文件 | [scripts/verify-package.js:11-13](../scripts/verify-package.js#L11-L13)、[:38](../scripts/verify-package.js#L38) |
| Media Foundation 解码可参考 | [native/CaptureMedia.cs:29-41](../native/CaptureMedia.cs#L29-L41) |
| 原生产物打包清单 | [scripts/prepare-server-payload.ps1:23-33](../scripts/prepare-server-payload.ps1#L23-L33)、[scripts/verify-package.ps1:25](../scripts/verify-package.ps1#L25) |
| 现有"不做实时串流"的表述 | [README.md:28](../README.md#L28)、[:168](../README.md#L168)、[docs/RECORDING.md:21](RECORDING.md#L21)、[docs/COMPETITIVE-ANALYSIS.md:88](COMPETITIVE-ANALYSIS.md#L88)、[AGENTS.md:3](../AGENTS.md#L3) |

## 附录 B：术语

| 术语 | 含义 |
| --- | --- |
| 镜像（mirror） | 把目标机桌面编码后实时送到客户端窗口，并在同一会话内接受键鼠输入 |
| 控制（control） | 窗口内的鼠标/键盘事件经会话注入到目标机；受控制权、租约与释放规则约束 |
| helper | 以桌面用户身份、Interactive + Limited 运行的本机 loopback 桥（`src/helper.js`） |
| `layoutId` | 显示器布局哈希，用于判断坐标是否仍然有效（`native/DesktopBridge.cs` 的 `Layout()`） |
| 补边（letterbox） | 等比缩放后上下/左右补黑边到目标尺寸；现有录屏固定 1920×1080 即此方式 |
| 观看端宿主 | 客户端上承载窗口与解码渲染的轻量进程（§4.5 的 B 或 A 方案） |
| 访问单元（access unit） | 一个可独立解码的 H.264 单元（含关键帧），镜像的"帧"边界 |

## 附录 C：变更记录

| 版本 | 日期 | 内容 |
| --- | --- | --- |
| v0.1 | 2026-12-16 | 首版：命名定稿、V1/V2 拆分、现状边界与缺口、协议新增元素要求 |
| v0.2 | 2026-12-16 | 观看端改为 CLI 直接开窗（D2 决策），补充观看端方案评估 |
| v0.3 | 2026-12-16 | 废止 V1/V2 拆分，改为单一 MVP（画面 + 键鼠同时为门槛）；合并并去重验收项，补齐控制精度、DPI/多屏坐标、控制权、失败码与收尾验收；延后项给出理由；新增 D3 控制默认值待确认 |
