# 外部 PostgreSQL 客户端的连接复用、权限与撤销

2026-11-26，以 `f8f83ad` 打包 macOS arm64 工作台，通过 SSH 连接 Docker PostgreSQL 17 的 inventory 库。psql 17.11 与 Node.js 22.20.0、pg 8.23.1 在 Mac 上运行。一次批准，一次取得临时连接串。pg.Pool 直接使用该 URI，psql 使用同一 URI 拆出的 libpq 环境参数，密码没有进入命令行或验收文件。

## 连接与权限

批准读取 ops.orders 的 id、service_id、status 和 ops.services 的 id、name。订单表另有未获准读取的 phone 列。两种客户端使用同一条 SQL：

```sql
SELECT o.id, o.status, s.name
FROM ops.orders o JOIN ops.services s ON s.id=o.service_id
WHERE o.id=$1
```

- psql 在一个会话中用两个 `\bind` 分别绑定 42 和 43，返回「42 / 等待复核 / 运单服务」与「43 / 已完成 / 库存服务」。
- pg.Pool 释放并重新借出同一物理客户端，期间只触发一次 connect。用同一个命名预备语句更换参数，两次 JOIN 的列和值均正确。
- 每个客户端分别尝试读取 phone 和 UPDATE 状态，两次读与两次写均被拒。随后同一 pg 客户端继续执行获批的 JOIN 成功。管理员对比两行订单的全部字段及 xmin，在拒绝操作后和撤销后均与初始值一致。当前网关向 pg 返回通用 SQLSTATE 42000，错误消息分别说明权限拒绝和仅支持 SELECT。

## 有在途查询时撤销

保留一条已连接、无在途语句的 pg.Pool 客户端，借出第二条连接执行 SELECT。验收夹具通过 PostgreSQL advisory lock 让它稳定等待；管理员从 pg_stat_activity 和 pg_blocking_pids 确认 PID 139 已经在执行订单查询，并正被 PID 137 阻塞，随后才点击工作台的「撤销授权」。

从发起点击到观察到 PID 139 消失，本次为 **177 毫秒**。客户端的查询以连接中断结束，未收到结果。确认后端消失时，阻塞者仍持锁；工作台审计记为「授权已结束，查询已中断」。该耗时为一次端到端观测值。

| 撤销后检查 | 实测结果 |
| --- | --- |
| 原空闲客户端、原在途客户端分别再次查询 | 两者均报连接已失效 |
| 原连接池尝试新建连接；新 psql 进程用原凭据连接 | 两者均收到 connection refused |
| 临时角色 | 工作台显示已清理，管理员查 PostgreSQL 角色数为 0 |
| 工作台留档 | 逐条核对全部 5 次成功 JOIN 的参数及原始返回行。打开查询 #14 可以看到原 SQL、参数 42 和「42 / 等待复核 / 运单服务」 |

[实际客户端回包与审计记录](verification.json) · [撤销后的授权卡](revoked.png) · [撤销后查看 JOIN 原始结果](archived-join.png)

复跑：先运行 `npm run package`。将 REI_PSQL 指向支持 `\bind` 的 psql（本次使用 /opt/homebrew/opt/postgresql@17/bin/psql），运行 `node scripts/database-postgres-smoke.mjs --external-pg-clients`。可用 REI_PG_CLIENT_REPORT_DIR 将结果写入新目录。
