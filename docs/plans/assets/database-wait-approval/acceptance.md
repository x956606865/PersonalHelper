# 外部客户端等待数据库授权

2026-11-27，使用 macOS arm64 打包版、独立工作台配置、外部 MCP 客户端及 Node pg 实测。两台 Docker PostgreSQL 17 实例都使用连接名 QA、库名 inventory。订单库通过 SSH 隧道访问，库存库作为对照。

| 操作 | 客户端结果 | PostgreSQL 实测 |
| --- | --- | --- |
| 申请读取订单 QA，等待 30 秒 | 仅创建一笔申请。客户端在同一次 `access_status` 调用中等待。 | 两库读取测试表均为 0 次。 |
| 工作台批准 | 原调用返回 `active`。同一客户端领取临时连接串，读取环境标记得到 `ORDERS`。 | 订单库执行 1 次，库存库执行 0 次。 |
| 另一笔申请先等 1 秒 | 返回 `pending` 和原任务 ID，随后可以继续等待。 | 等待期间没有领取连接串。 |
| 工作台拒绝第二笔申请 | 等待返回 `denied`，客户端结束。再次等待已拒绝的申请会直接得到决定。 | 订单库累计仍为 1 次，库存库仍为 0 次。 |

服务端计数使用各自的 `pg_stat_statements`，按测试账号和测试表核对。外部客户端省略 `waitSeconds` 时仍立即读取状态；单次等待最多 45 秒。另用按表授权的已有角色场景复测了追加申请的批准与拒绝。

复测命令为 `npm run package`、`node scripts/database-postgres-smoke.mjs --wait-approval` 和 `node scripts/database-postgres-smoke.mjs --agent-scope-upgrade`。

[工具调用、查询计数和留档](verification.json) · [待审批截图](waiting.png) · [拒绝后截图](denied.png)
