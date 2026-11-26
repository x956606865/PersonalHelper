# 单独停止数据库脚本

2026-11-26，macOS arm64 打包版，通过 SSH 跳板访问 Docker PostgreSQL 17 的 QA inventory 库。独立 MCP 客户端为同一个任务申请两张表的读取权限，在工作台内分别批准脚本 A 和 B。

| 观测点 | 实际结果 |
| --- | --- |
| 点停止前 | A（进程 31755）已读完订单 42，在等待继续信号。B（进程 31816）已开始查订单 43，其 PostgreSQL 会话 129 正在等待表锁。 |
| 点 A 的「停止脚本」 | A 的进程已退出，MCP 的 script_run_status 返回 stopped 和「用户已停止此次脚本运行。」任务授权仍为 active。B 的脚本进程及等锁的数据库会话均保持原 PID。 |
| 允许后续步骤继续 | A 没有执行预定的订单 44 查询。释放锁后 B 返回订单 43 和工单 QA-ADDRESS-43，退出码为 0。两个脚本各启动一次。 |
| 停止正在等数据库锁的脚本 | 单独的测试任务也在等同一把锁。停止该脚本后，从 pg_stat_activity 核对其后端 PID 151 已消失，而 B 的 PID 129 仍在等锁。 |
| 正常退出并重开 | 在 MCP 停止时查看历史，A 显示「用户已停止 · 执行 1 次」，仍可展开参数 42 和原工单 QA-75722faf；退出前已将源工单改为 AFTER-STOP。B 显示完成，参数和结果均属于订单 43。再次检查进程启动日志，仍只有最初两条。 |

验收通过 MCP 实际读取工具状态，本轮没有调用语言模型。另测了脚本执行器的非零退出码、含中文和引号的参数、标准错误的临时凭据遮罩及 1 MiB 输出上限。类型检查通过。

复测命令为 `node scripts/database-postgres-smoke.mjs --agent-script-stop`。[核对数据](verification.json) · [停止入口](running.png) · [A 的历史](stopped-history.png) · [B 的历史](finished-history.png)
