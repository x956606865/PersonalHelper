# API 项目环境管理验收

2026-11-25，macOS arm64 打包版。使用隔离配置、测试凭据和两个独立监听的本机 HTTP 服务，分别代表 QA 和预发布。

| 操作 | 实测结果 |
| --- | --- |
| 从项目设置复制 QA | 普通变量保留值、顺序和启用状态。项目 Bearer 鉴权引用的 `account` 和手动标记保密的 `privateValue` 均留空。保存副本后，原标签仍选中 QA，服务端请求数均为零。 |
| 在两个环境分别发送 `GET /orders` | 两个服务各收到一次请求，路径均为 `/orders`，各自收到对应的 Bearer Token，首次请求均未带 Cookie。 |
| 将副本从 Staging 改名为「预发布」 | 标签显示新名称，仍绑定原环境 ID，QA 与预发布各自保留自己的凭据。 |
| 删除前先取消 | 确认框列出「预发布订单」和「草稿」两个标签。取消后仍能找到预发布环境。 |
| 确认删除，再重开工作台 | 两个标签保留了相对路径和已编辑的绝对地址，均显示「请选择环境」。重开后绝对地址草稿仍在，重新选择 QA 后可以发送。QA 标签能预览正确地址。 |
| 核对存储和请求计数 | 预发布的 Cookie 已清除，QA 的 Cookie 和两条请求历史均保留。另一项目中 ID 和名称相同的环境仍在。最终两个服务各收到一次请求。 |

已通过类型检查和 374 项契约测试。已有的 Postman 环境导入导出脚本也在打包版通过，导入的新配置保留普通变量、清空凭据，填入新 Token 后请求到达 QA 一次。

[环境管理验收脚本](../../scripts/http-environment-manager-smoke.mjs) · [Postman 环境回归脚本](../../scripts/http-postman-environment-smoke.mjs)

![项目环境列表](assets/http-environment-manager/manager.png)

![复制环境时保留普通变量并清空凭据](assets/http-environment-manager/copy.png)

![删除前列出需要重选环境的标签](assets/http-environment-manager/delete.png)
