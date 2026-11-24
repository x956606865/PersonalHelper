# SSH 防火墙面板验收

在已连接的 SSH 窗格打开「终端工具 → 防火墙」。面板通过该窗格已有的 SSH 连接查询远端 Linux 主机。UFW 显示默认策略和用户规则，支持按 TCP 或 UDP 端口以及来源地址放行入站流量。可撤销能与主机当前配置精确匹配的简单放行规则。当前 SSH 服务端口的 TCP 放行规则保留在列表中。firewalld 展示运行时区域和策略，nftables 展示内核规则，两者均为只读。

## macOS 打包版和两台 Docker SSH 主机

两台 Debian 主机均运行真实 UFW 和监听 8087 的 HTTP 服务。HTTP 验证从 Mac 经过独立的端口映射发起，每次新建连接。测试先核对防火墙启用前的外部响应，再核对启用后的容器内响应，证明服务一直在监听。

| 操作 | 主机 A | 主机 B |
|---|---|---|
| 启用 UFW，仅放行 SSH | 外部访问 8087 被拦截 | 外部访问 8087 被拦截 |
| 在 A 核对规则后取消 | 仍被拦截 | 保持原规则 |
| 在 A 确认放行 8087/TCP | 外部 HTTP 200，正文为 firewall-a | 仍被拦截，面板里没有 8087 规则 |
| 在 A 确认撤销 | 外部访问恢复拦截 | 仍被拦截 |
| 返回原窗格执行命令 | 原草稿保留，shell PID 与操作前相同 | shell PID 与操作前相同 |

A 使用 root 登录，B 使用普通账号，通过面板输入远端 sudo 密码读取状态。另在 A 验证按来源网段添加和撤销 UDP 规则。切换到直接管理的 nftables 后，面板显示指定来源 IP 和目标端口。启动 firewalld 后，面板显示 public 区域中的 8087/tcp。分别核对这两种后端的面板只有查看操作。

[放行前确认](assets/macos-terminal/firewall/confirm.png) · [A 的生效规则](assets/macos-terminal/firewall/rules.png) · [B 的规则](assets/macos-terminal/firewall/host-b.png) · [firewalld 运行时配置](assets/macos-terminal/firewall/firewalld.png)

## 复测

```sh
docker build -t reipanel-firewall-smoke:local scripts/fixtures/ssh-firewall
npm run package
node scripts/terminal-firewall-smoke.mjs
```

也可通过 REI_FIREWALL_IMAGE 指定包含相同工具的本地镜像。测试仅在临时容器的独立网络命名空间授予 NET_ADMIN，暴露端口绑定到 Mac 回环地址。工作台使用隔离配置及测试密钥，结束后移除测试容器。
