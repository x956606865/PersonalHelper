# 数据库修改的审批状态表述

2026-11-26，macOS arm64 打包版、LM Studio 的 qwen3.8mlx 和经 SSH 隧道访问的临时 PostgreSQL 17。两种场景各自从全新对话开始。测试端点击工作台审批卡，模型只收到原始问题、产品公开的 MCP 工具及工具调用结果。测试端通过独立数据库连接核对数据和更新计数。

| 工具 | 返回信息 |
| --- | --- |
| access_status | 已批准的表及范围。propose_update 允许为该表提出修改，本次范围审批本身不执行 SQL 更新。 |
| propose_update | 单行提议及版本，初始状态为 pending，需单独确认。 |
| update_status | 此提议正在等待确认、执行中、已经提交或已关闭。关闭时返回实际原因，用户拒绝时明确说明此次修改已取消。已提交后可回读核对当前值。 |

第一轮批准路径曾出现“权限已批准，现在提交变更”。进一步明确提交对象后，模型能说明仍待确认，但有一次在句首仍用了“写权限已批准”。最终的工具说明列明了提议资格的用户可见名称，两个场景都检查实际回复。

- 拒绝场景运行 `node scripts/database-postgres-smoke.mjs --agent-upgrade-blind --reject-row`。[工具调用与数据库快照](reject-row/trace.json) · [权限升级](reject-row/upgrade.png) · [单行审批](reject-row/update.png)
- 批准场景运行 `node scripts/database-postgres-smoke.mjs --agent-upgrade-blind`。[工具调用与数据库快照](confirmed-row/trace.json) · [单行审批](confirmed-row/update.png)

工具返回的状态可直接检查。模型的自然语言回复取决于客户端和模型；本记录针对上述模型、打包版及场景。

最终打包版两条路径均通过。拒绝时，模型查询了提议状态，回答“修改建议已被你取消，未执行任何改动”，然后结束本轮。独立数据库连接确认订单 42 仍为 pending，行版本与测试开始时相同，更新次数为 0。批准时，模型先读到 committed，再查询目标行得到 ready，随后报告“修改已提交并核实”。独立数据库连接确认更新次数为 1。两个场景中订单 43 及付款记录均保持原值和原行版本。这两次模型没有在工具调用之间逐步输出自然语言进度。
