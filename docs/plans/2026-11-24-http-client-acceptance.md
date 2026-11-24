# 接口管理 · cURL 导入与手动发送

在 macOS arm64 打包版中，使用独立的工作台配置和绑定到本机回环地址的 HTTP 服务。回显服务逐次记录方法、原始路径、自定义请求头和收到的请求体字节。

| 操作 | 服务累计请求数 | 核对结果 |
| --- | ---: | --- |
| 导入多行 cURL，编辑请求 | 0 | 识别为 POST；保留两个同名查询参数，第二项从 api 改为 release；修改 X-Trace 和中文 JSON。 |
| 点「发送」 | 1 | 收到一次 POST。路径、请求头和 JSON 正文与修改后的编辑器内容一致；界面显示 200 OK、耗时和回显正文。 |
| 命名保存，退出重开，再点已保存请求 | 1 | 名称、方法、URL、请求头和正文均保留；响应区等待手动发送。 |
| 另行导入 GET 并手动发送 | 2 | 导入时计数仍为 1。发送后收到一次 GET，界面显示 404 Not Found。 |

[POST 编辑与响应](assets/http-client/response.png) · [重开后的请求](assets/http-client/restored.png)

复验命令：

```sh
npm run typecheck
npm run package
node scripts/http-client-smoke.mjs
```
