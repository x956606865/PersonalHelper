# 外部 PostgreSQL 客户端兼容性 · psycopg

2026-11-26，macOS arm64 打包版，Docker PostgreSQL 17，Python 3.10.12 和 psycopg 3.3.9。

同一份 Python 脚本先直连本机测试库，再将环境变量 `DATABASE_URL` 换成工作台通过 SSH 为远端 inventory 库签发的连接串。两边使用相同的测试数据，只授予订单号、状态和创建时间的读取权限。Python 使用默认事务及参数编码。

修复前，原生连接能完成两次查询。工作台连接可以登录，但首条带整数和日期时间参数的 SELECT 在执行前收到 SQLSTATE 42000。网关当时拒绝 Parse 消息中的参数类型列表，也只接受文本参数。

| 场景 | 打包版结果 |
| --- | --- |
| 同一连接查两单 | 一份授权，一个客户端会话，两次成功读取。订单 42 为待发货，577481 为已发货。 |
| 时间边界 | 按 UTC+08:00 传入左闭右开的区间。订单 42 命中起点，577481 命中终点前 1 微秒。两个完整结果集均与直连一致。 |
| 读取手机号 | 两边均返回 PostgreSQL 权限不足错误 42501。工作台留档中拒绝记录为 0 行，返回值及查询留档均无手机号原值。 |
| 查看留档 | 核对了两次查询的订单号、时间范围与返回行。微秒精度保留，参数绑定可在工作台直接阅读。 |

复测时，令 `REI_PSYCOPG_PYTHON` 指向已装 `psycopg[binary]==3.3.9` 的 Python，执行 `node scripts/database-postgres-smoke.mjs --psycopg`。构建和类型检查通过。已有打包版 `--external-pg-transactions --external-pg-cancel` 回归也通过，覆盖 psql、Node pg.Pool、只读事务、取消与撤销。

[查询留档截图](orders.png) · [直连与网关的实测结果](verification.json)
