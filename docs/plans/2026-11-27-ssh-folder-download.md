# SSH 文件夹下载

在 SSH 文件传输面板选中一个远端文件夹，点「下载到…」选择本机保存目录。确认页显示来源主机、远端目录、本机位置和文件清单。点「下载」后，选中的顶层文件夹也会保留。

已有本机目录可合并。遇到同名文件会跳过，其他项继续下载。移走或改名冲突文件后，可以点该行「重试」，也可以一次重试所有未下载项。支持隐藏文件和空目录。远端文件夹中有符号链接或特殊文件时，预览会提示对应路径。

## macOS 打包版验收

使用隔离配置和两台 Docker SSH 主机。A 的 SSH 别名为 `qa`，B 为 `prod`。两边的源目录都是 `/srv/checkout/logs`，其中四个相对路径相同、文件内容均不同。B 另有一份 `worker.log`。两次都选择同一个本机保存目录。

| 操作 | 实际结果 |
|---|---|
| 在 A 的预览点取消 | 预览显示来源和保存位置，本机目标仍为空目录。重新打开确认下载后，四份文件的 SHA-256 均与 A 一致，空目录也已创建。 |
| 从 B 下载 | 预览准确标出四个同名冲突。确认后 B 的 `worker.log` 已下载，四个冲突文件仍保留 A 的内容。 |
| 一次移走两份本机文件，只重试一行 | 点击订单日志旁的「重试」后，只恢复了 B 的订单日志。另一份已移走的 `error.log` 仍未写入，未下载清单从四项减至三项。 |
| 重试剩余项 | 移走其余冲突文件后点「重试未下载项」。保留的四份 A 文件和新下载的五份 B 文件逐一与对应主机的 `sha256sum` 一致。先前成功的 `worker.log` 的 inode 和修改时间保持一致。 |

验收覆盖了隐藏文件、嵌套目录、空目录、中文、空格、单引号和二进制内容。脚本预设了系统目录选择框的返回值，其余步骤均通过打包版界面操作，文件列表和数据经过真实 SSH 连接。

[下载确认](assets/macos-terminal/ssh-folder-download/preview.png) · [按项重试](assets/macos-terminal/ssh-folder-download/retry.png) · [逐文件哈希与重试清单](assets/macos-terminal/ssh-folder-download/verified.json)

复测命令为 `npm run package` 和 `node scripts/terminal-ssh-file-browser-smoke.mjs --folder-download`。使用本机已有的 `reipanel-ssh-smoke:local` 镜像。
