# 从 SSH 主机列表经由跳板机连接

先保存一台可直连的跳板机。在内网主机的连接表单中选择「经由跳板机」，保存后从列表点击内网主机即可登录。列表显示使用的跳板。每一跳单独使用自己的 SSH 账号、凭据和主机密钥校验。终端、文件访问和 Agent 继续复用目标主机的 SSH 会话。主机列表支持配置一层跳板。

## macOS 打包版验收

运行 `npm run package` 和 `node scripts/terminal-ssh-jump-smoke.mjs`。两台一次性 SSH 容器共用 Docker 私有网络，只有 bastion 将 SSH 端口映射到 Mac 回环地址。qa-api 的端口映射为空。工作台使用隔离配置和测试凭据。

| 场景 | 实际结果 |
|---|---|
| 在 UI 保存两个密码连接，关闭并重开工作台 | 内网连接保留「经由 bastion」。点击 qa-api，以 gateway 账号登录跳板，并以 tester 账号登录内网主机，两者使用不同的密码。 |
| 在终端执行 hostname，再读取 /srv/ops/app.conf | 主机名为 qa-api，文件值为 ROLE=PRIVATE_QA。文件面板也显示 tester@qa-api 和相同内容。跳板机同路径文件的值为 ROLE=BASTION_ONLY。 |
| 在终端询问 Agent 配置内容 | 信任提示指向 tester@qa-api 和 /srv/ops，确认前没有模型生成请求。测试模型端点实际调用 read_file，工具返回内网文件，后续请求中未出现跳板文件标记。关闭聊天后原草稿保留。此项验证模型协议和实际远端读取，使用本机测试端点。 |
| 编辑跳板连接改用私钥，随后内网连接也改用另一把私钥 | 从列表新开内网连接，分别以「跳板私钥／目标密码」和「不同的两把私钥」登录成功，均从目标读到 ROLE=PRIVATE_QA。 |
| 分别停止目标、跳板并重新连接 | 目标不可达时显示跳板机无法连接目标；跳板停止后显示无法连接跳板机，并标明账号、主机和端口。 |

原有直连场景用 `scripts/terminal-ssh-profiles-smoke.mjs` 回归。旧配置、首次主机指纹确认、重开和轮换密码后的登录、私钥和 OpenSSH 证书登录、凭据删除均通过。

[编辑内网连接](assets/macos-terminal/ssh-jump/route.png) · [主机列表](assets/macos-terminal/ssh-jump/profiles.png) · [Agent 读取内网配置](assets/macos-terminal/ssh-jump/agent.png) · [跳板不可达](assets/macos-terminal/ssh-jump/jump-failure.png)
