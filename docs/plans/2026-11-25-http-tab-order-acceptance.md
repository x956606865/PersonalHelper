# 顶部请求标签拖动排序验收

macOS arm64 打包版，临时用户配置，一个回环 SSE 服务。初始顺序为「提交订单、查库存、任务进度」，订单正文留有未发送的修改。

| 操作 | 实测结果 |
| --- | --- |
| 在「任务进度」开始接收 SSE，切回订单，将进度标签从末尾拖到订单位置 | 顺序变为「任务进度、提交订单、查库存」，编辑器仍显示订单和原 JSON 草稿。 |
| 将当前的订单标签向右拖到库存位置，再切回进度 | 新顺序为「任务进度、查库存、提交订单」。编号 1 至 4 的事件正文逐条核对一致，服务端只收到一次 `GET /events`。 |
| 点击停止，回到订单，正常退出并重开 | 服务端观察到连接关闭。重开后顺序一致，仍选中「提交订单」，草稿中的 SKU 和数量都在，服务端累计请求数仍为 1。 |

已通过 `npm run typecheck`、`npm run package` 和 `node scripts/http-tab-order-smoke.mjs`。

[排序后的 SSE](assets/http-tab-order/receiving.png) · [重开后的标签和草稿](assets/http-tab-order/restored.png)
