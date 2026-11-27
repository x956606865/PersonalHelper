# SSH 文件传输后台运行

从 SSH 文件传输面板确认上传或下载后，可以点「收起到后台」，返回原窗格继续输入。在终端工具栏打开「后台任务中心」，选中传输即可查看来源主机、目录、已完成项数、当前文件，以及这一文件本次已传的字节数。

每笔传输可以独立停止。已完成项保留，未完成清单包含被中断的文件及后续项。可以重试全部未完成项，或逐行重试。被中断的文件会从头传输。任务记录保存在当前工作台窗口的主进程内存中，正常退出应用后结束。

## 打包版验收

使用隔离的 macOS 配置和两台 Docker SSH 主机。在测试容器里限制了两个测试文件的数据流速度，使停止动作发生在文件传输途中。系统文件选择框返回预设的临时路径，其余传输和操作均走打包版及真实 SSH 连接。

| 场景 | 核对结果 |
|---|---|
| 同时运行 | A 上传 12 MiB 的 bundle，B 下载含有 8 MiB 二进制文件的日志目录。收起两个面板后，两个原窗格分别执行 pwd，服务端记录均为 `/srv/checkout`。 |
| 停止 B | 任务中心显示两台主机同时运行。B 传输二进制文件时字节数已大于零。停止 B 后，目录中没有半成品或残留的下载临时目录。 |
| A 继续 | A 的上传只启动一次，远端 SHA-256 与本机源文件一致。 |
| B 重试 | 待重试清单与原清单从中断位置开始的各项一致。重试后大文件 SHA-256 正确，后续空目录和日志均落盘。先前已经完成的隐藏文件 inode 和修改时间均保持一致。 |

[两台主机传输中](assets/macos-terminal/ssh-background-transfer/running.png) · [停止后的待重试清单](assets/macos-terminal/ssh-background-transfer/stopped.png) · [文件哈希和运行次数](assets/macos-terminal/ssh-background-transfer/verified.json)

打包后执行 `node scripts/terminal-ssh-file-browser-smoke.mjs --background-transfer` 可复测。
