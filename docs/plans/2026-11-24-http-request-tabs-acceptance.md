# 多个请求标签页验收

在 macOS arm64 打包版中用隔离配置运行。QA 和本机环境各指向一个独立监听的本地 HTTP 服务。两个标签使用同一个 `{{baseUrl}}` 变量，在界面中分别保存为「上传」与「查状态」。

| 操作 | 实测结果 |
| --- | --- |
| 在「上传」向 QA 发送 `POST /upload?batch=qa73` | 服务端收到备注「QA 发布验收」及文件 `部署 清单.txt`，文件名和字节与样本一致。QA 发出第一段后保持连接，标签显示「正在接收响应…」。 |
| 切到「查状态」向本机发送 `GET /health?detail=full` | 本机开始分段响应。切回「上传」期间让本机服务写完正文，再回「查状态」查看 200 OK 和完整 JSON。此时 QA 服务端确认连接仍然打开。 |
| 回「上传」点「取消请求」 | QA 在响应尚未结束时观察到连接关闭。请求恢复可编辑，环境仍为 QA，URL 草稿、参数、备注及已选文件均保留。 |
| 从左侧已保存列表再次点「查状态」 | 回到已有标签，总数仍为两个。环境为本机，原文视图仍选中，正文逐字等于 `{"environment":"LOCAL","status":"healthy"}`。 |
| 核对服务端计数 | QA 仅收到一次上传，本机仅收到一次状态查询。 |

运行 `npm run package` 后执行 `node scripts/http-request-tabs-smoke.mjs` 可复现。

[QA 上传中](assets/http-request-tabs/upload-running.png) · [本机状态响应](assets/http-request-tabs/local-complete.png) · [取消后保留的草稿和文件](assets/http-request-tabs/upload-canceled.png)
