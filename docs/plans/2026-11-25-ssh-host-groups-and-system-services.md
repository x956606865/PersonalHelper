# SSH 主机分类与 Linux 系统服务

「终端工具 → SSH 主机」里，项目关联工作台现有项目，环境可选择常用项或直接输入。两个字段独立选填，都可以清空。列表支持折叠项目、按环境筛选，以及按项目名、环境名、主机或账号搜索。连接后，标签显示当前窗格的 SSH 环境。

在已连接的 SSH 窗格打开「终端工具 → 系统服务」，可以按服务名或描述查找 systemd 已加载的服务。失败项排在前面。点服务后显示本次系统启动中当前账号可见的最近 80 条 journal 记录，刷新会重新读取状态和所选服务的日志。

## macOS 打包版验收

脚本为 `node scripts/terminal-system-services-smoke.mjs`，配置、SSH 密钥和服务均为临时测试数据。两台 Debian 主机使用独立的 Docker 容器和私有 cgroup，运行真实的 systemd 252、journald 和 sshd。镜像默认使用本地 `reipanel-firewall-full:local`，也可通过 `REI_SYSTEMD_IMAGE` 指定包含这些程序及 zsh 的 Debian 镜像。

| 场景 | 核对结果 |
|---|---|
| 保存及重开 | 无分类字段的旧连接可直接显示。分别保存两个字段都填、只选项目、只填环境和都留空的连接。正常退出重开，四种配置均保留。编辑连接可以清空两个字段。 |
| 列表与标签 | 按 QA 筛选仅见订单 API。折叠项目后按项目名称搜索，可以看到两台关联主机。连接后对应标签显示 QA 或生产。 |
| QA 系统服务 | `checkout-api.service` 以 7 退出，面板显示失败。按服务名称搜索并展开日志，可见 `qa-node-journal` 和退出状态。关闭面板后，原窗格里的半条草稿仍在。 |
| 生产系统服务 | 同名服务显示运行中，日志出现 `prod-node-journal`。两台主机的日志分别核对没有对方的测试标记。刷新后再次读取，生产服务主进程 PID 不变。 |

[SSH 主机列表](assets/macos-terminal/ssh-system-services/hosts.png) · [QA 失败服务](assets/macos-terminal/ssh-system-services/qa-node.png) · [生产运行中服务](assets/macos-terminal/ssh-system-services/prod-node.png)
