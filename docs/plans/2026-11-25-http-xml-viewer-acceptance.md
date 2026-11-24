# XML 响应查看器 · macOS 打包版验收

使用 macOS arm64 打包版、临时工作台配置和本地 HTTP 服务。[验收脚本](../../scripts/http-xml-viewer-smoke.mjs)

| 场景 | 实测结果 |
| --- | --- |
| 对象存储接口返回 403 和单行 XML | 默认按层级缩进，标签、属性名和属性值显示三种颜色。 |
| 折叠 Error，按 ⌘F 搜索 AccessDenied | 自动展开并高亮错误码，同一视口能看到同级 RequestId 的值 REQ-74618。 |
| 搜索 region、ObjectStorage 和 RequestId | 属性名、属性值均可命中。RequestId 的开始和结束标签共两处，Enter 和 Shift+Enter 可向前后切换。 |
| 切到原文，再回到格式化 | 原文与服务端返回的单行字符串逐字一致。对象存储接口全程只收到一次请求。 |
| 单独发送带命名空间的 420 项 XML 响应 | 识别 `application/vnd.store+xml`。折叠根节点后，搜索 K391 可展开并滚动到对应属性值。 |
| 单独发送结束标签不匹配的 XML | 显示收到的原文。 |

JSON 使用同一套折叠、查找和滚动交互。复跑[原有验收](../../scripts/http-json-viewer-smoke.mjs)，100 条记录中第 73 条的 ID、错误码和详情均在视口内，切回原文仍为一行，服务端收到一次请求。

[展开搜索命中](assets/http-xml-viewer/match.png) · [查看单行原文](assets/http-xml-viewer/raw.png)
