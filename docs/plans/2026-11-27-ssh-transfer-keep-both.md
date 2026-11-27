# SSH 同名文件保留两份

在 SSH 上传或下载清单的同名文件行点「保留两份」，可以预览并修改建议名。例如，`error.log` 的建议名为 `error (2).log`。点「使用此名称」只更新清单，点「上传」「下载」或「重试」才开始写入。清单中会同时显示原文件的相对路径和另存文件名。开始传输前可以再改名或恢复跳过。

另存文件位于同一目标目录。已占用的名称、与其他清单项冲突的名称及带路径的输入会被拒绝。后台任务中心的待重试清单也支持同一操作。

## macOS 打包版验收

使用隔离的打包版配置和两台 Docker SSH 主机。A 的 SSH 别名为 `qa`，B 为 `prod`。系统选择框使用预设测试路径，预览、名称校验、实际传输和重试均经过打包版，远端文件经 SSH 读取或写入。

| 操作 | 实际核对 |
|---|---|
| 先下载 A 的日志 | 两台主机的 `/srv/checkout/logs/error.log` 内容不同，本机 `logs/error.log` 与 A 的 SHA-256 一致。 |
| 预览 B 并取消改名 | 建议名为 `error (2).log`。修改后按 Esc 返回，原冲突仍在清单内，本机尚无副本。 |
| 指定 B 的目标名 | 输入 `../outside.log` 和已占用的 `.rotate` 均出现提示。改成 `error.prod.log` 后，清单显示新名称。点「下载」前原文件 inode、修改时间和哈希均保持一致，副本和 B 独有的文件均未写入。 |
| 确认下载 | `error.log` 仍来自 A，`error.prod.log` 来自 B。两份文件与各自容器内的 SHA-256 一致。 |
| 在后台处理上传冲突 | 上传到 B 时默认跳过 `error.log`，同批次的 `deploy.txt` 正常完成。随后在后台任务中心为冲突项指定带中文、空格、单引号的新名称。点击该行「重试」前远端没有副本；完成后副本哈希等于本机源文件，B 的原日志哈希及已完成的 `deploy.txt` 的 inode、修改时间保持一致。A 上没有生成副本。 |

[下载确认清单](assets/macos-terminal/ssh-keep-both/download-preview.png) · [后台上传改名](assets/macos-terminal/ssh-keep-both/upload-name.png) · [逐文件哈希记录](assets/macos-terminal/ssh-keep-both/verified.json)

打包后执行 `node scripts/terminal-ssh-file-browser-smoke.mjs --keep-both` 可复测。
