# 逐功能对接索引

更新日期：2026-10-22

正式 UI 第一版已接入下表中已实现核心的功能，范围、未覆盖项和验证结果见 [UI 交付说明](ui-first-release.md)；下表 UI 列的“正式 UI 未实现”以该说明为准逐项更新。

状态：F-T01、F-T03、F-T06 的任务子集及 F-T02、F-T04、F-T05、F-P01 至 F-P05、F-C01 基础核心、F-D01／F-C03 三来源查询、F-D02 操作复用，以及 F-H01 节假日缓存／刷新、F-C02 重复日程、F-C04 改期准备和聚合接线、F-D03 今日排序和 F-E01—F-E05 env 已实现契约、Mock、SQLite 和真实 IPC。当前应用 0.0.14／schema 12／Env 0.1.0、CalendarEvents 0.2.1、Schedule 0.4.0／TodayOrdering 0.1.0／Holidays 0.1.0；本轮实际验证见[env 报告](env-core.md)。正式产品 UI 未实现，其他功能仍待编写契约。

2026-10-21 起，F-S01—F-S04、F-A03 及 F-A02 菜单栏子集也已实现：应用 0.0.15／schema 13／Services 0.1.0，见[服务交付报告](services-core.md)。随后 F-R02—F-R04 作品发售也已实现：应用 0.0.16／schema 14／Releases 0.1.0、Tasks 0.7.0、Schedule 0.5.0，见[发售交付报告](releases-core.md)；F-R01 通用 RSS 暂缓。F-G01—F-G03 Git 快捷操作也已实现：应用 0.0.17／schema 15／Git 0.1.0，见 [Git 交付报告](git-core.md)。

基础[技术验证](storage-spike.md)、[普通任务核心](task-core.md)、[项目组织核心](task-organization-core.md)、[子任务核心](task-subtasks-core.md)、[重复核心](task-recurrence-core.md)、[父任务备注附件](task-notes-core.md)、[项目资源](project-resources-core.md)、[手动日程](calendar-events-core.md)、[聚合查询](schedule-queries-core.md)与[节假日核心](holidays-core.md)已实现；下面逐项区分当前可用子集与尚未交付范围。

本文件落实“每个功能都有完整对接说明”的要求。可点击文档已存在；代码样式的路径是**计划创建的文档**，不代表已经有相应 API。开发某项功能时按[模板](feature-handoff-template.md)补齐契约版本、真实代码／Mock 位置和验证结果。

所有计划路径均相对于 `docs/engineering/`。分组是对接范围，不是首版范围或开发顺序；复杂功能可以再拆分，不能漏掉原需求。总范围以[需求总表](../requirements.md)及模块文件为准。

## Todo

需求来源：[内置 Todo](../modules/todo.md)。

| ID | 功能及对接重点 | 需求依据 | 计划文档 |
| --- | --- | --- | --- |
| F-T01 | 创建／编辑任务、双日期与粒度、可空字段；不含优先级、标签和主动提醒 | TODO-R1、TODO-R3、TODO-R4、TODO-R14、TODO-R23、TODO-R24、TODO-R35 至 TODO-R38 | [todo-basics.md](features/todo-basics.md)（首批子集） |
| F-T02 | 全局／项目 Inbox、自定义清单、多清单与单项目归属、移动后的查询结果 | TODO-R7、TODO-R8、TODO-R25 至 TODO-R32、TODO-R39 至 TODO-R43 | [todo-organization.md](features/todo-organization.md) |
| F-T03 | 一层子任务、无独立日期、父任务自动完成和自动恢复；发售事项例外 | TODO-R9 至 TODO-R13、TODO-R44 至 TODO-R48 | [todo-subtasks.md](features/todo-subtasks.md) |
| F-T04 | 备注、文字链接、图片与文件附件，保存及读取 | TODO-R15、TODO-R16、TODO-R60 至 TODO-R65 | [todo-notes.md](features/todo-notes.md) |
| F-T05 | 两种重复方式、不积压、跳过错过期次、子任务重置、不保留逐期历史 | TODO-R17 至 TODO-R22、TODO-R49 至 TODO-R59 | [todo-recurrence.md](features/todo-recurrence.md) |
| F-T06 | 完成／撤销完成、普通完成记录、跨入口更新与当天保留 | TODO-R1、TODO-R10、TODO-R11、TODO-R33、TODO-R34、TODO-R44、TODO-R45、TODO-R47 | [todo-completion.md](features/todo-completion.md)（首批子集） |

TODO-R2 的来源待办由 F-R03 承接；TODO-R5、TODO-R6 的日期与今日规则由 F-D01 承接。它们不是普通任务接口可自由覆盖的默认值。

| 当前交付 | 契约／Mock | 实际核心 | UI |
| --- | --- | --- | --- |
| F-T01 手工任务标题／双日期／读取／编辑 | Tasks 0.6.0 已有，含日期工具、归属字段、夹具和示例 | SQLite、正式迁移、IPC 已实现；跨窗口及重启已测 | 可接 Mock 或真实核心；正式 UI 未实现 |
| F-T06 普通任务手动完成／恢复及父子联动 | Tasks 0.6.0 已有 | 事务保存、版本保护、提交后事件已实现并验证 | 可接 Mock 或真实核心；正式 UI 未实现 |
| F-T03 一层子任务、删除／排序及父子联动 | Tasks 0.6.0 已有，含夹具、共享 Mock 和示例 | schema 9 下继续验证；接入重复推进与撤销 | 可接 Mock 或真实核心；正式 UI 未实现 |
| F-T05 固定／完成间隔重复、双日期推进与单次撤销 | Tasks 0.6.0 已有，含共享规则、Mock、可撤销夹具和示例 | schema 4、原子推进和持久撤销；开发／打包双窗口重启通过 | 可接 Mock 或真实核心；正式 UI 未实现 |
| F-T04 父任务 Markdown、图片与文件附件 | TaskNotes 0.1.0、Tasks 0.6.0，含共享 Mock、夹具和示例 | schema 5、内部副本与窗口文件桥接已实现；最新验证见[报告](task-notes-core.md) | 可接 Mock 或真实核心；正式 UI 未实现 |

代码、表结构及验证见[普通任务基础说明](task-foundation.md)。F-T03 的一层子任务及 F-T06 的父子联动已交付，见[子任务核心报告](task-subtasks-core.md)。重复核心见 [F-T05](features/todo-recurrence.md)与[交付报告](task-recurrence-core.md)；备注附件接口见 [F-T04](features/todo-notes.md)，最新回归见[项目资源报告](project-resources-core.md)。今日保留和其余功能未因上述子集交付而完成。

F-T02 与 F-P01 的[组织规则](task-organization-design.md)已确认并实现；Organization 0.2.0 契约、共享 Mock 与真实 IPC 已通过[组织阶段验证](task-organization-core.md)，并在 schema 4 的[重复交付](task-recurrence-core.md)中继续回归通过。两份功能文档已完整交付，正式 UI 尚未实现。

## 项目与资料

需求来源：[项目](../modules/projects.md)。

| ID | 功能及对接重点 | 需求依据 | 计划文档 |
| --- | --- | --- | --- |
| F-P01 | 广义项目、固定分类、手动归档／恢复、隐藏规则和关联视图刷新 | PROJECT-R1 至 PROJECT-R9、PROJECT-R22、PROJECT-R23 | [project-lifecycle.md](features/project-lifecycle.md) |
| F-P02 | 里程碑、可选目标日期、关联任务、手动达成／恢复 | PROJECT-R10 至 PROJECT-R13、PROJECT-R26 至 PROJECT-R29 | [project-milestones.md](features/project-milestones.md) |
| F-P03 | 项目概览统计、子任务和重复任务的计数口径 | PROJECT-R14、PROJECT-R30 | [project-overview.md](features/project-overview.md) |
| F-P04 | 单篇 Markdown 项目说明、图片／文件、保存当前内容 | PROJECT-R15、PROJECT-R16、PROJECT-R20、PROJECT-R21、PROJECT-R24、PROJECT-R27 | [project-notes.md](features/project-notes.md) |
| F-P05 | 独立 Markdown 文档的新建／编辑／查看、扁平列表、附件、不保留版本 | PROJECT-R17 至 PROJECT-R21、PROJECT-R24 至 PROJECT-R27 | [project-documents.md](features/project-documents.md) |
| F-P06 | 可选的项目主目录、选择器从主目录打开、新建时自动登记 Git、目录失效提示 | PROJECT-R31 至 PROJECT-R34 | [project-directory.md](features/project-directory.md) |
| F-P07 | 项目的链接与信息：链接打开、文字复制、统一编辑排序；边缘面板分标签 | PROJECT-R41、PROJECT-R42 | [project-links.md](features/project-links.md) |

| 当前交付 | 契约／Mock | 实际核心 | UI |
| --- | --- | --- | --- |
| F-P02 里程碑 | Milestones 0.1.0；任务视图使用 Tasks 0.6.0 | schema 6、父任务关联、跨项目解绑、手动达成 | 可接入；正式 UI 未实现 |
| F-P03 当前概览 | Organization 0.2.0 getOverview | 父任务当前状态与里程碑分别计数 | 可接入；正式 UI 未实现 |
| F-P04 项目说明 | ProjectContent 0.1.0 | Markdown 与受管理附件，共享项目修订 | 可接入；正式 UI 未实现 |
| F-P05 独立文档 | ProjectContent 0.1.0 | 扁平列表、标题搜索、独立修订、删除及附件清理 | 可接入；正式 UI 未实现 |
| F-P06 项目主目录 | Organization 0.3.0 `projectDirectory`、Git `registerProjectDirectory` | schema 16、主进程磁盘检查、选择器起始目录 | 已接入正式 UI；测试未运行 |
| F-P07 链接与信息 | Organization 0.4.0 `projects.getLinks`、`projects.setLinks` | schema 18、整表保存、项目修订 | 已接入概览和边缘面板；测试未运行 |

四项共用[夹具和示例](../../src/examples/project-resources-client.ts)，验证结果见[项目资源报告](project-resources-core.md)。F-T04、F-P04、F-P05 共用附件文件队列与启动恢复。F-C01 已新增[手动日程和图片](features/calendar-events.md)，四类内容共用队列；日程仅支持四种栅格图片，不接收其他文件。

## env

需求来源：[env](../modules/env.md)。

F-E01—F-E05 已交付 Env 0.1.0、schema 12、共享 Mock、真实文件协调器、IPC 和可运行客户端示例；开发／打包双窗口、重启及原生选择验证见[交付报告](env-core.md)。正式编辑器、表格、排序和确认 UI 尚未实现。[实施计划](../plans/2026-10-20-2228-feat-project-env-management-plan.md)中的边界已用于本轮实现。

| ID | 功能及对接重点 | 需求依据 | 计划文档 |
| --- | --- | --- | --- |
| F-E01 | 多个本机目标路径、初始化、明文原始备份；目标不存在等边界 | ENV-R1 至 ENV-R3、ENV-R13、ENV-R14、ENV-R19 | [env-targets.md](features/env-targets.md) |
| F-E02 | 多套独立配置、文本／表格编辑与一致性、解析错误、明文保存 | ENV-R4、ENV-R15、ENV-R19 | [env-editing.md](features/env-editing.md) |
| F-E03 | 单选／组合应用、顺序、冲突选择、全局覆盖偏好、完整替换；不保存命名组合 | ENV-R5 至 ENV-R12 | [env-apply.md](features/env-apply.md) |
| F-E04 | 外部修改检测、用户选择导入、新建配置、自己的写入与外部变更区分 | ENV-R16、ENV-R17 | [env-external-changes.md](features/env-external-changes.md) |
| F-E05 | 原始备份读取与恢复、失败和写入冲突、原备份保留 | ENV-R3、ENV-R18 | [env-restore.md](features/env-restore.md) |

## 本地服务

需求来源：[服务](../modules/services.md)。

2026-10-21 已确认 SERVICE-R15—R37 及 PLATFORM-R15、R16，并按[实施计划](../plans/2026-10-21-1058-feat-local-services-plan.md)交付 Services 0.1.0、schema 13、共享 Mock、真实进程管理、IPC 和可运行示例；验证与未验证项见[交付报告](services-core.md)。2026-10-24 按 SERVICE-R38—R41 升级为 Services 0.2.0／schema 17（后台服务、服务环境变量、非交互执行），见[服务页优化](../../ai-wiki/mini-plans/MINI-2026-10-24-service-background-env.md)。正式服务页面未实现。

| ID | 功能及对接重点 | 需求依据 | 计划文档 |
| --- | --- | --- | --- |
| F-S01 | 项目内服务配置、自定义命令与按钮、运行目录和执行方式 | SERVICE-R1、SERVICE-R2、SERVICE-R6、SERVICE-R7 | [service-definitions.md](features/service-definitions.md) |
| F-S02 | 独立手动启停、重启／操作、运行实例和拥有关系；不自动启动、不提供项目批量操作 | SERVICE-R2、SERVICE-R7、SERVICE-R10 至 SERVICE-R13 | [service-execution.md](features/service-execution.md) |
| F-S03 | 内置端口／SSH 隧道状态、状态未知或检查失败；不提供自定义检查命令 | SERVICE-R3、SERVICE-R4、SERVICE-R14 | [service-status.md](features/service-status.md) |
| F-S04 | 每项服务的 stdout／stderr 流、订阅清理、停止和重启后的日志清理 | SERVICE-R5、SERVICE-R8、SERVICE-R9、SERVICE-R13 | [service-logs.md](features/service-logs.md) |

退出协调由 [F-A03](features/application-quit.md) 负责；状态检查不能授予对外部进程的停止权。

## Git

需求来源：[项目 Git 快捷操作](../modules/git.md)。2026-10-21 已确认 GIT-R1—R14，并按[实施计划](../plans/2026-10-21-1734-feat-project-git-plan.md)交付核心、IPC、共享 Mock、示例与对接文档；项目内 Git 面板未实现。

| ID | 功能及对接重点 | 需求依据 | 计划文档 |
| --- | --- | --- | --- |
| F-G01 | 项目内登记本机仓库、状态（分支、未提交改动、领先／落后）、凭据与环境、排队与退出等待 | GIT-R1、GIT-R3、GIT-R4、GIT-R13、GIT-R14 | [git-repositories.md](features/git-repositories.md) |
| F-G02 | fetch、pull（只快进／分叉时选择）、push（建立上游、无强制推送）、切换分支 | GIT-R2、GIT-R9—GIT-R12 | [git-sync.md](features/git-sync.md) |
| F-G03 | 从其他分支列出可选提交、按时间顺序 cherry-pick、冲突时中止／继续／跳过 | GIT-R5—GIT-R9、GIT-R12 | [git-cherry-pick.md](features/git-cherry-pick.md) |

## 开发工具

需求来源：[开发工具合集](../modules/devtools.md)。2026-10-21 已确认 TOOLS-R1—R5，并按[实施计划](../plans/2026-10-21-1734-feat-dev-tools-plan.md)交付纯函数库、测试、示例与对接文档；全局“工具”页未实现。

| ID | 功能及对接重点 | 需求依据 | 计划文档 |
| --- | --- | --- | --- |
| F-X01 | UUID、编解码、哈希、JWT 解码、时间戳与时区的纯函数库；不联网、不保存 | TOOLS-R1—TOOLS-R5 | [dev-tools.md](features/dev-tools.md) |

## 来源与作品发售

需求来源：[RSS／发售](../modules/rss.md)。

2026-10-21 已确认 RSS-R18—R32：首版经 Google 日历 iCal 私密地址接入 Bell Alert，F-R01 通用 RSS 暂缓。按[实施计划](../plans/2026-10-21-1459-feat-release-calendar-plan.md)已交付 F-R02—F-R04 的核心、契约、共享 Mock、IPC 与示例，验证与未验证项见[交付报告](releases-core.md)；正式设置页与今日“作品发售”分区未实现。

| ID | 功能及对接重点 | 需求依据 | 计划文档 |
| --- | --- | --- | --- |
| F-R01 | 通用 RSS 获取和内容结果、来源错误与更新状态；具体来源管理尚待细化 | RSS-R1 | `features/rss-ingestion.md`（暂缓，RSS-R21） |
| F-R02 | 作品发售来源适配、电子版整卷识别、跨平台合并、原来源追溯 | RSS-R2、RSS-R4、RSS-R8 至 RSS-R11 | [release-ingestion.md](features/release-ingestion.md) |
| F-R03 | 发售日生成唯一待办、首次接入起点、迟到补生成、手动完成且不重置状态 | TODO-R2、RSS-R4、RSS-R5、RSS-R7、RSS-R11 至 RSS-R14 | [release-tasks.md](features/release-tasks.md) |
| F-R04 | 最早有效日期、明确改期、取消标记、待办计划更新与日期缺失边界 | RSS-R6、RSS-R11、RSS-R15、RSS-R16 | [release-updates.md](features/release-updates.md) |

RSS-R3、RSS-R12、RSS-R17 的今日显示、当天完成保留和不主动通知由 F-D01 统一说明；日历展示由 F-C03 对接。Bell Alert 经 Google 日历仍是接入研究路线，不表示 reiPanel 已有可调用的同步接口。

## 节假日

需求来源：[节假日](../modules/holidays.md)。

| ID | 功能及对接重点 | 需求依据 | 计划文档 |
| --- | --- | --- | --- |
| F-H01 | 中国节假日、调休补班、日期查询、工作日判定、来源缺失及更新状态 | HOLIDAY-R1 至 HOLIDAY-R8、CALENDAR-R19 | [holidays.md](features/holidays.md) |

Holidays 0.1.0、schema 9 已提供年度缓存、内置 2025／2026、启动与手动刷新、逐年失败保留、来源状态、独立和共享 Mock，以及可执行示例，见[交付报告](holidays-core.md)。今日／日历消费同一份日期安排；不能在界面中把所有周末直接当休息日或把 unknown 当工作日。正式标记／刷新 UI 尚未实现；仅工作日重复已由 [F-C02](features/calendar-recurrence.md) 接入相同缓存。

## 日历

需求来源：[日历](../modules/calendar.md)。

| ID | 功能及对接重点 | 需求依据 | 计划文档 |
| --- | --- | --- | --- |
| F-C01 | 手动日程创建／编辑、全天／定时／跨天、文字图片链接、可选项目、无完成状态或提前提醒 | CALENDAR-R1、CALENDAR-R2、CALENDAR-R4、CALENDAR-R5、CALENDAR-R13 至 CALENDAR-R15、CALENDAR-R22、CALENDAR-R24 至 CALENDAR-R27 | [calendar-events.md](features/calendar-events.md)（基础核心；今日呈现见 F-D01） |
| F-C02 | 重复规则、结束条件、修改／删除的三种范围、工作日及例外 | CALENDAR-R3、CALENDAR-R16 至 CALENDAR-R19 | [calendar-recurrence.md](features/calendar-recurrence.md) |
| F-C03 | 月／日范围查询、类型／项目筛选、任务双日期和同日合并、里程碑、发售、节假日、归档切换 | CALENDAR-R6 至 CALENDAR-R10、CALENDAR-R12、CALENDAR-R20、CALENDAR-R21；RSS-R2；HOLIDAY-R3 | [calendar-query.md](features/calendar-query.md) |
| F-C04 | 拖动日程／任务改期、目标字段、重复修改范围、失败恢复；合并条目明确选择计划／截止／两者 | CALENDAR-R11、CALENDAR-R18、CALENDAR-R20 | [calendar-rescheduling.md](features/calendar-rescheduling.md)（核心已实现；正式拖动 UI 未实现） |

F-C01 的 CalendarEvents 0.1.0、共享 Mock、SQLite schema 7 与真实客户端已实现；开发／打包双窗口、重启及图片验证见[报告](calendar-events-core.md)。F-C03 已交付父任务／手动日程／里程碑三来源聚合；CALENDAR-R5 已由 F-D01 查询承接，见[原聚合交付](schedule-queries-core.md)。Schedule 0.2.0 追加独立 holidays 元数据与类型筛选，项目筛选不隐藏全局节假日，见[本轮交付](holidays-core.md)。F-C02 已交付 CalendarEvents 0.2.0、Schedule 0.3.0 和 schema 10，见[重复日程报告](calendar-event-recurrence-core.md)。F-C04 已交付纯准备、保存恢复和真实客户端证明，见[改期报告](calendar-rescheduling-core.md)；正式日历与拖动 UI、发售来源尚未实现。

CALENDAR-R23 的个人外部日历暂缓不产生当前接入接口。

## 今日

需求来源：[今日](../modules/today.md)。

| ID | 功能及对接重点 | 需求依据 | 计划文档 |
| --- | --- | --- | --- |
| F-D01 | 默认首页的分区查询、日期与归档优先级、旧任务、当天完成、日程和里程碑、跨天刷新 | TODAY-R1、TODAY-R2、TODAY-R6 至 TODAY-R13；TODO-R5、TODO-R6、TODO-R34；RSS-R3、RSS-R12、RSS-R17；HOLIDAY-R3 | [today-query.md](features/today-query.md) |
| F-D02 | 今日页创建任务／日程、修改日期／编辑日程，复用原功能契约及刷新结果 | TODAY-R4、TODAY-R5 | [today-actions.md](features/today-actions.md) |
| F-D03 | 今日任务拖动排序、顺序保存范围和插入位置；不改变任务日期 | TODAY-R3 | [today-ordering.md](features/today-ordering.md) |

F-D01 已有五组只读快照、固定当天 holidays 元数据及共享 Mock／真实客户端，F-D02 已提供来源写接口复用和刷新接线。F-D03 已提供独立持久排序、冲突保护、事件及完整示例，见[报告](today-ordering-core.md)。正式首页、分区 UI、拖动／键盘／动效和 RSS 接入尚未实现。

## 桌面与持久化

需求来源：[运行](../modules/platform.md)。

| ID | 功能及对接重点 | 需求依据 | 计划文档 |
| --- | --- | --- | --- |
| F-A01 | macOS 单机本地数据、初始化、附件复制、系统时区上下文、持久化失败；无当前导出／整体恢复接口 | PLATFORM-R1 至 PLATFORM-R8、PLATFORM-R13、PLATFORM-R14 | `features/local-data.md` |
| F-A02 | 主窗口、菜单栏呼出与退出入口、默认今日页、手动启动 | PLATFORM-R9 至 PLATFORM-R11、TODAY-R1 | [desktop-host.md](features/desktop-host.md)（本次只交付菜单栏子集） |
| F-A03 | 所有正常退出入口的确认／取消、仅停止自有运行实例、失败及异常退出边界 | PLATFORM-R9、PLATFORM-R10、PLATFORM-R12、SERVICE-R10、SERVICE-R11 | [application-quit.md](features/application-quit.md) |

## 暂缓及尚未形成具体功能的范围

- 需求总表 R3 的飞书接入、其他尚未明确的第三方记录来源：不生成假接口。
- CALENDAR-R23 的个人外部日历、PLATFORM-R4 至 PLATFORM-R8 的多电脑／手机／完整离线／整体导出与恢复：按模块决定暂缓。
- 通用来源转换成任务、日程或资料，以及“分配”的具体含义：继续细化，不由开发者自行扩成任意自动化系统。
- env 语法、服务异常和来源更新等未定细节：在对应功能文档中列出，开发前补齐影响该功能的部分。手动日程基础规则已按 R24–27 确认；聚合按 CALENDAR-R28 与 TODAY-R7／R12／R13 确认并实现。默认跟随 Mac 时区、附件复制及 env 明文保存已确认，不重复当作待定问题。

## 后续维护

创建真实功能文档后，将计划路径改成可点击链接，并逐项记录契约状态、核心状态、UI 状态和验证结果。每个功能文档应引用这里的 ID 与原需求编号；一次代码交付涉及多个功能时，更新所有受影响文档。

F-A01 中的父任务附件复制、失败处理与启动恢复已随 [F-T04](features/todo-notes.md) 实现；项目说明与文档附件也已随 F-P04／F-P05 实现；日程图片也已随 F-C01 实现；整体导出／备份及其余平台能力仍待实现。
