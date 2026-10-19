# 项目内容、里程碑与统计实施计划

日期：2026-10-19。起点：`de7bbbb`，分支：`feature/project-content-milestones`。

## 目标与完成条件

实现 PROJECT-R10–21、R24–30 的本地核心、运行时契约、Electron 桥、浏览器 Mock 与接入示例。四个能力各有完整 UI 交接文档：项目说明、独立文档、里程碑、项目概览。正式 UI 由后续 UI 开发接入；本轮不实现编辑器、今日页或日历投影、文档历史、回收站、项目删除、远程同步。

## 已确定的产品规则

- PROJECT-R24：项目说明与每篇文档均沿用任务附件规则，100 MiB／文件、50 个／篇；PNG/JPEG/GIF/WebP 预览，其他文件定位或另存；复制到内部，删除 Markdown 标记不删附件。
- PROJECT-R25：独立文档标题必填，允许同名，扁平列表按最近修改排序，仅按标题搜索。
- PROJECT-R26：文档直接删除并清理内部附件；里程碑直接删除，仅解除任务关联；不删除项目。
- PROJECT-R27：归档项目的说明、文档和里程碑仍可编辑、增删、切换达成状态。
- PROJECT-R28：里程碑可选目标日期仅为年月日。
- PROJECT-R29：里程碑可关联同项目的父任务，一个任务可属于多个里程碑；移出项目时自动解绑；子任务随父任务查看。
- PROJECT-R30：概览只计父任务当前状态；重复任务只计当前项，子任务不重复计数；里程碑独立显示达成／总数，不合成百分比。

以上七项均为 session-settled，2026-10-19 用户已明确确认。里程碑达成始终手动切换，任务完成不触发达成。

## 技术决策

1. `ProjectContentClient` 提供说明与文档管理，附件用 `{kind:'project'|'document', id}` 定位归属。`MilestonesClient` 提供里程碑管理。概览通过 `ProjectsClient.getOverview` 读取。
2. 项目说明共享项目 revision；文档、里程碑各自维护 revision。修改以 expectedRevision 为前置条件；无变化不增版本，旧版本的无变化请求仍冲突。事件仅在提交后发出。
3. 新增第 6 个迁移；既有迁移字节保持不变。三类附件用显式外键关系表，并保证同一 asset 只有一个归属。统一清理检查全部关系；所有附件文件操作共享一个队列，启动恢复只执行一次。
4. 文档列表返回元数据，正文与附件按需读取。按 updatedAt、id 倒序分页，游标绑定项目与规范化标题查询。标题查询使用 NFKC 小写字面包含匹配。
5. 里程碑关联表外键指向父任务表，并校验项目一致。任务跨项目移动时同事务解除关联、更新受影响里程碑 revision 并发事件。任务列表新增里程碑视图用于分页读取关联任务。
6. 复用现有 TaskStore 的读取、写事务和错误边界，用有限的 ports 注入项目内容与里程碑存储。附件文件生命周期共享，具体归属写入留在各领域存储。

## 实施单元

### U1 契约、数据结构与共用 ports

- Dependencies：无。
- Files：新增 contracts/project-content.ts、contracts/milestones.ts、core/project-resource-ports.ts、schema/0006-project-resources.sql；修改 result.ts、organization.ts（事件原因）、task-migrations.ts、task-notes-store.ts（跨归属清理）；本计划、modules/projects.md；新增资源契约和迁移测试。
- Approach：先用测试证明缺少资源契约和第 6 迁移，再实现可独立通过验证的基础层。现有公开客户端的扩展放到 U4 同步接入。
- Verification：严格输入、游标绑定、合法日历日期；迁移保留旧数据；跨归属附件唯一、ready、上限、外键；旧附件恢复不删除新归属数据。

### U2 项目内容存储

- Dependencies：U1。
- Files：core/project-content-store.ts、tests/project-content-store.test.ts。
- Approach：通过 ResourcePorts 实现说明读写、文档 CRUD/搜索/分页、附件元数据生命周期。删除文档先解绑并标记附件清理，不自行操作文件系统。
- Patterns：TaskNotesStore 的事务和 CAS、已有 Organization 的游标与错误。
- Verification：先观察新增测试失败；空说明、CAS/no-op、标题规范化与同名、分页搜索、归档可编辑、文档删除保留项目/任务并标记附件清理、附件数量与归属。

### U3 里程碑存储

- Dependencies：U1。
- Files：core/milestone-store.ts、tests/milestone-store.test.ts。
- Approach：通过 ResourcePorts 实现 CRUD、setTasks、setAchieved；提供事务内 unlinkTask 方法供移动流程调用；概览查询放在该存储中通过 overview(projectId) 暴露。
- Verification：先观察新增测试失败；同项目父任务、多里程碑、手动达成、目标日期、旧版冲突、删除保留任务、解绑修订与事件、统计不计子任务。

### U4 文件流程与系统接入

- Dependencies：U1；接入 U2/U3 的稳定 ports，最终验证依赖其实现。
- Files：core/attachment-coordinator.ts、core/task-attachments.ts、core/project-content-attachments.ts、main/task-notes-host.ts（共享文件主机）、新增对应 wire/client 文件；TaskStore、Worker、main/preload、contracts/desktop 与版本声明；mocks/workspace、资源 fixtures；集成测试、测试脚本。
- Approach：先完成共用附件队列和双归属文件宿主，再接入各层。所有新请求和返回都经过运行时校验；读失败与写入结果未知保持现有区别；Mock 与真实核心共享契约和行为。
- Verification：既有任务备注回归；跨三类归属并发导入、删除后清理、源文件消失后仍可用、关闭时待定导出取消；任务两种跨项目移动路径原子解绑；重复任务推进后概览仍仅一项；Mock/SQLite 共享行为测试。

### U5 接入示例、交接与最终验证

- Dependencies：U2–U4。
- Files：examples、desktop smoke、docs/engineering/features 四篇交接、feature-index、core-ui-contract、资源实现报告、README、package 版本。
- Verification：类型检查、浏览器打包、完整核心/契约/SQL测试；开发版与打包版双窗口、两次启动持久化；真实 Electron 文件导入／预览／另存；简化与正式代码审查并修复有效发现。

## 执行安排

native 引擎；U1 完成并提交后，U2、U3 与 U4 中的附件流程可作为独立 worker 波次。共享工作区的文件独占，worker 不写 Git、不运行共享构建；宿主完成集成、权威测试与按单元提交。U4 其余桥接和 Mock 由宿主接入。进度与验证记录写入实现报告和提交，不改动本计划正文。
