# 签发前预览账号读取范围

2026-11-26 使用 macOS 打包版、Docker PostgreSQL 17 和 SSH 跳板验收。预发布库为 `inventory`，已有只读账号为 `browser`。AI 审批使用真实 MCP 客户端发起申请。

| 核对项 | 实测结果 |
| --- | --- |
| 手动签发与 AI 审批 | 两处默认收起。展开后都显示订单表 `ops.orders` 的 `order_no`、`status` 和视图 `ops.shipment_summary` 的 `status`、`orders`。未获授权的手机号字段不可见。 |
| 收回视图权限 | 分别在两个入口展开后由管理员收回视图权限，再点刷新。两处均只剩订单表及两个可读字段。 |
| 查询与授权 | PostgreSQL 的 `pg_stat_statements` 记录了四次权限查询，对应两次展开、两次刷新，其余语句仅检查连接和系统目录。订单数据查询为零。手动预览后授权记录为零，审批预览后唯一申请仍待审批，MCP 客户端无法领取连接串或取得目录。 |

运行 `node scripts/database-postgres-smoke.mjs --account-scope-preview` 可复测。

[手动签发](manual.png) · [AI 审批](approval.png) · [刷新后](refreshed.png) · [服务端实际 SQL 与核对结果](verification.json)
