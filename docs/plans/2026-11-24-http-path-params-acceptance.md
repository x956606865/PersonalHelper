# 请求路径参数 · macOS 打包版验收

使用隔离配置和本地 HTTP 计数服务，保存请求模板 `{{baseUrl}}/orders/{orderId}/items/{itemId}?view=detail`。本机环境提供 `baseUrl`。订单和商品编号在请求自己的参数框里填写。

| 操作 | 实测结果 |
| --- | --- |
| 只填订单号 42，再填商品编号「中文 A/B」 | 缺少商品编号时「发送」不可用。填齐后预览显示编码后的路径，URL 输入框仍保留原模板。服务端计数为 0。 |
| 保存、退出重开，再打开「查询订单商品」 | 模板、两个参数值和预览均还原。复制为 cURL 得到相同的目标地址，此时服务端仍收到 0 次请求。测试在剪贴板写入处截取了生成的命令。 |
| 点击一次「发送」 | 服务端收到一次 `/orders/42/items/%E4%B8%AD%E6%96%87%20A%2FB?view=detail`，按路径段分割后再解码得到 `orders`、`42`、`items`、`中文 A/B`，状态为 200。 |
| 发送后修改商品编号 | 预览随输入更新，模板保留，服务端计数仍为 1。 |
| 同一个占位符在路径里出现两次 | 只出现一个输入框，两处使用同一个值。原始值里的百分号按字面编码，查询串和片段中的单花括号没有生成额外输入框。 |

复测依次运行 `npm run typecheck`、`npm run package`、`node scripts/http-path-params-smoke.mjs`。

[发送前预览](assets/http-path-params/preview.png) · [重开后发送并收到响应](assets/http-path-params/received.png)
