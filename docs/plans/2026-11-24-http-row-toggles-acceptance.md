# 按行启用或停用查询参数和请求头

在 macOS arm64 打包版中，用隔离配置导入一条包含 `tag=beta&tag=stable` 和 `X-Debug: 1` 的 GET 请求，由回环服务记录实际 URL 和请求头。

| 操作 | 实测结果 |
| --- | --- |
| 取消勾选第一个 tag 和 X-Debug，保存请求，退出重开 | 重新打开「发布列表」后，第一个 tag 仍为未勾选的 beta，第二个仍为启用的 stable。X-Debug 保留值 1，地址栏只显示启用的参数。 |
| 复制为 cURL | 系统剪贴板里的 URL 只有 `tag=stable`，没有 X-Debug。另一条已停用的请求头引用了未定义变量，也没有进入命令或阻止复制。服务端请求数为 0。 |
| 首次点发送 | 服务端只收到一次 `GET /releases?tag=stable`，请求头没有 X-Debug。 |
| 用空格键重新勾选 X-Debug，恢复第一个 tag，再复制 cURL | 剪贴板包含 `tag=beta&tag=stable` 和 `X-Debug: 1`。累计请求数仍为 1。 |
| 再点发送 | 第二次收到 `GET /releases?tag=beta&tag=stable` 和 `X-Debug: 1`。 |

复现命令为 `npm run package` 和 `node scripts/http-row-toggle-smoke.mjs`。另已通过 `npm run typecheck`，并用含转义字符及无等号参数的查询串核对了停用后恢复的顺序和原始编码。

[停用第一个 tag](assets/http-row-toggles/query-paused.png) · [停用请求头](assets/http-row-toggles/headers-paused.png) · [恢复后服务端回显](assets/http-row-toggles/restored.png)
