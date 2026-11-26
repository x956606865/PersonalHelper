# 从工作台签发临时只读连接

2026-11-26，macOS arm64 打包版通过 SSH 访问 Docker PostgreSQL 中的远端预发布库 `inventory`。外部客户端是独立于工作台进程的 Node 脚本，使用 `pg.Client`。

1. 在数据库页选中远端预发布库，打开「临时只读连接」，点击「创建临时连接」。填入用途「核对 QA 订单状态」，仅勾选 `ops.orders` 的 `order_no` 和 `status`，有效期选 1 小时。签发前数据库内临时角色数为 0。
2. 点击「签发只读连接」后，临时角色数为 1，记录的到期时间与签发时间相差 60 分钟。本地 MCP 始终未启用。从授权卡复制连接串，关闭面板后用外部脚本连接本机回环地址。
3. 参数化查询订单 42 返回「等待发货」。读取 `phone` 和执行 `SELECT *` 均收到 PostgreSQL 的权限错误，两个请求均返回零行。
4. 重新打开面板并撤销授权。原客户端断开，同一连接串发起的新连接被拒绝，服务端临时角色数回到 0。历史中能看到两次拒绝的 SQL，也能查看成功查询的参数和原始结果。截图和核对记录未写入临时连接串。

同一打包版还通过了原 MCP 入口的外部客户端回归，覆盖参数化 JOIN、可重复读事务、拒绝写入后的回滚恢复以及撤销正在查询和空闲的连接。本次手动签发场景核对了到期时间，实际断连使用手动撤销触发。

## 复现

```sh
npm run typecheck
npm run package
node scripts/database-postgres-smoke.mjs --manual-readonly
```

[签发范围](scope.png) · [授权卡](issued.png) · [撤销后回查原始结果](archive.png) · [脚本验证结果](verification.json)
