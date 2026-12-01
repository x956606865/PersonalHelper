# 产品能力

> 概要清单。权威需求在 `docs/modules/*.md`（带 TODO-R / PROJECT-R / SERVICE-R / PLATFORM-R 编号），交付说明在 `docs/engineering/`。

## 能力清单

| 能力 | 主要模块 | 需求文档 |
|---|---|---|
| 待办（任务、子任务、重复、备注附件、Inbox、清单） | `contracts/tasks.ts`、`renderer/pages/todo.tsx` | `docs/modules/todo.md` |
| 今日与日历（日程、节假日、发售日、今日排序） | `schedule`、`calendarEvents`、`holidays`、`todayOrdering`、`releases` | `today.md`、`calendar.md` |
| 滴答清单单向导入（重复事项 → 日程 / 待办） | `didaImport`、`main/dida-import-host.ts`、`core/dida-import-rules.ts` | `todo.md`（TODO-R66～R70） |
| 项目（说明、文档、里程碑、主目录、项目内任务、项目侧栏切换、全部项目的服务 / env 总览） | `organization`、`projectContent`、`milestones`、`projectDirectory` | `projects.md` |
| 看板（自由组合的卡片网格，布局存 `userData/dashboard.json`；含 Docker、端口占用、Homebrew、自定义命令、项目 Git 卡片） | `dashboard`、`docker`、`localTools`、`main/dashboard-host.ts`、`main/docker-host.ts`、`main/local-tools-host.ts`、`renderer/pages/dashboard.tsx`、`renderer/dashboard/cards.tsx` | `dashboard.md` |
| 项目 env 管理 | `env`、`main/env-host.ts` | `env.md` |
| 本地服务（启停、自定义操作、端口状态、日志、遗留进程） | `services`、`main/services-host.ts`、`main/service-runner.ts` | `services.md` |
| Git 源代码管理工作台与三路冲突解决器（左栏顶部 5 图标 Tab 同级主从导航：文件变动 / Stashes / 提交历史 / 摘取提交 / 命令日志、List/Tree 切换、软件级本地忽略与「全部暂存」跳过及冲突/阻拦自动穿透、Commit / Commit & Push / Amend、暂存区门禁 ✨ AI 流式生成英文 Conventional Commits 提交说明与草稿意图扩写、并排与行内词级 Diff + 词法 Token 流格式化差异智能过滤与 `仅格式` 标记、Hunk 与多选行局部暂存、应用内三路冲突点选与实时合成解决器、Stash `-u` 推入/三路同步状态检测/一键清理已一致/对比当前剩余差异预览/Pop、可搜索分支增删改、单文件 `--follow` 历史） | `contracts/git.ts`、`core/git-parse.ts`、`core/git-diff.ts`、`core/git-merge.ts`、`core/git-local-ignore.ts`、`core/git-commit-message.ts`、`main/git-host.ts`、`main/git-runner.ts`、`main/git-local-ignore-store.ts`、`renderer/pages/git.tsx`、`git-changes.tsx`、`git-diff-view.tsx`、`git-merge-editor.tsx`、`git-history.tsx` | `docs/modules/git.md`（GIT-R1～R38） |
| 开发工具页 | `src/tools/`、`renderer/pages/tools.tsx` | `devtools.md` |
| 通用 RSS 离线阅读器（RSS/Atom/JSON Feed 订阅、主页自动发现、OPML 导入导出、宽屏三栏阅读、分组与右键菜单、并发与 304 条件刷新、搜索/收藏/静音词过滤、按需提取全文、安全富文本与 200 MB 离线配图缓存） | `contracts/rss.ts`、`main/rss.ts`、`main/rss-feed.ts`、`main/rss-html.ts`、`main/rss-readability.ts`、`main/rss-image-cache.ts`、`main/rss-net.ts`、`main/rss-opml.ts`、`main/rss-settings.ts`、`renderer/pages/rss.tsx` | `docs/modules/rss.md` |
| 多层级表格（可折叠表目录与可选关联项目、6 类内置场景模板与自定义模板保存复用、7 类动态列与表头/全单元格右键菜单、Fractional Rank 父子行树与防环升降级、行/列头/看板卡片拖拽与 FLIP 动效、多行 `Shift` 连选与浮动批量操作栏、表级撤销重做栈与级联删除保护、父行与底部自动 Rollup 汇总、多视图保存切换、树感知检索筛选、1～2 级分组、分栏看板、右侧滑出详情抽屉与 Markdown 备注、CSV/TSV 导入与 `⌘V` 区域粘贴、统一导出下拉菜单） | `contracts/tables.ts`、`core/tables-rank.ts`、`core/tables-columns.ts`、`core/tables-commands.ts`、`core/tables-history.ts`、`core/tables-import.ts`、`core/tables-templates.ts`、`core/tables-projection.ts`、`main/tables-store.ts`、`main/tables-host.ts`、`renderer/pages/tables.tsx`、`tables-toolbar.tsx`、`tables-grid.tsx`、`tables-context-menu.tsx`、`tables-import-dialog.tsx`、`tables-cell.tsx`、`tables-board.tsx`、`tables-drawer.tsx` | `docs/modules/tables.md`（TABLE-R1～R22） |
| 终端与 SSH 运维面板（本机与 SSH 多路复用终端、PM2 进程管理与日志合并轮询、Nginx 站点配置与静态拓扑缓存、兼容纯 `bash` 服务器的轻量 Git 版本指向查看与自动 Stash 安全吐回一键回退面板、Docker/定时任务/防火墙/系统服务/性能监控/常用运维按钮） | `contracts/terminal.ts`、`contracts/terminal-git.ts`、`contracts/terminal-pm2.ts`、`contracts/terminal-nginx.ts`、`main/terminal-host.ts`、`main/terminal-ssh.ts`、`main/terminal-remote-shell.ts`、`main/terminal-git.ts`、`main/terminal-pm2.ts`、`main/terminal-nginx.ts`、`renderer/pages/terminal.tsx`、`terminal-git.tsx`、`terminal-pm2.tsx`、`terminal-nginx.tsx` | `ai-wiki/workstreams/active/FTR-2026-11-30-terminal-git-and-ssh-speed/WALKTHROUGH.md` |
| 平台（菜单栏、退出确认、关闭窗口即退出） | `main/tray.ts`、`main/quit-coordinator.ts` | `platform.md` |
| 项目组与双视角工作空间（左侧主导航「功能视角 ⇄ 项目视角」一键切换、前后端多项目聚合为项目组并指定默认主项目、单项目免编组直入项目视角、全屏专属模块栏快速切换概览/任务/Git/服务/env/接口/数据库/终端/文档/表格、按组隐藏模块、项目组独立保活终端与前后端目录/SSH 快捷开启） | `contracts/project-groups.ts`、`core/project-workspace.ts`、`main/project-groups-store.ts`、`main/project-groups-host.ts`、`renderer/workspace/*` | `docs/modules/project-workspace.md`（WORKSPACE-R1～R12） |

## 项目边缘吸附面板

- 已完成（待归档）：固定项目在屏幕右边缘显示标记，悬停速览、点击操作待办 / 服务 / 目录。需求 PROJECT-R35～R39、PLATFORM-R17；说明见 `workstreams/active/FTR-2026-10-23-project-dock/WALKTHROUGH.md`。
