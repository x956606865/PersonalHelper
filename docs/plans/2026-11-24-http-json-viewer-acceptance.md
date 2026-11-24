# JSON 响应查看器验收

在 macOS arm64 打包版中，以隔离配置启动工作台，访问本地 HTTP 服务。服务端返回 100 条上传记录，整个 JSON 压为一行。只有第 73 条失败。

| 操作 | 打包版实测 |
| --- | --- |
| 发送一次 GET | 收到 200 OK，正文默认按层级缩进显示。 |
| 折叠 uploads 数组 | 记录收起。按 ⌘F 搜索字段名 id，显示 1 / 100。回车跳到第 2 条，Shift+回车返回第 1 条。搜索不存在的字段显示「无匹配」。 |
| 再次折叠，搜索 UPLOAD_HASH_MISMATCH | 数组自动展开，显示 1 / 1。第 73 条的 id、错误码和「文件摘要与上传清单不一致」同时位于正文可视范围内。error 对象也可单独收起、展开。 |
| 切到原文 | 正文与服务端发送的字符串逐字一致，共 3,092 个 UTF-8 字节，仍为一行。服务端最终计数为 1。 |

验证命令为 `npm run typecheck`、`npm run package` 和 `node scripts/http-json-viewer-smoke.mjs`。另用 `http-methods-smoke.mjs` 回归七种 HTTP 方法、旧请求体格式、空响应和响应头，全部通过。

[折叠数组](assets/http-json-viewer/folded.png) · [定位第 73 条](assets/http-json-viewer/match.png) · [单行原文](assets/http-json-viewer/raw.png)
