# API 调试 · HTML 响应预览验收

macOS arm64 打包版，使用临时工作台配置与本地 HTTP 服务。[验收脚本](../../scripts/http-html-preview-smoke.mjs)

| 操作 | 实测结果 |
| --- | --- |
| 发送请求，接口返回完整的 `text/html; charset=UTF-8` 正文 | 默认打开预览，显示「登录已过期」、登录提示和图片替代文字。标题字号和颜色与响应中的样式一致。 |
| 在「原文」和「预览」之间往返两轮 | 原文每次都与服务端生成的 HTML 逐字一致，包括图片和脚本标签。预览每次都能显示正文。 |
| 切到「响应头」再回「正文」，退出应用后核对服务端计数 | 业务接口收到 1 次请求，图片和脚本各收到 0 次请求。 |

预览在隔离框架内显示静态 HTML。响应被截断时继续显示已接收的原文。

[预览截图](assets/http-html-preview/preview.png) · [原文截图](assets/http-html-preview/source.png)

同一打包版复跑了 [JSON 搜索验收](../../scripts/http-json-viewer-smoke.mjs)。接口一次返回 100 条记录，折叠数组后搜索 `UPLOAD_HASH_MISMATCH`，第 73 条记录的 ID、错误码和详情一起出现在视口中。切回原文仍为一行。[搜索截图](assets/http-html-preview/json-search.png)
