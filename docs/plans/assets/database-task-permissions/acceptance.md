# 按任务、按表审批 MCP 操作权限

2026-11-26，macOS arm64 打包版。通过 SSH 跳板访问一次性 Docker PostgreSQL 的 inventory 库。两个 MCP 客户端在同一张订单表上分别申请排查和修复权限。测试使用预设工具调用。

在 `request_access` 的每个表对象里，`reason` 可填写该表的用途，`mode` 可选 `read` 或 `propose_update`。省略模式默认为读取。后者允许读取并提交单行修改提案，每条实际修改仍在工作台另行审批。用户可以取消某张表，或把所申请的操作缩为仅读取。`access_status` 可查看申请与实批的范围，批准列表中省略模式同样表示读取。

| 操作 | 打包版观察 |
| --- | --- |
| 排查任务按旧格式只申请 orders | 可以读到订单 42 的 pending。直接请求扩大批准范围被拒。 |
| 修复任务在同一时间申请 orders 和 billing | orders 获准「读取、提议更新」，billing 只获准读取。即使临时放开 billing 的表级写入策略，同一任务也无法提议更新 billing。 |
| 在审批卡上缩小权限 | 将 orders 从「读取、提议更新」调为「仅读取」。同时请求的 billing 已设为禁止写入，只能批准读取。 |
| 后台尝试更新 | 排查任务和被缩小权限的任务均被拒，审计记录为未执行、影响零行。待批更新为零，系统通知为零，订单及行版本保持原值。 |
| 修复任务提议更新 | 系统共发出一条更新通知。点击通知后聚焦这条申请，订单 42 仍是 pending。单独批准后变为 ready，订单 43 的值和版本保持原状。重复批准被拒，审计中只有一次已提交。 |

[修复任务的申请范围](repair-scope.png) · [缩小权限](narrowed.png) · [更新通知](update-notice.png) · [单行审批](review.png)

复测入口为 `node scripts/database-postgres-smoke.mjs --agent-task-permissions`。依赖本机打包版、Docker 测试镜像，以及可点击 macOS 通知的辅助功能权限。
