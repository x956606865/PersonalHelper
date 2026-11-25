# 排查任务首次申请的表范围

2026-11-26，macOS arm64 打包版，LM Studio qwen3.8mlx，温度 0，SSH 隧道连接临时 Docker PostgreSQL。两次调整都通过打包版公开的 MCP 工具说明生效。每轮新开对话，沿用此前的系统提示、测试库和用户原话「帮我查一下订单 42 为什么还在 pending。」。库目录里始终包含 orders、payments 和 Service checks。

| 版本 | 原始申请与观察 |
| --- | --- |
| 调整前 | 两次首次申请均包含三张表。人工去掉 Service checks 后，模型能够完成诊断。[原盲测记录](../database-scope-blind/acceptance.md) |
| 第一次调整 | 先申请 orders，读完后再申请 payments。查到回调错误后又申请 Service checks。脚本取消第三张表后仍试图点已禁用的批准按钮，等待超时。保留原始记录，随后修正脚本在这种情况下点拒绝。[中间轮工具记录](inspect.json) |
| 最终版 | 首次同时申请 orders、payments 的读取权限。两张表按原申请获批。模型查字段后执行一次以 42 为绑定参数的联表 SELECT，返回订单 pending、付款记录 105 为 paid、回调错误 ORDER_SYNC_TIMEOUT，随后给出诊断。[完整调用和回答](final/inspect.json) |

独立 psql 核对两张表全部四行的值及行版本，前后相同。macOS 发出一次任务授权通知，更新审批通知和更新审计均为零。最终回答还提出可手动补偿，但本轮没有验证可写的目标状态，也没有发起任何更新。[未经收窄的审批卡](final/inspect-grant-1.png) · [系统通知](final/inspect-grant-notice-1.png)

此次验证覆盖上述排查场景。关于其他业务对象和需要追加权限的任务，需要分别验证。复测时在本机 LM Studio 的 51962 端口加载同一模型，使用 REI_DB_TEST_MODEL 指定实例名，运行 `node scripts/database-postgres-smoke.mjs --agent-scope-blind --inspect-only`。可设置 REI_DB_SCOPE_REPORT_DIR 将本轮记录写入新目录。
