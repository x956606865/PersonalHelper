# API 请求导入验收

macOS arm64 打包版，临时工作台配置、模拟钥匙串、本机 HTTP 服务。下列数据来自脚本生成的代表性样例。

| 来源 | 经过的入口 | 核对内容 |
| --- | --- | --- |
| OpenAPI 3.0.3 YAML | 文档 URL | 按文档地址解析相对服务器路径，读取同一文档内的参数引用。3 条请求中勾选 2 条，分别放入「业务接口 / 订单」和「业务接口 / 库存」。路径参数、查询参数、请求头和中文 JSON 示例均与原文一致。 |
| Swagger 2.0 JSON | 本地文件 | 按协议、主机、basePath 拼出完整 URL。 |
| Postman Collection | 粘贴 JSON | 保留两层目录、路径变量的值和原始 POST 正文。 |
| Apifox 项目 JSON | 粘贴 JSON | 从 apiCollection 读取方法、相对路径和 JSON 示例。 |
| Insomnia v4 和 v5 | 粘贴 JSON、YAML | 分别读取 resources 与 collection，识别目录和环境变量占位符。 |
| 浏览器 HAR | 粘贴 JSON | 导入捕获的请求和请求头，响应正文未出现在已保存请求中。 |
| YApi | 粘贴 JSON | 读取分类、路由和查询参数示例。 |
| HTTP 文件 | 粘贴 .http 格式文本 | 从两个请求段生成两条请求，解析文件变量。 |
| cURL | 粘贴命令 | 预览后存入请求库；既有「填入请求」入口单独验证。 |

## 请求计数与持久化

- 粘贴不支持的 JSON，显示格式提示，取消后已保存请求仍为 0。
- 读取在线文档触发 1 次文档 GET。预览不写请求库，导入十份样例共保存 12 条，排除的「归档订单」未保存。
- 正常退出并重开后，12 条已保存请求和退出前逐项一致。此时业务接口收到 0 次请求。
- 打开「查询订单详情」并手动发送，服务端只收到 1 次 GET，请求路径为 `/orders/42?view=full`，请求头 `X-Team: qa`，响应为 200，返回的 orderId 为 42。

## 范围

导入对象是 HTTP 请求及其分组。在线入口读取无需登录的 HTTP(S) 文档，单份文档最多 32 MiB。OpenAPI 引用支持当前文档内的 JSON Pointer。缺少服务器地址的本地接口定义使用 `{{baseUrl}}`。集合脚本、环境配置和响应历史不随请求迁移，文件上传需在工作台中重新选择文件。

## 复现与截图

运行 `npm run typecheck`、`npm run package`、`node scripts/http-import-smoke.mjs`。既有 cURL 草稿流程的回归脚本是 `node scripts/http-client-smoke.mjs`。

[按分组勾选请求](assets/http-import/preview.png) · [重开后手动发送](assets/http-import/sent.png)
