# 临时授权总览验收

2026-11-26 使用 macOS 打包版和两个独立的 Docker PostgreSQL 实例验收。本机开发库直连，远端预发布库经 SSH 连接，两边的数据库都叫 `inventory`。

| 操作 | 实测结果 |
| --- | --- |
| 本机手动签发整表只读权限，远端通过 MCP 申请 `ops."Service checks"` 的 `id`、`origin` 两列 | 外部 Node pg 客户端在本机查到 `LOCAL`，MCP 在远端用同一条 SQL 查到 `REMOTE`。 |
| 分别撤销授权，另拒绝一条 MCP 申请，停止 MCP，选中本机连接后打开总览 | 列表显示三条记录。按用途搜索「预发布」只命中远端，清空搜索后选择「待清理」只留下两条已撤销的授权。 |
| 从总览打开远端授权，核对列范围后点击「清理角色」 | 在两台数据库分别查询 `pg_roles`，本机临时角色数保持为 1，远端从 1 变为 0。返回列表后「待清理」筛选仍生效，只显示本机记录。 |
| 分别查看两条授权的 SQL 和留档结果 | 远端详情显示「已清理」，可读回 `REMOTE`。本机详情显示「待清理」，可读回 `LOCAL`。 |

复测命令为 `npm run package` 和 `node scripts/database-postgres-smoke.mjs --grant-overview`。

[核对数据](./verification.json) · [待清理列表](./pending.png) · [远端留档](./remote-archive.png) · [本机留档](./local-archive.png)
