# WDB 平台委派授权（开发预览）

普通配对没有变化。中转仍是透明 TCP，不拥有设备权限。只有管理员在目标设备上登记信任、平台验证操作员身份并有权访问该设备之后，新客户端才可以用平台发的一次性凭证连接，直连和中转都用同一个可信设备指纹，不弹普通配对确认窗。

本预览只包含 WDB 端的协议，不是平台的 SSO、发证服务或生产部署。权限 `desktop.read` 仅支持健康检查、设备信息、桌面状态和屏幕列表；不提供截图、录屏、输入、Shell、文件访问、转发或 wdb-scrcpy。需要普通完整权限时仍走原有的 Windows 端配对。

## 设备侧：明确登记一次

使用部署了本预览服务端的测试设备。管理员核对设备 ID 和平台签发公钥，在 WDB **受管理员控制的安装根目录**建立 `platform-delegation/platform-trust.json`。官方默认路径为 `C:\Program Files\wdb\platform-delegation\platform-trust.json`。先确认安装根目录、子目录及文件仅 SYSTEM 和 Administrators 可写，不得使用用户可写目录或目录链接；不要把信任文件放入普通桌面用户可写的服务数据目录。此步骤不要求上传证书私钥或旧配对凭据。原子写入文件，格式如下（示例，不可原样使用）：

```json
{
  "version": 1,
  "issuer": "example.platform",
  "deviceId": "0123456789abcdef",
  "scope": "desktop.read",
  "publicKey": "<Ed25519 SPKI DER base64url>"
}
```

没有该文件、文件无效、设备 ID 不匹配时，委派拒绝，普通配对仍可用。移除文件或更换签发公钥撤销该信任，旧会话在下一次请求或清理周期关闭；本机 `wdb clients revoke` 可立即结束单一已兑换会话。**不要删除**同目录的 `platform-used-grants.json` 以重置试验；它保护重启后不会重复兑换。已撤销操作员须在平台停止签发；未使用凭证仍可在到期前兑换（本地撤销信任可即时阻断全部）。

## 操作员侧

```sh
wdb grant-key --json
wdb connect 192.0.2.10:18766 --fingerprint <trusted-sha256> --grant-file <private-file>
wdb info --json
wdb screens --json
```

如果平台部署了按设备配置的 HTTPS 签发入口，可在同一 CLI 里完成挑战、签发与兑换，不必拿到或保管授权文件：

```sh
wdb connect 192.0.2.10:18766 --fingerprint <trusted-sha256> --grant-url https://portal.example.test/api/devices/example-ops/ops-wdb-grant
```

第一行生成或读取当前 CLI 配置的**公钥**，平台发证时使用该公钥。文件应在当前用户的私有目录，使用后可删除。不要把凭证放入命令行参数、剪贴板命令、仓库、环境变量或日志。使用中转时只换连接地址。一次性票据只用于建立会话，连接保持期间不按空闲时间或票据到期时间退出。CLI 在后台保持一条专用 TLS 连接并确认它仍然可达。终端里的 `wdb connect` 返回不等于会话断开；用 `wdb disconnect <地址>` 主动结束会话。网络真的断开、客户端退出后台连接、服务器重启或授权被撤销后，再运行云真机复制的连接命令，会重新签发授权，不会回退到旧配对。

新版客户端与新版服务端都要支持长连接，同一个地址的普通配对不会被覆盖；要同时使用两个模式，为平台授权准备单独的 `--config`，并登记该配置生成的公钥。

## 签发端协议

平台必须以已验证身份和设备 ACL 决定发证，不能信任浏览器提交的邮箱、设备可达性或客户端自报角色。签发私钥只驻留平台，服务端配置只保存公钥。建议按独立环境分开密钥。

凭证是 `base64url(UTF-8 JSON).base64url(signature)`，不使用 padding。签名用 Ed25519，签名原文为 UTF-8 字串 `wdb-delegation-v1:` 加第一个点之前的 base64url 字段。字段：

- `v`: 数字 1；`iss`: 已登记平台签发方；`sub`: 平台核验后得到的稳定操作员 ID。
- `aud`: 注册时核验到的 WDB 设备 ID，非 IP、云平台 UUID 或中转端口。
- `cnf`: 操作员 CLI 公钥（Ed25519 SPKI DER base64url），`scope`: `desktop.read`。
- `iat` / `exp`: Unix 时间戳（秒），跨度最多 300 秒；`jti`: 128 位随机值（32 个小写十六进制字符），一次兑换。

CLI 使用相同配置内的 Ed25519 私钥签署 `wdb-delegation-v1:proof:` 加完整凭证，并通过证书固定的 TLS 向 `POST /v1/platform-grant` 发送 `{grant, proof}`。在发出会话 token 前服务端记录已兑换凭证。新版 CLI 在兑换请求里声明 `sessionMode: "live-v1"`，随后以新发的 token 建立 `POST /v1/platform-session`，并主动保活。这是一次有独立生命周期的连接，不是每条查询命令各自获取权限。未及时建立这条连接不会授予实际访问；建立后原票据到期不终止会话，关闭连接会立即使 token 失效，半开连接会在短期心跳检测后回收。已部署的旧客户端不声明此模式，仍按原短期预览行为运行。使用端到端 TLS，不要在中转终结 TLS。因网络故障导致兑换结果不确定时，申请新凭证，不重新使用同一份。
