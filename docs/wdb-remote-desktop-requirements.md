# WDB Windows 远程桌面（桌面镜像与控制）需求说明

- 文档版本：v0.1（草案，待评审）
- 更新日期：2026-12-16
- 文档性质：需求与版本规划，**不含实现代码**；协议、原生与打包的具体实现由开发角色落地
- 事实基线：仓库 `main` 当前源码（`package.json` 版本 `0.1.2`）；文中所有实现结论均给出 `src/`、`native/`、`scripts/`、`docs/`、`skills/` 位置
- 对应版本：V1「看得见」、V2「能操作」；V3/V4 仅一句话定位
- 性能数字：**除已存在的录屏常量外，本文所有延迟/带宽/CPU 目标均为目标值，尚未实测，统一标注「待基准校准」**

---

## 0. 结论摘要

| 项目 | 结论 |
| --- | --- |
| 命名定稿 | 会话入口为 **`wdb desktop mirror`**；`wdb desktop status` 语义与退出码不变；控制用 `--control`（V2），录制用 `--record`（V1） |
| 放弃命名 | `scrcpy-win` 不进入产品命名；`wdb mirror` 仅作备选保留，V1 不实现别名（避免双入口） |
| V1 范围 | 只读镜像（主显示器）+ 复用既有截图/录屏 + 前台 H.264 管线 + NDJSON 生命周期与统计；不注入输入 |
| V2 范围 | 输入注入、剪贴板双向（文本）、多显示器选择、延迟/带宽基线与配额；仍不做音频与多人协作 |
| 主要风险 | ① 与现有"不提供实时视频串流"产品定位冲突（需产品决策）；② 现有原生链路是"一次性进程 + 文件输出"，需新增常驻采集/推流通道；③ CLI 无 GUI，V1"看得见"依赖外部播放器；④ `--record` 与镜像双路采集的 GPU/并发可行性未验证 |
| 需产品决策 | 定位表述变更（`AGENTS.md`、README、竞品分析）、V1 是否接受外部播放器依赖、V3+ 是否做内置播放窗口 |

---

## 1. 背景与目标

### 1.1 现状定位（必须先承认的冲突）

仓库当前明确把"实时远程桌面视频串流"排除在定位之外：

- [AGENTS.md:3](../AGENTS.md#L3)：WDB「不是远程桌面视频串流产品」。
- [README.md:28](../README.md#L28)、[README.md:168](../README.md#L168)：截图与录屏用于观察和取证，**目前不提供实时远程桌面视频串流**。
- [docs/RECORDING.md:21](RECORDING.md#L21)：录屏功能用于调试取证，**不提供实时视频串流**。
- [docs/COMPETITIVE-ANALYSIS.md:88](COMPETITIVE-ANALYSIS.md#L88) 与能力矩阵 [:49](COMPETITIVE-ANALYSIS.md#L49)：WDB 无实时远程桌面播放器。

因此本需求不是"补一个小命令"，而是**产品定位的定向扩边**：定位仍以"设备调试通路"为主轴，远程桌面作为该通路的一个会话式能力加入，而不是转型为 VNC 类远控产品。定位表述的修改需维护者明确批准（见 §9 D1）。

### 1.2 用户诉求

用户 fork 本仓库，希望参考 scrcpy 增加 Windows 远程桌面（实时看屏 + 控制），并把已有截屏、录屏命令一并纳入版本规划。

### 1.3 目标

1. 在同一 CLI、同一端口、同一授权体系内，提供"看得见 → 能操作"的桌面会话能力，不引入独立服务端口、独立账号或独立证书体系。
2. V1 先打通**捕获 → 编码 → 传输 → 播放**链路，并把既有 `screenshot`、`record` 与新镜像在坐标、显示器、权限语义上对齐。
3. V2 在同一会话上叠加输入注入、剪贴板与多显示器，并建立可复现的延迟/带宽基线，为后续容量规划提供数据。
4. 全程不降低现有安全边界：TLS pin-before-request、配对授权、helper 认证、普通用户/SYSTEM 分工、审计。

### 1.4 非目标

- 不做公网中继、NAT 穿透、多级审批、细粒度 RBAC（沿用一期边界）。
- 不做音频采集/传输，不做视频会议类多人协作（V3/V4 议题）。
- 不替换、不内嵌、不分发 VNC/RFB 协议栈；不复用 scrcpy 的 Android ADB 通道。

---

## 2. 命名定稿

### 2.1 结论

| 层级 | 定稿 | 说明 |
| --- | --- | --- |
| 命令组 | `desktop`（既有） | 已存在，语义为"桌面观察/会话" |
| 会话子命令 | `wdb desktop mirror` | 前台流会话，进入即开始镜像，Ctrl+C 结束 |
| 只读/可控制 | `--control`（V2） | 缺省只读；显式开关才注入输入 |
| 录制开关 | `--record`（V1） | 会话期间复用既有 `record` 任务录制服务端 MP4 |
| 裁切/显示器 | `--monitor <index>`（V2） | V1 固定主显示器 |
| 输出方式 | `--output <path|->`、`--play` | 二者互斥；都不给时默认 `--play` |
| 保留备选 | `wdb mirror` | 仅在其他产品线抢占 `desktop` 命名时启用，V1 不做别名 |

### 2.2 取舍理由（对照 `src/` 现有 CLI 风格）

1. **`desktop` 已被占用，且裸命令已有既定义**。[src/cli.js:417](../src/cli.js#L417) 中 `case 'desktop'` 映射为 `desktop.${words[0] || 'status'}`，即裸 `wdb desktop` 等同 `wdb desktop status`；帮助文本也在 [src/cli.js:456](../src/cli.js#L456) 与 [docs/CLI.md:90](CLI.md#L90) 固化了 `desktop status`。若让裸 `wdb desktop` 变成常驻视频会话，会让脚本和 Agent 现有调用从"毫秒级返回 JSON"变成"前台阻塞"，属于静默破坏性变更，因此**否决"裸 `wdb desktop` 即会话"**。
2. **子命令式分层是仓库主流风格**。`task list|get|...`（[src/cli.js:452](../src/cli.js#L452)）、`windows focus|...`、`ui tree|find|...`、`record start|stop`（[:427](../src/cli.js#L427)）、`app launch|list|...` 均为"命令组 + 动词"。`desktop mirror` 与 `record start` 同构，帮助排版无需新样式。
3. **"同名命令、两种模式"已有先例**。`shell --script` 是一次性任务，裸 `shell` 是交互 TTY（[src/cli.js:448-449](../src/cli.js#L448-L449)、[:488](../src/cli.js#L488)）。`desktop status`（任务式、`--json` 单信封）与 `desktop mirror`（前台流、`--json` NDJSON）复刻同一心智模型，用户不需要学第二套规则。
4. **流命令的输出契约可复用**。`forward` / `reverse` 已是前台流 + `--json` 输出生命周期 NDJSON + 错误走 NDJSON（[src/cli.js:547](../src/cli.js#L547)、[:638](../src/cli.js#L638)）。镜像按同一契约输出 `ready` / `stats` / `closed`，不新增全局开关。
5. **`wdb mirror` 作为首选名被否决**：它脱离 `desktop` 名词组，`mirror` 单独看不出镜像对象（桌面？窗口？显示器？），且会让"桌面相关命令"分裂到两处。作为备选保留即可。
6. **`scrcpy-win` 被否决**：scrcpy 是他人项目名，出现在命令名里既误导归属，也不利于后续自研编码/传输演进。scrcpy 只允许出现在 README 的一句话定位中（"参考 scrcpy 的桌面镜像体验"），不进入 CLI、Skill 命令表与文档标题。

### 2.3 定稿帮助文案（按现有排版，缩进两格/四格）

```text
  wdb desktop mirror [--fps <1..60>] [--max-size <1920x1080>] [--output <path|->]
                     [--play] [--record] [--json]
    Foreground H.264 mirror of the primary monitor; needs the unlocked desktop helper.
    Ctrl+C ends the session. --json emits NDJSON lifecycle events, not one final envelope.
    V2 adds: --control --clipboard <off|in|out|both> --monitor <index>
```

参数形态约束（由现有解析器决定，必须遵守）：

- [src/cli.js:19-36](../src/cli.js#L19-L36) 的 `parseArgv` 只支持"布尔开关"或"必须带值"两种形态，**不存在可选值参数**。因此 `--play` 必须是纯布尔；播放器选择不提供 `--play <name>` 这种可选值写法。
- 新增布尔开关需登记到 [src/cli.js:16](../src/cli.js#L16) 的 `BOOL_OPTIONS`（`play`、`record`、`control`）。
- `--fps`、`--max-size`、`--output`、`--monitor`、`--clipboard` 必须带值，并在 `desktopCommand`（[src/cli.js:399-432](../src/cli.js#L399-L432)）里按既有方式映射为任务参数（数值走 `numberOption`）。
- `desktop mirror` 不接受 `--detach`（流不能脱离前台）与 `--timeout`（不是任务）；误用返回 `INVALID_ARGUMENT`，与 `forward`/`reverse` 一致。

### 2.4 需要同步的改动点（CLI 帮助 / Skill / 协议文档 / 打包）

| 类别 | 位置 | 需改动内容 |
| --- | --- | --- |
| CLI 解析 | [src/cli.js:16](../src/cli.js#L16) | `BOOL_OPTIONS` 增加 `play`、`record`、`control` |
| CLI 路由 | [src/cli.js:417](../src/cli.js#L417) | `desktop` 分组保留 `status` 默认；`words[0]==='mirror'` 走流分支，不进 `runTask` |
| CLI 流分支 | [src/cli.js:546-547](../src/cli.js#L546-L547) | 与 `forward`/`reverse` 并列新增镜像前台分支，返回 `streamExit` |
| CLI 错误输出 | [src/cli.js:638](../src/cli.js#L638) | NDJSON 失败事件需覆盖 `desktop mirror` |
| CLI 帮助 | [src/cli.js:456](../src/cli.js#L456)、[:433-477](../src/cli.js#L433-L477) | 增加 `desktop mirror` 行与全局说明（前台流、NDJSON） |
| 能力广告 | [src/server.js:104](../src/server.js#L104)、[:111](../src/server.js#L111) | `health.streaming` 与 `info.capabilities` 增加镜像能力位 |
| 流能力 | [src/server-streams.js:13](../src/server-streams.js#L13) | `capabilities()` 增加镜像项；[:9](../src/server-streams.js#L9) 配额新增镜像类别 |
| 流协议 | [src/stream-protocol.js:33-39](../src/stream-protocol.js#L33-L39) | 新增流 kind 白名单与 open/opened 必填字段（**只写需求，V1 冻结前不改**，见 §8） |
| helper 能力 | [src/helper.js:11](../src/helper.js#L11)、[:15](../src/helper.js#L15) | helper 需广告镜像能力；`/stream/status` 返回能力集合而非仅 shell 可用性 |
| 操作路由 | [src/operations.js:86-88](../src/operations.js#L86-L88) | 镜像会话**不得**走 `helperRequest` 的一次性 `/execute` 任务通道 |
| 打包 | [scripts/prepare-server-payload.ps1:23-33](../scripts/prepare-server-payload.ps1#L23-L33)、[scripts/verify-package.ps1:25](../scripts/verify-package.ps1#L25) | 若新增原生宿主二进制，需加入 payload 编译/复制与必需文件清单 |
| 用户文档 | [docs/CLI.md:85-118](CLI.md#L85-L118) | 新增"桌面镜像"小节：参数、NDJSON 事件、播放器依赖、失败码 |
| 用户文档 | [docs/RECORDING.md:21](RECORDING.md#L21) | 删除"不提供实时视频串流"，改为指向镜像文档 |
| README | [README.md:28](../README.md#L28)、[:163](../README.md#L163)、[:168](../README.md#L168)、[:197](../README.md#L197) | 定位句、核心能力表、命令速查表补齐；scrcpy 仅保留一句定位 |
| 竞品分析 | [docs/COMPETITIVE-ANALYSIS.md:49](COMPETITIVE-ANALYSIS.md#L49)、[:88](COMPETITIVE-ANALYSIS.md#L88)、[:130](COMPETITIVE-ANALYSIS.md#L130) | 修正"无实时远程桌面播放器"的结论与选型建议 |
| 开发规范 | [AGENTS.md:3](../AGENTS.md#L3) | 产品定位句需维护者批准后调整（**不得由本需求单方面修改**） |
| Skill 主文件 | [skills/wdb/SKILL.md:3](../skills/wdb/SKILL.md#L3)、[:34-41](../skills/wdb/SKILL.md#L34-L41) | 能力清单与"桌面观察"流程加入镜像（只读/控制两种路径、锁屏失败语义） |
| Skill 索引 | [skills/wdb/references/commands.md:20-28](../skills/wdb/references/commands.md#L20-L28) | 命令族表新增镜像行与使用边界 |
| Skill 参数 | [skills/wdb/references/cli.md:90-118](../skills/wdb/references/cli.md#L90-L118) | 参数与 NDJSON 语义、与截图坐标一致性 |
| Skill 流文档 | [skills/wdb/references/streaming.md:1-3](../skills/wdb/references/streaming.md#L1-L3) | 新增镜像会话小节（前台、不重连、不重放） |
| 回归测试 | [tests/cli.test.js:255](../tests/cli.test.js#L255) 等 | 帮助/能力断言同步；新增参数校验与失败码用例 |

---

## 3. 现状实现边界（代码事实与复用判断）

### 3.1 Windows 会话隔离：SYSTEM 服务与桌面 helper 的分工（已确认现状）

| 角色 | 身份 | 职责 | 代码依据 |
| --- | --- | --- | --- |
| `WdbService` | LocalSystem（Session 0） | HTTPS/SSE/WSS 服务、任务与产物、授权、**仅代理**桌面操作 | [scripts/register-service.ps1:10-12](../scripts/register-service.ps1#L10-L12)、[native/ServiceHost.cs:10-11](../native/ServiceHost.cs#L10-L11) |
| `WdbDesktopHelper` | 安装时指定的桌面用户，`Interactive` + `RunLevel Limited`，登录时触发 | 桌面桥、UIA、输入、截图/录屏、用户态 shell | [scripts/register-service.ps1:20-25](../scripts/register-service.ps1#L20-L25)、[:30](../scripts/register-service.ps1#L30) |
| 桌面 API 位置 | 仅 helper 进程内 | Session 0 不做任何 GUI 工作；`SessionId==0` 直接判定桌面不可用 | [native/DesktopBridge.cs:20](../native/DesktopBridge.cs#L20)、[:81-86](../native/DesktopBridge.cs#L81-L86)、[native/CaptureHost.cs:22](../native/CaptureHost.cs#L22) |
| 路由 | SYSTEM → helper | 桌面类操作与普通用户 shell 由 `helperRequest` 转 loopback `127.0.0.1:18767`，带 `Bearer helper-secret` | [src/operations.js:23-41](../src/operations.js#L23-L41)、[:84-89](../src/operations.js#L84-L89)、[src/helper.js:6](../src/helper.js#L6)、[:26](../src/helper.js#L26) |
| helper 暴露面 | 仅 loopback | helper 不开放到 LAN；LAN 能力只在 SYSTEM 服务的 18766 | [README.md:83](../README.md#L83)、[src/helper.js:26](../src/helper.js#L26) |
| 身份校验 | 服务端强校验 | 交互 shell 要求 helper 身份等于 `installation.json` 的 `desktopUser` 且非提权 | [src/shell-sessions.js:26](../src/shell-sessions.js#L26)、[scripts/register-service.ps1:27](../scripts/register-service.ps1#L27) |

**对本需求的含义（必须在设计中保持）**：镜像的采集与编码只能发生在 helper 进程内；SYSTEM 服务只做字节转发与授权，不调用任何桌面 API；无登录用户、锁屏、helper 未启动时必须显式失败，不得回退到 Session 0 采集或"提权后再试"。

### 3.2 截图（一次性、进程级、非流式）

- 调用链：CLI `screenshot`（[src/cli.js:416](../src/cli.js#L416)）→ 任务 → `runOperation` 命中 `desktop` 前缀转 helper（[src/operations.js:86-88](../src/operations.js#L86-L88)）→ helper `runOperation` 落到 `native()`（[:108](../src/operations.js#L108)）→ 每次操作**新起一个 PowerShell + `DesktopBridge.exe`**，请求 JSON 落盘、结果 JSON 读回（[src/operations.js:10-22](../src/operations.js#L10-L22)、[native/desktop.ps1:6-22](../native/desktop.ps1#L6-L22)）。
- 采集实现：GDI `CopyFromScreen`（整屏/显示器/区域）或 `PrintWindow`（窗口），PNG 落盘（[native/DesktopBridge.cs:248-264](../native/DesktopBridge.cs#L248-L264)）。
- 坐标契约：`virtual-desktop-physical` 物理像素，返回 `bounds`、`mapping`、`layoutId`；布局变化返回 `DISPLAY_CHANGED`（[:259-263](../native/DesktopBridge.cs#L259-L263)、[:60](../native/DesktopBridge.cs#L60)）。显示器枚举与 `layoutId` 哈希见 [:204-205](../native/DesktopBridge.cs#L204-L205)。
- 结论：**可复用的只有坐标契约与"主显示器/指定显示器"语义**；GDI 逐次截图与每帧进程模型都不适合 30fps 镜像。

### 3.3 录屏（DXGI + Media Foundation → MP4 文件）

- 调用链：`record.start` 任务（[src/cli.js:427](../src/cli.js#L427)）→ `runOperation`（[src/operations.js:107](../src/operations.js#L107)）→ `RecordingManager`（[src/recording-manager.js](../src/recording-manager.js)）→ `prepare` 选后端（[src/recording-backends.js:13-31](../src/recording-backends.js#L13-L31)）。
- 原生后端：spawn `native/bin/CaptureHost.exe`，请求 JSON 落盘（[src/recording-native.js:17-24](../src/recording-native.js#L17-L24)）。
- 采集/编码：DXGI Desktop Duplication → D3D11 VideoProcessor（可回退软件 BGRA→NV12）→ **固定 1920×1080 等比缩放补黑边** → Media Foundation H.264 写入 MP4（[native/CaptureDesktop.cs:42-45](../native/CaptureDesktop.cs#L42-L45)、[native/CaptureVideoProcessor.cs:21-33](../native/CaptureVideoProcessor.cs#L21-L33)、[native/CaptureMedia.cs:12-20](../native/CaptureMedia.cs#L12-L20)）。
- 固定参数与限制：码率 8 Mbps 常量（[native/CaptureMedia.cs:15](../native/CaptureMedia.cs#L15)）；fps 1..60、时长 1..3600 秒（[native/CaptureHost.cs:27](../native/CaptureHost.cs#L27)、[src/recording-manager.js:24-25](../src/recording-manager.js#L24-L25)）；无音轨（[native/CaptureHost.cs:32](../native/CaptureHost.cs#L32)、[docs/RECORDING.md:3](RECORDING.md#L3)）；**一个 helper 同时只允许一项录制**（[src/recording-manager.js:21](../src/recording-manager.js#L21)）。
- 交互方式：一次性进程；stdin 收到一行即停（[native/CaptureHost.cs:29](../native/CaptureHost.cs#L29)），**stdout 只在结束时输出一次 JSON**（[:36-37](../native/CaptureHost.cs#L36-L37)）；完成后用系统解码器全量解码校验（[native/CaptureMedia.cs:29-41](../native/CaptureMedia.cs#L29-L41)）。
- 已知失败面：锁屏、显示器切换、受保护内容、HDR/非 SDR 色彩空间、磁盘/产物配额（[docs/RECORDING.md:15](RECORDING.md#L15)、[native/CaptureDesktop.cs:12](../native/CaptureDesktop.cs#L12)、[native/CaptureHost.cs:31](../native/CaptureHost.cs#L31)）。

### 3.4 输入注入（V2 的复用基础，现已可用但是任务式）

- 鼠标/键盘/文本：`SendInput` 注入，含按下/抬起、保持上限、取消时释放（[native/DesktopBridge.cs:306-313](../native/DesktopBridge.cs#L306-L313)）。
- 触摸：`CreateSyntheticPointerDevice` + `InjectSyntheticPointerInput`，最多 10 触点，时序在服务端执行（[:316-325](../native/DesktopBridge.cs#L316-L325)）。
- 前置约束：焦点抢占失败返回 `FOCUS_DENIED`（[:231](../native/DesktopBridge.cs#L231)）；坐标必须落在某显示器内（`INVALID_COORDINATE`，[:308](../native/DesktopBridge.cs#L308)）。
- 生命周期：输入任务靠客户端控制心跳维持租约，失联即取消并释放（[src/server.js:26](../src/server.js#L26)）；helper 在响应连接断开时写 `cancel` 文件（[src/helper.js:20](../src/helper.js#L20)）。
- 结论：**注入语义可完全复用**；缺的是"低延迟的持续输入通道"——现有每操作一次进程启动，无法支撑拖拽/连续移动。

### 3.5 流传输（同一端口，kind 白名单，严格 hello）

- 流种类目前为 `shell` / `forward` / `reverse` / `tcp`（[src/stream-protocol.js:33-39](../src/stream-protocol.js#L33-L39)），服务端能力广告 `interactiveShell` / `tcpForward` / `tcpReverse`（[src/server-streams.js:13](../src/server-streams.js#L13)）。
- `hello` 校验**版本号必须为 1 且各项限额严格相等**（[src/stream-protocol.js:51](../src/stream-protocol.js#L51)）；二进制消息上限 64 KiB、窗口 256 KiB、租约 5s/30s（[:3](../src/stream-protocol.js#L3)）。
- 字节流语义是"可靠 + credit 窗口"：credit 代表对端已写完，窗口满就暂停源（[src/stream-flow.js:10](../src/stream-flow.js#L10)、[:17](../src/stream-flow.js#L17)）；全局排队预算 64 MiB（[src/stream-channel.js:14](../src/stream-channel.js#L14)）。
- 握手拒绝浏览器 `Origin`、只允许指定子协议（[src/server-streams.js:17](../src/server-streams.js#L17)）。
- helper 侧只注册了 shell 工厂，端点为 `/stream/shell`（[src/helper.js:11](../src/helper.js#L11)）。

### 3.6 复用点与缺口汇总

| 能力 | 现状 | 镜像 V1 复用 | 缺口 |
| --- | --- | --- | --- |
| DXGI 采集 + D3D11 缩放 + MF H.264 | 已实现，输出到 MP4 文件 | 复用采集与编码管线 | 需要"编码后按帧输出"模式（现在只能写 MP4 容器） |
| 原生进程生命周期 | 一次性进程，stdin 停止，结束才出 JSON | 复用 Job 清理、父进程退出即停的思路 | 需要常驻会话 + 逐帧 IPC（不是"每次操作起进程"） |
| 坐标/layoutId/显示器 | 已实现 | 全量复用 | 需把编码后的缩放/补边比例回传给客户端做反算 |
| 输入注入 | 已实现，任务式 | V2 复用语义 | 需持久输入通道 + 频率限制 + 与镜像共用租约 |
| 流传输 | WSS 单端口，kind 白名单，credit 窗口 | 复用握手、授权、租约、审计 | 需要新 kind；需要"帧"语义与落后丢帧；64 KiB 上限对关键帧不足 |
| 能力广告 | `info`/`health` 有 `capabilities`/`streaming` | 复用字段 | 需要新增镜像能力位，供客户端前置判断 |
| 截图 | 一次性 GDI/PrintWindow | 保留，作为静态取证 | 与镜像共用坐标契约即可，无需改造 |
| 录屏 | 任务式 MP4，单录制配额 | `--record` 直接复用任务与产物下载 | 与镜像并发采集的 GPU/并发上限未验证 |
| 播放/解码 | 无（CLI 无 GUI） | 无 | 客户端需把 H.264 交给外部播放器或落盘（V1 决策，见 §9 D2） |
| 剪贴板 | **仓库内无任何剪贴板读写实现**（仅一期需求文档提到可作为文本输入方式） | 无可复用 | V2 需新增原生剪贴板能力 |
| 统计/审计 | 流审计有 `durationMs`/字节数（[src/server-streams.js:24](../src/server-streams.js#L24)） | 复用审计入口 | 需新增帧数、丢帧、kbps、RTT 指标 |

---

## 4. 版本规划总览

| 版本 | 主题 | 一句话范围 |
| --- | --- | --- |
| V1 | 看得见 | `wdb desktop mirror` 只读主显示器实时画面；截图/录屏保持既有命令并与其对齐坐标与失败语义 |
| V2 | 能操作 | `--control` 输入注入、`--clipboard` 文本双向、`--monitor` 多显示器、延迟/带宽基线与容量配额 |
| V3 | 多人协作 | 多客户端同屏观看与"单人持锁"接管（仅定位，不在本次需求） |
| V4 | Agent 闭环 / 录屏转用例 | 以镜像/录像作为 Agent 自动验证输入（仅定位，不在本次需求） |

---

## 5. V1「看得见」

### 5.1 目标与成功判据

- 目标：在已配对、已登录未锁屏的 Windows 目标机上，`wdb desktop mirror` 能稳定输出连续画面，延迟与带宽可被观测，且不改变现有授权与权限边界。
- 成功判据：一条命令即可看到实时画面；30 分钟内不中断、不泄漏；锁屏/无 helper 时明确失败而非"黑屏或静默降级"；`screenshot`、`record` 行为与升级前一致。

### 5.2 用户场景

1. **人在 Mac 前看 Windows 真机跑测试**：`wdb connect <ip>` 后 `wdb desktop mirror --play`，用 `wdb screenshot`/`wdb record start` 留下证据。
2. **Agent 佐证"画面真的变了"**：Agent 用 `--json` 拿到 `ready`（含 layoutId、分辨率、编码参数）与每秒 `stats`，配合 `screenshot` 与 `record` 产物判断，而不是猜测。
3. **排障时确认覆盖层/焦点问题**：结合 `windows list` 的窗口 ID 与镜像画面，判断是否被透明覆盖层挡住（镜像不替代 UIA，但提供连续视觉证据）。

### 5.3 功能项

| 编号 | 功能 | 要求 |
| --- | --- | --- |
| R1-01 | 会话入口 | `wdb desktop mirror` 前台运行，Ctrl+C 结束；结束即释放采集、编码与配额，不残留进程 |
| R1-02 | 只读镜像 | V1 **不注入任何输入**；客户端不提供鼠标键盘事件通道 |
| R1-03 | 采集范围 | 仅主显示器（`screens` 返回中 `primary:true` 的那一块）；窗口/区域/跨屏拼接不在 V1 |
| R1-04 | 编码 | H.264，SDR，无音轨；等比缩放补黑边（与现录屏一致，避免两种画面比例）；默认 1920×1080 |
| R1-05 | 帧率与画质开关 | `--fps <1..60>`（默认 30）；`--max-size <WxH>`（默认 1920x1080，下限 640x360，上限 1920x1080）；非法值 `INVALID_ARGUMENT` |
| R1-06 | 输出方式 | `--play` 探测本地播放器（ffplay 优先，其次 mpv）并播放；`--output <path>` 落盘裸 H.264 流；`--output -` 写 stdout；都不给时等价 `--play`。找不到播放器返回 `PLAYER_UNAVAILABLE` 并提示改用 `--output` |
| R1-07 | 生命周期事件 | `--json` 输出 NDJSON：`ready`（显示器、分辨率、fps、编码参数、`layoutId`）、`stats`（每秒：fps、kbps、丢帧数）、`recording`（若有 `--record`）、`closed`（原因、时长、总帧数、总字节）。人类模式把 `ready`/`closed` 打到 stderr，不污染播放管道 |
| R1-08 | 录制复用 | `--record` 在会话开始时提交既有 `record.start` 任务，结束时 `record.stop`；在 `recording` 事件返回录制任务 ID，产物仍走 `task get` + `pull`。录制失败不影响镜像继续，但必须在 NDJSON 中显式报告 |
| R1-09 | 与截图对齐 | 镜像 `ready.layoutId` 与 `screens`、`screenshot` 的 `layoutId` 同源；镜像画面坐标换算所需的比例与偏移必须随 `ready` 下发（含补边 offset） |
| R1-10 | 失败语义 | 锁屏/无交互会话 → `DESKTOP_UNAVAILABLE`；helper 未运行或身份不符 → `HELPER_UNAVAILABLE`；服务端/helper 不支持镜像 → `FEATURE_UNAVAILABLE`；并发超限 → `RESOURCE_LIMIT`；网络/租约中断 → `STREAM_INTERRUPTED` / `LEASE_EXPIRED` |
| R1-11 | 审计 | 每个镜像会话写审计：客户端 ID、类型、开始/结束时间、时长、总帧数、总字节、结束原因；**不记录任何画面内容** |
| R1-12 | 不自动重连 | 与 `forward`/`reverse`、交互 `shell` 一致：断线即结束，不恢复、不重放；重连由用户显式重发命令 |
| R1-13 | 并发配额 | 单客户端同时 1 个镜像会话、全机同时 2 个（可配置），超限 `RESOURCE_LIMIT`；配额与录制互不串用 |

### 5.4 V1 明确不做

- 任何输入注入（鼠标/键盘/触摸）、剪贴板、文件拖放。
- 非主显示器、跨屏拼接、单窗口镜像、区域裁切、动态分辨率/旋转自适应以外的显示拓扑切换（切换时按 R1-10 结束并提示重新观察）。
- 音频、光标形状以外的覆盖层绘制（不提供"远程光标"渲染）。
- 内置 GUI 播放窗口、WebRTC、浏览器播放器、内置解码。
- 客户端本地 MP4 封装（V1 的 `--output` 只产出裸 H.264 流；要 MP4 用 `--record` 走服务端）。
- 无人值守/锁屏状态下的"后台采集"、自动解锁、会话切换。

### 5.5 依赖与缺口

1. **原生常驻采集与逐帧输出（必须新增）**：现有 `CaptureHost` 只在结束时输出一次 JSON（[native/CaptureHost.cs:36-37](../native/CaptureHost.cs#L36-L37)），`Mp4Writer` 直接写 MP4 容器（[native/CaptureMedia.cs:12-20](../native/CaptureMedia.cs#L12-L20)）。需求为：把 MF 编码器输出改为"写入调用方提供的接收端"（POC 阶段可先落到本地命名管道），并保持关键帧间隔、码率可控。
2. **helper 内的镜像流（必须新增）**：helper 现在只注册 shell 工厂（[src/helper.js:11](../src/helper.js#L11)），需要新增镜像类别与会话生命周期（单 helper 单镜像会话）。
3. **服务端代理（必须新增）**：SYSTEM 服务只转发字节，不解码、不落盘；复用 [src/stream-channel.js](../src/stream-channel.js) 的发送与预算机制，但**不能**直接套用 [src/stream-flow.js](../src/stream-flow.js) 的"可靠字节流 + 补发"语义（见 §8）。
4. **协议元素（只描述，不实现）**：新增流 kind 与帧封装、能力位、统计消息，要求见 §8。
5. **客户端播放（必须新增）**：CLI 无 GUI，需要"探测并拉起外部播放器"或"写裸流"；这是 V1 唯一的外部依赖，需产品决策（§9 D2）。
6. **性能基线（V1 采集数据，V2 定基线）**：V1 先保证 `stats` 输出真实可用（fps/kbps/丢帧），V2 用同一指标做验收。

### 5.6 风险

| 风险 | 影响 | 应对 |
| --- | --- | --- |
| 产品定位冲突 | 文档、Skill、竞品分析同时声称"不提供实时串流" | 作为一次性定位变更集中处理（§9 D1）；未获批前不得发布 |
| 依赖外部播放器 | macOS 默认无 ffplay；Windows 需用户自备 | `--play` 失败给出可操作提示；`--output` 作为无依赖退路；README 明确前置 |
| 双路采集（镜像 + `--record`） | 同一输出两路 Desktop Duplication，GPU 与并发上限未知 | 先实测；不可行则 V1 明确"`--record` 不可用"并提示改用独立 `record start`，**不得静默降级** |
| 编码参数固定 8 Mbps | 上行带宽不足时卡顿 | V1 通过 `--max-size`/`--fps` 间接降带宽；V2 增加显式码率 |
| helper 单点 | helper 崩溃/注销即中断 | 复用既有 helper 监控与审计；流断即结束，不自动重连 |
| 与录屏配额互斥 | 现"一个 helper 只允许一项录制" | 镜像会话不占用 `RecordingManager` 配额；`--record` 仍受该限制 |

### 5.7 V1 验收标准

**通用环境记录**：Windows 版本与 build、CPU/GPU、内存、网卡速率、客户端 OS 与 Node 版本、`wdb --version`、服务端 `info`（含 `capabilities`/`streaming`/`desktop`）、时间戳。所有性能项在千兆有线、同一交换机下测，与 Wi-Fi、跨网段结果分开记录，不得互相替代。

| 编号 | 类别 | 验收项 | 通过要求（可验证） |
| --- | --- | --- | --- |
| V1-A01 | 功能 | 基本镜像 | 登录未锁屏的机器执行 `wdb --device <addr> desktop mirror --play`，5 秒内出画面；移动窗口/播放视频时画面持续更新，无花屏 |
| V1-A02 | 功能 | 生命周期事件 | `--json` 时逐行输出 `ready`/`stats`/`closed`；`ready` 含 `layoutId`、分辨率、fps、编码参数；`closed` 含原因、时长、总帧数与总字节；stdout 无其他人类文案 |
| V1-A03 | 功能 | 分辨率/帧率开关 | `--fps 15`、`--max-size 1280x720` 生效，`ready` 与 `stats` 反映实际值；`--fps 0`、`--fps 61`、`--max-size 100x100` 返回 `INVALID_ARGUMENT` 且不建立会话 |
| V1-A04 | 功能 | 截图一致性 | 镜像运行中执行 `wdb screenshot --json`，其结果 `layoutId` 与镜像 `ready.layoutId` 相同；截图 `bounds` 与镜像换算参数能还原同一物理点（抽查 3 个点误差 ≤ 1 像素） |
| V1-A05 | 功能 | 录制复用 | `desktop mirror --record` 时 NDJSON 出现 `recording` 事件并给出录制任务 ID；结束会话后 `task get <id>` 为成功、`pull` 得到可播放 MP4，`recordingStats`/解码校验字段齐备 |
| V1-A06 | 功能 | 无残留 | Ctrl+C 后 5 秒内 helper 侧无采集/编码进程残留（对比进程快照），再次启动镜像成功；连续 5 次启停不泄漏句柄/端口 |
| V1-A07 | 权限 | 只读确认 | 镜像会话期间在目标机观察：无鼠标移动、无键盘输入、无窗口焦点变化；审计记录中没有输入类条目 |
| V1-A08 | 权限 | 授权边界 | 未配对客户端执行镜像被拒（`UNAUTHORIZED`/`PAIRING_REQUIRED`）；`clients revoke` 后正在进行的镜像立即结束并记录原因 |
| V1-A09 | 权限 | 身份边界 | 以 `--admin` 方式无法获得镜像；helper 身份与 `installation.json` 的 `desktopUser` 不一致时返回 `HELPER_UNAVAILABLE`，**不得**回退到 SYSTEM/Session 0 采集 |
| V1-A10 | 异常 | 锁屏/未登录 | 目标机锁屏或无人登录时返回 `DESKTOP_UNAVAILABLE`；解锁后重发命令可恢复；期间无自动解锁、无黑屏假成功 |
| V1-A11 | 异常 | 无 helper | 停止 `WdbDesktopHelper` 计划任务后返回 `HELPER_UNAVAILABLE`，且不产生 SYSTEM 侧桌面调用 |
| V1-A12 | 异常 | 能力不匹配 | 新客户端连旧服务端（无镜像能力位）返回 `FEATURE_UNAVAILABLE`，不重试、不降级为"截图轮播"；日志中无协议异常栈 |
| V1-A13 | 异常 | 断线语义 | 镜像中断网/Ctrl+C/服务重启，会话以 `STREAM_INTERRUPTED` 结束，客户端不自动重连、不重放；服务端审计记录结束原因 |
| V1-A14 | 异常 | 显示拓扑变化 | 镜像期间切换分辨率/主显示器，会话以 `DISPLAY_CHANGED` 结束并提示重新观察；不出现画面撕裂后继续输出 |
| V1-A15 | 异常 | 并发配额 | 同一客户端第二次启动返回 `RESOURCE_LIMIT`；两个客户端同时镜像在上限内正常，超出时第三个被拒 |
| V1-A16 | 性能 | 首帧时间 | `ready` → 首个画面 ≤ 1.5 s（P95，10 次），**待基准校准** |
| V1-A17 | 性能 | 端到端延迟 | 静态桌面 P95 ≤ 80 ms、播放视频 P95 ≤ 200 ms（以"目标机屏幕时钟计时器"对照法测量），**待基准校准** |
| V1-A18 | 性能 | 带宽 | 1080p30 静态 ≤ 2 Mbps、典型动态 6–8 Mbps（与现录屏 8 Mbps 常量同量级），**待基准校准** |
| V1-A19 | 性能 | 稳定性 | 连续 30 分钟 1080p30：无中断、无内存持续增长（RSS 增幅 ≤ 150 MB）、丢帧率 ≤ 5%，**待基准校准** |
| V1-A20 | 性能 | 资源占用 | 目标机编码占用 ≤ 1 个逻辑核等效；镜像期间 `record` 不被饿死（若 `--record` 同时运行，两项产物均完整），**待基准校准** |

> 性能项的数值在 V1 交付时以实测记录替换；未达标但机制正确时，必须显式列出"未达标 + 实测值 + 原因"，不得改口径或删除条目。

---

## 6. V2「能操作」

### 6.1 目标

在同一镜像会话上安全地加入输入与剪贴板，并给出可复现的延迟/带宽基线；默认仍为只读，控制必须显式开启。

### 6.2 用户场景

1. **人工接管排障**：`wdb desktop mirror --control` 后直接操作远端桌面，验证"点击后画面确实变化"。
2. **跨机粘贴**：把 Mac 上的一段 JSON/路径粘到 Windows 应用里（`--clipboard out`），或反向取回错误文本（`--clipboard in`）。
3. **多屏工作站**：`screens` 看到 3 块屏，用 `--monitor 2` 只镜像副屏，避免 4K 主屏占满带宽。

### 6.3 功能项

| 编号 | 功能 | 要求 |
| --- | --- | --- |
| R2-01 | 控制开关 | `--control` 才启用输入通道；缺省只读。开关必须在 `ready` 中回显实际模式 |
| R2-02 | 鼠标 | 复用现有语义：移动、左/右/中键单击、双击、按下/抬起、滚轮、拖拽（[native/DesktopBridge.cs:306-309](../native/DesktopBridge.cs#L306-L309)）；客户端坐标必须是虚拟桌面物理像素，服务端按镜像缩放/补边反算 |
| R2-03 | 键盘与文本 | 复用组合键、按下/抬起、保持上限、Unicode 文本注入（[:310-313](../native/DesktopBridge.cs#L310-L313)）；不承诺输入法候选词流程 |
| R2-04 | 触摸 | 复用 10 触点轨迹注入（[:316-325](../native/DesktopBridge.cs#L316-L325)），轨迹在服务端按时序执行，不逐点往返 |
| R2-05 | 控制租约与释放 | 输入受控制租约保护：客户端失联/退出/`disconnect`/撤销授权后，服务端取消并释放所有按键与触点（沿用 [src/server.js:26](../src/server.js#L26)、[src/helper.js:20](../src/helper.js#L20) 的既有规则） |
| R2-06 | 输入防护 | 单会话输入频率上限（鼠标事件建议 ≤ 120 次/秒，待基准校准）；超限丢弃最旧事件并计入统计，不排队放大延迟 |
| R2-07 | 坐标失效 | 客户端可携带 `layoutId`；与当前布局不一致返回 `DISPLAY_CHANGED`，拒绝注入（复用 [:59-60](../native/DesktopBridge.cs#L59-L60)） |
| R2-08 | 焦点门控 | 注入前若目标无法取得前台，返回 `FOCUS_DENIED`，不静默点击到错误窗口（[:231](../native/DesktopBridge.cs#L231)） |
| R2-09 | 剪贴板方向 | `--clipboard <off|in|out|both>`，默认 `off`；`in` = 目标机 → 客户端，`out` = 客户端 → 目标机，`both` 双向；单向优先，避免回环 |
| R2-10 | 剪贴板内容边界 | 仅纯文本（UTF-16），单次上限 1 MiB（待基准校准）；不做图片、文件、富文本、HTML 剪贴板格式 |
| R2-11 | 剪贴板审计 | 只记录方向、字节数、成功/失败，**不记录内容**；失败不影响镜像与输入 |
| R2-12 | 多显示器 | `--monitor <index>` 选择任意 `screens` 返回的显示器；`index` 不存在返回 `MONITOR_NOT_FOUND`；显示器热插拔/主屏变更导致布局变化时按 R1-10 结束会话 |
| R2-13 | 显示器元数据 | `ready` 增加所选显示器的名称、bounds、DPI、缩放/补边参数，供客户端换算与 UI 提示 |
| R2-14 | 指标基线 | `stats` 增加：编码/发送字节、丢帧、输入事件数与丢弃数、剪贴板往返耗时；提供可复现的基准脚本与报告模板 |
| R2-15 | 码率控制 | 允许显式码率（建议 `--bitrate <kbps>`，范围与默认值待基准校准），替代固定 8 Mbps |

### 6.4 V2 明确不做

- 音频、双向文件拖放、剪贴板图片/文件。
- 多客户端同时控制（V3 议题）；V2 允许多客户端只读观看，但同一时刻只接受一个控制者（第一个开启 `--control` 者；其余返回 `RESOURCE_LIMIT`）。
- 运行时切换显示器（切换需重开会话）、窗口级镜像、区域裁剪。
- 键位/输入法映射层（如 Mac 键位到 Windows 键位的重映射表）；V2 只做直传。
- 安全桌面（UAC 提示、登录界面）上的输入与镜像；遇到即返回不可用。
- RDP 会话重定向、多用户会话切换、Session 0 采集。

### 6.5 依赖与缺口

1. **持久输入通道**：现有输入是"一次操作一个进程"（[src/operations.js:10-22](../src/operations.js#L10-L22)），必须改为镜像会话内的常驻输入路径，否则拖拽/连击不可用。
2. **剪贴板原生能力（全新）**：仓库内无任何剪贴板实现（`src/`、`native/` 检索 `clipboard` 无代码命中）。需要新增 helper 侧读写剪贴板的能力与失败码（剪贴板被占用时重试策略需明确）。
3. **协议元素**：输入事件与剪贴板消息需要新的控制消息类型与能力位（只描述，见 §8）。
4. **测量方法**：需要可复现的端到端延迟测量手段（屏幕计时器 + 客户端时间戳），否则基线不可信。

### 6.6 风险

| 风险 | 影响 | 应对 |
| --- | --- | --- |
| 误操作风险 | 远程注入可能点到生产环境的关键按钮 | 默认只读；`--control` 显式开启；审计记录输入事件数量；文档要求先 `screenshot`/`windows list` 确认目标 |
| 输入延迟不可控 | 双跳（客户端→SYSTEM→helper）叠加编码延迟 | 输入走控制通道而非视频通道；V2 用 RTT 基线决定是否允许"输入直连 helper"（需协议与安全评审） |
| 剪贴板泄密 | 剪贴板可能含密码/令牌 | 默认 `off`；不记录内容；审计只记字节数；文档警示 |
| 与多客户端冲突 | 两人同时操作同屏 | V2 单控制者 + 只读多观看；V3 再做接管与协调 |
| 热插拔/DPI 变化 | 坐标错位导致误点 | `layoutId` 强校验 + `DISPLAY_CHANGED` 拒绝注入 |

### 6.7 V2 验收标准

| 编号 | 类别 | 验收项 | 通过要求（可验证） |
| --- | --- | --- | --- |
| V2-A01 | 功能 | 鼠标 | 在测试窗口内完成单击/双击/右键菜单/滚轮/拖拽，应用侧事件与画面变化一致；拖拽轨迹在 `--fps 30` 下无断点 |
| V2-A02 | 功能 | 键盘 | 组合键（Ctrl+A、Alt+Tab 除外，见下）与中英文本注入生效；与实际键入结果逐字符比对一致 |
| V2-A03 | 功能 | 触摸 | 用既有 10 指轨迹文件经控制通道回放，应用收到 10 个独立触点，笔迹完整（与 [docs/CLI.md:120-134](CLI.md#L120-L134) 判定口径一致） |
| V2-A04 | 权限 | 默认只读 | 不带 `--control` 时任何输入事件被拒绝（`INVALID_STATE` 或等价码），`ready` 明确 `control:false` |
| V2-A05 | 权限 | 释放 | 控制中直接关掉客户端进程/拔网线/执行 `disconnect`，10 秒内所有按键与触点被释放，目标机无残留按下状态 |
| V2-A06 | 权限 | 撤销 | `clients revoke` 后控制会话立即结束，后续注入被拒 |
| V2-A07 | 功能 | 剪贴板 | `out` 方向把客户端文本粘到目标应用成功；`in` 方向能取回目标机文本；`both` 无回环放大；含中文/换行正确 |
| V2-A08 | 异常 | 剪贴板限制 | 超过上限的文本被拒（明确码与最大字节数）；剪贴板被其他程序占用时返回明确错误并可按文档重试，不崩溃 |
| V2-A09 | 功能 | 多显示器 | 3 屏环境分别 `--monitor 0/1/2`，`ready` 的 bounds/DPI 与 `screens` 一致；越界返回 `MONITOR_NOT_FOUND` |
| V2-A10 | 异常 | 布局变化 | 注入过程中改分辨率/拔掉所镜像的屏幕：返回 `DISPLAY_CHANGED` 且**拒绝注入**，会话结束，不误点 |
| V2-A11 | 异常 | 焦点失败 | 目标窗口拒绝前台激活时返回 `FOCUS_DENIED`，不向其他窗口注入 |
| V2-A12 | 异常 | 单控制者 | 客户端 A 控制中，客户端 B `--control` 被拒（`RESOURCE_LIMIT`），B 仍可只读观看 |
| V2-A13 | 性能 | 输入 RTT | 局域网内输入事件到画面反馈 P95 ≤ 120 ms，**待基准校准** |
| V2-A14 | 性能 | 基线报告 | 产出 3 组数据（1080p30 / 720p30 / 多显示器），含 P50/P95 延迟、带宽、丢帧、CPU；报告模板与测量方法随文档提交，**数值待基准校准** |
| V2-A15 | 性能 | 输入不劣化视频 | 高频拖拽期间视频丢帧率增幅 ≤ 5 个百分点，**待基准校准** |

---

## 7. 边界：本需求不触碰的部分

以下内容属于"只描述、不实现、不改动"或"需维护者单独授权"：

1. **协议**：不修改 `wdb.stream.v1` 的既有消息语义、`LIMITS` 数值与 `hello` 严格校验（[src/stream-protocol.js:3](../src/stream-protocol.js#L3)、[:51](../src/stream-protocol.js#L51)）。镜像所需的协议元素只给需求与协商要求（§8）。
2. **TLS pin-before-request**：镜像必须复用既有客户端传输与证书固定链路，不新增"先连后校验"的连接方式（[src/client-transport.js](../src/client-transport.js)、[docs/CLI.md:32](CLI.md#L32)）。
3. **helper 认证**：`helper-secret`、loopback-only、`Bearer` 校验不变（[src/helper.js:6](../src/helper.js#L6)、[:14](../src/helper.js#L14)）。镜像不得引入新的 helper 端点认证方式，也不得把 helper 暴露到 LAN。
4. **普通用户 / SYSTEM 权限边界**：镜像不提供提权路径，`--admin` 不适用于镜像；helper 仍是 `Interactive` + `Limited`（[scripts/register-service.ps1:22](../scripts/register-service.ps1#L22)）。
5. **签名与 hash 冻结的构建脚本**：三阶段 `Prepare → Package → Finalize`、BuildId 冻结与 `scripts/verify-release.ps1` 不改口径；新增原生二进制必须走既有 payload 流程（[scripts/prepare-server-payload.ps1:23-33](../scripts/prepare-server-payload.ps1#L23-L33)），不得在安装后现场编译（[AGENTS.md](../AGENTS.md)）。
6. **`release/` 下已发布 EXE**：`release/0.1.0`、`0.1.1`、`0.1.2` 不得覆盖或重新打包；镜像功能只能进入新版本号与新 BuildId。
7. **任务与产物语义**：录制仍走既有任务/产物/保留/清理规则（24 小时、10 GB，[src/server.js:15](../src/server.js#L15)、[src/server.js:69-70](../src/server.js#L69-L70)），镜像会话本身不产生长期产物（除非 `--record`）。

---

## 8. 新增协议元素的需求与兼容/版本协商要求（不落实现）

若评审确认要引入镜像，协议侧需满足以下**需求**，具体字段名与实现由开发角色定稿：

**需要的元素**

1. 新的流 kind（暂记 `desktop`）：`open` 携带 `monitor`、`maxSize`、`fps`、`codec:"h264"`、`control`、`clipboard` 模式；`opened` 返回显示器元数据、编码参数、`layoutId`、缩放/补边换算参数。
2. 帧通道：二进制消息需能表达"一帧/一个访问单元"的边界，并明确"落后即丢帧"（不做补发、不等对端消费）。现 `binaryMessageBytes` 64 KiB 与 256 KiB 窗口是终端/TCP 的设计（[src/stream-protocol.js:3](../src/stream-protocol.js#L3)、[src/stream-flow.js:10](../src/stream-flow.js#L10)），关键帧通常超限，必须给出分片重组或提升上限的方案与理由。
3. 统计：每秒一条 `stats` 控制消息（fps、kbps、丢帧、输入事件数等），不得挤占视频带宽。
4. 能力位：`/v1/health.streaming`、`/v1/info.capabilities`、helper `/stream/status` 必须能表达"支持镜像 / 支持控制 / 支持剪贴板 / 支持哪些显示器与最大分辨率"。

**兼容与版本协商（强制）**

- **旧客户端 → 新服务端**：必须无影响；旧客户端不会发新 kind。
- **新客户端 → 旧服务端**：先读 `info`，缺能力位则直接 `FEATURE_UNAVAILABLE`，**不得**尝试 `open`；即便误发导致旧服务端回 `INVALID_STATE`，客户端也必须映射为 `FEATURE_UNAVAILABLE` 且不重试。
- **新服务端 → 旧 helper**：服务端必须先探测 helper 能力，缺能力时返回 `HELPER_UNAVAILABLE`；**禁止**回退到 Session 0 采集、禁止降级成"截图轮播"、禁止在 SYSTEM 侧调用桌面 API。
- **版本化策略（二选一，评审决定）**：优先「不改 `hello` 限额与 `version`，只新增 kind 与能力位」；若必须改 `LIMITS` 或 `hello` 必填字段，则升级协议版本并同时支持 v1/v2 协商，且旧版本行为保持冻结。
- **helper 协议**：`wdb.helper-shell.v1`（[src/stream-protocol.js:2](../src/stream-protocol.js#L2)）不得仅凭端点存在判断能力，必须新增能力广告，避免"端点可连但功能不存在"的假成功。
- **配额**：镜像类别需在 [src/server-streams.js:9](../src/server-streams.js#L9) 的 limits 与 [:20](../src/server-streams.js#L20) 的 `claim` 中登记，与 shell/tcp/rule 分开计数。

---

## 9. 待决策项与开放问题

| 编号 | 问题 | 影响 | 建议 |
| --- | --- | --- | --- |
| D1 | 是否修改产品定位表述（[AGENTS.md:3](../AGENTS.md#L3)、[README.md:28](../README.md#L28)、竞品分析） | 不修改会造成文档与功能自相矛盾 | 由维护者批准一次性定位变更：定位仍为"调试通路"，远程桌面作为会话能力 |
| D2 | V1 是否接受"外部播放器"依赖 | 决定 V1 能否称"看得见" | 建议接受（ffplay/mpv），并在 README/Skill 写明前置；内置窗口列入 V3 评估 |
| D3 | 是否允许 `--record` 与镜像双路采集 | GPU、并发与稳定性 | 先做 30 分钟基准；不达标则 V1 只保留独立 `record start` |
| D4 | 关键帧超过 64 KiB 时如何分片 | 直接决定协议改动量 | 优先"帧分片 + 帧边界标记"，避免提升 `LIMITS`（提升会破坏 `hello` 严格校验） |
| D5 | 控制通道是否允许客户端直连 helper | 延迟 vs 安全边界（helper 只允许 loopback） | 建议 V2 保持双跳，用基线数据决定是否需要更近的路径 |
| D6 | 剪贴板是否需要"敏感内容拦截" | 泄密风险 | 建议 V2 只做显式方向控制 + 不落日志，不引入内容过滤（易误伤） |
| D7 | 镜像是否纳入 `info` 的 `capabilities` 数组还是仅 `streaming` | 影响客户端前置判断方式 | 建议 `streaming` 内新增独立字段，`capabilities` 数组保持"任务型能力"语义 |

---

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
| 原生产物打包清单 | [scripts/prepare-server-payload.ps1:23-33](../scripts/prepare-server-payload.ps1#L23-L33)、[scripts/verify-package.ps1:25](../scripts/verify-package.ps1#L25) |
| 现有"不做实时串流"的表述 | [README.md:28](../README.md#L28)、[:168](../README.md#L168)、[docs/RECORDING.md:21](RECORDING.md#L21)、[docs/COMPETITIVE-ANALYSIS.md:88](COMPETITIVE-ANALYSIS.md#L88)、[AGENTS.md:3](../AGENTS.md#L3) |

## 附录 B：术语

| 术语 | 含义 |
| --- | --- |
| 镜像（mirror） | 只读地把目标机桌面编码后实时送到客户端 |
| 控制（control） | 在镜像会话内向目标机注入鼠标/键盘/触摸 |
| helper | 以桌面用户身份、Interactive + Limited 运行的本机 loopback 桥（`src/helper.js`） |
| `layoutId` | 显示器布局哈希，用于判断坐标是否仍然有效（`native/DesktopBridge.cs` 的 `Layout()`） |
| 补边（letterbox） | 等比缩放后上下/左右补黑边到目标尺寸，现有录屏固定 1920×1080 即此方式 |
| 访问单元（access unit） | 一个可独立解码的 H.264 单元（含关键帧），镜像的"帧"边界 |

## 附录 C：变更记录

| 版本 | 日期 | 内容 |
| --- | --- | --- |
| v0.1 | 2026-12-16 | 首版：命名定稿（`wdb desktop mirror`）、V1/V2 范围与验收标准、现状边界与缺口、协议新增元素的需求与兼容要求 |
