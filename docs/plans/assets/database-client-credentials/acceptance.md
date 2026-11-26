# 同一 MCP 地址的独立客户端凭据

2026-11-27，在 macOS arm64 打包版上通过真实 MCP HTTP 客户端和 Node pg 客户端验收。使用隔离的工作台配置、两个 Docker PostgreSQL 17 实例，以及通往订单项目 QA 库的 SSH 隧道。运行方式为先执行 `npm run package`，再执行 `node scripts/database-postgres-smoke.mjs --client-credentials`。

| 核对项 | 实测结果 |
| --- | --- |
| 升级已有配置 | 原 MCP 地址和 Token 迁移到「默认客户端」后仍可使用。 |
| 签发与审批 | 从工作台为「桌面助手」和「本地脚本」分别复制配置。两份配置使用相同地址、不同 Token。两个客户端使用相同 SDK 名、相同申请用途，两张审批卡都显示订单 / QA / inventory，并各自显示正确的客户端名。 |
| 授权归属 | 「本地脚本」用桌面助手的任务 ID 领取连接串时被拒绝。分别获批后，两者用自己的临时连接串执行同一条参数化查询，均读到 REMOTE。 |
| 单独停用 | 停用「本地脚本」后，旧 Token 请求返回 HTTP 403。已打开的 PostgreSQL 会话收到断开事件，旧连接串重连失败。 |
| 其他客户端 | 「桌面助手」沿用原 Token 查看授权状态，并在同一个 PostgreSQL 会话用参数 2 再查一次，返回 REMOTE。两次查询的会话 ID 完全相同。 |
| 查询留档 | 两个 PostgreSQL 客户端均自报 same-pg-name。打开各自的查询记录，可以看到签发时的 MCP 客户端名、SQL、参数和原结果。桌面助手有两条成功记录，本地脚本有一条。 |
| 工作台重开 | 再次启用同一个地址，本地脚本的原 Token 仍返回 403，桌面助手的原 Token 能列出订单 QA 库。 |

[逐项断言与查询记录](verification.json) · [客户端管理](clients.png) · [桌面助手审批卡](desktop-approval.png) · [本地脚本审批卡](script-approval.png) · [桌面助手查询记录](desktop-history.png) · [本地脚本查询记录](script-history.png)
