# 客户端重连后找回有效数据库授权

2026-11-27，使用 macOS arm64 打包版、两个 Docker PostgreSQL 17 实例和一个 SSH 跳板。订单与库存项目各有名为 QA 的 inventory 数据库。订单 QA 经 SSH 返回 REMOTE，库存 QA 直连返回 LOCAL。「本地脚本」与「桌面助手」使用同一个 MCP 地址和独立 Token。

1. 第一个 Node 进程以「本地脚本」身份查找订单 QA，申请「核对订单 QA 的服务来源」。它在待审批时查询有效授权，得到空列表，然后退出。工作台留有一张审批卡。
2. 在工作台批准这张卡。第二个 Node 进程只从标准输入收到原 MCP 配置，凭项目「订单」、连接名 QA、数据库 inventory 和用途片段「服务来源」调用 `list_active_grants`，得到原申请的 ID。随后调用 `get_readonly_connection`，用 pg 执行一次参数化 SELECT，返回 REMOTE。工作台中的授权 ID、到期时间和审批卡数量均与批准时一致。
3. 「桌面助手」分别按相同条件和无条件查询，均得到空列表。把真实申请 ID 直接交给它领取连接串，也被拒绝。对「本地脚本」逐一替换项目、连接名、数据库或用途，均无匹配。
4. 在工作台打开原授权的查询记录，核对来源、SQL、参数与留档原值。撤销这笔授权后，「本地脚本」的有效授权列表为空。

复测命令为 `npm run package`，随后执行 `node scripts/database-postgres-smoke.mjs --recover-grants`。类型检查及打包版基础连接回归均通过。

[实际进程与工具调用](verification.json) · [脚本退出后的审批卡](approval.png) · [重连后的查询留档](query.png)
