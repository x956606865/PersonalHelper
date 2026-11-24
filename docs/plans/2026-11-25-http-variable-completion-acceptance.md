# 请求编辑器环境变量补全验收

在 macOS arm64 打包版中使用临时工作台配置和两个回环 HTTP 服务。商城与仓储各有一条「查详情」和一个 QA 环境，两边 QA 使用相同的环境 ID，但端口、测试凭据和业务变量各自独立。

| 操作 | 实测结果 |
| --- | --- |
| 商城 QA 的 URL 中输入 `{{ord`，按上下方向键，再按 Esc | 命中 `orderId` 和 `orderKey`。普通变量预览为 SO-73，鉴权使用的 orderKey 只显示名称。Esc 关闭候选，已输入的前缀和光标位置保留。 |
| 继续输入并按 Tab，再切到开发环境输入 `{{` | URL 填入字面引用 `{{orderKey}}`，焦点和光标留在引用末尾。开发环境只显示 devOnly。 |
| 切到仓储 QA，输入 `{{`，鼠标点 baseUrl | 显示 warehouseId，未出现商城的 orderId、停用变量或任何测试密钥值。点选后能继续编辑 URL。 |
| 在请求头和 JSON 字符串中补全 warehouseId，再编辑已有引用的中间位置 | 两处都保留完整引用。替换后的 JSON 保留中文、引号和后续字段，光标紧随右花括号。 |
| 在其他标签的 WebSocket 地址、纯文本、URL 编码表单、multipart 文本值中分别按 Tab | 各字段填入完整的 `{{warehouseId}}`，HTTP 服务请求数均为零。 |
| 回到「查详情」发送一次 | 商城收到 0 次，仓储收到 1 次 POST /orders。鉴权请求头使用仓储测试凭据，X-Warehouse 和 JSON 的 id 均为 WH-42，中文字段原样到达。 |

类型检查和 374 项契约测试通过。既有打包版 JSON 正文回归也通过，覆盖格式化、长整数、中文、错误定位和发送结果。

[打包版验收脚本](../../scripts/http-variable-completion-smoke.mjs) · [商城 URL 候选](assets/http-variable-completion/commerce-url.png) · [仓储 JSON 候选](assets/http-variable-completion/warehouse-json.png)
