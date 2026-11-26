# 从工作台取消外部客户端查询

2026-11-26 在 macOS 打包版中，经 SSH 连接 Docker PostgreSQL 的 `inventory` 库。手动签发只读连接串，让 `psql` 与 Node `pg.Pool` 共用，并用独立事务锁住测试表。

| 操作 | 实测结果 |
| --- | --- |
| 两个客户端分别查询被锁的表 | 数据库中有两条查询等锁。面板分别显示 SQL 和「取消查询」。[同时等锁](./both-running.png) |
| 只点击「订单查询池」的取消按钮 | 连接池收到 SQLSTATE `57014`，回到空闲。数据库中仍有一条查询等锁，对应原来的 `psql`。[取消后](./one-cancelled.png) |
| 在原连接池会话再次执行相同 SQL，重放第一次取消的请求 | 工作台返回查询已结束。新的执行继续等锁，释放锁后返回 `REMOTE`，原 `psql` 查询也成功完成。 |
| 在查询刚结束、列表尚未刷新时点击旧按钮 | 面板显示「查询已结束」。验收仅在这一步暂停界面的轮询时钟，以稳定复现点击时机。[提示截图](./finished.png) |
| 在两个原连接上继续读，并核对授权详情的查询记录 | 两边均读回 `REMOTE`，会话 ID 和连接时间均保持原值。审计仅一条「已取消」，记录「工作台已取消查询」。[审计截图](./audit.png) |

复测时运行 `npm run package`，随后运行 `node scripts/database-postgres-smoke.mjs --panel-cancel`。[实测数据](./verification.json)
