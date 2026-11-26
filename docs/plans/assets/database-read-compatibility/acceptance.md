# 临时连接的结构浏览与分析查询

2026-11-26，在 macOS 打包版中经 SSH 连接一次性 Docker PostgreSQL 17 的 `inventory` 库。MCP 申请一次权限，用户批准 `ops.orders.order_no` 和整张 `ops.shipping_events`。外部 psql 取得临时连接串后开始浏览。psql 14.18 和 17.11 均跑通此场景。

| 操作 | 实测结果 |
| --- | --- |
| 在 psql 运行 `\dt`，再对发现的两张表运行 `\d` | 能看到获准字段及类型，并从两端看到发货事件与订单号的外键。隐藏的手机号、内部账户表及其外键均未出现在输出里。 |
| 用 Node 的 pg.Pool 查询 `information_schema.tables` 和 `information_schema.columns`；在 MCP 用任务 ID 调用 `list_tables` 和 `describe_table` | 都能发现当前任务的可读范围。订单表只显示订单号，MCP 的发货事件描述包含指向该字段的外键。 |
| psql 和 MCP 执行相同的 CTE，用窗口函数取最新一条发货事件并左连接订单 | 两个入口均返回三行。订单 41 为 shipped，42 为 released，43 尚无发货事件。Node 的参数化分页查询用嵌套子查询和 `NOT EXISTS`，只找到订单 43。 |
| 在 Node 和 MCP 分别读取手机号、查询未授权表、尝试更新、含更新的 CTE、行锁和 advisory lock | 每项均遭拒绝，手机号原值未变。列权限错误列出订单表本次可读字段。最终仍只有最初的一条授权，追加申请为零。 |
| 在授权详情选择执行窗口查询的 psql 会话，查看留档结果 | 归档含原 SQL 和三条返回行，与客户端拿到的结果一致。[留档截图](./archived-result.png) |

此次验证覆盖普通表的 `\dt` 和 `\d`、获准列的类型与关联，以及上述查询写法。外部连接沿用原有的单次返回行数、大小和超时限制。

复测时先运行 `npm run package`，再运行 `node scripts/database-postgres-smoke.mjs --read-compatibility`。可用 `REI_PSQL` 指定本机的 psql 版本。[实测 SQL、目录输出和返回行](./verification.json)
