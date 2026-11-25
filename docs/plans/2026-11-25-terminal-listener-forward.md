# 从远端监听端口创建 SSH 隧道

在 SSH 窗格打开「监听端口」，在目标行点「转发到本机」。隧道面板沿用该窗格的 SSH 连接，远端地址和端口取自所选行。本机端口默认与远端相同，可改为其他空闲端口，点「开启转发」生效。本机只在回环地址上监听。

远端监听所有 IPv4 地址时，目标预填 127.0.0.1；监听所有 IPv6 地址时，预填 ::1。未标明地址族的通配符预填 localhost，其余监听地址按原值填入。

## macOS 打包版验收

运行 `node scripts/terminal-listening-ports-smoke.mjs --forward`。使用隔离配置、本机 Node HTTP 服务、一次性 Docker SSH 主机及独立的远端 HTTP 服务。测试主机允许 SSH 本地转发，目的地仅开放 127.0.0.1:3000。

| 操作 | 实际结果 |
|---|---|
| Mac 和 SSH 都搜索 3000 | Mac 显示本机 Node，SSH 显示 nc。SSH 结果行有「转发到本机」。 |
| 点远端 0.0.0.0:3000，修改本机端口为 13000 | 面板显示原 SSH 主机，目标为 127.0.0.1:3000。开启之前转发列表为空，连接本机 13000 被拒绝。 |
| 开启转发 | 访问本机 13000 得到 REMOTE；访问本机 3000 得到 LOCAL。 |
| 关闭面板，从工具菜单重新打开 SSH 隧道并停止 | 13000 拒绝连接。本机 3000 继续返回 LOCAL，在 SSH 主机内直接访问 3000 继续返回 REMOTE。回到 SSH 窗格，原草稿仍在。 |

类型检查及打包通过。

[远端端口行](assets/macos-terminal/listening-port-forward/ssh.png) · [开启前](assets/macos-terminal/listening-port-forward/confirm.png) · [转发中](assets/macos-terminal/listening-port-forward/running.png)
