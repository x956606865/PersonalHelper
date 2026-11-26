# 同一 MCP 在运行时选择 PostgreSQL 数据库

「数据库 → AI 访问」提供一份名为 `rei-database` 的客户端配置。在工作台勾选的连接组成允许申请的范围。勾选和列举连接只读取工作台中的连接信息，查询表目录、配置表策略或发起任务时才打开对应数据库。

外部客户端调用 `list_connections` 获得连接名、库名、权限申请方式及 `connectionId`。新任务在 `request_access` 或 `request_update_connection` 中指定目标。只有一个可选连接时可省略 ID。多库时省略目标会收到选库提示。后续通过任务 ID 查询、申请追加权限和领取临时 PostgreSQL 连接串。工作台当前显示的库不会改变任务目标。

## 打包版验收

两个隔离的 Docker PostgreSQL 17 实例各有一个 `inventory` 库。QA 直连，模拟生产走 SSH。测试使用一个外部 MCP SDK 客户端建立一次 MCP 连接，并用两个 Node.js `pg.Client` 验证临时数据库连接。客户端配置和口令没有写入验收文件。

| 操作 | 核对项 |
| --- | --- |
| 启用 MCP、列出数据库 | 只复制一次配置，内含一个服务。可发现两个同名库，其连接 ID 不同。发现阶段工作台打开的 MCP 数据库会话数为 0。 |
| 同时申请 QA 和生产 | 新任务未选库时被拒绝。先批准 QA，生产申请仍待审。QA 授权 ID 与生产连接 ID 混用被拒绝。 |
| 使用临时连接 | 完全相同的参数化 SQL 在 QA 返回 `QA`，在模拟生产返回 `PROD`。 |
| 取消勾选 QA | QA 从同一 MCP 的可选列表消失，原 PG 会话断开，旧连接串失效。生产用原 PG 会话继续读到 `PROD`。QA 留档一条，生产留档两条，生产两条记录的客户端会话 ID 相同。 |
| 正常退出并重新打开工作台 | 重新启用 MCP 并仅开放 QA。外部客户端直接使用之前复制的 URL 和令牌重新连接，只列出 QA。旧生产任务和旧 PG 连接串均失效。 |

复测命令为 `node scripts/database-postgres-smoke.mjs --multi-mcp`。

[一个 MCP 开放两个数据库](both-running.png) · [取消开放 QA 后](qa-stopped.png) · [运行记录](verification.json)

另以独立配置运行 `--saved-readonly-account`、`--mcp-update-connection` 和 `--agent-update`，验证只读账号权限、保存账号的字段更新审批和临时角色的单行更新审批。

数据库选择列表已在打包版量测：每行可点击区域高 40 px，相邻两行间隔 6 px，行区域距卡片左右边缘各 17 px，卡片和「访问申请」标题之间有 18 px 留白。截图覆盖两个数据库都已勾选以及取消 QA 后的画面。
