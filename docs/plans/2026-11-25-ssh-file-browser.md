# SSH 远端文件浏览

在 SSH 窗格打开「终端工具 → SSH 文件传输」，面板从该窗格的远端工作目录开始浏览。双击目录，或选中目录后按回车进入；点击路径栏任意上级即可返回。列表支持方向键选择，显示隐藏文件。

选中文件后点「下载到…」选择本机位置。在目标目录点「上传到此处」选择本机文件，核对主机和完整目录后点「上传」。Finder 拖入 SSH 窗格时会直接打开上传确认。关闭面板后焦点返回原窗格。

## macOS 打包版验收

复测命令为 `node scripts/terminal-ssh-file-browser-smoke.mjs`。脚本使用临时工作台配置、SSH 密钥和两台独立的 Alpine Docker 测试主机。通过原生选择器的测试替身选取临时文件，列表和文件内容均经真实 SSH 连接传输。

| 操作 | 实际核对 |
|---|---|
| 浏览子目录 | 两个 Shell 都在 `/srv/checkout`。从 QA 双击进入 `logs`，可以看到隐藏文件 `.rotate`；用回车进入带空格和单引号的空目录，再从路径栏返回 `logs`。 |
| 下载同名日志 | 两台主机的 `logs/订单 John's.log` 分别下载到本机，完整内容各为 `qa only` 和 `prod only` 加换行。 |
| 上传到所见目录 | 选好 65,536 字节的二进制文件后，确认框显示 QA 和 `/srv/checkout/logs`，此时远端还没有文件。点上传后从 QA 容器独立读回，全部字节与本机一致。生产的同名目录、QA 的上级目录均没有该文件。 |
| 回到原 Shell | 下载和上传结束后，草稿和第 5 个字符后的光标位置保留。直接键入 QA 得到 `echo QA end`。用原 Shell 执行 pwd 并核对 PID，工作目录仍为 `/srv/checkout`，PID 与打开面板前相同。 |

原有 SSH 操作验收也已通过。通过 Finder 拖放流程传入 512 KiB 测试文件，上传和下载逐字节一致，第二次上传同名文件后原文完整保留。

[浏览 QA 日志](assets/macos-terminal/ssh-file-browser/logs.png) · [上传确认](assets/macos-terminal/ssh-file-browser/upload.png)
