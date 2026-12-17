# v0.1.2-network.1 · 开发预览

发布本地已验证的网络修复，不替换历史 0.1.2 安装器。下载：[GitHub Release](https://github.com/robin8yeung/wdb/releases/tag/v0.1.2-network.1)。

- Windows 安装器内部版本仍为 0.1.2；BuildId `private-network-20261217-a`，源码 `5689e105c403e71cb0bcb86c162f0dd7bc9268f7`，干净构建。四种 Development EXE、SHA256SUMS、构建清单和签名状态随 Release 提供，未使用正式发行证书签名。
- 默认规则允许 LocalSubnet 和 RFC1918 IPv4 私有网段，限定实际 Node 程序和 TCP 服务端口；保留显式管理员来源范围。无需用户手动调整 Windows 防火墙。TLS、配对、桌面授权和普通用户 helper 保护保持开启。
- 同一 Windows 设备的升级、空数据全新安装、Mac 跨子网直连与原生桌面入口已验证。见[验收报告](PRIVATE-NETWORK-VERIFICATION.md)。四包均构建/校验，本轮真实安装使用 with-node-with-ffmpeg；其他组合没有独立安装验收。
- wdb-scrcpy 用户选择 `with-node-no-ffmpeg` 即可；它自带独立桌面编码运行时。需要 WDB 自身可选 FFmpeg 的用户可选择 with-ffmpeg；其来源和 GPL 许可记录随安装器与 Release 提供。

## 客户端（macOS / Windows）

已安装 wdb-scrcpy 0.1.1 的用户自带该客户端。需要独立安装时，先准备 Node.js >=22 和 npm：

```sh
npm install --global https://github.com/robin8yeung/wdb/releases/download/v0.1.2-network.1/windows-debug-bridge-0.1.2.tgz
```

CLI 包约 80KB，和安装器对应同一源码快照，保留 MIT 许可；只改包仓库元数据与本安装说明。不是 npm registry 发布；`wdb update` 不切回上游包。

Windows 下载 EXE 后与 SHA256SUMS 核对，正常确认安装器 UAC；首次 `wdb connect <Windows-IP>:18766` 在 Windows 端同意。企业网络、无路由公网和 IPv6 跨子网不在本次验收范围。
