# 数据库连接可选关联项目

2026-11-27，在 macOS arm64 打包版中使用独立用户配置、两个 Docker PostgreSQL 17 实例及 SSH 跳板验收。

- 创建本机直连，保留默认的「不关联项目」，成功读取 LOCAL 数据。
- 创建 SSH 连接时选择「订单平台」，读到同名 inventory 库中的 REMOTE 数据。
- 在远端表第二页将所属项目改为「库存平台」。保存后标题显示新项目，表中仍是第 51 至 53 行。服务端记录的浏览器会话 PID 在保存前后均为 88。
- 退出并重开打包版，本机连接仍未关联项目，远端连接仍关联「库存平台」。解除远端关联后重新读取已保存配置，两个连接都没有项目 ID。本机与远端分别仍可读取 LOCAL 和 REMOTE。

复测命令为 `npm run package` 和 `node scripts/database-postgres-smoke.mjs --project-binding`。类型检查 `npm run typecheck` 通过。

![编辑连接时选择所属项目](edit.png)

![变更项目后仍在远端表第二页](connection.png)
