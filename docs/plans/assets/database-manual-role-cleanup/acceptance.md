# 数据库角色由用户手动清理

2026-11-26，macOS arm64 打包版通过一次性 Docker SSH 跳板连接 PostgreSQL 的 `inventory`。手动签发的角色只允许读取 `ops.orders` 的 `order_no` 和 `status`。

| 操作 | 客户端与工作台 | PostgreSQL 角色数 |
| --- | --- | --- |
| 签发并查询 | 外部 Node 脚本读取订单 42，得到「等待发货」 | 1 |
| 中断跳板上已建立的 SSH 会话 | 客户端断开，旧连接串无法重连，授权卡显示「已撤销」和「待清理」 | 1 |
| 通过同一 SSH 跳板重新启用 MCP | 远端数据库可达，原角色仍在。停止 MCP 后重新打开授权卡，仍可选择「清理角色」 | 1 |
| 用户点击原授权卡的「清理角色」 | 卡片显示「已清理」，查询记录仍可回看原 SQL、参数和订单状态 | 0 |

MCP 签发入口也使用了打包版回归。手动撤销会中断等锁查询，角色保留到点击清理；到期分支通过在隔离进程中推进时间触发，核对到期后角色存在、点击清理后删除。另一个有效授权在工作台正常退出后仍可在 PostgreSQL 中查到对应角色。

[待用户清理](pending.png) · [点击后已清理](cleaned.png) · [历史结果](archive.png) · [外部脚本核对记录](verification.json)

## 复现

```sh
npm run package
node scripts/database-postgres-smoke.mjs --manual-role-cleanup
node scripts/database-postgres-smoke.mjs --agent-access
```
