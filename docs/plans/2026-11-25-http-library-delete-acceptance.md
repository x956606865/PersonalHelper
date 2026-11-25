# 请求库批量删除与文件夹删除验收

2026-11-25，使用 macOS arm64 打包版、独立临时配置和本机 HTTP 服务。复测命令为 `npm run package` 和 `node scripts/http-library-delete-smoke.mjs`。

| 操作 | 实测结果 |
| --- | --- |
| 跨目录选中两条「临时请求」 | 确认框分别列出新版、旧版。取消后保存内容逐项一致，原选择可继续操作。再次确认只删除这两条请求。 |
| 删除「旧版」 | 确认框列出 3 个文件夹（含空的「归档」）和 1 个请求。取消后两个「订单 / 查详情」都在，目录数据一致。确认后只移除旧版子树。 |
| 继续编辑旧标签 | 活动标签转为独立草稿。保留未保存的正文和旧目录继承的 X-Version 请求头，追加 42 后重开，正文仍为「订单草稿-42」。 |
| 回看历史并验证新版 | 重开后可从历史查看旧请求的 200 响应和 OLD-ORDER 正文。发送新版同名请求得到 NEW-ORDER。 |
| 尝试删除正在接收响应的请求 | 文件夹确认按钮禁用，主进程也拒绝删除。取消传输后请求仍在库中。 |

服务端按顺序只收到三次请求，分别是预先建立真实历史的 `/v1/orders`、手动发送的 `/v2/orders` 和用于验证删除保护的 `/wait`。选择、取消、删除、重开、预览和查看历史期间新增请求数均为零。

类型检查、打包、单条请求管理回归和批量移动回归通过。回归脚本为 `scripts/http-request-actions-smoke.mjs` 和 `scripts/http-bulk-move-smoke.mjs`。

[批量删除确认](assets/http-library-delete/bulk.png) · [文件夹删除确认](assets/http-library-delete/folder.png) · [重开后查看旧响应](assets/http-library-delete/history.png)
