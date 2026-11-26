# 按列申请 PostgreSQL 读取权限

2026-11-26。在 macOS arm64 打包版中，通过 SSH 跳板连接 Docker PostgreSQL 17 的 QA inventory 库。订单 42 包含 id、status、phone 和 region，状态和测试手机号按次随机生成。使用隔离的工作台配置、本机真实模型 qwen3.8mlx、MCP 客户端和独立 Node 进程中的 pg 客户端。

| 验收场景 | 观测结果 |
| --- | --- |
| Agent 申请 id、status 和 phone，用户取消勾选 phone | 任务角色只有 id、status 的列级 SELECT。直接提交超出所申请字段的整表批准会失败。测试期间给 PUBLIC 增加 phone 的读取权限，工作台发现实际权限过宽，维持待审批；移除额外权限后批准成功。 |
| 两个客户端分别执行三种查询 | MCP 和独立 Node 脚本都读到订单 42 的状态「待分拣-c585f3」。两种客户端显式读取 phone 或执行 SELECT *，四次都收到 PostgreSQL 权限错误。 |
| 已授权任务中询问真实模型 | 模型查看任务实际批准的字段并查询状态，回答正确，同时说明手机号未获授权。 |
| 在原任务追加 region | 拒绝后原有列权限有效，region 不可读。再次申请后，批准前仍被拒绝，批准后使用原连接串读到「华东」。phone 仍然不可读。撤销后独立核对任务角色已删除。 |
| 核对留档 | 检查这个任务的所有 SQL 审计记录和 8 份成功返回的留档结果，包括列描述。两轮实际模型消息、工具返回、最终回答和测试配置下的 SQLite 审计文件均未发现当轮测试手机号原值。 |
| 单独批准整表 | 在读取范围中切到「指定字段」再选回「整张表」。PostgreSQL 确认给了表级 SELECT。使用匹配零行的 SELECT * 验证四列可读，避免把测试手机号写入这项独立验收的留档。 |
| 新对话自行按列申请 | 用户要求只申请订单号和状态，模型两次调用 list_tables 查到表及字段名，自己调用 request_access 只申请 id、status，批准后通过 query_sql 查到订单状态。 |

复测命令为 `node scripts/database-postgres-smoke.mjs --agent-column-scope`，本机模型服务端口 51962，实例名由 REI_DB_TEST_MODEL 指定。用原有 `--agent-scope-upgrade` 场景另行回归了整表读取、拒绝与批准追加修改资格、逐条批准单行更新。类型检查和打包通过。

[字段审批截图](approval.png) · [追加截图](extension.png) · [实际工具调用与返回结果](verification.json)
