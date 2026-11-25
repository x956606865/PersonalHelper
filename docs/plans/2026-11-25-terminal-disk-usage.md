# 从系统性能查看磁盘空间

在 Mac 或 SSH 窗格打开「系统性能」，点击「磁盘」。面板显示该主机各挂载点的总容量和可用空间。可以点击挂载点填入路径，也可以直接修改扫描目录。点「扫描」后，子目录按实际磁盘占用从大到小排列。点击目录可继续下钻，点击「上一级」查看父目录。

目录统计独立于性能指标的刷新周期。扫描使用当前账号权限，限制在起始文件系统内。遇到部分目录无法读取时会标注结果不完整。取消操作和关闭面板都会停止当前扫描。

## macOS 打包版验收

运行 `node scripts/terminal-disk-smoke.mjs`。脚本使用隔离配置、临时 SSH 密钥和一次性 Alpine Docker 主机。Mac 与 SSH 使用相同的绝对路径，分配不同的实际文件内容。

| 场景 | 实际结果 |
|---|---|
| 查看挂载点 | 两边均列出容量和可用空间。点根挂载点只填入路径，未开始扫描。 |
| 扫描 Mac | cache 为 4,194,304 字节，logs 为 1,048,576 字节。点 cache 能看到 objects，返回后恢复当前目录的排行。 |
| 扫描 SSH | logs 为 6,299,648 字节，cache 为 1,052,672 字节。点 logs 能看到 archive。两个环境的四个数值分别与各自主机直接运行 du -sk 的结果一致。 |
| 中途取消 SSH 扫描 | 为稳定复现，脚本在 15,000 个文件的目录中暂停正在遍历的真实 du 进程。点击「取消扫描」后，在远端核实 PID 231 收到 SIGTERM；恢复调度后确认该 PID 消失，界面显示「扫描已取消」。 |
| 继续使用原窗格 | 关闭面板后在 SSH 草稿末尾直接键入 -ok，随后在原 Shell 执行命令，PID 仍为 180。切回 Mac，原草稿仍在。 |

类型检查、打包及 git diff --check 通过。

[本机排行](assets/macos-terminal/disk-usage/mac.png) · [远端排行](assets/macos-terminal/disk-usage/ssh.png) · [取消扫描](assets/macos-terminal/disk-usage/cancelled.png)
