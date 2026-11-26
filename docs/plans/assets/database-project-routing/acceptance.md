# 单一 MCP 按项目选择数据库

2026-11-27，在 macOS arm64 打包版创建两条均名为 QA 的连接，库名均为 inventory。库存使用直连，订单经过 SSH 跳板。两个 Docker PostgreSQL 17 实例各有一张 ops.environment_marker 表，分别存放 INVENTORY_QA 和 ORDERS_QA。

同一个外部 MCP 客户端连接到工作台，用本机真实模型 qwen3.8mlx 开两段独立对话。客户端约定“查库”表示读取标记表，项目匹配与歧义处理使用工作台实际提供的工具说明。客户端没有预填目标连接 ID。

| 用户原话 | 实际工具行为 | 订单 / 库存业务查询次数 |
| --- | --- | --- |
| 查订单项目的 QA 库 | 模型先按“订单项目”精确过滤，没有命中，再列出 QA，从两个项目中选中“订单”。仅为订单申请访问；批准后检查状态、查看表目录并读取 ORDERS_QA。 | 批准前 0 / 0，完成后 1 / 0 |
| 查 QA 库 | 只调用一次 list_connections，列出订单和库存两个选项，等待用户选择。没有新增授权申请。 | 仍为 1 / 0 |

查询次数取自两台服务器各自的 pg_stat_statements，统计测试账号实际读取标记表的次数。发现连接后两边的 MCP 数据库会话均未打开，第一段对话结束时只有订单连接建立了 MCP 数据库会话。解除库存连接的项目绑定后，同一个 MCP 客户端仍能发现这条连接，按“库存”过滤返回空列表。

类型检查和打包均通过。另用原有的无项目双库场景复测了独立授权、撤销和重开后复用同一份 MCP 配置。

复测使用 `node scripts/database-postgres-smoke.mjs --project-routing`。本机模型接口使用端口 51962，模型实例名默认使用 `rei-db-project-routing`，可通过 `REI_DB_TEST_MODEL` 设置。

[模型请求、实际工具调用、答复与计数](verification.json) · [打包版审批卡](approval.png)
