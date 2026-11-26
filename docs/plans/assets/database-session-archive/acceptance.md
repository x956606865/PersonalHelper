# 按客户端会话回查 SQL 留档

2026-11-26 使用 macOS 打包版，经 SSH 连接 Docker PostgreSQL 17 的 `inventory` 库。在同一条临时只读连接串上，psql 17.11 通过 `\bind` 绑定参数，Node 的 `pg.Pool` 通过参数数组绑定参数。三个会话执行的 SQL 原文相同。

```sql
SELECT order_no,status FROM ops.archive_orders WHERE order_no=$1
```

| 客户端会话 | 绑定参数 | 重开工作台后读回的原始结果 |
| --- | --- | --- |
| psql · 0eba117c | 577481 | [577481，待放行](./order-577481.png) |
| 订单查询池 · 33354d53 | 577482 | [577482，已发货](./order-577482.png) |
| psql · a78de890 | 577483 | [577483，已签收](./order-577483.png) |

三个连接均已断开。管理员在回查前将三条订单的状态更新为「回查前已更新」。工作台退出重开后，授权详情显示 0 个当前连接。每次选择一个历史会话，只出现对应的业务查询、参数和留档行；切回「全部会话」可见三次查询。

管理员通过 `pg_stat_statements` 独立核对目标 SELECT 的执行次数。查询前为 0，三个会话查询后为 3，工作台重开后和逐条查看留档后均为 3。统计视图仅供测试管理员读取。[实测数据](./verification.json)

复测时先运行 `npm run package`，再运行 `REI_PSQL=/opt/homebrew/opt/postgresql@17/bin/psql node scripts/database-postgres-smoke.mjs --session-archive`。
