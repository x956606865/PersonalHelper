# MCP 客户端主动归还数据库授权

2026-11-27，macOS arm64 打包版、隔离配置和 Docker PostgreSQL 17。「本地脚本」和「桌面助手」使用同一 MCP 地址、独立 Token，分别获批订单项目 QA 连接的 inventory 库，经 SSH 访问。两个外部 Node pg 客户端使用相同的 application_name，归还前均保持连接。

| 核对项 | 观察结果 |
| --- | --- |
| 身份与范围 | 本地脚本提交桌面助手的授权 ID 被拒绝。提交本方 ID 后，release_access 返回 released、客户端身份和服务端归还时间。相同请求再次调用，得到原回执。 |
| 本地脚本 | 客户端收到 end 事件，原会话再次查询失败；另外新建 pg 客户端用原临时连接串连接也失败。原 Token 仍可查询有效授权列表，结果为空。 |
| 桌面助手 | 在原 pg 会话先后查询 id 1 和 2，均读到 REMOTE。工作台留档的两次查询会话 ID 相同，归还后桌面助手的授权仍有效。 |
| 工作台留档 | 授权卡显示「已归还」、本地脚本和归还时间，界面时间与工具回执一致。退出并重开工作台，仍能从查询记录查看归还者、归还时间、参数化 SQL、参数 1 和结果行（1，REMOTE）。 |

复测命令为 `npm run package`，随后执行 `node scripts/database-postgres-smoke.mjs --release-access`。

[归还回执与 SQL 核对结果](verification.json) · [归还记录](released.png) · [重开后的查询留档](archived.png)
