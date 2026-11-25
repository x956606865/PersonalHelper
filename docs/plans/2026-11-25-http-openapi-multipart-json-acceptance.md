# 从 OpenAPI 导入 JSON 与附件上传表单

在 macOS arm64 打包版中，用隔离配置从文件导入一份 OpenAPI 3.1 文档。库存导入接口包含附件、`metadata` 对象、`lines` 数组、普通文本标签和可选对象。请求发送到临时回环服务。

| 操作 | 实测结果 |
| --- | --- |
| 打开导入的请求 | 附件等待用户选择。两个声明为 `application/json` 的字段各有一个 JSON 编辑器，「北仓入库」的对象和数组逐项匹配文档。可选对象默认关闭。 |
| 切换到「空明细」示例再切回来 | 数组先变为 `[]`。该示例省略的对象使用引用 schema 中的示例。切回后恢复两条库存明细，包括数量为 0 的第二条。 |
| 选择「库存 清单.csv」并预览 | 预览显示一个对象、一个数组和两个独立的同名文本标签。关闭预览时服务端请求次数为 0。 |
| 点击发送并打开「实际请求」 | 仅一次 `POST /inventory/import`，返回 `201 Created`。服务端核对两个 JSON 分段各一次、类型正确、无文件名，数组顺序和对象内容一致。两个文本标签顺序为「入库」「复核」。 |
| 校验文件 | 收到的文件名匹配，SHA-256 与原件均为 `d86de18525a636828b94aea2c2d1959ea520434457e7765a33627f8fbccc7f07`。 |

`npm run typecheck`、`npm run package` 和 `node scripts/http-openapi-multipart-json-smoke.mjs` 通过。同一打包版通过 `http-openapi-workspace-smoke.mjs` 回归，包括 Swagger 2.0 多文件引用、原有双附件上传、URL 编码表单及文档导出再导入。

[请求预览](assets/http-openapi-multipart-json/preview.png) · [实际请求](assets/http-openapi-multipart-json/sent.png)
