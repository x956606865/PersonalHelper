# 终端监听端口

在 Mac 或 SSH 窗格打开「终端工具 → 监听端口」。列表按 TCP 端口从小到大排列，可输入端口、地址、进程名或 PID 筛选。打开面板和点击刷新时读取当前主机，编辑筛选词仅过滤已取得的结果。SSH 使用当前登录账号的权限，系统隐藏进程信息时，仍显示能读到的监听地址和端口。

## macOS 打包版验收

运行 `node scripts/terminal-listening-ports-smoke.mjs`。使用隔离配置和临时 SSH 密钥，在 Mac 上启动 Node HTTP 服务，并在 Docker 内以 SSH 登录用户启动 nc。两个服务都使用 TCP 3000。

| 操作 | 实际结果 |
|---|---|
| 本地打开面板并搜索 3000 | 显示 127.0.0.1、node、PID 76440，与脚本中提供 HTTP 服务的进程一致。关闭后原草稿仍在。 |
| 切换 SSH，分别搜索 3000 和 nc | 显示 0.0.0.0、nc、PID 23，与远端进程记录和同账号运行的 netstat 一致。 |
| 在容器内停止 PID 23，刷新面板 | 保留 3000 筛选条件，显示「没有匹配的监听端口」。关闭后 SSH 草稿仍在。 |
| 返回 Mac 再打开面板 | 同一地址与 PID 仍在，本机 HTTP 请求返回 LOCAL。 |

类型检查通过。两项相关单元测试通过，覆盖原有端口卡片按 PID 去重，以及 ss 输出中的 IPv6、同一监听地址的多个进程和不可见的 PID。本次真实 Linux 主机使用 BusyBox netstat。

[本机监听](assets/macos-terminal/listening-ports/mac.png) · [SSH 监听](assets/macos-terminal/listening-ports/ssh.png) · [远端停止后](assets/macos-terminal/listening-ports/stopped.png)
