# 从 OpenAPI 生成 JSON 请求体草稿

在 macOS arm64 打包版中使用独立配置，导入没有正文示例的「创建订单」接口。测试服务监听本机随机端口，逐次记录方法、路径、Content-Type 和收到的原始正文。[打包版验收脚本](../../scripts/http-openapi-body-smoke.mjs)

| 操作 | 实测结果 |
| --- | --- |
| 从空正文打开生成器 | 必填的 `items` 包含一个元素，`sku` 为空字符串，`quantity` 使用文档默认值 1。服务端只读字段 `id` 和可选对象 `delivery` 均未写入。 |
| 在已有正文上预览 | Esc 退出后，手写草稿的内容和空格保持原样。确认替换后点击「撤销填入」，也能还原原文。 |
| 更新定义并重开 | 只给 `delivery.speed` 增加枚举值 `pickup`，重导入显示「更新」，保留手写草稿。正常退出重开，再导入同一份文档显示「跳过」。 |
| 选择字段并发送 | 勾选 `delivery`、选择 `pickup`，预览与填入的 JSON 一致。编辑为 `sku = TS-42`、`quantity = 3` 后，请求数仍为 0。点发送后仅收到一次 `POST /orders`，类型为 `application/json`，原始正文与编辑器逐字一致，返回 201。 |

类型检查、macOS 打包和 374 项契约测试通过。生成器支持嵌套对象、数组和标量枚举；组合类型或递归引用会在导入预览中提示手动填写。

[字段与 JSON 预览](assets/http-openapi-body/preview.png) · [编辑后发送的结果](assets/http-openapi-body/sent.png)
