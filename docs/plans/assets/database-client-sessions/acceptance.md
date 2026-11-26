# 临时连接的客户端会话验收

2026-11-26 在 macOS 打包版中，通过 SSH 连接 Docker 的 PostgreSQL `inventory` 库，对 `ops."Service checks"` 手动签发一条只读连接。整个过程保持授权详情打开，观察列表自动更新。

| 操作 | 实测结果 |
| --- | --- |
| 用未设置 `application_name` 的客户端连接，再正常退出 | 名称显示「未提供」，退出后连接数回到 0。 |
| 用同一条连接串启动 `psql` 和 Node `pg.Pool`（名称「订单查询池」），让两个客户端保持空闲 | 列表显示 2 个连接、各自的连接时间和空闲状态。 |
| 在管理员事务中锁定测试表，从连接池查询服务来源 | PostgreSQL 确认查询正在等锁。面板中只有「订单查询池」显示「查询中」及提交的 SQL，`psql` 仍为空闲。[运行画面](./running.png) |
| 从 Node 客户端取消查询，随后释放锁 | 查询返回 SQLSTATE `57014`。连接池回到空闲，当前 SQL 消失，两个会话的连接时间不变，原连接各自再次读到 `REMOTE`。取消状态进入查询记录。[取消后画面](./idle.png) |
| 在授权详情中撤销授权 | Node 连接断开，原 `psql` 再次查询时报告连接已关闭。面板显示 0 个连接，查询记录仍可见。数据库中的临时角色数为 1，详情显示「待清理」。[撤销后画面](./revoked.png) |

复测时依次运行 `npm run package` 和 `node scripts/database-postgres-smoke.mjs --client-sessions`。[实测数据](./verification.json)
