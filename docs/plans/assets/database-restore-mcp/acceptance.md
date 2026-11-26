# 重开工作台后恢复数据库 MCP

2026-11-27，在 macOS arm64 打包版上使用隔离配置、一个外部 MCP 客户端、Node pg 和两台 Docker PostgreSQL 17 实例验收。两个库都叫 inventory，两个连接都叫 QA。库存使用直连，订单经过 SSH 跳板。

1. 首次启用 MCP，「下次打开工作台时恢复 MCP」默认关闭。勾选此项，再取消共享库存。外部客户端只能发现订单。批准一次只读申请后，使用签发的临时连接串查得 REMOTE。
2. 切回「今日」，退出并重开工作台。打开数据库模块之前，外部客户端已能用上一次复制的地址和认证信息列库，只返回「订单 / QA / inventory」。
3. 分别从两台服务器的 postgres 管理库读取 pg_stat_database.sessions。重开前到列库结束，订单 inventory 的累计会话数为 5 → 5，库存 inventory 为 3 → 3。工作台记录的活跃 MCP 数据库会话数为 0。
4. 原申请显示「已撤销」，旧临时 PostgreSQL 连接串无法连接。重新申请订单库访问后，工作台显示待审批，客户端在批准前无法领取连接串。
5. 点击「停止 MCP」，保留恢复开关，再退出并重开工作台。原 MCP 地址拒绝连接，面板显示「未启用」。共享列表仍只勾选订单，库存未勾选。

复测命令为 `npm run package` 和 `node scripts/database-postgres-smoke.mjs --restore-mcp`。[实际计数](verification.json) · [恢复运行截图](restored.png) · [停止后重开截图](stopped.png)
