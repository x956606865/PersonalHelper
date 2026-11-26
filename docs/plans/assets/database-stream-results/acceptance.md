# 临时 PostgreSQL 连接分批读取验收

2026-11-26，macOS Apple Silicon 打包版。工作台通过 SSH 连接一次性 Docker PostgreSQL 17 的 inventory 库。为 ops.batch_orders 签发一次只读授权，两种客户端共用同一条临时连接串。

| 实测 | 结果 |
| --- | --- |
| psql 普通 SELECT | 将输出逐行与 1 至 2500 比对，顺序和值全部一致。pg_stat_statements 记录 1 次执行，返回 2500 行。 |
| Node pg-cursor | 每批取 200 行，第三批后关闭游标。三批与 1 至 600 逐行相符。两次目标查询的服务端累计统计为 2 次、3100 行。 |
| 连接复用 | 在同一个 Node 客户端执行参数化点查，返回 2499。留档中的会话 ID 与刚关闭的游标相同。 |
| 重开工作台 | 完整查询显示 2500 行，提前关闭的查询显示「已取消 · 600 行」。分页读回两份留档的全部数据并逐行核对。取消记录最后一页为 501–600。回查后服务端目标 SQL 的执行次数仍为 2。 |

打包版脚本为 `node scripts/database-postgres-smoke.mjs --stream-results`。另用 `--external-pg-transactions --external-pg-cancel` 回归 psql 参数绑定、连接池 JOIN、只读事务、查询取消和撤销授权。未授权列与写入仍被拒绝。

[完整查询截图](psql-2500.png) · [关闭游标后的最后一页](cursor-600.png) · [逐项核对记录](verification.json)
