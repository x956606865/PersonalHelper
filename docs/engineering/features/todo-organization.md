# F-T02 任务组织、清单与 Inbox

## 1. 交付状态与入口

| 项目 | 内容 |
| --- | --- |
| 状态 | 核心及 Mock 已实现，开发／打包壳联调通过；正式 UI 未实现 |
| 版本 | 应用 0.0.7；TasksClient 0.6.0；Organization 0.2.0；schema 6 |
| 需求 | [TODO-R7、R8、R25 至 R32、R39 至 R43](../../modules/todo.md)，[PROJECT-R22](../../modules/projects.md) |
| 公共类型 | [tasks.ts](../../../src/contracts/tasks.ts)、[organization.ts](../../../src/contracts/organization.ts)、[result.ts](../../../src/contracts/result.ts) |
| 真实入口 | Electron 的 window.reiPanel.tasks 与 window.reiPanel.taskLists；[桥接类型](../../../src/contracts/desktop.ts) |
| 实现 | [TaskStore](../../../src/core/task-store.ts)、[归属规则](../../../src/core/task-organization.ts)、[迁移 0002](../../../src/core/schema/0002-organization.sql) |
| Mock／夹具／示例 | [workspace.ts](../../../src/mocks/workspace.ts)、[organization-fixtures.ts](../../../src/mocks/organization-fixtures.ts)、[organization-client.ts](../../../src/examples/organization-client.ts) |
| 负责人 | 核心 Codex；UI、交互与动效由其他开发者承担 |
| 最近验证 | 2026-10-19，95 项核心测试及开发／打包双窗口重启通过，见[最新报告](../task-recurrence-core.md) |

## 2. 功能目的与范围

用户把任务收集到全局或项目 Inbox，随后放入一个或多个清单；项目表示任务所属计划，全局清单可跨项目收集任务。更换项目、加入项目清单和删除清单都由核心完成关联更新，不生成任务副本。

完整流程：订阅任务、清单和项目变化 → 查询当前范围 → 创建任务或选中任务 → 携带任务 revision 调用组织方法 → 使用返回 Task 刷新相关查询。创建清单先生成并保留 ID，成功后可在该清单创建任务。提交前取消只丢弃草稿；请求发出后没有取消写入方法。

本轮包含普通与重复手工任务、全局／项目清单、项目归属与 Inbox。子任务由 [F-T03](todo-subtasks.md)提供并统一跟随父任务组织关系；重复规则由 [F-T05](todo-recurrence.md)提供；本功能不提供来源、清单手动排序、批量移动、移动整个清单的范围、任务删除；项目生命周期见 [F-P01](project-lifecycle.md)。

## 3. 数据对象与字段

所有 ID 为小写 UUID v4；项目／清单名称首尾空白修整后非空，最多 200 Unicode 码点且不含 NUL。同名项目或清单允许存在，身份由 ID 决定。Task 完整字段见 [F-T01](todo-basics.md)。

| 对象／字段 | 类型与默认 | 可编辑性及含义 |
| --- | --- | --- |
| Task.projectId | string 或 null，默认 null | 至多一个项目；通过 setProject 或加入项目清单改变 |
| Task.listIds | string[]，默认 [] | 唯一 ID 按字符升序返回；通过 setListMembership 改变，不表示显示顺序 |
| TaskList.id | string，必填 | 创建时用 newTaskListId()，不得复用已删除对象的 ID |
| TaskList.name | string，必填 | create／update 可改 |
| TaskList.projectId | string 或 null，默认 null | null=全局清单；非空=项目清单；创建后不可改范围 |
| TaskList.createdAt／updatedAt | 规范 UTC 毫秒字符串 | 核心写入；仅实际变更更新 updatedAt |
| TaskList.revision | 安全整数，从 1 开始 | 重命名、成员加入／移除均递增；更新和删除要求当前版本 |
| DeletedTaskList | { id, affectedTaskCount } | delete 返回；计数为本次移除该清单归属的任务数量 |
| 事件 | task.changed／task-list.changed | 见第 7 节，不包含完整对象或初始快照 |

项目清单只能包含所属该项目的任务。加入其他项目清单会自动变更项目，并移除旧项目清单、保留全局清单。取消项目也保留全局清单。移出最后一个清单后自动回对应 Inbox；计划与截止日期不影响 Inbox 收录，完成状态单独筛选。

任务归属变化增加任务 revision／updatedAt。删除一个非空清单会增加每个受影响任务的 revision／updatedAt，但保留任务标题、日期、完成状态、子任务及其他清单。其他清单成员没有变化时，其 revision 不随任务内容变化而增加。

## 4. 查询能力

以下为真实公开方法；所有方法返回 Promise<Result<...>>，不会产生业务写入。

~~~ts
tasks.get(input: { id: string }): Promise<Result<Task>>;
tasks.list(input?: {
  status?: 'open' | 'completed' | 'all'; // 默认 open
  view?: { kind: 'all' }
    | { kind: 'inbox'; projectId: string | null }
    | { kind: 'project'; projectId: string }
    | { kind: 'list'; listId: string }
    | { kind: 'milestone'; milestoneId: string }; // 默认 all
  includeArchived?: boolean; // 默认 false
  limit?: number; // 默认 50，1–200
  cursor?: TaskCursor | null;
}): Promise<Result<TaskPage>>;

taskLists.get(input: { id: string }): Promise<Result<TaskList>>;
taskLists.list(input?: {
  projectId?: string | null; // 默认 null，只查全局清单
  limit?: number; // 默认 50，1–200
  cursor?: TaskListCursor | null;
}): Promise<Result<TaskListPage>>;
~~~

TaskPage 和 TaskListPage 均包含 items 与 nextCursor，末页 nextCursor=null。两者按 createdAt 倒序、ID 字符序倒序，名称修改不改变排序。空结果是成功的空数组；任务不存在返回 NOT_FOUND，清单不存在返回 LIST_NOT_FOUND，指定项目不存在返回 PROJECT_NOT_FOUND。

| 查询 | 范围与归档行为 |
| --- | --- |
| tasks.get | 包括归档项目内任务，便于查看和恢复未知写入结果 |
| tasks.list 默认 | 所有未完成且不属于归档项目的任务，跨项目／清单去重；不是 Inbox |
| view=inbox, projectId=null | 无项目且无任何清单的任务 |
| view=inbox, projectId=P | 属于 P 且无任何清单的任务；仅加入全局清单也会移出此 Inbox |
| view=project | 该项目所有任务，不要求具有清单 |
| view=list | 单个清单中的任务，项目归属不被清单查询改变 |
| view=milestone | 单个里程碑关联的父任务，子任务随父任务返回；不存在里程碑返回 MILESTONE_NOT_FOUND，详见 [F-P02](project-milestones.md) |
| includeArchived=false | 所有 task list 查询都排除归档项目任务，包括 status=completed／all；是明确的查询过滤，不删除记录 |
| includeArchived=true | 包含归档项目任务；进入归档项目查看时显式传入 |
| taskLists.get／list | 项目清单按明确的 projectId 查询，归档后仍可读取、重命名和整理 |

TaskCursor 为 { filter: status, view, includeArchived, createdAt, id }；TaskListCursor 为 { projectId, createdAt, id }。原样传 nextCursor，切换任何筛选条件清空 cursor，页大小可以改变。任务游标为旧调用提供 all／false 的默认字段，但 UI 升级时应丢弃旧游标。分页不是跨请求快照；移动或归档后从第一页刷新，查询响应晚到时用序号丢弃过期结果。

最小调用：await tasks.list({ view: { kind: 'inbox', projectId: null } })；await taskLists.list({ projectId })。可运行初始化见第 9 节。

## 5. 操作能力

~~~ts
tasks.setProject(input: {
  id: string; expectedRevision: number; projectId: string | null;
}): Promise<Result<Task>>;
tasks.setListMembership(input: {
  id: string; expectedRevision: number; listId: string; member: boolean;
}): Promise<Result<Task>>;

taskLists.create(input: { id: string; name: string; projectId?: string | null }): Promise<Result<TaskList>>;
taskLists.update(input: { id: string; expectedRevision: number; name: string }): Promise<Result<TaskList>>;
taskLists.delete(input: { id: string; expectedRevision: number }): Promise<Result<DeletedTaskList>>;
~~~

| 操作 | 前置、保存结果及副作用 |
| --- | --- |
| setProject | 任务及非空目标项目存在，任务版本匹配；项目变化时移除旧项目清单，保留全局清单；设为当前项目是无变化 |
| setListMembership(true) | 任务／清单存在，任务版本匹配；全局清单只增加关联，项目清单同时完成必要的项目迁移；已加入是无变化 |
| setListMembership(false) | 移除该清单关联，保留项目；尚未加入是无变化；清单不存在仍返回 LIST_NOT_FOUND |
| taskLists.create | ID 唯一、名称合法、非空项目存在；允许在已归档项目中建立清单；重复 ID 返回 LIST_ALREADY_EXISTS |
| taskLists.update | 清单版本匹配，仅重命名；同名称无变化；不接受 projectId 字段 |
| taskLists.delete | 清单版本匹配，包括 UI 读取后发生的成员变化；删除清单及关系，保留任务，返回受影响数量；不存在返回 LIST_NOT_FOUND |

操作的对象检查、版本检查、关系变更和任务／清单版本更新在同一事务内完成；任一步失败全部回滚。清单范围固定，因此加入清单只要求任务版本，不要求清单版本；若并发删除先提交，加入操作会得到 LIST_NOT_FOUND，反之删除持旧清单版本会得到 LIST_CONFLICT。已归档项目允许任务组织操作。

创建任务同时支持 projectId?: string | null 与 listIds?: string[]。初始清单必须存在、不重复，并且所有项目清单属于同一项目；省略 projectId 时从项目清单推导，只有全局清单时默认无项目。显式 projectId（包括 null）与项目清单矛盾时返回 VALIDATION_ERROR；UI 应提交一致的草稿。后续加入其他项目清单使用 setListMembership 自动迁移。创建包含关联与清单版本更新的一个事务。

任何需要变化的修订号到安全整数上限时整次操作拒绝。所有写操作都不自动重放。过期版本先冲突，即使用户请求的是当前状态；当前版本无变化时不改时间、版本、不发事件。没有取消句柄；关闭窗口或编辑器不撤销已提交操作。

## 6. 状态与 UI 对应行为

| 状态／结果 | UI 处理 |
| --- | --- |
| 首次加载／无清单／Inbox 为空 | 区分空态与加载失败，显示相应收集或新建入口 |
| 修改项目／添加清单草稿 | 展示最终项目与清单组合；尚未提交时允许取消 |
| 提交中 | 避免重复操作；预览必须可回滚，以真实返回为准 |
| 成功移动 | 使用同一个任务 ID 和新 revision；刷新旧／新项目、相关清单及 Inbox |
| 删清单成功 | 关闭已删除清单详情，刷新受影响任务和对应 Inbox |
| CONFLICT／LIST_CONFLICT | 保留意图，重新读取对象／清单成员后让用户重新决定；不静默覆盖 |
| LIST_NOT_FOUND／PROJECT_NOT_FOUND | 刷新可选目标与当前列表，移除失效选项；不自动创建替代对象 |
| 归档状态变化 | 刷新日常列表；查看归档项目显式 includeArchived=true，保留编辑能力 |
| OUTCOME_UNKNOWN | 保留原 ID、版本和意图，恢复连接后查询对象；删除清单后若 get 返回 LIST_NOT_FOUND，清单已不存在，不盲目重发或重建 |

取消 UI 等待不是取消操作。组件卸载取消全部订阅；重新进入时先订阅再查询，不依赖离开前的缓存。核心不规定弹窗、拖拽动效或页面布局。

## 7. 事件与流

| 订阅 | 真实载荷 | 触发 |
| --- | --- | --- |
| tasks.subscribe | { type: 'task.changed', taskId, revision, reason } | 组织变化 reason=organized；创建、编辑、完成等原 reason 继续保留 |
| taskLists.subscribe | { type: 'task-list.changed', listId, revision, reason } | reason 为 created／renamed／membership／deleted |
| projects.subscribe | { type: 'project.changed', projectId, revision, reason } | 归档／恢复等影响任务查询，详见 F-P01 |

每个方法返回取消函数。清单成员变化同时产生对应清单与任务通知；删除清单给每个受影响任务发送 organized，最后发 deleted。deleted 的 revision 是删除前版本+1，仅供通知，核心不保留该清单墓碑或历史。项目归档只发项目事件，任务字段和版本不变，**任务视图必须同时订阅项目变化**。里程碑视图还需订阅 milestones：修改关联或删除里程碑不会改变任务 revision，因此仅订阅 task.changed 不足以刷新关联任务列表。

所有通知在提交后产生，事件到达时重新查询能读取已提交关系；通知不是对象快照，也不保证其他操作尚未继续提交。活跃连接按提交顺序传递，UI 可以合并刷新，不依赖事件与 await 的先后关系。无持久化回放，漏通知或重订阅后重新查询。监听器抛错不会把已提交写入改报为失败。大批清单删除可能产生多个事件，性能上限尚未验收。

## 8. 错误与恢复

结构均为 Result 的 error 分支；message 只供展示。下列均为 writeOutcome=not_committed，OUTCOME_UNKNOWN 除外。

| code | 结构化字段／原因 | 恢复 |
| --- | --- | --- |
| VALIDATION_ERROR | issues[]；字段、重复初始清单、互相矛盾的创建归属等 | 修正草稿 |
| NOT_FOUND／ALREADY_EXISTS／CONFLICT | taskId，冲突另含 expectedRevision／currentRevision | 同 F-T01 |
| PROJECT_NOT_FOUND | projectId | 重新选择项目 |
| MILESTONE_NOT_FOUND | milestoneId；里程碑任务视图的目标不存在 | 刷新里程碑并退出已删除详情 |
| LIST_NOT_FOUND／LIST_ALREADY_EXISTS | listId | 刷新清单；重复 ID 读取原对象 |
| LIST_CONFLICT | listId、expectedRevision、currentRevision | 重新读取清单及任务成员，再决定重命名／删除 |
| STORAGE_UNAVAILABLE | 锁、约束、确认回滚或版本上限 | 数据保持原值，排除原因后再试 |
| CORE_UNAVAILABLE | 请求尚未发出或只读调用不可用 | 恢复后重新查询 |
| OUTCOME_UNKNOWN | writeOutcome=unknown；已发写入超时、断连或异常响应 | 可能已提交，按原 ID 重查；不可盲目重复写入 |

归档不返回“只读”错误。非法 Mock 初始对象、重复 ID 或跨项目夹具在构造时抛错；调用期间时钟或内部错误在 Mock 中回滚并返回 STORAGE_UNAVAILABLE。当前不产生文件、来源或权限相关错误。

## 9. 调用示例与 Mock 场景

~~~ts
import { createMockWorkspaceClient } from './src/mocks/workspace';
import { sampleOrganization } from './src/mocks/organization-fixtures';
const client = createMockWorkspaceClient(sampleOrganization());
// Electron 中改为 window.reiPanel 的 tasks 模式分支，三个客户端共享真实库。
const refresh = () => { void client.tasks.list({ view: { kind: 'inbox', projectId: null } }).then(console.log); };
const off = [client.tasks.subscribe(refresh), client.projects.subscribe(refresh), client.taskLists.subscribe(refresh)];
refresh();
// 组件卸载：for (const unsubscribe of off) unsubscribe();
~~~

完整流程执行 npm run example:organization，包含空查询、创建项目／清单／任务、跨项目迁移、冲突、归档、删除清单、恢复和取消订阅；只操作 Mock 内存。源码在[可运行示例](../../../src/examples/organization-client.ts)。

| 场景 | 入口 |
| --- | --- |
| 全空 | createMockWorkspaceClient() |
| 带日期全局 Inbox、项目内多清单、已归档项目完成任务 | createMockWorkspaceClient(sampleOrganization()) |
| 等待／确定存储失败 | options.latencyMs（0–60000）、failure=STORAGE_UNAVAILABLE 或 CORE_UNAVAILABLE |
| 归属冲突 | 用已保存前的 task.revision 发 setProject |
| 删除冲突 | 读取清单后加入任务，再用旧 list.revision 删除 |
| 非法创建组合 | 同时传不同项目的 listIds |
| 固定时间 | options.now 返回规范 UTC 毫秒字符串 |

多个页面必须共享同一个 MockWorkspaceClient，不能各建一个独立 Mock 后期待互相看到变化。重建 Mock 会重置全部数据。项目、清单和任务初始数组分别是 initialProjects、initialLists、initialTasks，相关外键必须完整。浏览器 ESM 构建已验证，不依赖 Electron 或 SQLite。

## 10. 跨模块影响

F-T01／F-T06 的 Task 统一增加归属字段；标题、日期、完成及子任务操作保留这些关系；组织变更也保留完整子任务状态和顺序。项目归档由 F-P01 提供事实，日常任务查询统一过滤。子任务已按 F-T03 跟随父任务归属；项目统计已由 [F-P03](project-overview.md)交付，计父任务当前状态；任务跨项目移动会原子解除旧项目的里程碑关联，见 [F-P02](project-milestones.md)。今日、日历及来源仍未交付，后续应消费同一个任务身份。

组织表最初由 schema 2 引入，旧独立任务成为无项目、无清单的任务。既有日期、完成状态、ID 和修订号全部保留。schema 3 另增加子任务空表，旧任务返回 subtasks: []。schema 4 再增加重复状态与单次撤销表，旧任务返回 recurrence=null、canUndoRecurrence=false。正式升级不导入 Mock、测试或 Storage Spike 数据。

## 11. 验证与验收

| 用例／需求 | 实际结果 |
| --- | --- |
| 多清单、跨项目、全局清单保留（R27、R28、R32、R40、R41） | Mock 与 SQLite 对照场景、数据库关系约束、双窗口通过 |
| 最后清单／清单删除／日期与 Inbox（R39、R42、R43） | 未完成与已完成、非空与空清单、带日期任务均通过 |
| 归档编辑及筛选（PROJECT-R8、R9、R22） | 归档后编辑、完成、恢复、整理，以及显式查询和恢复展示通过 |
| 升级／失败 | v1 每个原字段和 revision 保持；迁移失败、关系更新失败、删除失败整批回滚通过 |
| 并发／故障 | 任务和清单冲突、版本上限回滚、丢失删除响应后按 ID 恢复通过 |
| UI | 开发壳实际 preload 联调通过；正式表单、键盘、拖拽及视觉未验收 |

[组织测试](../../../tests/organization.test.ts)包含 23 项；连同原核心 12 项、子任务 20 项和重复 40 项，当前合计 95 项。重复归属编辑清除撤销、项目归档保留撤销及最新开发／打包证据见[报告](../task-recurrence-core.md)。

## 12. 已知限制与变更记录

当前不提供项目／任务删除、清单范围变更、批量组织、手动清单排序、计数聚合、操作审计或事件回放。任务与清单 ID 不可复用。已验证本机 arm64；大数据性能和其他架构未测。

| 日期／版本 | 变化 | UI／迁移影响 |
| --- | --- | --- |
| 2026-10-19 / Tasks 0.2.0、Organization 0.1.0、应用 0.0.3 | 项目、多清单、Inbox、原子迁移与跨窗口通知 | 同步共享类型与 Mock，新增两个 Task 字段，升级查询／事件；清空旧游标；库自动应用 0002 |
| 2026-10-19 / Tasks 0.3.0、应用 0.0.4 | 子任务跟随父任务归属，组织操作保留步骤内容／顺序／状态 | Task 返回 subtasks；清单／项目契约仍为 0.1.0 |
| 2026-10-19 / Tasks 0.4.0、应用 0.0.5 | 重复任务保留相同组织关系；实际归属编辑／成员清单删除清除旧撤销 | 普通无变化归属操作保留撤销，项目自身归档不清除；组织契约仍为 0.1.0 |
