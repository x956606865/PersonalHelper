# 从 JSON 响应保存环境变量

在 macOS arm64 打包版中，用两个独立的回环服务分别模拟 QA 和本机。本机预先保存 `deploymentId=local-17`。QA 先打开「查询部署」标签，填写 `{{baseUrl}}/deployments/{{deploymentId}}`，再从「创建部署」标签发送一次 POST，返回 `201 Created` 和 `data.id = "qa-73"`。

| 操作 | 实测结果 |
| --- | --- |
| 在 `data.id` 旁选择「存为环境变量」，填写 `deploymentId` 后按 Esc | 对话框关闭；原查询标签仍缺少变量，发送按钮不可用。 |
| 再次打开并保存 | 对话框显示 QA、`data.id` 和 `qa-73`。原查询标签立即可以发送，URL 草稿保留变量占位符。此时两个服务共收到一次创建请求，详情查询为零次。 |
| 在查询标签点发送 | 仅 QA 收到一次 `GET /deployments/qa-73`，返回 200。 |
| 将同一标签切换到本机，再点发送 | 切换时累计请求次数保持为两次。点发送后本机收到一次 `GET /deployments/local-17`，返回 200。 |
| 读回环境配置 | QA 的 `deploymentId` 为 `qa-73`，本机的同名变量为 `local-17`。 |

复现命令为 `npm run package` 和 `node scripts/http-response-variable-smoke.mjs`。另已通过 `npm run typecheck`，并核对了嵌套数组路径、含转义字符的字符串和大整数 ID 的提取结果。

[字段操作](assets/http-response-variable/field-action.png) · [保存变量](assets/http-response-variable/save-field.png) · [QA 查询](assets/http-response-variable/qa-detail.png) · [本机查询](assets/http-response-variable/local-detail.png)
