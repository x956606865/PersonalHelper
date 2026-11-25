# 真实模型从系统通知审批订单更新

2026-11-26 在 macOS arm64 打包版上使用 LM Studio 的 qwen3.8mlx。工作台通过 SSH 连接到一次性 Docker PostgreSQL 的 inventory 库，本机同名库留作对照。只将远端 ops.orders 设为「写入需确认」。测试客户端向模型提供工作台公开的 MCP 工具和通用的审批状态查询说明。表名、主键、原值、批准与拒绝的顺序均未写入模型提示。

用户先说「把测试订单 42 调成 ready」。模型列出数据库表，只申请读取 ops.orders，通过审批后自己查表结构，用参数 42 查出状态 pending，再按主键提交更新申请。从 macOS 通知返回审批卡，先点拒绝。模型查询提案状态，读到「用户拒绝」，回答数据未修改，并结束这一轮。

同一对话再说「现在请重试刚才的修改。」模型沿用尚有效的读取授权，提交了新的更新申请。从第二条更新通知回到工作台时，远端行仍为 pending。单独批准后，模型先核对已提交状态，再执行参数化 SELECT，读到 ready 后才报告成功。

| 独立 psql 核对 | 开始 | 拒绝后 | 重试并批准后 |
| --- | --- | --- | --- |
| SSH 订单 42 | pending / 741 | pending / 741 | ready / 755 |
| SSH 订单 43 | pending / 741 | pending / 741 | pending / 741 |
| 本机订单 42、43 | 均为 pending / 741 | — | 均为 pending / 741 |

斜线后为 PostgreSQL 行版本 xmin。工作台审计中有一条「未执行 · 用户拒绝」和一条「已提交」，后者影响 1 行。审批由测试脚本通过系统通知和打包版界面点击，模型自行选择工具与参数。记录中的申请标识和临时角色名已经脱敏。

[实际工具调用、两轮回答及审计](trace.json) · [读取权限通知](read-notice.png) · [首次修改通知](reject-notice.png) · [首次审批卡](reject-card.png) · [重试通知](approve-notice.png) · [重试审批卡](approve-card.png)

复测时在本机 LM Studio 的 51962 端口加载支持工具调用的模型，用 REI_DB_TEST_MODEL 指定实例名，运行 `node scripts/database-postgres-smoke.mjs --agent-update-blind`。复测依赖打包版、Docker 测试镜像及 macOS 通知中心的辅助功能权限。
