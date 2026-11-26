# 外部客户端重连后继续等待原审批

在 macOS arm64 打包版上使用隔离配置、Docker PostgreSQL 17 和 SSH 跳板验收。订单和库存项目各有一个名为 QA 的 inventory 库，订单 QA 走 SSH。验收使用实际 MCP HTTP 请求和 Node pg 连接。

- 「本地脚本」申请读取订单 QA 后退出。工作台保留原审批卡。第二个 Node 进程只通过标准输入收到同一份 MCP 配置；项目与用途是查询条件，旧申请 ID 和 PostgreSQL 连接串均未传给它。
- 重开的脚本调用 `list_pending_requests`，用项目「订单」和用途片段「服务来源」找回原 ID。替换项目或用途均查不到。批准前领取只读连接串被拒。脚本在同一个 ID 上等待一秒得到 pending，随后发起 45 秒等待。
- 「桌面助手」使用独立 Token，无条件列举及同条件搜索均返回空列表。直接用原 ID 查询状态也被拒。此时工作台仍只有原来的待审批卡。
- 在工作台点击一次「批准使用账号」。正在等待的调用返回同一 ID 的 active 状态。脚本此时领取连接串，通过 pg 执行一条参数化 SELECT，读到订单 QA 的 REMOTE。待审批列表中该请求消失，工作台共有一笔授权，其下能查看 SQL 和留档原值。

复测时运行 `npm run package`，随后执行 `node scripts/database-postgres-smoke.mjs --resume-approval`。

[进程、申请 ID 与查询核对结果](verification.json) · [重连后的待审批卡](waiting.png) · [原授权的查询记录](result.png)
