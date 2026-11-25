# WebSocket 复用 HTTP 登录态验收

在 macOS arm64 打包版中使用隔离配置。本机和 QA 两个环境指向同一回环主机和端口，同时保留各自的登录会话。HTTP 登录接口签发同名、不同值的 HttpOnly 会话 Cookie，其作用路径为 `/events`。另一个 Cookie 仅匹配 `/preferences`。

| 操作 | 服务端与界面结果 |
| --- | --- |
| 在两个环境分别发送一次 HTTP 登录请求 | 服务端收到两次 POST，分别登录 local-user 和 qa-user。尚未收到 WebSocket 握手。 |
| 分别预览同一个 /events，再各连接一次 | 预览显示所选环境，Cookie 来源为「环境 Cookie」，值已遮罩。预览没有发出握手。本机、QA 分别只握手一次，服务端各收到一个 Cookie 头，且只有对应账号的 sid。同一订阅标签切换环境后依次显示 local-user、qa-user。 |
| 预览同一主机的 /public | 没有匹配的握手头。握手次数保持为二。 |
| 在 QA 显式填写混合大小写的 Cookie 头后预览、连接 | 预览显示「显式请求头」，值已遮罩。第三次握手只发送手填的 sid，服务端返回 manual-user。 |

执行 `npm run typecheck`、`npm run package`、`node scripts/http-websocket-cookies-smoke.mjs`。另用隔离配置回归原有 HTTP Cookie、HTTP 请求预览、WebSocket 握手头与子协议、WebSocket 环境代理场景。

[QA 握手预览](assets/http-websocket-cookies/qa-preview.png) · [服务端返回的账号](assets/http-websocket-cookies/qa-account.png) · [显式 Cookie 预览](assets/http-websocket-cookies/manual-preview.png)
