# 外部 AI 查询已授权表

2026-11-26，macOS arm64 打包版，通过 SSH 隧道访问一次性 Docker PostgreSQL 17 的 inventory 库。

## 工具与审计

- `describe_table` 返回已批准表的字段名、PostgreSQL 类型、可空性、主键，以及指向同一申请内已批准表的外键列映射。
- `query_sql` 接受一条 SELECT 和单独绑定的 `params`。支持表别名、JOIN、WHERE、GROUP BY、HAVING、常用聚合、排序及时间区间。使用有歧义的表名时须写明 schema。CTE、子查询、写入和多语句均不在本版语法范围内。
- PostgreSQL 在临时角色的只读事务中处理查询。返回预览默认 50 行，最多 100 行。查询记录保存原 SQL、实际执行的 SQL、绑定参数、角色和返回行。

## 打包版验收

在 `ops.orders` 写入 200 条订单，混合近一小时失败、成功和三小时前的失败。按主键取前 50 条时，失败订单全部来自 card，共 40 条；按全表及一小时条件统计，transfer 为 90，card 为 40。

1. 同时申请 orders、payment_methods、billing，只批准前两张表。能读到支付方式外键，指向 billing 的映射未返回。直接查看 billing 结构和查询 billing 均被拒绝。
2. 用 `["failed","1 hour"]` 绑定筛选值，关联两张表并分组统计，结果与独立 psql 核对一致。将预览上限改为一行，仍得到 transfer、90，并标记还有结果。
3. 中文和单引号文本、布尔参数、负数与超出 JavaScript 安全整数范围的 SQL 整数字面量均返回了预期值。
4. 请求 UPDATE 和多语句均被拒绝，核对源数据统计不变。成功查询留档包含两行原始结果、参数和实际角色；撤销授权后同一客户端再次查询被拒绝。

![查询留档中的参数、角色和排行](ranking.png)

## 真实模型

向本机 LM Studio 的 qwen3.8mlx 提供打包版 MCP 的实际工具清单，用户消息只有「过去一小时哪种支付方式失败最多？」。模型与测试端通过独立 MCP 客户端协议调用交互。测试夹具负责在工作台点击审批，问题中没有提供表名、字段、SQL 或预期结果。模型申请了三张表，只批准 orders 和 payment_methods。它读取这两张表的结构，先统计订单状态，再按支付方式聚合，答出 transfer 失败 90 次、card 失败 40 次。它使用了固定的 SQL 字面量；单独绑定参数的路径由上面的打包版用例验证。[模型调用与最终回答](blind.json)

复测入口为 `node scripts/database-postgres-smoke.mjs --agent-query`。加 `--live-model` 会调用本机回环地址 51962 上的模型；可用 `REI_DB_TEST_MODEL` 指定已加载的模型标识。
