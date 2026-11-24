# WebSocket 双向调试打包版验收

macOS arm64 打包版使用隔离配置。通过接口模块的「＋ WebSocket」打开一个标签，连接本地订阅服务，发送多行 JSON。收到订阅确认后切到另一个 HTTP 标签，让服务端推送两条带序号的消息，再切回来。

| 界面时间 | 方向 | 正文核对 |
| --- | --- | --- |
| 23:58:18.450 | 发送 | 服务端收到原样的 deployments 订阅 JSON，包括缩进和换行。 |
| 23:58:18.451 | 接收 | 服务端确认订阅 deployments。 |
| 23:58:18.537 | 接收 | seq 为 1，状态为「构建中」。 |
| 23:58:18.719 | 接收 | seq 为 2，状态为「已完成」。 |

两条推送的记录时间都在标签切回前。脚本逐字核对四条正文和方向，断开后核对四条记录及时间与断开前一致。服务端共接受一次连接、收到一次订阅，并观察到正常关闭码 1000。重开应用恢复了地址、消息格式和消息草稿，服务端连接计数仍为 1。

另用独立的本地 WSS 服务验证 TLS 和中文文本收发。只在隔离的测试进程中信任临时测试证书。现有 SSE 切换标签、停止后保留记录的打包版回归也通过。

运行 `npm run typecheck`、`npm run package`、`node scripts/http-websocket-smoke.mjs` 和 `node scripts/http-sse-smoke.mjs`。

[连接中](assets/http-websocket/connected.png) · [断开后](assets/http-websocket/disconnected.png)
