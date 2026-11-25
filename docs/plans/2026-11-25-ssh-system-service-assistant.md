# SSH 系统服务日志问答

在 SSH 窗格打开「系统服务」，选中服务后点「最近日志」旁的「问助手」。首次发送前会显示 SSH 账号、主机、端口和完整服务名。取消会保留问题。在同一窗格再次询问已信任的服务，可以直接发送。

助手接收服务的 ActiveState、SubState、Result 和最后一行日志作为起点。读取行和搜索工具只访问当时面板显示的快照，其来源是该 SSH 账号可读的本次开机最近 80 条 unit journal 记录。点击回答里的行号可打开原文。服务启动、停止和重启沿用面板的单独确认。

## macOS 打包版验收

运行 `node scripts/terminal-system-services-smoke.mjs --ask`。两台一次性 Docker 主机各自运行 sshd、systemd、journald 和同名的 `checkout-api.service`。工作台使用临时配置、测试 Key 和本地模型协议端点。该端点验证应用实际发出的请求，调用读取日志工具，并从返回的诊断行提取路径和引用行号。本次覆盖工具与数据传递，真实模型的诊断能力未测。

| 操作 | 核对结果 |
|---|---|
| 先查看生产日志，再打开 QA 日志 | 生产正常运行并写入专属标记。QA 服务读取缺失配置后以 78/CONFIG 退出，面板显示「失败」。 |
| 输入「为什么启动失败」，在信任弹框取消 | 问题仍在；批准前诊断请求数为 0。 |
| 信任 QA 服务日志并发送 | 两次模型请求均带 QA 主机、完整 unit 名、failed 和 exit-code 状态，均未出现生产主机名或生产日志标记。只提供快照搜索和按行读取两个工具。 |
| 查看回答的引用 | 工具读回 QA journal，回答指出缺少 `/etc/checkout-api/qa-node.conf`。点击引用高亮实际含有 `No such file or directory` 的行。 |
| 关闭面板 | 原窗格的 `echo 草稿` 仍在。QA 和生产启动次数前后均为 1，生产服务 PID 保持原值。 |

[QA 服务详情](assets/macos-terminal/system-service-assistant/journal.png) · [诊断及 journal 原文](assets/macos-terminal/system-service-assistant/analysis.png)
