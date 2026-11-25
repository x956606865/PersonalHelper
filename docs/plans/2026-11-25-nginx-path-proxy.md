# Nginx 静态站点按路径转发

在静态站点配置里点击「添加路径代理」，填写路径前缀和目标主机上的上游地址，选择「保留前缀」或「去掉前缀」。每个静态站点支持一条规则。预览差异并点击「检查并应用」后生效。移除规则也经过同一套预览与应用流程。

## macOS 打包版验收

用两台一次性 SSH Docker 主机和临时工作台配置。将 B 的 `app.test:443` 配置为静态站点，打开 SPA 回退。为 `/api/` 添加到 `http://127.0.0.1:3000` 的代理。Node 的回显取自实际收到的请求 URL。

| 请求或操作 | 核对内容 |
|---|---|
| 刷新 `/orders/42`、访问 `/apiary/42` | 均为 200，返回 B 的前端首页。 |
| 请求 `/api/orders/42?detail=1` | 保留前缀时 Node 收到 `/api/orders/42?detail=1`；去掉前缀后收到 `/orders/42?detail=1`。只预览修改时仍按原模式处理。 |
| 请求 `/api?tag=a&tag=b` | 两种模式下后端分别收到 `/api?tag=a&tag=b`、`/?tag=a&tag=b`。 |
| 请求 `/api/report.json`、`/api/missing?detail=1` | JSON 扩展名请求到达 Node；缺失接口返回上游的 404 和带实际路径的 JSON 错误正文。 |
| 重开面板、停用和启用 | 面板读回路径与前缀模式。停用后 API 请求返回 503，启用后原规则恢复。 |
| 移除规则 | 应用后同一路径重新返回前端首页，重开面板可以再次添加规则。 |

复测命令为 `node scripts/terminal-nginx-https-smoke.mjs --path-proxy`。[站点配置](assets/macos-terminal/nginx-path-proxy/site.png) · [路径代理设置](assets/macos-terminal/nginx-path-proxy/rule.png)
