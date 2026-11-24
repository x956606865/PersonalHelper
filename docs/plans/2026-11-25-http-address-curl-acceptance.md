# 在请求地址栏粘贴 cURL

使用 macOS arm64 打包版、临时工作台配置和本机 HTTP 服务，从系统剪贴板按 ⌘V 粘贴。

| 场景 | 实测结果 |
| --- | --- |
| 在初始空白标签粘贴 GET cURL，再选中地址粘贴普通 URL | 空白标签的 ID 和数量保持一致。普通 URL 替换选区。 |
| 在已有地址的标签粘贴带续行符的 POST cURL | 打开第二个标签并聚焦地址栏。检查查询参数的两行 tag、JSON 正文和 X-Trace 请求头，再切回第一标签，原草稿完整。 |
| 将 JSON 中的「待处理」改为「已完成」 | 点击发送前服务端记录为 0。点击后收到 1 次 POST，路径为 `/orders?tag=first&tag=second`，Content-Type 为 application/json，X-Trace 为 order-73，正文与编辑后的草稿逐字一致。响应为 200 OK。 |
| 在只设置了 14 秒超时的草稿里粘贴 cURL | 打开新标签，原草稿仍保留 14 秒超时。 |
| 在已有地址的标签粘贴引号未闭合的命令 | 界面提示引号未闭合，原地址与标签数量保持一致。服务端累计仍为 1 次。 |

类型检查和 374 项契约测试通过。[打包版验收脚本](../../scripts/http-address-curl-smoke.mjs) · [发送前](assets/http-address-curl/draft.png) · [发送后](assets/http-address-curl/sent.png)
