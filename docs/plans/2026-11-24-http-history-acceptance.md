# 按环境查看请求历史 · 打包版验收

使用 macOS arm64 打包版、隔离工作台配置和两个本机 HTTP 服务。通过界面向两个环境各发送一次同一条已保存请求「服务健康检查」，退出应用后使用原配置重新启动。在「历史」中选择环境并点开对应记录。

| 环境 | 服务端收到的主机 | 状态码 | 实际耗时 | 重开后读取的消息 | 最终请求次数 |
| --- | --- | ---: | ---: | --- | ---: |
| 本机 | `127.0.0.1:57422` | 200 | 70 ms | 服务正常 | 1 |
| QA | `127.0.0.1:57423` | 503 | 113 ms | 维护中 | 1 |

- 两个服务都核对了实际 Host、路径和各自的认证头。历史中的耗时与当次实时响应的耗时相同。
- 服务在 JSON 中回显了请求的 Bearer Token，也签发了一个独立的 `access_token`。测试在历史库安装了 SQLite `BEFORE INSERT` 触发器，遇到测试凭据前缀或缺少遮罩的回显即拒绝插入。两条记录都成功写入。重开前后也扫描了历史数据库及其同名辅助文件，未找到测试凭据原文。
- 重开后「全部环境」按发送时间列出两条，选择本机或 QA 后各剩一条。逐项核对展开的 JSON 正文及其遮罩；关闭历史后 URL 模板仍在编辑器中，服务端计数保持 1 / 1。
- 历史正文沿用 HTTP 响应的 2 MiB 读取上限，截断的记录显示提示。环境凭据继续使用独立的环境配置文件。

[本机记录](assets/http-history/200.png) · [QA 记录](assets/http-history/503.png)

复验：

```sh
npm run typecheck
npm run package
node scripts/http-history-smoke.mjs
REI_TEST_SCREENSHOTS=/private/tmp/rei-http-history-replay-check node scripts/http-client-smoke.mjs
```
