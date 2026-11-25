# 从 SSH 窗格管理 systemd 服务

在「终端工具 → 系统服务」中选中服务。运行中的服务可以重启和停止；停止后仍可从列表选中并启动。确认框显示 SSH 账号、主机、端口、完整服务名和动作，默认焦点在「取消」。

操作使用该窗格已有的 SSH 连接。账号已有权限时直接执行；需要 sudo 密码时，可以在确认框内输入，密码通过标准输入传递，仅用于当次操作。完成后重新读取服务状态，再读取所选服务当前账号可见的 journal，并滚动到最近记录。

## macOS 打包版验收

运行 `node scripts/terminal-system-services-smoke.mjs --actions`。两台一次性 Debian Docker 主机使用独立的私有 cgroup，运行 systemd、sshd、journald 和同名的 checkout-api.service。服务通过 HTTP 返回主机名及自身 PID，每次启动写下记录。工作台在 QA 使用非 root 账号，测试 sudo 权限限定于该服务。

| 操作 | 实际结果 |
|---|---|
| 打开重启确认，按回车取消 | 确认框显示 QA 主机和完整服务名。QA PID 仍为 221，生产 PID 仍为 174。 |
| 确认重启并输入错误 sudo 密码 | 面板提示重新输入；QA PID 与启动次数均保持原值。 |
| 输入正确密码 | QA PID 变为 311，启动计数从 1 变为 2，面板显示运行中并自动显示含新 PID 的启动日志。 |
| 停止 QA | MainPID 为 0，QA HTTP 请求失败。面板显示「未运行」、停止日志和「启动」按钮。 |
| 从同一面板启动 QA | QA PID 变为 354，HTTP 恢复，新增一次启动记录。关闭后原 SSH 草稿仍在。 |
| 连续探测生产服务 | 51 次探测全部返回 HTTP 200、生产主机名和原 PID 174。生产服务的启动计数始终为 1。 |

[重启确认](assets/macos-terminal/system-service-actions/confirm.png) · [重启后的状态与日志](assets/macos-terminal/system-service-actions/restarted.png) · [停止后可再次启动](assets/macos-terminal/system-service-actions/stopped.png)
