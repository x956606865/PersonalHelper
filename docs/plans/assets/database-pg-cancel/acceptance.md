# 外部 PostgreSQL 客户端取消当前查询

2026-11-26，在 macOS arm64 打包版中通过 SSH 连接 Docker PostgreSQL 的 `inventory`。工作台批准一次订单和服务表的列级读取权限，交互式 psql 17.11 和 Node pg.Pool 共用生成的临时连接串。

独立管理员事务持有测试锁。psql 查询订单 42，验收脚本先从服务端确认该查询正在等待这把锁，再通过伪终端输入 Ctrl+C。Node 使用同一个已借出的客户端，在取消前后查询服务表。

| psql 场景 | 客户端结果 | 服务端核对 | 后续读取 |
| --- | --- | --- | --- |
| 普通查询 | SQLSTATE `57014` | 从按键到确认 PID 145 退出共 143 ms，此时 PID 136 仍持锁 | 原 psql 会话直接读到「运单服务」 |
| 显式事务 | SQLSTATE `57014` | 从按键到确认 PID 170 退出共 147 ms，PID 136 仍持锁 | 后续 SELECT 收到 `25P02`，原会话 ROLLBACK 后读到「运单服务」 |

两轮中，psql 的协议会话 ID 始终为 1105561891。Node 连接的会话 ID 始终为 1276063443，四次读取均成功。工作台记录两条「已取消」，各自保留原 SQL、耗时和执行角色，返回行数均为零。另行撤销整个授权时，两条旧连接和新连接均被拒绝，之前的成功结果仍可查看。

## 复现

```sh
npm run typecheck
npm run package
REI_PSQL=/opt/homebrew/opt/postgresql@17/bin/psql node scripts/database-postgres-smoke.mjs --external-pg-cancel
```

[实际回包与审计记录](verification.json) · [取消记录截图](cancelled.png) · [撤销后的历史结果](archived-join.png) · [授权撤销截图](revoked.png)
