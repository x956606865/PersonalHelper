# Nginx 站点停用与重新启用

在「终端 → 工具 → Nginx 管理」选择已托管站点，点域名旁的「停用站点」或「启用站点」。状态保存在当前主机的站点配置中。停用时保留域名、监听端口、TLS 证书及已有的 HTTP-01 验证路径，其他新请求返回 503。启用时恢复保存的配置，执行 Nginx 配置检查并重载。表单中的未应用修改继续留在草稿中。

## macOS 打包版验收

复测命令为 `node scripts/terminal-nginx-https-smoke.mjs --availability`。工作台使用临时用户配置，通过 SSH 管理一次性 Docker 主机上的真实 Nginx。该主机的两个 HTTPS 站点使用不同的证书，共用 443。

| 操作 | 实际核对 |
|---|---|
| 停用反向代理 `app.test` | HTTP 与 HTTPS 业务请求都返回 503；TLS 握手仍提供该域名原证书。静态站点 `00-peer.test` 持续返回自己的 `SPA-B` 页面。 |
| 保留站点配置 | 上游草稿改成 3001 后点停用，编辑器仍显示 3001。关闭并重开面板，站点仍标为「已停用」，已存上游仍是 3000。 |
| 重新启用反向代理 | HTTPS 请求 `/health` 收到 200 和 `NODE-B /health`。该站点文件 SHA-256 与停用前一致，证书指纹一致；同端口静态站点的配置 SHA-256 也一致。 |
| 静态站点启用失败 | 在静态站点停用期间移走 `index.html`，启用时显示缺少首页，停用配置的 SHA-256 保持原值，旁边的反向代理持续返回 200。放回首页后成功启用，原配置和页面均恢复。 |

[停用时的 HTTPS 响应](assets/macos-terminal/nginx-availability/disabled.png) · [重新启用后的站点配置](assets/macos-terminal/nginx-availability/enabled.png)
