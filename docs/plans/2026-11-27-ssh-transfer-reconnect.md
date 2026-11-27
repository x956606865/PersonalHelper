# SSH 断线重连后继续传输

传输中断时，后台任务中心显示「等待重连」。在当前窗口重新连接原 SSH 主机后，点原任务的「继续未完成项」。未完成文件从头传输，已完成项和预览时指定的另存名都会保留。任务清单保存在当前工作台窗口的内存中。

## macOS 打包版验收

使用隔离配置与两台 Docker SSH 主机。在 QA 下载 release，在另一台主机同时下载 metrics。两边各有一个小文件和一个内容不同的 4 MiB 文件。

| 操作 | 实际结果 |
|---|---|
| 在 QA 的下载清单为同名文件指定 02-QA.bin | 本机已有的 02.bin 保留。 |
| 第一个文件完成，第二个已收到 192 KiB 时，切断 QA 的 SSH 会话 | QA 进入「等待重连」，本机没有半成品，另一台主机继续传输。此时点继续会提示先连接 QA。 |
| 在原窗格重新连接 QA | 任务中心仍显示原清单和另存名。服务器记录显示第二个文件尚未再次开始。 |
| 点「继续未完成项」 | 两个任务 ID 与最初一致。QA 第一个文件的 inode 和修改时间一致，第二个文件共读取两次，副本 SHA-256 与 QA 源文件一致。另一台主机每个文件均只读取一次，哈希与本机下载结果一致。 |

[等待重连](assets/macos-terminal/ssh-reconnect-transfer/waiting.png) · [两个任务完成](assets/macos-terminal/ssh-reconnect-transfer/completed.png) · [逐项实测数据](assets/macos-terminal/ssh-reconnect-transfer/verified.json)

打包后运行 `node scripts/terminal-ssh-file-browser-smoke.mjs --reconnect-transfer` 可复测。另用 `--background-transfer --check-only` 回归了双主机并发上传和下载、手动停止、清理半成品及重试。
