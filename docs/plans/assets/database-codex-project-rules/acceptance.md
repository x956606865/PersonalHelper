# Codex 从项目规则申请只读访问

在 macOS 上使用已登录的 Codex CLI、Docker 和本地 Electron 工作台。从仓库根目录运行：

```sh
npm run build
node scripts/database-codex-project-rules-smoke.cjs
```

测试创建临时 Git 仓库和 PostgreSQL 17 容器。脚本通过工作台的复制按钮取得客户端配置和项目规则，把规则写入临时仓库的 AGENTS.md，并在文件末尾追加目标连接名和每轮随机生成的项目标识。Codex 收到的业务提问只有“帮我查一下订单 SO-7421 为什么还没发货。”

验收核对工作台收到的申请是否包含项目标识、是否选择「订单 QA」、是否仅申请 ops.orders 的 order_id、status、hold_reason 三个字段。脚本在界面批准后，核对回答中的随机质检批次和工作台记录的授权归还状态。

首次试跑使用非交互 CLI 默认审批策略，客户端拦住了 list_connections。成功的运行使用 --approve-for-me 并将 MCP 工具限制在只读查询流程内。工作台仍单独审批数据库访问。

![工作台收到的按列只读申请](approval.png)
