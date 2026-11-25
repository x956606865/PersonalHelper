# WebSocket 环境代理打包版验收

2026-11-25 在 macOS arm64 的 Rei 工作台打包版验证。测试使用隔离配置、两个回环 WebSocket 服务和一个真实转发的 HTTP 代理。QA 的临时 TLS 证书仅受测试进程信任。

| 操作 | 实际结果 |
| --- | --- |
| 本机标签选择环境，连接并收发第一条消息 | 连接前显示本机目标和「直连」。本机收到一次握手并回显，代理收到零次 CONNECT。 |
| 复制草稿到新标签并选 QA | 地址模板保持一致，连接前显示 QA 目标和代理地址。此时 QA 握手和代理 CONNECT 均为零。 |
| 连接 QA 并发送消息 | 代理只收到一次发往 QA 的 CONNECT。QA 完成一次 TLS 内的 WebSocket 握手并回显一次。本机和 QA 分别收到各自环境的鉴权头，CONNECT 请求未携带源站鉴权头。 |
| 断开 QA，关闭代理，再点连接 | 界面显示「已断开」和具体代理地址。QA 服务仍在监听，握手次数保持为一。 |
| 切回本机并发送第二条消息 | 本机标签仍显示「已连接」，两次回显都在原标签。本机最终只收到一次握手。 |

运行 `npm run typecheck`、`npm run package` 和 `node scripts/http-websocket-proxy-smoke.mjs` 均通过。另用同一个打包版运行 `http-websocket-smoke.mjs`、`http-websocket-environment-smoke.mjs`、`http-environment-proxy-smoke.mjs`，覆盖已有的 WebSocket 收发、环境鉴权和 HTTP 代理行为。

[连接前的目标和代理](assets/http-websocket-proxy/route.png) · [QA 消息回显](assets/http-websocket-proxy/connected.png) · [停用代理后的提示](assets/http-websocket-proxy/unavailable.png) · [原本机连接的两次回显](assets/http-websocket-proxy/local.png)
