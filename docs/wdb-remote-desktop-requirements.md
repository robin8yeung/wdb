# WDB Windows 远程桌面（桌面镜像与控制）需求说明

- 文档版本：v0.5（草案，待评审）
- 更新日期：2026-12-16
- 文档性质：需求与版本规划，**不含实现代码**；协议、原生与打包的具体实现由开发角色落地
- 事实基线：仓库 `main` 当前源码（`package.json` 版本 `0.1.2`）；所有实现结论均给出 `src/`、`native/`、`scripts/`、`docs/`、`skills/` 位置
- 范围口径：**单一 MVP，对齐 scrcpy 全功能中"可映射到 Windows"的部分**。不设对外版本切分，推进顺序只用 §4.8 内部里程碑表达
- 对照依据：scrcpy 能力以官方文档为准（本文以能力为粒度，个别开关名实现前需核对官方文档，表中标注「需确认」）
- 性能数字：除已存在的录屏常量外，所有延迟/带宽/CPU 目标均为目标值，尚未实测，统一标注「待基准校准」

## 0. 结论摘要

| 项目 | 结论 |
| --- | --- |
| 命名定稿 | 会话入口 **`wdb desktop mirror`**；`wdb desktop status` 语义与退出码不变 |
| 观看端（已决策） | CLI 直接拉起内置窗口；不要求另装 ffplay/mpv/VLC，不打开系统浏览器（方案与推荐见 §4.5） |
| 交付口径 | 只发布一个 **MVP**；「眼」（实时画面）与「手」（键鼠控制）同时是门槛，缺一不交付 |
| MVP 定义 | 以 §4.1 的 scrcpy 对照表为准：表中「纳入 MVP」的项全部属于交付面，包括多显示器、音频转发、剪贴板、录制、窗口行为、无窗口输出、多设备选择 |
| 不适用 | scrcpy 的 Android 专属能力（摄像头镜像、OTG、虚拟显示、设备按键、uhid 键鼠、手柄）标注不适用并写明原因，**不臆造 Windows 替代** |
| 主要风险 | ① 与现有"不提供实时视频串流"定位冲突；② 现有原生链路是"一次性进程 + 文件输出"，需常驻采集与逐帧传输；③ 观看端需新增客户端宿主二进制，触及打包策略；④ 音频为全新采集链路（WASAPI loopback），可行性待验证；⑤ 剪贴板为全新原生能力且含泄密风险；⑥ 输入精度与多屏/DPI 坐标；⑦ 双路采集（镜像 + 录制） |
| 控制默认（已决策） | **默认开启控制**：不带参数即在窗口内键鼠可控；`--read-only` 关闭控制；控制沿用既有配对授权，**不扩张权限边界** |
| 待确认 | 观看端分发方式（D4）、技术选型门槛（D5）、录制双路采集（D6）、音频可行性（D9）、快捷键键位（D10）、剪贴板默认方向（D11）；**不替维护者拍板** |

## 1. 背景与目标

### 1.1 现状定位（必须先承认的冲突）

仓库当前明确把"实时远程桌面视频串流"排除在定位之外：

- [AGENTS.md:3](../AGENTS.md#L3)：WDB「不是远程桌面视频串流产品」。
- [README.md:28](../README.md#L28)、[README.md:168](../README.md#L168)：截图与录屏用于观察和取证，**目前不提供实时远程桌面视频串流**。
- [docs/RECORDING.md:21](RECORDING.md#L21)：录屏用于调试取证，**不提供实时视频串流**。
- [docs/COMPETITIVE-ANALYSIS.md:88](COMPETITIVE-ANALYSIS.md#L88) 与矩阵 [:49](COMPETITIVE-ANALYSIS.md#L49)：WDB 无实时远程桌面播放器。

因此本需求是**产品定位的定向扩边**：定位仍以"设备调试通路"为主轴，远程桌面作为该通路的一个会话式能力加入，而不是转型为 VNC 类远控产品。定位表述的修改需维护者明确批准（§9 D1）。

### 1.2 用户诉求

用户 fork 本仓库，希望参考 scrcpy 增加 Windows 远程桌面：一条命令出现一个窗口，能看能操作，并尽量对齐 scrcpy 的既有体验（多屏、音频、剪贴板、录制、窗口行为等），把已有截屏、录屏命令纳入同一套语义。

### 1.3 目标

1. 在同一 CLI、同一端口、同一授权体系内提供"看得见且能操作"的桌面会话，不引入独立服务端口、独立账号或独立证书体系。
2. 以公开对照表定义范围：**每个可映射项都进 MVP**，避免"先做一半再返工"。
3. 与既有 `screenshot`、`record`、`screens` 在坐标、显示器、权限与失败语义上对齐，而不是并行造一套。
4. 全程不降低现有安全边界：TLS pin-before-request、配对授权、helper 认证、普通用户/SYSTEM 分工、审计、失联释放输入。

### 1.4 非目标

- 不做公网中继、NAT 穿透、多级审批、细粒度 RBAC（沿用一期边界）。
- 不以浏览器作为观看端（已决策，§4.5）。
- 不替换、不内嵌、不分发 VNC/RFB 协议栈；不复用 scrcpy 的 Android ADB 通道。
- 不为 scrcpy 的 Android 专属能力发明 Windows 近似物（例如用摄像头采集冒充"摄像头镜像"）。

## 2. 命名定稿

### 2.1 结论

| 层级 | 定稿 | 说明 |
| --- | --- | --- |
| 命令组 | `desktop`（既有） | 已存在，语义为"桌面观察/会话" |
| 会话子命令 | `wdb desktop mirror` | 前台流会话：进入即开窗、镜像、可控制；Ctrl+C 或关窗结束 |
| 观看端 | 内置窗口（默认） | CLI 直接拉起；不要求另装播放器，不打开浏览器 |
| 控制默认值 | **默认开启**（已决策，§9 D3） | 不带参数即键鼠可控；`--read-only` 关闭控制；控制不新增授权种类，仍受控制权、租约与撤销约束 |
| 无头输出 | `--output <path 或 ->` | 与窗口互斥，供 CI、取证、回归 |
| 保留备选 | `wdb mirror` | 仅当其他产品线抢占 `desktop` 命名时启用，MVP 不做别名 |

### 2.2 取舍理由（对照 `src/` 现有 CLI 风格）

1. **`desktop` 已被占用，裸命令已有既定义**。[src/cli.js:417](../src/cli.js#L417) 的 `case 'desktop'` 映射为 `desktop.${words[0] || 'status'}`，即裸 `wdb desktop` 等同 `desktop status`；帮助在 [src/cli.js:456](../src/cli.js#L456) 与 [docs/CLI.md:90](CLI.md#L90) 已固化。让裸命令变成常驻视频会话属静默破坏性变更，**否决**。
2. **子命令式分层是仓库主流风格**：`task list` 系列（[src/cli.js:452](../src/cli.js#L452)）、`windows focus` 系列、`ui tree` 系列、`record start`（[:427](../src/cli.js#L427)）、`app launch` 系列均为"命令组 + 动词"。`desktop mirror` 与 `record start` 同构。
3. **"同名命令、两种模式"已有先例**：`shell --script` 是一次性任务，裸 `shell` 是交互 TTY（[src/cli.js:448-449](../src/cli.js#L448-L449)、[:488](../src/cli.js#L488)）。`desktop status`（任务式、单信封）与 `desktop mirror`（前台流、NDJSON）复刻同一心智模型。
4. **流命令契约可复用**：`forward` / `reverse` 已是前台流 + `--json` NDJSON + 错误走 NDJSON（[src/cli.js:547](../src/cli.js#L547)、[:638](../src/cli.js#L638)）。
5. **`wdb mirror` 与 `scrcpy-win` 均否决**：前者脱离 `desktop` 名词组且看不出镜像对象；后者是他人项目名，只允许出现在 README 一句话定位里（"参考 scrcpy 的桌面镜像体验"）。

### 2.3 定稿帮助文案（按现有排版，缩进两格/四格）

```text
  wdb desktop mirror [--monitor <index>] [--max-size <1920x1080>] [--fps <1..60>]
                     [--bitrate <kbps>] [--encoder auto|software] [--crop <x,y,w,h>]
                     [--audio|--no-audio] [--audio-codec aac|opus] [--audio-bitrate <kbps>]
                     [--clipboard off|in|out|both] [--read-only] [--record]
                     [--fullscreen] [--always-on-top] [--borderless]
                     [--window-title <text>] [--window-x <px>] [--window-y <px>]
                     [--window-width <px>] [--window-height <px>]
                     [--output <path 或 ->] [--json]
    Opens a desktop window, mirrors the selected monitor (H.264 over the paired WSS
    session) and forwards mouse/keyboard from that window by default; --read-only disables
    all input injection for that session.
    Closing the window ends the session; Ctrl+C closes it locally, idempotently.
    --json emits NDJSON lifecycle events, not one final envelope.
```

参数形态约束（由现有解析器决定，必须遵守）：

- [src/cli.js:19-36](../src/cli.js#L19-L36) 的 `parseArgv` 只支持"布尔开关"或"必须带值"，**不存在可选值参数**：`--audio`、`--no-audio`、`--read-only`、`--record`、`--fullscreen`、`--always-on-top`、`--borderless`、`--json` 必须是纯布尔；不得设计 `--audio [on|off]` 这类写法。
- 新增布尔开关登记到 [src/cli.js:16](../src/cli.js#L16) 的 `BOOL_OPTIONS`。
- 带值开关在 `desktopCommand`（[src/cli.js:399-432](../src/cli.js#L399-L432)）里按既有方式映射；数值走 `numberOption`，已有 `monitor`、`fps`、`x`、`y`、`width`、`height` 的映射先例（[:410](../src/cli.js#L410)），`bitrate`、`audio-bitrate`、`window-*` 需新增。
- `--crop` 需要新增"逗号分隔四元组"解析，仓库现无同类参数；若维护者不接受新解析形态，可改为 `--args-file` 内的 `crop` 字段（需确认，§9 D12）。
- `desktop mirror` 不接受 `--detach` 与 `--timeout`（不是任务）；误用返回 `INVALID_ARGUMENT`，与 `forward`/`reverse` 一致。

### 2.4 需要同步的改动点（CLI 帮助 / Skill / 协议文档 / 打包）

| 类别 | 位置 | 需改动内容 |
| --- | --- | --- |
| CLI 解析 | [src/cli.js:16](../src/cli.js#L16)、[:399-432](../src/cli.js#L399-L432) | 新增布尔开关与带值参数映射（含窗口、音频、剪贴板、裁剪） |
| CLI 路由 | [src/cli.js:417](../src/cli.js#L417) | `desktop` 分组保留 `status` 默认；`words[0]==='mirror'` 走流分支，不进 `runTask` |
| CLI 流分支 | [src/cli.js:546-547](../src/cli.js#L546-L547) | 与 `forward`/`reverse` 并列新增镜像前台分支，返回 `streamExit` |
| CLI 错误输出 | [src/cli.js:638](../src/cli.js#L638) | NDJSON 失败事件覆盖 `desktop mirror` |
| CLI 帮助 | [src/cli.js:456](../src/cli.js#L456)、[:433-477](../src/cli.js#L433-L477) | 增加 `desktop mirror` 行（开窗 + 控制 + 音频/剪贴板/窗口开关） |
| 能力广告 | [src/server.js:104](../src/server.js#L104)、[:111](../src/server.js#L111) | `health.streaming`、`info.capabilities` 增加镜像/音频/剪贴板/多屏能力位 |
| 流能力 | [src/server-streams.js:13](../src/server-streams.js#L13)、[:9](../src/server-streams.js#L9) | `capabilities()` 增项；配额新增镜像类别 |
| 流协议 | [src/stream-protocol.js:33-39](../src/stream-protocol.js#L33-L39) | 新增流 kind 白名单与 open/opened 必填字段（**只写需求**，§8） |
| helper 能力 | [src/helper.js:11](../src/helper.js#L11)、[:15](../src/helper.js#L15) | helper 广告镜像/音频/剪贴板能力；`/stream/status` 返回能力集合 |
| 操作路由 | [src/operations.js:86-88](../src/operations.js#L86-L88) | 镜像会话**不得**走一次性 `/execute` 任务通道 |
| 打包（服务端） | [scripts/prepare-server-payload.ps1:23-33](../scripts/prepare-server-payload.ps1#L23-L33)、[scripts/verify-package.ps1:25](../scripts/verify-package.ps1#L25) | 新增服务端原生宿主/音频依赖时同步 payload 与必需文件清单 |
| 打包（客户端） | [packaging/npm/package.template.json](../packaging/npm/package.template.json)、[scripts/build-client-macos.sh:34-44](../scripts/build-client-macos.sh#L34-L44)、[scripts/verify-package.js:11-13](../scripts/verify-package.js#L11-L13) | 观看端宿主二进制如何进入客户端包（§9 D4）；**本轮不改** |
| 用户文档 | [docs/CLI.md:85-118](CLI.md#L85-L118) | 新增"桌面镜像"小节：开窗、参数、NDJSON、控制与剪贴板边界、失败码 |
| 用户文档 | [docs/RECORDING.md:21](RECORDING.md#L21) | 删除"不提供实时视频串流"，改为指向镜像文档；补充音频与镜像的关系 |
| README | [README.md:28](../README.md#L28)、[:163](../README.md#L163)、[:168](../README.md#L168)、[:197](../README.md#L197) | 定位句、能力表、命令速查表；scrcpy 仅一句定位 |
| 竞品分析 | [docs/COMPETITIVE-ANALYSIS.md:49](COMPETITIVE-ANALYSIS.md#L49)、[:88](COMPETITIVE-ANALYSIS.md#L88)、[:130](COMPETITIVE-ANALYSIS.md#L130) | 修正"无实时远程桌面播放器"的结论与选型建议 |
| 开发规范 | [AGENTS.md:3](../AGENTS.md#L3) | 定位句需维护者批准后调整（**不得由本需求单方面修改**） |
| Skill 主文件 | [skills/wdb/SKILL.md:3](../skills/wdb/SKILL.md#L3)、[:34-41](../skills/wdb/SKILL.md#L34-L41) | 能力清单与桌面流程加入镜像（开窗、只读/控制、剪贴板、锁屏失败语义） |
| Skill 索引 | [skills/wdb/references/commands.md:20-28](../skills/wdb/references/commands.md#L20-L28) | 命令族表新增镜像行与使用边界（无 GUI 环境如何退回 `--output`） |
| Skill 参数 | [skills/wdb/references/cli.md:90-118](../skills/wdb/references/cli.md#L90-L118) | 参数、NDJSON、坐标系、快捷键 |
| Skill 流文档 | [skills/wdb/references/streaming.md:1-3](../skills/wdb/references/streaming.md#L1-L3) | 新增镜像会话小节（前台、不重连、不重放、控制释放） |
| 回归测试 | [tests/cli.test.js:255](../tests/cli.test.js#L255) 等 | 帮助/能力断言同步；参数校验与失败码用例 |

## 3. 现状实现边界（代码事实与复用判断）

### 3.1 Windows 会话隔离：SYSTEM 服务与桌面 helper 的分工（已确认现状）

| 角色 | 身份 | 职责 | 代码依据 |
| --- | --- | --- | --- |
| `WdbService` | LocalSystem（Session 0） | HTTPS/SSE/WSS 服务、任务与产物、授权、**仅代理**桌面操作 | [scripts/register-service.ps1:10-12](../scripts/register-service.ps1#L10-L12)、[native/ServiceHost.cs:10-11](../native/ServiceHost.cs#L10-L11) |
| `WdbDesktopHelper` | 指定桌面用户，`Interactive` + `RunLevel Limited`，登录时触发 | 桌面桥、UIA、输入、截图/录屏、用户态 shell | [scripts/register-service.ps1:20-25](../scripts/register-service.ps1#L20-L25)、[:30](../scripts/register-service.ps1#L30) |
| 桌面 API 位置 | 仅 helper 进程内 | Session 0 不做任何 GUI 工作；`SessionId==0` 直接判定桌面不可用 | [native/DesktopBridge.cs:20](../native/DesktopBridge.cs#L20)、[:81-86](../native/DesktopBridge.cs#L81-L86)、[native/CaptureHost.cs:22](../native/CaptureHost.cs#L22) |
| 路由 | SYSTEM → helper | 桌面类操作与普通用户 shell 由 `helperRequest` 转 loopback `127.0.0.1:18767`，带 `Bearer helper-secret` | [src/operations.js:23-41](../src/operations.js#L23-L41)、[:84-89](../src/operations.js#L84-L89)、[src/helper.js:6](../src/helper.js#L6)、[:26](../src/helper.js#L26) |
| helper 暴露面 | 仅 loopback | helper 不开放到 LAN；LAN 能力只在 SYSTEM 服务的 18766 | [README.md:83](../README.md#L83)、[src/helper.js:26](../src/helper.js#L26) |
| 身份校验 | 服务端强校验（交互 shell） | helper 身份须等于 `installation.json` 的 `desktopUser` 且非提权 | [src/shell-sessions.js:26](../src/shell-sessions.js#L26)、[scripts/register-service.ps1:27](../scripts/register-service.ps1#L27) |

**对本需求的含义（必须保持）**：采集、编码、音频采集与输入注入只能发生在 helper 进程内；SYSTEM 服务只做字节转发与授权，不调用桌面 API；无登录用户、锁屏、helper 未启动时显式失败，不得回退 Session 0 或"提权后再试"。

### 3.2 截图（一次性、进程级、非流式）

- 调用链：CLI `screenshot`（[src/cli.js:416](../src/cli.js#L416)）→ 任务 → `runOperation` 命中 `desktop` 前缀转 helper（[src/operations.js:86-88](../src/operations.js#L86-L88)）→ `native()`（[:108](../src/operations.js#L108)）→ 每次操作**新起 PowerShell + `DesktopBridge.exe`**（[src/operations.js:10-22](../src/operations.js#L10-L22)、[native/desktop.ps1:6-22](../native/desktop.ps1#L6-L22)）。
- 采集：GDI `CopyFromScreen`（整屏/显示器/区域）或 `PrintWindow`（窗口），PNG 落盘（[native/DesktopBridge.cs:248-264](../native/DesktopBridge.cs#L248-L264)）；显示器序号与区域参数已在 [:251-253](../native/DesktopBridge.cs#L251-L253) 支持。
- 坐标契约：`virtual-desktop-physical` 物理像素，返回 `bounds`、`mapping`、`layoutId`；布局变化 `DISPLAY_CHANGED`（[:259-263](../native/DesktopBridge.cs#L259-L263)、[:60](../native/DesktopBridge.cs#L60)）；显示器枚举含 DPI（[:204](../native/DesktopBridge.cs#L204)）。
- 结论：**坐标契约、显示器序号、区域截图语义可复用**；GDI 逐次截图与每帧进程模型不适合 30fps 镜像。

### 3.3 录屏（DXGI + Media Foundation → MP4 文件）

- 调用链：`record.start`（[src/cli.js:427](../src/cli.js#L427)）→ [src/operations.js:107](../src/operations.js#L107) → `RecordingManager`（[src/recording-manager.js](../src/recording-manager.js)）→ `prepare` 选后端（[src/recording-backends.js:13-31](../src/recording-backends.js#L13-L31)）。
- 原生后端：spawn `native/bin/CaptureHost.exe`，请求 JSON 落盘（[src/recording-native.js:17-24](../src/recording-native.js#L17-L24)）；`monitor` + `captureIndex` 已支持（[native/CaptureHost.cs:23](../native/CaptureHost.cs#L23)、[native/CaptureDesktop.cs:19](../native/CaptureDesktop.cs#L19) 的 `MONITOR_MAPPING_CONFLICT`）。
- 采集/编码：DXGI Desktop Duplication → D3D11 VideoProcessor（可回退软件 BGRA→NV12）→ **固定 1920×1080 等比缩放补黑边** → Media Foundation H.264 → MP4（[native/CaptureDesktop.cs:42-45](../native/CaptureDesktop.cs#L42-L45)、[native/CaptureVideoProcessor.cs:21-33](../native/CaptureVideoProcessor.cs#L21-L33)、[native/CaptureMedia.cs:12-20](../native/CaptureMedia.cs#L12-L20)）。
- 参数与限制：码率固定 8 Mbps 常量（[native/CaptureMedia.cs:15](../native/CaptureMedia.cs#L15)）；fps 1..60、时长 1..3600 秒（[native/CaptureHost.cs:27](../native/CaptureHost.cs#L27)、[src/recording-manager.js:24-25](../src/recording-manager.js#L24-L25)）；**无音轨**（[native/CaptureHost.cs:32](../native/CaptureHost.cs#L32)、[native/CaptureMedia.cs:32](../native/CaptureMedia.cs#L32) 强制 video-only、FFmpeg 后端显式 `-an` 见 [src/recording-backends.js:26](../src/recording-backends.js#L26)）；一个 helper 只允许一项录制（[src/recording-manager.js:21](../src/recording-manager.js#L21)）。
- 进程交互：一次性进程，stdin 一行即停（[native/CaptureHost.cs:29](../native/CaptureHost.cs#L29)），**stdout 只在结束时输出一次 JSON**（[:36-37](../native/CaptureHost.cs#L36-L37)）；完成后系统解码器全量校验（[native/CaptureMedia.cs:29-41](../native/CaptureMedia.cs#L29-L41)）。
- 已知失败面：锁屏、显示器切换、受保护内容、HDR/非 SDR、磁盘/配额（[docs/RECORDING.md:15](RECORDING.md#L15)、[native/CaptureDesktop.cs:12](../native/CaptureDesktop.cs#L12)、[native/CaptureHost.cs:31](../native/CaptureHost.cs#L31)）。

### 3.4 输入注入（MVP 的"手"，现已可用但是任务式）

- 鼠标/键盘/文本：`SendInput`，含按下/抬起、保持上限、取消释放（[native/DesktopBridge.cs:306-313](../native/DesktopBridge.cs#L306-L313)）。
- 触摸：`CreateSyntheticPointerDevice` + `InjectSyntheticPointerInput`，最多 10 触点（[:316-325](../native/DesktopBridge.cs#L316-L325)）。
- 前置约束：焦点抢占失败 `FOCUS_DENIED`（[:231](../native/DesktopBridge.cs#L231)）；坐标须落在某显示器内（`INVALID_COORDINATE`，[:308](../native/DesktopBridge.cs#L308)）。
- 生命周期：输入任务靠客户端心跳维持租约，失联即取消并释放（[src/server.js:26](../src/server.js#L26)）；helper 在响应断开时写 `cancel` 文件（[src/helper.js:20](../src/helper.js#L20)）。
- 结论：**注入语义可完全复用**；缺"低延迟持续输入通道"——现每操作一次进程启动，无法支撑拖拽与连续移动。

### 3.5 流传输（同一端口，kind 白名单，严格 hello）

- 流种类：`shell` / `forward` / `reverse` / `tcp`（[src/stream-protocol.js:33-39](../src/stream-protocol.js#L33-L39)）；能力广告 `interactiveShell` / `tcpForward` / `tcpReverse`（[src/server-streams.js:13](../src/server-streams.js#L13)）。
- `hello` 校验**版本必须为 1 且限额严格相等**（[src/stream-protocol.js:51](../src/stream-protocol.js#L51)）；二进制消息 64 KiB、窗口 256 KiB、租约 5s/30s（[:3](../src/stream-protocol.js#L3)）。
- 字节流语义为"可靠 + credit 窗口"，credit 代表对端已写完（[src/stream-flow.js:10](../src/stream-flow.js#L10)、[:17](../src/stream-flow.js#L17)）；全局排队预算 64 MiB（[src/stream-channel.js:14](../src/stream-channel.js#L14)）。
- 握手拒绝浏览器 `Origin`、只允许指定子协议（[src/server-streams.js:17](../src/server-streams.js#L17)）。
- helper 只注册了 shell 工厂，端点 `/stream/shell`（[src/helper.js:11](../src/helper.js#L11)）。

### 3.6 复用点与缺口汇总

| 能力 | 现状 | MVP 复用 | 缺口 |
| --- | --- | --- | --- |
| DXGI 采集 + D3D11 缩放 + MF H.264 | 已实现，写 MP4 文件 | 复用采集与编码管线 | 需"编码后按帧输出"；需参数化分辨率/码率/裁剪 |
| 原生进程生命周期 | 一次性进程，结束才出 JSON | 复用 Job 清理、父进程退出即停 | 需常驻会话 + 逐帧 IPC |
| 坐标/layoutId/显示器/DPI | 已实现 | 全量复用 | 需回传缩放与补边参数做双向换算 |
| 输入注入 | 已实现，任务式 | 复用鼠标/键盘/文本语义 | 需常驻输入通道 + 频率限制 + 控制权 |
| 流传输 | WSS 单端口，kind 白名单，credit 窗口 | 复用握手、授权、租约、审计 | 新 kind；帧语义与落后丢帧；64 KiB 上限对关键帧不足 |
| 能力广告 | `info`/`health` 有 `capabilities`/`streaming` | 复用字段 | 镜像/音频/剪贴板/多屏能力位 |
| 截图 | 一次性 GDI/PrintWindow | 保留取证，坐标同源 | 无 |
| 录屏 | 任务式 MP4，单录制配额，无音轨 | 复用任务与产物下载 | 与镜像并发采集未验证；音频另需新增 |
| 音频采集 | **无任何实现**（录制强制 video-only） | 无 | WASAPI loopback + 编码 + 传输 + 播放 |
| 剪贴板 | **无任何实现** | 无 | 原生读写 + 传输 + 权限与泄密策略 |
| 观看端 | **无**（CLI 无 GUI，包内无播放器二进制） | 无 | 客户端宿主窗口（§4.5） |
| 统计/审计 | 流审计有 `durationMs`/字节 | 复用审计入口 | 帧数、丢帧、kbps、音频包、输入事件、RTT |

## 4. MVP：scrcpy 可映射能力对齐

> 本节是唯一范围口径。对照表决定范围；表中"纳入 MVP"的项全部属于交付面，不设"先做一半"的版本门。推进顺序只用 §4.8 里程碑表达。

### 4.1 scrcpy 功能对照表

说明：**依据**列给出仓库现状或标注"需确认"；scrcpy 具体开关名以官方文档为准，本文以能力为粒度。

| # | scrcpy 能力 | WDB 对应（命令/开关） | 纳入 MVP | 依据与缺口 |
| --- | --- | --- | --- | --- |
| 1 | 最大分辨率（`--max-size`） | `--max-size` | 是 | 现固定 1920×1080（[native/CaptureMedia.cs:15](../native/CaptureMedia.cs#L15)），需参数化 |
| 2 | 视频码率（`--video-bit-rate`） | `--bitrate` | 是 | 现固定 8 Mbps 常量，需参数化 |
| 3 | 帧率上限（`--max-fps`） | `--fps` | 是 | 已有 1..60 校验（[native/CaptureHost.cs:27](../native/CaptureHost.cs#L27)） |
| 4 | 视频编解码器（H.264/H.265/AV1） | `--codec h264`（H.265 可选） | 是 | MVP 必达 H.264；H.265 仅在目标机 MF 编码器可用时启用，不可用报 `CODEC_UNAVAILABLE`；AV1 不承诺（需确认硬件支持） |
| 5 | 编码器选择/强制软编（`--video-encoder`） | `--encoder`（取值 auto 或 software） | 是 | 已有同语义选项（[src/recording-native.js:16](../src/recording-native.js#L16)） |
| 6 | 编码器细粒度参数（`--video-codec-options`） | 无 | 否 | MF 无稳定通用等价参数，逐编码器映射风险高（需确认） |
| 7 | 画面裁剪（`--crop`） | `--crop x,y,w,h` | 是 | 截图已支持 `region`（[native/DesktopBridge.cs:253](../native/DesktopBridge.cs#L253)）；需同步坐标偏移 |
| 8 | 画面旋转（`--rotation`） | 无 | 不适用 | Windows 显示方向由系统设置决定，客户端旋转无对等语义 |
| 9 | 关闭设备屏幕（`--turn-screen-off`） | 无 | 不适用 | Windows 无等价"设备屏幕"；锁屏/关屏会中断采集，语义相反 |
| 10 | 保持设备唤醒（`--stay-awake`） | 无 | 不适用 | 需修改系统电源策略，与"不改变目标机状态"的调试定位冲突（如需要另开命令） |
| 11 | 显示触摸点（`--show-touches`） | 无 | 不适用 | Android 系统的触点可视化开关，Windows 无等价物 |
| 12 | 选择显示器（`--display-id`） | `--monitor <index>` | 是 | `screens` 返回序号与 DPI（[native/DesktopBridge.cs:63](../native/DesktopBridge.cs#L63)、[:204](../native/DesktopBridge.cs#L204)）；录制已用 `monitor`+`captureIndex`（[native/CaptureHost.cs:23](../native/CaptureHost.cs#L23)）。缺口：DXGI 输出序号与 UI 屏幕序号的映射校验、热插拔 |
| 13 | 列出显示器 | `wdb screens`（已有） | 是 | 沿用，无需新命令 |
| 14 | 新建虚拟显示（`--new-display`） | 无 | 不适用 | 需第三方虚拟显示器驱动（如 IddCx），超出仓库边界且不可默认安装 |
| 15 | 音频转发（`--audio` / `--no-audio`） | `--audio`（默认开）、`--no-audio` | 是 | **现无任何音频采集**（录制强制 video-only：[native/CaptureMedia.cs:32](../native/CaptureMedia.cs#L32)、[src/recording-backends.js:26](../src/recording-backends.js#L26)）。需 WASAPI loopback 采集 + 编码 + 传输 + 客户端播放。依赖与风险见 §4.6 |
| 16 | 音频编码与码率（`--audio-codec`、`--audio-bit-rate`） | `--audio-codec`（取值 aac 或 opus）、`--audio-bitrate` | 是 | AAC 走 Media Foundation；Opus 仅在含 FFmpeg 的服务端包可用（[src/recording-backends.js:5-11](../src/recording-backends.js#L5-L11)）；不可用时报 `AUDIO_CODEC_UNAVAILABLE`，不静默改编码 |
| 17 | 音频复制/不静音本机（`--audio-dup`） | 无 | 不适用 | 桌面采集不改变本机播放，无需"复制音频"概念 |
| 18 | 键鼠控制 | 窗口内鼠标/键盘 | 是 | 现 `input.mouse`/`input.key`/`input.text`（[native/DesktopBridge.cs:306-313](../native/DesktopBridge.cs#L306-L313)）；需常驻通道 |
| 19 | 只读/无控制（`--no-control`） | `--read-only` | 是 | 已决策默认开启控制（§9 D3）；`--read-only` 关闭该会话的全部输入注入 |
| 20 | 键盘注入模式（`--keyboard` uhid/sdk） | 无 | 不适用 | uhid 是 Android HID 设备模拟；Windows 侧统一 `SendInput`，无对等模式 |
| 21 | 鼠标注入模式（`--mouse` uhid/sdk） | 无 | 不适用 | 同上 |
| 22 | 手柄转发（`--gamepad`） | 无 | 不适用 | 需第三方虚拟手柄驱动（ViGEm 类），不在仓库边界内 |
| 23 | 快捷键（MOD + 键：全屏、旋转、复制粘贴等） | `--shortcut-mod` + 窗口快捷键 | 是 | 键位方案待确认（§9 D10）；不得与远端应用常用组合键冲突 |
| 24 | 按键重复开关 | 无 | 否 | Windows 按键重复由系统与应用决定，镜像层无等价需求 |
| 25 | 设备按键（电源/音量） | 无 | 不适用 | Windows 无对等"设备按键"语义 |
| 26 | 剪贴板同步（双向，含快捷键复制/粘贴） | `--clipboard`（取值 off、in、out、both）+ 快捷键 | 是 | **仓库无任何剪贴板实现**；需原生读写 + 传输 + 策略（§4.6、D11） |
| 27 | 录制（`--record`、`--record-format`） | `--record`（服务端 MP4）、`--output`（客户端裸流） | 是 | 复用 `record.start`/`record.stop` 与产物下载（[docs/CLI.md:136-145](CLI.md#L136-L145)）；`--record-format` 暂只承诺 MP4（扩展封装需确认） |
| 28 | 录制方向/其他封装 | 无 | 否 | 服务端固定 MP4/H.264，扩展封装需新增原生封装器（需确认） |
| 29 | 窗口全屏（`--fullscreen`） | `--fullscreen` + 窗口内快捷键 | 是 | 由观看端宿主实现（§4.5 方案 B 可支持） |
| 30 | 窗口置顶（`--always-on-top`） | `--always-on-top` | 是 | 同上 |
| 31 | 无边框窗口（`--window-borderless`） | `--borderless` | 是 | 同上 |
| 32 | 窗口标题（`--window-title`） | `--window-title`，默认显示设备/分辨率/模式 | 是 | 同上 |
| 33 | 窗口位置与尺寸（`--window-x/-y/-width/-height`） | 同名开关 | 是 | 同上；越界或非法尺寸 `INVALID_ARGUMENT` |
| 34 | 无窗口/不播放（`--no-window` 或等价） | `--output <path 或 ->` | 是 | 与 `forward`/`reverse` 的 NDJSON 前台流契约一致（[src/cli.js:547](../src/cli.js#L547)） |
| 35 | 多设备/多主机选择（`-s`、`--select-usb`、`--select-tcpip`） | `--device`、`connect`、`devices`（已有） | 是 | 现有多设备选择与歧义报错（[src/cli.js:142-152](../src/cli.js#L142-L152)） |
| 36 | 无线连接（`--tcpip`） | 既有 LAN WSS 连接 | 是 | WDB 本身即跨主机 WSS，无需 ADB over TCP/IP |
| 37 | 推送文件/安装应用 | `push`、`app install`（已有） | 是（沿用） | 不进入镜像参数面，文档指引即可 |
| 38 | 摄像头镜像（`--video-source=camera` 等） | 无 | 不适用 | Windows 无"设备摄像头镜像"等价通路；不用 Media Foundation 摄像头采集臆造替代 |
| 39 | OTG 模式（`--otg`） | 无 | 不适用 | 无 USB 设备总线通路，且与网络安全边界冲突 |
| 40 | Android 专属采集/注入开关（uhid、虚拟显示、屏幕旋转、设备音量等） | 无 | 不适用 | 见第 8、14、20、21、22、25 行，均为 Android 系统语义 |

### 4.2 门槛

MVP 同时满足以下条件才可发布：

1. **眼**：对照表第 1–7、12–13、29–34 项可用；窗口由 CLI 直接拉起，不依赖外部播放器或浏览器。
2. **手**：第 18–19、23 项可用；**默认即键鼠可控**（不带参数），`--read-only` 关闭控制；位置精度、焦点、坐标失效、控制权与释放符合 §5。
3. **声**：第 15–16 项可用；音频与画面同步可接受（§5 性能项）。
4. **交换**：第 26 项剪贴板双向可用（默认方向待确认 D11）。
5. **留证**：第 27 项录制可用（服务端 MP4），或按 D6 结论显式调整并在文档标注。
6. **会话安全**：关窗、Ctrl+C、断网、撤销授权都能结束会话并释放输入、音频与配额。
7. **失败可判**：锁屏、helper 未就绪、能力缺失、控制占用、音频/编码器不可用都返回明确错误码，不静默降级。

### 4.3 用户场景

1. **人在 Mac 前远程操作 Windows 真机**：`wdb connect <ip>` → `wdb desktop mirror` → 窗口出现，听到声音、直接点按输入，剪贴板可粘路径；需要留证时 `--record` 或 `wdb record start`。
2. **Agent 验证"操作真的生效"**：`--json` 读 `ready`（layoutId、分辨率、控制模式、音频参数）与每秒 `stats`（fps/丢帧/kbps/音频包/输入事件），配合 `screenshot` 与 `windows list` 判断。
3. **多屏工作站**：`screens` 选副屏后 `--monitor 2` 只镜像副屏，带宽与注意力都更省。
4. **排障确认焦点与覆盖层**：镜像画面 + `call windows.hitTest` 判断点击是否被透明覆盖层吞掉。

### 4.4 明确不做（仅"不适用/无稳定等价"与安全边界）

- 对照表标注"不适用/否"的项（第 6、8–11、14、17、20–22、24–25、28、38–40 行），理由见表内。
- 安全桌面（UAC 提示、登录界面）上的镜像与注入；遇到即报不可用，不绕过。
- 无人值守/锁屏下的后台采集、自动解锁、会话切换、RDP 重定向。
- 观看端之外的第二种 UI 形态（Web 页面、手机端），MVP 不做。
- 改变目标机系统状态的功能（电源策略、虚拟显示驱动、设备管理器操作）。

### 4.5 观看端可行路径评估与推荐

**仓库现状约束（已核实）**

| 约束 | 事实 | 依据 |
| --- | --- | --- |
| CLI 形态 | Node.js CommonJS，生产依赖仅 `ws`；规范要求无原生 npm 模块 | [package.json:23-25](../package.json#L23-L25)、[AGENTS.md](../AGENTS.md) |
| 内置媒体组件 | `vendor/ffmpeg/ffmpeg.zip` 实测**只含 `ffmpeg.exe`（约 105 MB），无 ffplay.exe**；下载脚本也只查找复制 `ffmpeg.exe` | 实测 [vendor/ffmpeg/ffmpeg.zip](../vendor/ffmpeg/ffmpeg.zip)；[scripts/fetch-ffmpeg.ps1:31-35](../scripts/fetch-ffmpeg.ps1#L31-L35) |
| 媒体组件分发面 | 仅在 `with-ffmpeg` 服务端包，按 `BUILD-INFO.json` 的 `ffmpegMode` 判断；npm CLI 包不含二进制 | [src/recording-backends.js:5-11](../src/recording-backends.js#L5-L11)、[packaging/npm/package.template.json](../packaging/npm/package.template.json) |
| macOS 客户端包 | Node 运行时 + 12 个 JS + docs/skills；校验器拒绝未登记文件 | [scripts/build-client-macos.sh:34-44](../scripts/build-client-macos.sh#L34-L44)、[scripts/verify-package.js:11-13](../scripts/verify-package.js#L11-L13)、[:38](../scripts/verify-package.js#L38) |
| Windows 原生工具链 | 已有 C# / .NET Framework 4.8 编译链；已有 MF 解码经验 | [scripts/build-capture.ps1](../scripts/build-capture.ps1)、[native/CaptureMedia.cs:29-41](../native/CaptureMedia.cs#L29-L41) |
| macOS 原生工具链 | 仓库无 Swift/ObjC 代码与构建链，产物只有 JS 包 | [scripts/build-client-macos.sh](../scripts/build-client-macos.sh) |

**候选方案对比**

| 方案 | 形态 | 依赖与包体（估算，需实测） | 跨平台影响 | 结论 |
| --- | --- | --- | --- | --- |
| A 原生解码窗口 | Win：C# + Media Foundation + EVR；macOS：Swift + AVFoundation | Win exe 约 0.1–0.5 MB（.NET 4.8 系统自带）；macOS app 约 1–3 MB，需签名/公证 | 两套原生代码；macOS 需新构建链 | 备选（延迟最优） |
| B 系统 WebView + WebCodecs | 极薄宿主窗口（Win：WebView2；macOS：WKWebView）加载内置 HTML/JS，WebCodecs 硬解视频、WebAudio 播音频 | 宿主约 0.1–1 MB + 共享 JS 约 50–150 KB；Win10 需 WebView2 运行时（Win11 自带） | 解码/渲染/音频播放一份代码，跨平台一致 | **推荐** |
| C 内置 ffplay | 扩展 vendored 包为 ffplay.exe，由 CLI 拉起 | 现状包内无 ffplay；GPL-3.0-or-later；仅 Windows；npm 包不携带 | 实为"隐藏安装第三方播放器"，供应链/许可成本高 | 不推荐（可作诊断兜底） |
| D 本地写 MP4 + 系统播放器 | 写临时 MP4 交系统播放器 | 0 增量 | 播放器不跟随增长中的文件，非实时 | 否决 |
| E 纯 JS 软解 | Node 内 JS 解 H.264 再绘窗 | 0 增量 | 无窗口宿主，性能与维护不可行 | 否决 |

**推荐方案**

- 采用 **B（系统 WebView + WebCodecs 共享观看端）**：Windows 用 WebView2 宿主、macOS 用 WKWebView 宿主，加载同一份内置 HTML/JS；视频解码与音频播放各只有一份实现，两平台都不要求另装播放器，也不打开用户浏览器（窗口是我们自己的宿主窗口）。
- **V1（首发）是否 Windows 优先：是**。首发保证 Windows 客户端（复用现有 .NET 构建链；WebView2 在 Win11 自带、Win10 22H2 通常随 Edge 存在）。macOS 客户端使用同一命令与同一窗口形态，但需新建 Swift 宿主与签名/公证链路，允许在 MVP 内顺延并**显式标注为限制**。
- **降级门槛（写入验收）**：若首帧 > 2 s、或 WebView2 缺失导致失败率不可接受、或 WebCodecs 音频/视频同步不达标，则 Windows 侧切方案 A（原生 MF 窗口 + WASAPI 播放），macOS 顺延；**任何情况下都不得回退到 ffplay/mpv/VLC 或浏览器**。
- 分发建议（待评审 §9 D4）：观看端宿主二进制随客户端包分发（npm 按平台可选二进制，或复用安装器形态），并在 `scripts/verify-package.js` 必需文件清单登记；macOS 经 npm 安装的文件不带 quarantine 属性，可避开 Gatekeeper 对未公证二进制的拦截，但仍需签名策略。

### 4.6 依赖与缺口（含高成本项）

1. **常驻采集与逐帧输出**：`CaptureHost` 只在结束时输出一次 JSON（[native/CaptureHost.cs:36-37](../native/CaptureHost.cs#L36-L37)），`Mp4Writer` 直接写 MP4 容器（[native/CaptureMedia.cs:12-20](../native/CaptureMedia.cs#L12-L20)）；需改为"编码后交付给调用方"，并参数化分辨率/码率/帧率/裁剪。
2. **helper 镜像流**：helper 只注册 shell 工厂（[src/helper.js:11](../src/helper.js#L11)）；需新增镜像类别、会话生命周期与控制权。
3. **服务端代理**：只转发字节，不解码不落盘；可复用 [src/stream-channel.js](../src/stream-channel.js)，**不能**套用 [src/stream-flow.js](../src/stream-flow.js) 的可靠补发语义（§8）。
4. **低延迟输入通道**：现每操作一次进程（[src/operations.js:10-22](../src/operations.js#L10-L22)）；需常驻输入路径并复用租约与取消规则。
5. **音频采集（高成本）**：需要 WASAPI loopback 采集、AAC（MF）或 Opus（仅含 FFmpeg 的服务端包）、时间戳对齐、客户端播放。**现状完全没有音频代码**：录制强制 video-only（[native/CaptureMedia.cs:32](../native/CaptureMedia.cs#L32)）、FFmpeg 后端显式 `-an`（[src/recording-backends.js:26](../src/recording-backends.js#L26)）、录制结果 `audioStreams=0`（[native/CaptureHost.cs:32](../native/CaptureHost.cs#L32)）。风险：loopback 在 helper 会话中的可用性（独占模式、默认设备变化、无声设备）、音画同步、以及 GPL 组件链路（Opus 经 FFmpeg）。验证计划见 §5 性能项与 §4.8 M4。
6. **剪贴板（高成本）**：仓库无实现；需原生读写、变更通知、去重（避免回环）、上限与方向策略。
7. **观看端宿主**：见 §4.5；MVP 唯一新增客户端产物，也是打包评审焦点。
8. **协议元素**：新流 kind、帧封装、输入事件、剪贴板消息、音频通道、统计与能力位（§8）。
9. **性能与测量工具**：端到端延迟测量（屏幕计时器 + 客户端时间戳）、音画同步测量、丢帧统计，否则 §5 性能项不可信。

### 4.7 MVP 与既有能力的衔接

- `screenshot`：不变，与镜像共用 `layoutId` 与坐标换算（§5 M-A27）。
- `record start/stop`：不变；`--record` 只是会话内自动提交/停止，产物仍为任务产物（[docs/CLI.md:136-145](CLI.md#L136-L145)）。注意录制当前无音轨，与镜像音频相互独立（是否让录制带音轨属后续需求）。
- `screens`：不变，作为 `--monitor` 的索引来源。
- `mouse`/`key`/`text`：不变，Agent 仍可用任务式输入；镜像控制是"连续输入通道"，二者共享同一注入实现与释放规则。

### 4.8 MVP 内部里程碑（不拆对外版本）

| 里程碑 | 内容 | 退出条件 |
| --- | --- | --- |
| M1 眼 | 常驻采集 + 逐帧输出 + 服务端转发 + 观看窗口；参数化分辨率/码率/帧率/编码器/裁剪 | 单机稳定 1080p30，参数生效，首帧达标 |
| M2 手 | 持久输入通道 + 坐标反算（含裁剪/补边）+ 焦点门控 + 控制权与释放 + 快捷键 | 拖拽/组合键/文本位置正确，失联 10 秒内释放 |
| M3 屏与窗 | `--monitor` 多显示器、DXGI 映射校验、窗口行为（全屏/置顶/无边框/标题/位置/尺寸）、`--output` 无头 | 多屏与混合 DPI 下坐标正确；窗口行为逐项可用 |
| M4 声与交换 | WASAPI loopback + 编码 + 播放、音画同步；剪贴板双向与快捷键 | 音频连续可听、同步达标；剪贴板双向正确且不回环 |
| M5 留证与收敛 | `--record`、多设备选择、生命周期/NDJSON/审计/失败码/配额、打包与签名评审、基线报告 | §5 全部验收通过；Windows 可装可跑，macOS 状态显式标注 |

## 5. MVP 验收标准

**通用记录项**：Windows 版本与 build、CPU/GPU、声卡与默认设备、内存、网卡速率、客户端 OS 与 Node 版本、`wdb --version`、服务端 `info`（含 `capabilities`/`streaming`/`desktop`）、时间戳。性能项在千兆有线同交换机下测，与 Wi-Fi/跨网段分开记录，不得互相替代。

### 5.1 画面与编码（对照表 1–7、12–13）

| 编号 | 类别 | 验收项 | 通过要求 |
| --- | --- | --- | --- |
| M-A01 | 功能 | 一条命令出窗 | `wdb --device <addr> desktop mirror` 后 ≤1 s 出现窗口、≤2 s 出首帧（待基准校准）；无需任何额外安装 |
| M-A02 | 功能 | 无外部依赖 | 未安装 ffplay/mpv/VLC 的干净客户端可运行；进程树中只有 wdb CLI 与内置宿主，无第三方播放器/浏览器（核对命令行） |
| M-A03 | 功能 | 画面连续性 | 移动窗口、播视频、滚动长页面时持续更新，无花屏、无长时间冻结 |
| M-A04 | 功能 | 分辨率与帧率 | `--max-size 1280x720`、`--fps 15` 生效并在 `ready`/`stats` 反映；越界值 `INVALID_ARGUMENT` 且不建会话 |
| M-A05 | 功能 | 码率 | `--bitrate` 生效（`stats` 的 kbps 与设定同量级）；非法值 `INVALID_ARGUMENT` |
| M-A06 | 功能 | 编码器 | `--encoder software` 强制软编成功；H.265 在无编码器机器上返回 `CODEC_UNAVAILABLE`，不静默回落 |
| M-A07 | 功能 | 裁剪 | `--crop` 后画面为指定区域，且点击该区域内目标位置正确（证明坐标偏移同步） |
| M-A08 | 功能 | 多显示器选择 | 3 屏环境分别 `--monitor 0/1/2`，`ready` 的 bounds/DPI 与 `screens` 一致；越界返回 `MONITOR_NOT_FOUND`；UI 序号与 DXGI 输出序号不一致时报明确错误而非错屏 |
| M-A09 | 功能 | 显示器列表沿用 | `wdb screens` 结果与 `--monitor` 索引一致，无需新增命令 |

### 5.2 控制（对照表 18–19、23）

| 编号 | 类别 | 验收项 | 通过要求 |
| --- | --- | --- | --- |
| M-A10 | 功能 | 鼠标动作 | 单击/双击/右键/中键/滚轮/拖拽全部生效；30 fps 下拖拽轨迹无断点，应用事件与画面一致 |
| M-A11 | 功能 | 键盘与文本 | 组合键（Ctrl+A、Ctrl+S 等）与中英文文本注入生效，逐字符比对一致；IME 候选词不纳入 |
| M-A12 | 精度 | 位置精度（100%） | 20×20 像素目标方块随机点击 10 次全中，误差 ≤1 物理像素 |
| M-A13 | 精度 | 位置精度（150%/200%） | 同目标在 150%/200% 缩放下重复 M-A12 全中（验证补边与缩放反算） |
| M-A14 | 精度 | 多屏与混合 DPI | 多屏不同 DPI 下：主屏点击正确；点击非所镜像屏区域被拒（`INVALID_COORDINATE`）而非误点；DPI/布局变化后注入被拒（`DISPLAY_CHANGED`）并要求重新观察 |
| M-A15 | 功能 | 快捷键 | 全屏、退出、复制/粘贴等镜像快捷键生效且不与远端常用的 Ctrl+A/C/V 冲突（键位方案见 §9 D10）；`--shortcut-mod` 可改修饰键 |
| M-A16 | 异常 | 焦点门控 | 目标窗口无法取得前台时返回 `FOCUS_DENIED`，用两个测试窗口交叉验证不误注入 |
| M-A17 | 权限 | 控制默认与只读 | 不带任何开关启动时 `ready.mode=control`，窗口内鼠标/键盘立即生效（正向用例：单击目标按钮生效）；`--read-only` 时 `ready.mode=read-only`，**所有输入注入被拒绝并返回明确错误码**（如 `INPUT_DISABLED`）且有可见提示；两种模式下均无残留按键状态 |
| M-A18 | 权限 | 控制权冲突 | A 控制中 B 发起控制返回 `CONTROL_BUSY`，无静默双控（两个测试应用同时记录收到的输入） |
| M-A19 | 功能 | 控制权释放 | A 关窗后 B 重试成功；A 的按键在 5 秒内无残留按下状态 |
| M-A20 | 异常 | 失联释放 | 控制中拔网线/杀客户端进程，10 秒内所有按键与触点释放，无拖拽锁死 |

### 5.3 音频（对照表 15–16）

| 编号 | 类别 | 验收项 | 通过要求 |
| --- | --- | --- | --- |
| M-A21 | 功能 | 音频可听 | 目标机播放含语音与音乐的内容，客户端能连续听到，无爆音、无长静音 |
| M-A22 | 功能 | 编码与码率 | `--audio-codec aac` 正常；`opus` 在不含 FFmpeg 的包上返回 `AUDIO_CODEC_UNAVAILABLE`；`--audio-bitrate` 生效 |
| M-A23 | 功能 | 关闭音频 | `--no-audio` 时不建立音频通道，`stats` 无音频包，带宽相应下降 |
| M-A24 | 异常 | 无声/设备变化 | 目标机无音频设备或默认设备切换时给出明确错误或静默恢复（需在实现前定稿），不得导致视频中断 |
| M-A25 | 性能 | 音画同步 | 音画偏差 ≤100 ms（口型/敲键对照法），**待基准校准** |

### 5.4 剪贴板（对照表 26）

| 编号 | 类别 | 验收项 | 通过要求 |
| --- | --- | --- | --- |
| M-A26 | 功能 | 双向文本 | `out` 方向把客户端文本粘到目标应用成功；`in` 方向可取回目标机文本；含中文与换行正确 |
| M-A27 | 功能 | 默认方向策略 | `--clipboard` 取值行为符合最终确认的策略（§9 D11），未开启方向不传输任何内容 |
| M-A28 | 异常 | 回环与上限 | 双向开启时不出现来回放大的回环；超过上限的文本被拒并给出明确码与上限值 |
| M-A29 | 权限 | 不落日志 | 审计只有方向、字节数、成败，**不包含剪贴板内容**；日志抽查确认 |

### 5.5 录制与无窗口（对照表 27、34）

| 编号 | 类别 | 验收项 | 通过要求 |
| --- | --- | --- | --- |
| M-A30 | 功能 | `--record` | NDJSON 出现 `recording` 事件并给出录制任务 ID；会话结束后 `task get` 成功、`pull` 得到可播放 MP4，含解码校验字段 |
| M-A31 | 功能 | 录制失败不拖垮镜像 | 人为使录制失败（磁盘配额），镜像继续并在 NDJSON 显式报告录制错误 |
| M-A32 | 功能 | 无窗口输出 | `--output -` 与 `--output <path>` 不经窗口产出可解码 H.264；NDJSON 与窗口模式一致 |
| M-A33 | 功能 | 多设备选择 | 两台已配对设备时 `--device` 精确选择；未指定且多设备时按既有规则报歧义错误（[src/cli.js:142-152](../src/cli.js#L142-L152)） |

### 5.6 窗口行为（对照表 29–33）

| 编号 | 类别 | 验收项 | 通过要求 |
| --- | --- | --- | --- |
| M-A34 | 功能 | 全屏 | `--fullscreen` 与快捷键进入/退出全屏，画面等比不拉伸 |
| M-A35 | 功能 | 置顶 | `--always-on-top` 生效，切换其他应用后窗口仍在最前 |
| M-A36 | 功能 | 无边框 | `--borderless` 下无系统边框，拖动与关闭方式符合文档说明 |
| M-A37 | 功能 | 标题 | `--window-title` 生效；默认标题含设备、分辨率与模式（只读/控制） |
| M-A38 | 功能 | 位置尺寸 | `--window-x/-y/-width/-height` 生效；非法值 `INVALID_ARGUMENT`；越出屏幕时按文档规则钳制 |
| M-A39 | 异常 | 运行时缺失 | 人为禁用 WebView2 运行时后返回 `VIEWER_RUNTIME_MISSING`，提示修复，不降级为外部播放器或静默落盘 |

### 5.7 会话收尾、权限与异常

| 编号 | 类别 | 验收项 | 通过要求 |
| --- | --- | --- | --- |
| M-A40 | 功能 | 关窗收尾 | 直接关窗：3 秒内 CLI 退出码 0，`closed.reason=viewer_closed`；helper 无采集/编码/音频残留；配额释放；审计落盘 |
| M-A41 | 功能 | 宿主崩溃 | 强杀宿主：3 秒内以 `viewer_crashed` 结束、退出码 1；无孤儿进程；可再次启动 |
| M-A42 | 功能 | 本地中断 | Ctrl+C 关窗并结束（幂等，不重复报错） |
| M-A43 | 功能 | 断线语义 | 断网/服务重启以 `stream_interrupted` 结束，不自动重连、不重放；审计含原因 |
| M-A44 | 功能 | 坐标契约一致 | 镜像 `ready.layoutId` 与运行中 `wdb screenshot --json` 的 `layoutId` 相同；用 `bounds` 与换算参数抽查 3 点，还原误差 ≤1 像素 |
| M-A45 | 权限 | 未配对/撤销 | 未配对返回 `UNAUTHORIZED`/`PAIRING_REQUIRED`；`clients revoke` 后会话立即结束，审计记 `authorization_revoked` |
| M-A46 | 权限 | 身份边界 | `--admin` 不适用；helper 身份与 `installation.json` 的 `desktopUser` 不一致返回 `HELPER_UNAVAILABLE`，**不回退** SYSTEM/Session 0 |
| M-A47 | 异常 | helper 未就绪 | 停止 `WdbDesktopHelper` 后返回 `HELPER_UNAVAILABLE`；服务端无桌面 API 调用记录 |
| M-A48 | 异常 | 锁屏/未登录 | 返回 `DESKTOP_UNAVAILABLE`；解锁后重发可恢复；无自动解锁、无黑屏假成功 |
| M-A49 | 异常 | 能力不匹配 | 新客户端连旧服务端（无镜像能力位）返回 `FEATURE_UNAVAILABLE`，不重试、不降级为"截图轮播" |
| M-A50 | 异常 | 并发配额 | 单客户端第二个镜像 `RESOURCE_LIMIT`；全机上限内可并存，超出被拒并给出上限 |
| M-A51 | 权限 | 控制不扩张权限边界 | 未配对或已撤销客户端无法获得控制会话；`--admin` 不适用于镜像；控制不新增授权种类（`clients list` 输出不变）；输入仍受控制权、租约与撤销约束；helper 仍为非提权桌面用户 |

### 5.8 性能基线（全部待基准校准）

| 编号 | 验收项 | 目标值 |
| --- | --- | --- |
| M-M01 | 首帧 | `ready` → 首个画面 ≤2 s（P95，10 次），**待基准校准** |
| M-M02 | 视频端到端延迟 | 静态 ≤80 ms、动态 ≤200 ms（P95，屏幕计时器对照法），**待基准校准** |
| M-M03 | 输入 RTT | 输入事件到画面反馈 ≤120 ms（P95），**待基准校准** |
| M-M04 | 音画同步 | ≤100 ms（口型/敲键对照），**待基准校准** |
| M-M05 | 视频带宽 | 1080p30 静态 ≤2 Mbps、典型动态 6–8 Mbps（与现录屏 8 Mbps 常量同量级），**待基准校准** |
| M-M06 | 音频带宽 | AAC 128 kbps 量级，`stats` 可核对，**待基准校准** |
| M-M07 | 稳定性 | 连续 30 分钟 1080p30 + 周期操作 + 音频：无中断、RSS 增幅 ≤150 MB、丢帧率 ≤5%，**待基准校准** |
| M-M08 | 资源占用 | 目标机视频编码 ≤1 个逻辑核等效；高频拖拽期间视频丢帧增幅 ≤5 个百分点，**待基准校准** |
| M-M09 | 客户端基线 | Windows 与 macOS（若同版交付）分别记录首帧、延迟、CPU；两平台不得互相替代，**待基准校准** |

> 性能数值在交付时用实测记录替换。未达标但机制正确时，必须列出"未达标 + 实测值 + 原因"，不得改口径或删除条目。macOS 若顺延，M-M09 对应行标注 `not-run` 并写明原因。

## 6. 不适用范围与后续能力

### 6.1 scrcpy 不适用项（不在 MVP，也无 Windows 等价物）

| scrcpy 能力 | 不适用的原因 |
| --- | --- |
| 摄像头镜像（`--video-source=camera` 类） | Windows 无"把设备摄像头作为镜像源"的对等通路；用 Media Foundation 摄像头采集属于另一产品能力，不在本需求内，不臆造 |
| OTG 模式 | 依赖 Android USB 设备总线直通，Windows 无关等价物，且与网络安全边界冲突 |
| 新建虚拟显示 | 需要第三方虚拟显示驱动（IddCx 类），无法作为默认安装项 |
| 设备屏幕开关/旋转/音量/电源键 | Android 设备侧语义；Windows 对应操作属于修改目标机状态，须单独命令与授权 |
| uhid 键盘/鼠标、手柄转发 | 依赖 Android HID 或第三方虚拟手柄驱动；Windows 侧统一走 `SendInput` |
| 触点可视化（`--show-touches`） | Android 系统级触点显示开关，Windows 无等价物 |
| 编码器细粒度参数、录制非 MP4 封装 | 无稳定通用等价（MF 编码器参数逐厂商；封装扩展需新增原生封装器）；需要时单独立项 |

### 6.2 WDB 自身的后续能力（非 scrcpy 对标项）

| 能力 | 为什么不在 MVP | 前置条件 |
| --- | --- | --- |
| 多人协作与接管（多客户端同控、交接） | 需要控制权仲裁、抢占与审计的新产品语义；MVP 先做单控制者 + 只读观看 | 控制权模型评审 |
| Agent 闭环 / 录屏转用例 | 依赖稳定会话与可信统计，属自动化产品能力而非通路本身 | 统计与录像产物稳定 |
| 窗口级镜像、区域热点跟随 | scrcpy 无此能力，不属对标范围；Windows 实现另有成本（`PrintWindow` 逐帧、部分应用黑屏） | 独立需求 |
| 录制带音轨、多轨编辑 | 现录屏强制 video-only（[native/CaptureMedia.cs:32](../native/CaptureMedia.cs#L32)），音视频合流需新增封装能力 | 音频链路稳定后立独立需求 |

推进顺序建议（不是版本切分）：多人协作 → 录制带音轨 → Agent 闭环；具体排期由维护者决定。

## 7. 边界：本需求不触碰的部分

1. **协议**：不修改 `wdb.stream.v1` 的既有消息语义、`LIMITS` 数值与 `hello` 严格校验（[src/stream-protocol.js:3](../src/stream-protocol.js#L3)、[:51](../src/stream-protocol.js#L51)）；镜像所需元素只给需求与协商要求（§8）。
2. **TLS pin-before-request**：复用既有传输与证书固定链路，不新增"先连后校验"方式（[src/client-transport.js](../src/client-transport.js)、[docs/CLI.md:32](CLI.md#L32)）。
3. **helper 认证**：`helper-secret`、loopback-only、`Bearer` 校验不变（[src/helper.js:6](../src/helper.js#L6)、[:14](../src/helper.js#L14)）；不新增 helper 认证方式，不把 helper 暴露到 LAN。
4. **普通用户 / SYSTEM 权限边界**：镜像不提供提权路径，`--admin` 不适用；helper 仍为 `Interactive` + `Limited`（[scripts/register-service.ps1:22](../scripts/register-service.ps1#L22)）。**默认开启控制不改变这条边界**：注入仍以 helper 的桌面用户身份执行，不新增授权种类，也不因镜像扩大配对已授予的范围。
5. **签名与 hash 冻结的构建脚本**：三阶段 `Prepare → Package → Finalize`、BuildId 冻结与 `scripts/verify-release.ps1` 不改口径；新增原生二进制走既有 payload 流程（[scripts/prepare-server-payload.ps1:23-33](../scripts/prepare-server-payload.ps1#L23-L33)），不得安装后现场编译。
6. **`release/` 下已发布 EXE**：`release/0.1.0`、`0.1.1`、`0.1.2` 不得覆盖或重新打包；镜像只能进入新版本号与新 BuildId。
7. **客户端打包**：观看端二进制进入 npm/客户端包涉及白名单与校验清单（[packaging/npm/package.template.json](../packaging/npm/package.template.json)、[scripts/verify-package.js:38](../scripts/verify-package.js#L38)），属**需单独授权的打包变更**；本文只提要求，不擅自改脚本。
8. **任务与产物语义**：录制仍走既有任务/产物/保留/清理规则（24 小时、10 GB，[src/server.js:15](../src/server.js#L15)、[:69-70](../src/server.js#L69-L70)）；镜像会话本身不产生长期产物（除 `--record`）。
9. **第三方组件**：不新增 GPL 分发面；Opus 音频仅复用已随包 FFmpeg（GPL-3.0-or-later，[vendor/ffmpeg/FFMPEG-PROVENANCE.json](../vendor/ffmpeg/FFMPEG-PROVENANCE.json)）的既有能力，不新引入播放器或驱动。

## 8. 新增协议元素的需求与兼容/版本协商要求（不落实现）

**需要的元素**

1. 新流 kind（暂记 `desktop`）：`open` 携带 `monitor`、`maxSize`、`fps`、`bitrate`、`codec`、`crop`、`audio`（编解码/码率）、`clipboard` 模式、控制模式；`opened` 返回显示器元数据、编码参数、`layoutId`、缩放/补边/裁剪换算参数、音频参数。
2. 视频帧通道：二进制消息需表达"一帧/一个访问单元"边界，并明确"落后即丢帧"（不补发、不等对端消费）。现 64 KiB 二进制上限与 256 KiB 窗口是终端/TCP 设计（[src/stream-protocol.js:3](../src/stream-protocol.js#L3)、[src/stream-flow.js:10](../src/stream-flow.js#L10)），关键帧通常超限，必须给出分片重组或提升上限的方案与理由。
3. 音频通道：独立消息流或独立 kind，携带时间戳与编解码信息；音频不允许因视频丢帧而阻塞，也不允许无界缓冲。
4. 输入事件：客户端→服务端的鼠标/键盘事件需独立消息类型、序号与丢弃语义（高频可丢最旧事件，但不得静默改变按键状态）。
5. 剪贴板消息：方向、长度上限、去重标识（防回环）、失败码。
6. 控制权：占用/释放/冲突（`CONTROL_BUSY`）需在协议层可表达，并与既有租约（`leaseTimeoutMs`）和"失联释放输入"一致。
7. 统计：每秒一条 `stats`（fps、kbps、丢帧、音频包、输入事件数），不得挤占媒体带宽。
8. 能力位：`/v1/health.streaming`、`/v1/info.capabilities`、helper `/stream/status` 需表达"镜像/控制/音频/剪贴板/多屏/可用编码器/观看端运行时可用性"。

**兼容与版本协商（强制）**

- **旧客户端 → 新服务端**：无影响；旧客户端不会发新 kind。
- **新客户端 → 旧服务端**：先读 `info`，缺能力位直接 `FEATURE_UNAVAILABLE`，**不得**尝试 `open`；即使误发导致旧服务端 `INVALID_STATE`，也映射为 `FEATURE_UNAVAILABLE` 且不重试。
- **新服务端 → 旧 helper**：先探测 helper 能力，缺能力返回 `HELPER_UNAVAILABLE`；**禁止**回退 Session 0 采集/注入、**禁止**降级"截图轮播"。
- **版本化策略（二选一，评审决定）**：优先「不改 `hello` 限额与 `version`，只新增 kind 与能力位」；若必须改 `LIMITS` 或 `hello` 必填字段，则升级协议版本并同时支持 v1/v2 协商，旧版本行为冻结。
- **helper 协议**：`wdb.helper-shell.v1`（[src/stream-protocol.js:2](../src/stream-protocol.js#L2)）不得仅凭端点存在判断能力，必须新增能力广告。
- **配额**：镜像类别需在 [src/server-streams.js:9](../src/server-streams.js#L9) 的 limits 与 [:20](../src/server-streams.js#L20) 的 `claim` 中登记，与 shell/tcp/rule 分开计数。

## 9. 待确认项与开放问题

| 编号 | 问题 | 影响 | 建议（待确认） |
| --- | --- | --- | --- |
| D1 | 是否修改产品定位表述（[AGENTS.md:3](../AGENTS.md#L3)、[README.md:28](../README.md#L28)、竞品分析） | 不改会造成文档与功能自相矛盾 | 由维护者批准一次性定位变更：定位仍为"调试通路"，远程桌面作为会话能力 |
| **D2** | **观看端形态** | 已决策 | **已决策（2026-12-16）**：CLI 直接拉起窗口；不依赖 ffplay/mpv/VLC，不用浏览器；选型见 §4.5 |
| **D3** | **控制默认是否开启** | 已决策 | **已决策（2026-12-16）**：默认开启控制，不带参数即在窗口内键鼠可控；`--read-only` 关闭该会话的全部输入注入。理由：与 scrcpy 一致；与既有授权模型一致（配对即授权，`wdb mouse`/`key` 本就能注入）；"手"作为 MVP 门槛不应需要额外开关。约束：不得扩张权限边界（不新增授权种类、`--admin` 不适用、仍受控制权/租约/撤销约束） |
| D4 | 观看端宿主二进制分发方式 | npm 包现为纯 JS；校验器拒绝未登记文件 | 建议 npm 按平台可选二进制 + 校验清单登记；需打包评审与体积/许可报告 |
| D5 | 观看端技术选型门槛 | B（WebView）与 A（原生解码）取舍 | 以"首帧 ≤2 s、运行时缺失失败率可接受、音画同步达标"为 B 的保留条件，不满足即切 A |
| D6 | `--record` 与镜像双路采集 | GPU/并发/稳定性 | 先做 30 分钟基准；不达标需调整方案（如单路采集 tee），并在发布说明显式标注 |
| D7 | 控制通道是否允许客户端直连 helper | 延迟 vs 安全边界（helper 仅 loopback） | 建议 MVP 保持双跳，用 RTT 基线决定是否需要更近路径 |
| D8 | 关键帧超过 64 KiB 时如何分片 | 协议改动量 | 优先"帧分片 + 帧边界标记"，避免提升 `LIMITS`（会破坏 `hello` 严格校验） |
| D9 | 音频采集可行性 | 决定"声"能否达标 | 先验证 helper 会话内 WASAPI loopback（含独占模式、无声设备、默认设备切换）；失败需维护者决定降级或另立项，**不得静默去掉** |
| D10 | 镜像快捷键键位 | 与远端常用组合键冲突 | 建议默认 `Ctrl+Alt+` 前缀（可 `--shortcut-mod` 改），需实测不冲突 |
| D11 | 剪贴板默认方向与自动同步策略 | 泄密风险与易用性 | 建议默认 `off`，显式 `--clipboard` 开启；`both` 需去重防回环；不记录内容 |
| D12 | `--crop` 参数形态 | 现有解析器无四元组类型 | 建议字符串 `x,y,w,h`（新增解析）或改走 `--args-file`；需维护者选择 |

## 附录 A：代码事实索引

| 结论 | 位置 |
| --- | --- |
| 裸 `wdb desktop` 等同 `desktop.status` | [src/cli.js:417](../src/cli.js#L417) |
| 帮助中 `desktop status` 已固化 | [src/cli.js:456](../src/cli.js#L456)、[docs/CLI.md:90](CLI.md#L90) |
| 布尔开关白名单 | [src/cli.js:16](../src/cli.js#L16) |
| 参数解析仅"布尔/必带值" | [src/cli.js:19-36](../src/cli.js#L19-L36) |
| 数值参数映射先例（含 monitor/fps/x/y/width/height） | [src/cli.js:410](../src/cli.js#L410) |
| 多设备歧义报错 | [src/cli.js:142-152](../src/cli.js#L142-L152) |
| 流命令 NDJSON 错误契约 | [src/cli.js:547](../src/cli.js#L547)、[:638](../src/cli.js#L638) |
| 桌面操作转 helper | [src/operations.js:86-88](../src/operations.js#L86-L88) |
| 每次桌面操作起进程 | [src/operations.js:10-22](../src/operations.js#L10-L22)、[native/desktop.ps1:6-22](../native/desktop.ps1#L6-L22) |
| 截图 GDI/PrintWindow、显示器与区域 | [native/DesktopBridge.cs:248-264](../native/DesktopBridge.cs#L248-L264)、[:251-253](../native/DesktopBridge.cs#L251-L253) |
| 显示器枚举含 DPI | [native/DesktopBridge.cs:204](../native/DesktopBridge.cs#L204)、[:63](../native/DesktopBridge.cs#L63) |
| Session 0 与锁屏判定 | [native/DesktopBridge.cs:81-86](../native/DesktopBridge.cs#L81-L86)、[:58](../native/DesktopBridge.cs#L58) |
| 坐标/layoutId 契约 | [native/DesktopBridge.cs:59-63](../native/DesktopBridge.cs#L59-L63)、[:259-263](../native/DesktopBridge.cs#L259-L263) |
| 输入注入实现 | [native/DesktopBridge.cs:306-325](../native/DesktopBridge.cs#L306-L325) |
| 焦点门控 | [native/DesktopBridge.cs:231](../native/DesktopBridge.cs#L231) |
| 坐标越界校验 | [native/DesktopBridge.cs:308](../native/DesktopBridge.cs#L308) |
| 录屏原生链路 | [native/CaptureHost.cs:22-37](../native/CaptureHost.cs#L22-L37)、[native/CaptureDesktop.cs:42-45](../native/CaptureDesktop.cs#L42-L45)、[native/CaptureMedia.cs:12-41](../native/CaptureMedia.cs#L12-L41) |
| 固定 8 Mbps 码率 | [native/CaptureMedia.cs:15](../native/CaptureMedia.cs#L15) |
| 录屏强制无音轨 | [native/CaptureMedia.cs:32](../native/CaptureMedia.cs#L32)、[native/CaptureHost.cs:32](../native/CaptureHost.cs#L32)、[src/recording-backends.js:26](../src/recording-backends.js#L26) |
| 编码器 auto/software 选项 | [src/recording-native.js:16](../src/recording-native.js#L16) |
| 录屏显示器与 DXGI 序号映射 | [native/CaptureHost.cs:23](../native/CaptureHost.cs#L23)、[native/CaptureDesktop.cs:19](../native/CaptureDesktop.cs#L19) |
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
| FFmpeg 许可与来源（GPL-3.0-or-later） | [vendor/ffmpeg/FFMPEG-PROVENANCE.json](../vendor/ffmpeg/FFMPEG-PROVENANCE.json) |
| ffmpeg 仅进 with-ffmpeg 服务端包 | [src/recording-backends.js:5-11](../src/recording-backends.js#L5-L11) |
| npm 客户端包文件白名单（纯 JS） | [packaging/npm/package.template.json](../packaging/npm/package.template.json) |
| macOS 客户端包仅 Node + JS | [scripts/build-client-macos.sh:34-44](../scripts/build-client-macos.sh#L34-L44) |
| 客户端包校验拒绝未登记文件 | [scripts/verify-package.js:11-13](../scripts/verify-package.js#L11-L13)、[:38](../scripts/verify-package.js#L38) |
| Media Foundation 解码可参考 | [native/CaptureMedia.cs:29-41](../native/CaptureMedia.cs#L29-L41) |
| 原生产物打包清单 | [scripts/prepare-server-payload.ps1:23-33](../scripts/prepare-server-payload.ps1#L23-L33)、[scripts/verify-package.ps1:25](../scripts/verify-package.ps1#L25) |
| 现有哪些命令已有 | [docs/CLI.md:136-145](CLI.md#L136-L145) 录屏；[:90](CLI.md#L90) desktop/screens |
| 现有"不做实时串流"的表述 | [README.md:28](../README.md#L28)、[:168](../README.md#L168)、[docs/RECORDING.md:21](RECORDING.md#L21)、[docs/COMPETITIVE-ANALYSIS.md:88](COMPETITIVE-ANALYSIS.md#L88)、[AGENTS.md:3](../AGENTS.md#L3) |

## 附录 B：术语

| 术语 | 含义 |
| --- | --- |
| 镜像（mirror） | 把目标机桌面（可含音频）编码后实时送到客户端窗口，并在同一会话内接受键鼠输入 |
| 控制（control） | 窗口内鼠标/键盘事件经会话注入目标机；受控制权、租约与释放规则约束 |
| helper | 以桌面用户身份、Interactive + Limited 运行的本机 loopback 桥（`src/helper.js`） |
| `layoutId` | 显示器布局哈希，用于判断坐标是否仍有效（`native/DesktopBridge.cs` 的 `Layout()`） |
| 补边（letterbox） | 等比缩放后补黑边到目标尺寸；现录屏固定 1920×1080 即此方式 |
| 观看端宿主 | 客户端承载窗口、解码与音频播放的轻量进程（§4.5 的 B 或 A 方案） |
| loopback 采集 | WASAPI 环形回采"本机正在播放的声音"，不经过麦克风 |
| 访问单元（access unit） | 一个可独立解码的 H.264 单元（含关键帧），镜像的"帧"边界 |

## 附录 C：变更记录

| 版本 | 日期 | 内容 |
| --- | --- | --- |
| v0.1 | 2026-12-16 | 首版：命名定稿、V1/V2 拆分、现状边界与缺口、协议新增元素要求 |
| v0.2 | 2026-12-16 | 观看端改为 CLI 直接开窗（D2 决策），补观看端方案评估 |
| v0.3 | 2026-12-16 | 废止 V1/V2，改为单一 MVP（画面 + 键鼠为门槛） |
| v0.4 | 2026-12-16 | 改为 scrcpy 对照表驱动：多显示器、音频转发、剪贴板、录制、窗口行为、无窗口输出、多设备全部纳入 MVP；Android 专属项标注不适用及原因；验收按对照表逐项覆盖；新增 D9–D12 待确认项 |
| v0.5 | 2026-12-16 | D3 决策落定：默认开启控制、`--read-only` 关闭；同步 §0/§2.1/§2.3/§4.1/§4.2 与验收（M-A17 扩为默认+只读双向用例，新增 M-A51 权限不扩张）；§7 明确该默认值不改变权限边界 |
