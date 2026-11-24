# 按环境保留 Cookie 登录态

macOS arm64 打包版使用临时配置。两个 HTTP 服务都监听 `127.0.0.1`，端口不同，分别保存为 QA 和本机环境。服务端记录每次请求实际收到的 Cookie。

| 操作 | 实测结果 |
| --- | --- |
| 在 QA 的第一个标签执行 `POST /login`，在新标签请求 `GET /me` | 服务端收到登录时签发的会话 Cookie `sid`，返回 `200 OK` 和「QA 用户」。限定到 `/preferences` 的另外两个 Cookie 都未随这次请求发送。 |
| 保留同一条 `GET /me` 草稿，切换到本机并发送 | 本机收到的请求没有 Cookie，返回 `401 Unauthorized`。本机 Cookie 面板为空。 |
| 切回 QA，查看 Cookie，再清除 `sid` | 面板列出三个有效 Cookie，值默认折叠，展开后核对了会话值。服务器另外下发的过期 Cookie 和域名不匹配的 Cookie 均未列出。查看和清除期间累计请求数保持为 3。 |
| 再发 `GET /me` | QA 收到的请求没有 Cookie，返回 `401 Unauthorized`。 |
| 访问 QA 的 `/preferences`，正常退出并重开后再访问 | 首次收到 `layout` 和 `visit`。重开后仅收到设置了一小时有效期的 `layout`，会话 Cookie `visit` 已失效。 |

复现命令为 `npm run package` 和 `node scripts/http-cookies-smoke.mjs`。另已通过 `npm run typecheck`。

[QA 新标签返回 200](assets/http-cookies/qa-session.png) · [本机环境返回 401](assets/http-cookies/local-isolated.png) · [QA Cookie 面板](assets/http-cookies/qa-cookies.png) · [清除后 QA 返回 401](assets/http-cookies/qa-cleared.png)
