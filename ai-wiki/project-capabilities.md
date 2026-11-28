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
| Git 源代码管理工作台与三路冲突解决器（仓库登记与状态概览、变更分组 List/Tree 切换、暂存/取消暂存/放弃更改、Commit / Commit & Push / Amend、并排与行内词级 Diff + 轻量语法着色、Hunk 与多选行局部暂存、应用内三路冲突点选与实时合成解决器、Stash `-u` 推入/Diff 预览/Pop、可搜索分支增删改、提交历史检查器、单文件 `--follow` 历史与 cherry-pick） | `contracts/git.ts`、`core/git-parse.ts`、`core/git-diff.ts`、`core/git-merge.ts`、`main/git-host.ts`、`main/git-runner.ts`、`renderer/pages/git.tsx`、`git-changes.tsx`、`git-diff-view.tsx`、`git-merge-editor.tsx`、`git-history.tsx` | `docs/modules/git.md`（GIT-R1～R33） |
| 开发工具页 | `src/tools/`、`renderer/pages/tools.tsx` | `devtools.md` |
| 通用 RSS 离线阅读器（RSS/Atom/JSON Feed 订阅、主页自动发现、OPML 导入导出、宽屏三栏阅读、分组与右键菜单、并发与 304 条件刷新、搜索/收藏/静音词过滤、按需提取全文、安全富文本与 200 MB 离线配图缓存） | `contracts/rss.ts`、`main/rss.ts`、`main/rss-feed.ts`、`main/rss-html.ts`、`main/rss-readability.ts`、`main/rss-image-cache.ts`、`main/rss-net.ts`、`main/rss-opml.ts`、`main/rss-settings.ts`、`renderer/pages/rss.tsx` | `docs/modules/rss.md` |
| 平台（菜单栏、退出确认、关闭窗口即退出） | `main/tray.ts`、`main/quit-coordinator.ts` | `platform.md` |

## 项目边缘吸附面板

- 已完成（待归档）：固定项目在屏幕右边缘显示标记，悬停速览、点击操作待办 / 服务 / 目录。需求 PROJECT-R35～R39、PLATFORM-R17；说明见 `workstreams/active/FTR-2026-10-23-project-dock/WALKTHROUGH.md`。
