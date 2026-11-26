# 外部 PostgreSQL 临时连接的只读事务验收

2026-11-26。在 macOS arm64 打包版选中通过 SSH 连接的 Docker PostgreSQL 库 `inventory`。psql 17.11 和 Node 22.20.0 的 pg 8.23.1 共用工作台签发的临时连接串。另用独立的管理员连接修改测试数据和查看服务端会话。

| 场景 | 实际结果 |
| --- | --- |
| 可重复读 | 从池中借出一个客户端，开启 `BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY`。第一次读订单 42 得到「等待复核」。管理员改为「已发货」并提交，同池另一连接立即读到新值。原事务第二次读取仍是「等待复核」，服务端 PID 与第一次相同。提交后原连接读到「已发货」。 |
| 拒绝写入后恢复 | psql 在事务中执行 UPDATE 收到 42000，随后 SELECT 收到 25P02。ROLLBACK 返回 00000，同一 psql 会话再次 SELECT 成功。核对原值和行版本，均与管理员更新后相同。 |
| 列权限与失败事务 | pg 查询未批准的手机号列时收到拒绝，服务端释放该事务的后端。下一次读取收到 25P02，此时发送 COMMIT 得到 ROLLBACK，随后可继续读取订单状态。显式申请 READ WRITE 也被拒绝。 |
| 撤销 | 同时保留一个空闲事务和一个阻塞中的查询。点击撤销后，阻塞源仍持锁，慢查询对应的后端已退出。旧连接、重新连接的 pg 和 psql 均无法再查，测试授权的数据库角色和后端已清理。 |
| 审计与历史结果 | 工作台展示事务的处理结果，失败后被拦下的查询也有记录。撤销后打开历史 JOIN 的结果，仍然得到订单 42 当时的「等待复核」和「运单服务」。 |

## 复现

安装本机 psql，启动 Docker 后在仓库根目录运行。把 `REI_PSQL` 设为本机 psql 的实际路径。

```sh
npm run typecheck
npm run package
REI_PSQL=/opt/homebrew/opt/postgresql@17/bin/psql node scripts/database-postgres-smoke.mjs --external-pg-transactions
```

[客户端回包与审计记录](verification.json) · [事务回滚截图](transactions.png) · [撤销截图](revoked.png) · [撤销后查看原结果](archived-join.png)
