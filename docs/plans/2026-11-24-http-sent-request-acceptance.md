# 查看实际发出的请求

在 macOS arm64 打包版上使用隔离配置、测试凭据和两个独立的回环 HTTP 服务。响应区和历史详情共用同一份发送快照。跟随重定向时，快照对应最初发出的请求，响应区原有的跳转链继续显示各跳的方法、URL 和状态。

| 操作 | 核对结果 |
| --- | --- |
| 在 QA 发送 POST，路径参数为 42，带同名 tag、环境变量请求头、Bearer 鉴权、Cookie 和中文 JSON | QA 收到 /orders/42?tag=one&tag=two 一次。快照中的 URL 和正文与服务端一致，URL 未包含编辑器中的 fragment。展开其他请求头后逐项对照服务端，鉴权和 Cookie 值已遮罩，其余头字段均一致。 |
| 把草稿参数改为 73，修改正文，再切换到本机 | 响应的「实际请求」仍显示 QA、42 和原正文。 |
| 正常退出并重开，点开 QA 历史 | 当前草稿恢复为本机、73 和修改后的正文。历史快照保留 QA 的原始目标、头字段和正文。最终发送次数为 QA 1 次、本机 0 次。 |
| 在 SQLite 插入前用触发器检查测试凭据前缀，结束后检查数据库字节 | 快照通过插入检查，历史库中找不到测试 Token 和会话 Cookie 的完整值。 |
| 使用升级前的 SQLite 表和一条旧历史启动 | 原响应可读，旧记录没有生成快照，新请求可正常归档。 |

运行 `npm run typecheck`、`npm run package` 和 `node scripts/http-sent-request-smoke.mjs`。

[响应区](assets/http-sent-request/response.png) · [重开后的历史详情](assets/http-sent-request/history.png)
