# 按文件夹导出 Postman Collection v2.1

2026-11-25，在 macOS arm64 的 Rei 工作台 0.0.19 打包版通过。来源配置和接收配置分别启动，使用不同的随机测试 Token。接收配置启动时，请求、文件夹、环境和发送历史均为零。

| 操作 | 核对结果 | 业务接口累计请求数 |
| --- | --- | ---: |
| 从「业务 / 订单」的菜单导出，再选择保存位置 | 取消时未生成文件。保存后有「订单状态」和「查询 / 订单列表」，保留空子目录「归档」和上级「业务」的 Bearer 鉴权。同级「库存」未导出。 | 0 |
| 在全新配置导入实际生成的文件 | 恢复目录层级和两个命名示例。核对默认请求、路径参数、停用行、示例正文和重复的查询参数。未配置的环境变量保留引用。 | 0 |
| 依次选择「待付款」「已完成」，打开静态响应 | 路径参数分别为 17 和 42。「已完成」保存的响应为 202 Accepted，响应头为 X-Source = archive，中文正文和换行保留。「待付款」没有附带响应。 | 0 |
| 在接收配置填写新 Token，点「发送」 | 服务端确认 Bearer 使用新 Token，收到一次 POST /orders/42?status=completed&tag=one&tag=two，请求头 X-Team = archive，JSON 正文与「已完成」逐字一致。实际响应为 200 OK。 | 1 |

导出文件中未出现来源环境的 Token 或本机服务地址。鉴权和静态响应中的 Token 都为 `{{orderToken}}`。使用 Ajv 对实际文件执行了 [Postman 官方 v2.1 Draft-07 Schema](https://schema.postman.com/collection/json/v2.1.0/draft-07/collection.json) 校验，通过。

## 复现

运行 `npm run package`，再运行 `node scripts/http-postman-export-smoke.mjs`。脚本通过应用的存储接口准备来源数据，用文件夹菜单导出、文件导入入口读回。自动化代选系统保存框的目标路径，文件由打包版写出。两套临时配置和本地服务在结束后清理。

类型检查通过。另用打包版复跑原有的 `http-examples-smoke.mjs` 和 `http-import-smoke.mjs`，覆盖已有示例，以及十种导入场景。

[实际导出的 Collection](assets/http-postman-export/orders.postman_collection.json) · [导出菜单](assets/http-postman-export/folder-menu.png) · [导入预览](assets/http-postman-export/import-preview.png) · [静态响应](assets/http-postman-export/static-response.png) · [发送结果](assets/http-postman-export/sent.png)
