# OpenAPI 路径与查询参数验收

在 macOS 打包版使用隔离配置导入订单接口，由本地 HTTP 服务记录收到的每次请求。[验收脚本](../../scripts/http-openapi-parameters-smoke.mjs)

| 场景 | 实测结果 |
| --- | --- |
| 查看参数 | 路径参数 `id` 和查询参数 `region` 均显示必填。点开能看到类型、说明和可选值。引用定义的整数可以填入，查询参数使用当前操作定义的说明。 |
| 手动输入 | 输入枚举以外的 `outside-enum` 后仍可发送。Esc 关闭参数说明。 |
| 更新文档 | 只给 `region` 的 `east / west` 增加 `north`，保留原示例。重新导入显示「更新」，请求 ID、自加的请求头和未发送的草稿均保留。退出重开再导入同一份文档显示「跳过」。 |
| 发送 | 选中 `north` 后服务端计数为零。点发送后只收到一次 `GET /orders/42?region=north`，请求包含 `X-Project: orders`，响应为 200。 |
| 升级旧记录 | 对已关联文档但缺少参数定义的旧记录重新导入一次，补齐定义并保留请求和草稿。再次导入显示「跳过」，服务端计数仍为一。 |

原有 OpenAPI 更新打包版验收通过，覆盖更新后的请求、示例、历史及草稿。类型检查通过，374 项契约测试全部通过。

[参数说明与枚举截图](assets/http-openapi-parameters/enum-definition.png) · [发送结果截图](assets/http-openapi-parameters/sent.png)
