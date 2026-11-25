# 响应原文搜索验收

2026-11-25，macOS arm64 打包版，隔离配置。三个请求标签分别访问本机测试服务的 `/log`、`/page` 和 `/orders`。

| 响应 | 操作与结果 |
| --- | --- |
| 纯文本 | 在 80 行部署日志里按 ⌘F 输入 `[E.42]`。按字面、不区分大小写地找到两处。回车定位到第 73 行，显示 2 / 2。切换标签再回来仍在第二处。回车循环到第一处，⇧回车返回第二处。无匹配时导航按钮禁用，Esc 关闭后原文完整。 |
| HTML | 从预览切到原文，点「查找」搜到只出现在源码注释里的 `TRACE.73`，原文与服务端返回的字符串一致。 |
| 单行 JSON | 原文模式下按 ⌘F 搜「订单未同步」，自动横向滚动到 id 为 73 的记录，命中处和附近源码可见。查找后与服务端返回的单行字符串逐字一致。切回格式化视图后，字段和值仍可搜索。 |

服务端记录到三个路径各一次。类型检查通过。另跑打包版 JSON、XML、HTML 原有验收，核对了格式化查找、折叠、无效 XML 回退和 HTML 静态预览。

[打包版验收脚本](../../scripts/http-raw-response-find-smoke.mjs)

![纯文本第二处命中](assets/http-raw-response-find/text.png)

![HTML 源码注释命中](assets/http-raw-response-find/html.png)

![单行 JSON 命中](assets/http-raw-response-find/json.png)
