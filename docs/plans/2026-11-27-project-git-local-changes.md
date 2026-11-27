# 项目 Git 面板保留本地改动

旧版在切换分支、pull 和 cherry-pick 前读取工作区状态。只要有已跟踪文件发生改动，工作台就提前返回，连具体的 Git 命令都没启动。push 原先已允许工作区有改动。现在这四项操作都交给 Git 判断，面板的「最近一次输出」保留命令、退出码和文件名。

## macOS 打包版验收

在隔离配置中启用项目模块，登记本机临时仓库，使用另一个临时裸仓库充当 origin。在工作树留下已跟踪的订单草稿和未跟踪的笔记，从项目 Git 面板逐项操作。

| 操作 | 实际结果 |
|---|---|
| 切换到远端 release，再切回 main | 建立了跟踪分支，两次切换均成功。 |
| pull，随后应用 release 的订单报表提交 | main 快进取到了部署配置，cherry-pick 成功应用了报表。 |
| push | origin 的 main 包含报表，订单文件仍为已提交的原值。 |
| 切换到修改了同一订单的分支 | Git 拒绝覆盖并列出 order.txt。当前分支、HEAD、订单草稿和未跟踪笔记均保持原样。 |

[Git 原始输出截图](assets/project-git-local-changes/protected-file.png)

打包后运行 `node scripts/git-local-changes-smoke.mjs` 可复测。另用 GitRunner 和真实临时仓库验证了切分支、拉取和 cherry-pick 遇到重叠改动时的拒绝，以及同一文件在暂存区和工作区分别保留不同草稿、未跟踪文件受保护。GitRunner 的 8 项测试全部通过。
