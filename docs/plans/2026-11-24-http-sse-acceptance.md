# SSE 实时响应查看器

macOS arm64 打包版使用隔离配置。本地接口每秒发送一条带序号的 SSE 事件。打开「任务进度」，看到第 1 条后切到「查状态」，等服务端发出第 3 条再返回。实测显示的接收时间和事件如下。

| 接收时间 | 事件名 | 正文核对 |
| --- | --- | --- |
| 23:52:06.326 | queued | seq 为 1，状态为排队，跨网络分片的中文字完整。 |
| 23:52:07.326 | progress | seq 为 2，状态为处理中，两行 data 合并后仍保留换行。 |
| 23:52:08.310 | result | seq 为 3，状态为完成。 |

脚本逐字核对三条正文，按服务端发送时刻核对接收时间。第 2 条和第 3 条均在后台接收。「查状态」标签没有显示这些事件。点「停止」后，服务端观察到响应结束前连接已关闭。再切走并返回，三条事件、时间和顺序均与停止前一致。服务端只收到一次 GET /events。

本版遵循请求配置的超时和普通响应的 2 MiB 上限，事件保留在当前请求标签中。解析使用 UTF-8，按空行分隔事件，忽略心跳注释。参考 [HTML 标准的事件流格式](https://html.spec.whatwg.org/multipage/server-sent-events.html#event-stream-interpretation)。

验证通过：类型检查、打包、`node scripts/http-sse-smoke.mjs` 及原有 `http-cancel-smoke.mjs` 打包版回归。

[接收中](assets/http-sse/receiving.png) · [已停止](assets/http-sse/stopped.png)
