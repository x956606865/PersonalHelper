# SSH 文件浏览器中的日志

在「SSH 文件传输」里选中文件，点「查看日志」可预览末尾 200 行。「跟随」从该文件当前的末尾 200 行开始实时显示。面板标明 SSH 主机和完整路径；「返回目录」保留原目录和文件选择。

「暂停」冻结当前画面，可滚动、选中和复制文字。后台继续接收数据，「继续跟随」显示最新内容。查看器在内存中保留最近 262,144 个 UTF-16 代码单元，超过后提示「仅显示最近内容」。跟随使用远端 tail -f，追踪打开的文件；日志轮转并替换同名文件后，可返回目录重新打开。关闭或返回目录会停止读取。

## macOS 打包版验收

运行 `node scripts/terminal-ssh-file-browser-smoke.mjs --logs`。使用临时工作台配置、临时 SSH 密钥和两台独立的 Alpine Docker 主机，均在 /srv/checkout/logs/app.log 写入 240 行。

| 操作 | 实际结果 |
|---|---|
| 先预览生产，再预览 QA | 两次逐字核对，各自只显示第 041 至 240 行。预览完成后 QA 没有 tail 进程。返回目录时保留 app.log 的选中状态。 |
| 在 QA 点「跟随」，向两台主机追加不同标记 | QA 的日志只新增一行「ERROR 订单校验失败 · QA」。生产主机没有启动 tail。 |
| 暂停，选中错误信息，按 ⌘C，再向 QA 追加一行 | 捕获了原生复制事件并核对选区文字。测试拦截了系统剪贴板写入。等待新行期间，正文、选区和滚动位置保持原样。 |
| 继续跟随，关闭面板 | 暂停期间的新行出现一次。继续跟随沿用 PID 104，关闭后确认远端 /proc/104 消失。 |
| 回到 SSH 草稿继续输入 | 光标仍在第 5 个字符后，键入 QA 得到 echo QA end，随后执行命令核对 Shell PID 仍为 76。 |

类型检查和打包通过。原有 SSH 文件传输验收也通过，包括两台主机的同名文件下载、65,536 字节文件上传及内容核对。复测命令为 `node scripts/terminal-ssh-file-browser-smoke.mjs --check-only`。

[末尾预览](assets/macos-terminal/ssh-file-log/preview.png) · [跟随 QA](assets/macos-terminal/ssh-file-log/following.png) · [暂停后选中报错](assets/macos-terminal/ssh-file-log/paused.png)
