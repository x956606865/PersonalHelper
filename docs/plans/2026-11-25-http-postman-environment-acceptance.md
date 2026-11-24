# Postman 环境文件导入与导出

2026-11-25，macOS arm64，Rei 工作台 0.0.19 打包版。用两个隔离配置模拟交付方和接收方，两个独立回环服务分别计数本机和 QA 流量。

| 操作 | 核对结果 | 本机 / QA 累计请求 |
| --- | --- | --- |
| 导出 QA 环境和订单 Collection | 取消保存未生成文件。实际环境文件保留 QA 地址、中文地区值、变量顺序和停用状态。orderToken 和用于 API Key 鉴权的 client 均配置为 secret，导出值为空。扫描文件未发现两枚测试凭据，来源环境仍保有原值。 | 0 / 0 |
| 在全新配置预览并导入 | 误选 Collection 时提示文件格式不符。另用含有明文 secret 的外部格式样本核对，预览时已清空，取消没有新增环境。导入实际生成的 QA 文件后创建新环境 ID。重复导入时预填 QA (2)，取消后原环境仍选中。 | 0 / 0 |
| 导入订单集合，打开「查订单」 | 磁盘上的 QA 地址正确，orderToken 留空并标为保密。界面提示缺少 orderToken，发送按钮禁用。填写新 Token 后，引用停用的 legacy 变量也会提示缺失。 | 0 / 0 |
| 恢复订单 URL，退出再打开，点发送 | 重开仍选中 QA。只有 QA 收到一次 GET /orders，地区参数解码为「华东」，服务端校验新 Bearer Token 后返回 200 OK。历史只有一条。 | 0 / 1 |

系统保存框由脚本代选目标文件，打包版负责序列化、写盘和读回。环境文件使用 Postman 的环境作用域和变量格式。格式参考 [Postman 环境导出文档](https://learning.postman.com/docs/getting-started/importing-and-exporting/exporting-data/)。

运行 `npm run package` 后执行 `node scripts/http-postman-environment-smoke.mjs`。类型检查及现有的环境切换、Postman Collection 导出导回打包版回归均通过。环境切换回归改为从「原文」读取 JSON，以免把格式化视图里的操作按钮当作响应内容。

[验收脚本](../../scripts/http-postman-environment-smoke.mjs) · [导入预览](assets/http-postman-environment/import-preview.png) · [QA 响应](assets/http-postman-environment/qa-response.png)
