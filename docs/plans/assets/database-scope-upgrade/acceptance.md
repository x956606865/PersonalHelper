# 数据库 MCP 同一任务从排查转为修复

2026-11-26 在 macOS arm64 打包版运行 `node scripts/database-postgres-smoke.mjs --agent-scope-upgrade`。测试使用独立配置、Docker PostgreSQL 17 和 SSH 跳板，由脚本作为外部 MCP 客户端发起工具调用，通过工作台审批，以独立 PostgreSQL 连接核对行版本和更新次数。

| 操作 | 实测结果 |
| --- | --- |
| 只读排查订单 42 | 原任务获准读取 orders 和 payments。订单为 pending，付款为 paid。 |
| 第一次申请升级 orders，点击拒绝 | 审批前和拒绝后均无法提议更新；原有读取仍可用，订单行版本未变。尝试升级禁止写入的 payments 也被拒绝。 |
| 再次申请并批准升级 | 角色名、任务 ID 和到期时间保持一致。orders 获准提议更新，payments 仍为只读。角色没有 PostgreSQL UPDATE 列权限，订单行版本未变。 |
| 审阅单行修改 | 卡片展示 orders 的主键 42、pending → ready、SQL 和绑定参数。第一次拒绝后行版本未变；第二次批准后订单 42 为 ready，订单 43 和付款记录保持原值。 |
| 核对更新次数 | 服务端 pg_stat_user_tables 记录 orders 更新 1 次。原任务的审批记录包含升级拒绝、升级批准和一次已提交的更新。 |

[权限升级审批](upgrade.png) · [单行更新审批](update.png)

类型检查和打包通过。本轮验证覆盖外部 MCP 调用、工作台界面和实际数据库操作，未做模型盲测。
