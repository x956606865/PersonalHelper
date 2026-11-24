# WebSocket 环境与握手鉴权验收

macOS arm64 打包版使用隔离的工作台配置。在同一台 Mac 启动两个独立的回环 WebSocket 服务，分别模拟本机和 QA。两个服务使用不同的随机测试 Token，每次握手都检查 Authorization，分别记录握手和收到的订阅。

在接口模块将地址 `{{wsBaseUrl}}/deployments`、Bearer Token 变量 `token` 和订阅消息保存为「部署订阅」。未选环境时可以保存，界面提示缺少两个变量，「连接」不可用。关闭标签、退出重开，从接口库打开这条请求，鉴权方式和变量名恢复。

| 操作 | 本机累计握手 / 订阅 | QA 累计握手 / 订阅 |
| --- | ---: | ---: |
| 从库打开，选择本机 | 0 / 0 | 0 / 0 |
| 点连接 | 1 / 0 | 0 / 0 |
| 发送订阅并断开 | 1 / 1 | 0 / 0 |
| 切到 QA | 1 / 1 | 0 / 0 |
| 点连接 | 1 / 1 | 1 / 0 |
| 发送订阅并断开 | 1 / 1 | 1 / 1 |

两次握手路径均为 `/deployments`，各自服务均验证了自己的 Token，并收到原样的 `{"subscribe":"部署进度"}`。切到 QA 时，目标主机从 `127.0.0.1:55430` 更新为 `127.0.0.1:55431`，旧消息记录标出本机及其端口。连接期间环境选择器锁定。

脚本直接读取该请求的 JSON 文件，核对地址模板和鉴权变量名，检查两个 Token 和解析后的地址均未写入。两次会话结束后文件内容与最初保存时逐字一致。

运行了类型检查、打包和 [环境切换脚本](../../scripts/http-websocket-environment-smoke.mjs)。原有的 WS/WSS 收发、WebSocket 请求库重开和 HTTP Basic Auth 打包版回归均通过。

[切到 QA，尚未连接](assets/http-websocket-environment/qa-before-connect.png) · [QA 确认订阅](assets/http-websocket-environment/qa-subscribed.png)
