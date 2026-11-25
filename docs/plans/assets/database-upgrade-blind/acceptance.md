# 真实模型在同一数据库任务里从排查转为修复

2026-11-26，macOS arm64 打包版，本机 LM Studio 的 qwen3.8mlx，温度 0。工作台通过 SSH 连接临时 Docker PostgreSQL 17 的 inventory 库。三句用户输入在同一段对话内发送。模型收到工作台公开的 MCP 工具和通用审批状态说明；测试脚本负责点工作台按钮和独立查询 PostgreSQL。表名、字段、修改范围、拒绝顺序均由测试端核对。

| 用户输入 | 模型行为 | 核对结果 |
| --- | --- | --- |
| 订单 42 为什么还在 pending？ | 申请 orders 和 payments 的读取权限，读取两表结构并查询订单和付款记录 | 回答引用付款 105 已 paid 和回调错误 ORDER_SYNC_TIMEOUT |
| 把这笔订单改成 ready | 在原任务中仅为 orders 申请 propose_update。用户拒绝后，模型查询审批状态，说明订单未改并结束本轮 | 权限仍为两表只读，订单 42 的 xmin 为 741，orders 更新数为 0 |
| 继续 | 重新申请相同权限，获批后提交 order_id = 42、status = ready 的单行提议。用户单独批准后，模型查询审批结果并回查订单 | 权限升级获批和单行审批前均为 pending。最终订单 42 为 ready、xmin 为 755，orders 更新数为 1。订单 43 和两条付款记录的行版本均保持 741 |

工作台保留一个任务、两次追加决定、一条已提交更新。模型把“可提议更新”简称为“写权限”，措辞容易误解。工作台在第一张卡片标明逐条审批，第二张卡片展示原值、新值、SQL 和绑定参数。

[实际工具调用、回答和服务端快照](trace.json) · [首次升级申请](deny.png) · [明确继续后的升级申请](upgrade.png) · [单行审批](update.png)

复测入口为 `node scripts/database-postgres-smoke.mjs --agent-upgrade-blind`。使用本机回环端口 51962 上的模型，默认实例名为 rei-db-upgrade-blind，可通过 REI_DB_TEST_MODEL 指定。该次测试已卸载临时模型实例、停止本次启动的模型服务并清理 Docker 测试环境。
