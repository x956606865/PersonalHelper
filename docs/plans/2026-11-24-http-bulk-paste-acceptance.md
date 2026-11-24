# 批量粘贴查询参数和请求头

在 macOS arm64 打包版中使用隔离配置，按 ⌘V 粘贴测试数据。回环 HTTP 服务记录收到的参数顺序、解码值、请求头和请求次数。

| 操作 | 实测结果 |
| --- | --- |
| 在已有 keep 和已停用 omit 的草稿中粘贴 `tag=a&tag=b&q=中文&note=a%2Bb` | 预览依次显示 tag=a、tag=b、q=中文、note=a+b。按 Esc 取消后 URL 完全一致。再次粘贴并追加，四行排在原有行之后，omit 仍停用，URL 片段仍在。 |
| 粘贴多行请求头 | 缺少冒号时提示具体行号，禁止追加。修正后可以一次追加三项，值里的冒号保留，已有 X-Original 保留。 |
| 更改 X-Mode，停用 X-Skip，再发送 | 改动草稿后服务端请求计数仍为 0。点发送后计数为 1，服务端按顺序收到 keep 和四个导入参数，X-Mode 为修改后的 after，X-Trace 为 build:7，omit 和 X-Skip 均未发送。 |

运行 `npm run typecheck`、`npm run package` 和 `node scripts/http-bulk-paste-smoke.mjs`。

[查询参数预览](assets/http-bulk-paste/query-preview.png) · [追加后的请求头](assets/http-bulk-paste/headers-draft.png)
