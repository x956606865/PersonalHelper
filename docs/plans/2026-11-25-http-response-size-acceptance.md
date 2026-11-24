# 响应大小 · macOS 打包版验收

使用 macOS arm64 打包版、临时配置和本地 HTTP 服务，通过接口页面的「发送」按钮发起请求。展开响应摘要里的大小，核对正文和服务器声明的字节数。[验收脚本](../../scripts/http-response-size-smoke.mjs)

| 响应 | 解码后正文或已保留字节数 | Content-Length | 服务端请求数 |
| --- | ---: | ---: | ---: |
| 含中文的订单 JSON | 1,419 | 1,419 | 1 |
| 同一份 JSON，gzip 压缩 | 1,419 | 170 | 1 |
| 2.5 MiB 分段响应 | 2,097,152，标记为已截断 | 未声明 | 1 |
| HEAD，仅返回响应头 | 0 | 1,419 | 1 |

压缩与普通响应的正文大小均与服务端 UTF-8 缓冲区长度一致。分段响应只报告已保留的前 2 MiB。退出并重开工作台后，从四条请求各自的历史查看大小，结果与发送时一致，四个接口的计数均保持一次。

类型检查和打包通过。另行复跑[耗时回归脚本](../../scripts/http-timing-smoke.mjs)，验证耗时展开、历史详情及旧版 SQLite 记录升级后可读。

[gzip 响应](assets/http-response-size/gzip.png) · [截断响应](assets/http-response-size/truncated.png) · [重开后查看历史](assets/http-response-size/history.png)
