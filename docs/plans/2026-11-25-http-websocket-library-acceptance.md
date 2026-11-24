# 接口库保存 WebSocket 请求的打包版验收

在 macOS arm64 打包版中使用临时工作台配置和本机 WebSocket 服务。通过界面新建「运维 / 部署」，将连接地址、JSON 格式和下面的多行订阅保存为「部署进度」。关闭该标签，再退出并重开工作台。

```json
{
  "subscribe": "部署进度",
  "environment": "QA"
}
```

| 操作 | 界面核对 | 服务端累计连接 | 收到的订阅 |
| --- | --- | ---: | ---: |
| 重开后分别搜索名称和 URL 路径，从接口库打开 | 结果标为 WS，显示「运维 / 部署」。地址及查询参数、格式、正文含换行缩进与保存时一致 | 0 | 0 |
| 点「连接」，改动消息草稿，切到 HTTP 标签，再从接口库点开原请求 | 回到已连接的原标签，保留未保存的编辑 | 1 | 0 |
| 恢复正文，点「发送消息」，收到服务端确认后断开 | 记录有一发一收，服务端逐字核对订阅正文 | 1 | 1 |

握手路径为 `/deployments/stream?team=ops`。HTTP 接口库另做了回归，同名搜索命中两条，URL 搜索命中一条，移动后保留历史，服务端请求数为零。

复测命令为 `npm run typecheck`、`npm run package`、`node scripts/http-websocket-library-smoke.mjs` 和 `node scripts/http-library-smoke.mjs`。

[重开并搜索](assets/http-websocket-library/restored.png) · [发送订阅并收到确认](assets/http-websocket-library/subscribed.png)
