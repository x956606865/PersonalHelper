# 按文件夹配置 HTTP 服务基址验收

2026-11-25，macOS arm64 打包版，使用隔离配置和三个回环 HTTP 服务分别模拟本机、QA 订单和 QA 库存服务。两个请求保存的地址均为 `/health`。

| 操作 | 实际结果 |
| --- | --- |
| 打开旧请求并设置项目基址 | 默认使用当前环境的 `baseUrl`。项目改用 `inventoryUrl` 后，根目录请求的预览显示相应的新地址，来源为「项目」。 |
| 在「订单」和「库存」文件夹设置变量 | 订单子目录「查询」继承 `ordersUrl`，库存使用 `inventoryUrl`。切换本机、QA，两条请求仍保持 `/health`，预览显示对应环境的实际 URL 及来源文件夹。 |
| 在订单请求里覆盖并恢复 | 指定缺失变量后发送与预览按钮禁用。改成 `inventoryUrl` 后预览指向库存，来源为「接口」。保存并重开后覆盖仍在，清空设置后恢复继承订单基址。 |
| 复制 cURL、导出订单文件夹 | cURL 指向 QA 订单地址，Postman Collection 中保存 `{{ordersUrl}}/health`。截至此时三个服务均收到零次请求。 |
| 分别发送 QA 的两个请求 | 订单收到一次 `GET /v1/health` 并返回 `orders-qa`，库存收到一次 `GET /api/health` 并返回 `inventory-qa`。本机服务始终为零次。 |

运行 `npm run typecheck`、`npm run package` 和 `node scripts/http-folder-base-url-smoke.mjs` 均通过。

同一打包版通过 `http-environment-path-smoke.mjs`、`http-project-policy-smoke.mjs` 和 `http-postman-export-smoke.mjs`，覆盖原有相对路径、项目与文件夹策略、Postman 导出导入。

[订单文件夹设置](assets/http-folder-base-url/settings.png) · [订单请求预览](assets/http-folder-base-url/orders.png) · [库存请求预览](assets/http-folder-base-url/inventory.png)
