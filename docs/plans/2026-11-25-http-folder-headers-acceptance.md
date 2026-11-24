# HTTP 文件夹公共请求头验收

在 macOS arm64 打包版使用临时配置和两个独立的本地 HTTP 服务，分别模拟本机和 QA。服务端记录原始请求头的每一次出现，并回显请求序号。

在「订单 → 公共请求头」设置 `X-Tenant-ID: {{tenantId}}` 和 `Accept-Language: zh-CN`。同一文件夹填写大小写不同的重复名称时，保存按钮禁用。「订单 / 报表」单独配置小写的 `accept-language: en-US`。打开「查订单」切换环境，发送前即可在请求头页看到文件夹、变量和当前租户值。

| 次序 | 环境 | 接口及操作 | 收到的租户头 | 收到的语言 |
| --- | --- | --- | --- | --- |
| 1 | 本机 | 查订单，继承 | 1 个，local-tenant | zh-CN |
| 2 | QA | 查订单，继承 | 1 个，qa-tenant | zh-CN |
| 3 | QA | 导出订单，在请求里用小写名称覆盖 | 1 个，report-tenant | en-US |
| 4 | QA | 导出订单，停用、保存并退出重开 | 0 个 | en-US |
| 5 | QA | 切回查订单 | 1 个，qa-tenant | zh-CN |
| 6 | QA | 导出订单，恢复继承 | 1 个，qa-tenant | en-US |

覆盖后光标进入值输入框。重开后仍能看到已停用的覆盖值。复制查订单的 cURL 后核对只有一个租户头，导出的 Postman 集合在查订单保留变量引用，在导出订单保留停用状态。配置、复制和导出均未产生 HTTP 请求。

类型检查、打包、旧文件夹数据库迁移、Bearer 和 API Key 鉴权回归通过。

[打包版验收脚本](../../scripts/http-folder-headers-smoke.mjs) · [文件夹设置](assets/http-folder-headers/folder-settings.png) · [请求继承](assets/http-folder-headers/inherited.png) · [单次请求覆盖](assets/http-folder-headers/override.png)
