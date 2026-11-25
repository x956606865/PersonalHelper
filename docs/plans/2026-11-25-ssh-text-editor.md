# 从 SSH 文件面板编辑配置

在「终端工具 → SSH 文件传输」选中文件，点击「编辑文本」。点击「查看更改」可核对 SSH 账号、主机、端口、完整路径和逐行差异。「继续编辑」会保留草稿，「确认保存」才写到该主机。文件保存后可回到原目录，服务启停由用户单独操作。

保存前重新比较远端文件的 SHA-256。若内容已变，编辑器保留草稿并提示「与远端重新比较」。此时比较的是最新远端内容与当前草稿，可继续编辑并合并对方的改动，再重新确认。写入使用当前 SSH 账号，在同一目录准备临时文件，校验内容、权限及属主后替换原文件。

编辑器支持最大 512 KiB 的 UTF-8 普通文件，保留 UTF-8 BOM 及统一的 LF 或 CRLF 换行。符号链接需选取其目标文件编辑。只读文件保存失败时仍可返回草稿。

## macOS 打包版验收

运行 `npm run package` 和 `node scripts/terminal-ssh-file-browser-smoke.mjs --edit-text`。两台 Alpine Docker SSH 主机均使用 tester 账号，路径均为 `/srv/checkout/config/app.conf`。文件带 UTF-8 BOM、中文注释和 CRLF。每台主机启动一个 HTTP 服务，从各自配置读取监听端口，并记录进程 PID 和启动次数。

| 操作 | 实测结果 |
|---|---|
| 先打开生产文件，再在 QA 把 8300 改为 8400 | 读取到各自主机的注释；预览标明 QA 和完整路径，显示删除与新增的端口行。取消后两端文件逐字节等于原文。 |
| 再次预览并确认 | 只有 QA 的端口行变化。BOM、CRLF、文件模式 0640、UID 1000、GID 1000 均保留。两台 HTTP 服务仍在 8300 响应，PID 和各一次的启动计数保持原值。 |
| 预览把 QA 端口改为 8500，从另一进程将日志级别改为 warn，再点确认 | 编辑器提示冲突并保留 8500 的草稿。远端仍为 8400 和 warn。重新比较可见草稿会将 warn 改回 info。回到编辑器保留 warn，重新确认后，QA 为 8500 和 warn，生产仍为 8300 和 info。 |
| 打开只读文件和二进制文件 | 只读文件保存时显示权限错误，原文保留；二进制文件提示仅支持 UTF-8 文本。 |
| 关闭文件面板 | 原 SSH 窗格仍有先前输入的草稿。 |

目录浏览、定位及文件上传下载回归使用 `node scripts/terminal-ssh-file-browser-smoke.mjs --check-only`。

[保存前核对主机、路径和 diff](assets/macos-terminal/ssh-text-editor/review.png) · [远端冲突时保留本地草稿](assets/macos-terminal/ssh-text-editor/conflict.png)
