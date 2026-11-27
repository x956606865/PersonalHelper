# SSH 文件夹上传

在 Finder 把文件夹拖到目标 SSH 窗格，上传清单会显示该窗格的主机、远端工作目录和包含顶层文件夹名的相对路径。点「上传」才开始写入。已有目录可以合并，同名文件会跳过。上传结束后，清单只保留未成功的项。可以在另一个 SSH 窗格中移走冲突文件，然后点「重试未上传项」。

清单包含隐藏文件和空目录。本机选择中含符号链接或特殊文件时，工作台会指出对应路径并停止准备清单。远端已有同名符号链接也按冲突处理。

## 2026-11-27 打包版验收

在 macOS arm64 使用隔离配置和两台 Docker SSH 主机，从同一个 Finder 窗口实际拖动两次 `dist/`。A 的 SSH 别名是 `qa`，B 是 `prod`，目标目录都为 `/srv/checkout`。文件传输经过窗格的 SSH 连接，验收脚本通过 Docker 独立读取远端目录、文件和哈希。

| 检查 | 实测结果 |
|---|---|
| 上传前 | A 的清单列出 5 项，远端尚无 `dist/`。B 的清单标出唯一冲突 `dist/assets/app.js`，远端仍只有预放的文件和它的上级目录。 |
| 目录层级 | 两台主机都保留了 `dist/`、隐藏文件 `.manifest`、空目录 `assets/empty/`，以及带中文、空格和单引号的二进制文件路径。 |
| B 的冲突 | 首次上传完成后，B 的原文件 SHA-256 与上传前一致。其他三份文件和空目录均已就位，待重试清单中只有 `dist/assets/app.js`。 |
| 单项重试 | 在 B 把原文件移到 `/srv/checkout/kept-original.js` 后点重试。原文件移走前后哈希相同。A 全部文件和 B 其余三份文件的 inode 与修改时间也都保持一致。 |
| 最终内容 | 以本机文件计算 SHA-256，再分别用两台容器内的 `sha256sum` 读取远端文件，4 份文件共 8 次比对全部相等。 |

[上传前的主机、目录和冲突清单](assets/macos-terminal/ssh-folder-upload/preview.png) · [B 的单项重试](assets/macos-terminal/ssh-folder-upload/retry.png) · [逐文件哈希、目录树和文件元数据](assets/macos-terminal/ssh-folder-upload/verified.json)

复测时先运行 `npm run package`，然后执行 `node scripts/terminal-ssh-file-browser-smoke.mjs --folder-upload`。使用本机已有的 `reipanel-ssh-smoke:local` 镜像。Finder 拖动使用 macOS 辅助功能权限，脚本在结束时关闭测试窗口并移除测试容器。
