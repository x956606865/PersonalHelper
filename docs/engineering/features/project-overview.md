# F-P03 项目概览统计

## 1. 交付状态与入口

| 项目 | 内容 |
| --- | --- |
| 文档／核心／UI 状态 | 核心可联调；SQLite 统计、Worker、IPC、Mock 与桌面诊断壳已实现并验证；正式概览 UI 未实现 |
| 契约版本 | Organization 0.2.0、Milestones 0.1.0、Tasks 0.6.0；应用 0.0.7；schema 6 |
| 对应需求 | [PROJECT-R14、R30](../../modules/projects.md)，手动达成与归档分别遵循 R13、R27 |
| 核心 | [MilestoneStore.overview](../../../src/core/milestone-store.ts)、[TaskStore.getProjectOverview](../../../src/core/task-store.ts)、[组织客户端](../../../src/client/organization-client.ts) |
| 公共类型 | [organization.ts](../../../src/contracts/organization.ts) 的 ProjectsClient.getOverview；[milestones.ts](../../../src/contracts/milestones.ts) 的 ProjectOverview；[Result](../../../src/contracts/result.ts) |
| 实际入口 | `window.reiPanel.mode === 'tasks'` 后使用 `window.reiPanel.projects.getOverview`，不是 milestones.getOverview |
| Mock／示例 | [workspace.ts](../../../src/mocks/workspace.ts)、[资源夹具](../../../src/mocks/project-resource-fixtures.ts)、[可执行示例](../../../src/examples/project-resources-client.ts)；`npm run example:projects` 默认内存 |
| 核心／UI 负责人 | 核心维护者／后续 UI 接入开发者 |
| 最近验证 | 2026-10-19：类型检查、152 项核心、19 项契约、7 项 SQL schema 检查及示例通过；开发／打包版均完成双窗口、两次进程启动验证，见[项目资源实现报告](../project-resources-core.md)；正式 UI 未验收 |

## 2. 功能目的与范围

项目概览分别呈现当前父任务的未完成／已完成／总数，以及里程碑的未达成／已达成／总数。只统计属于该项目的当前实体；子任务不重复计数，重复任务不累计历次完成。里程碑数量和任务数量是不同口径，不合成一个总进度百分比。

完整流程：进入项目 → 订阅 tasks、projects、milestones 三种事件 → getOverview → 显示两组统计 → 点击任务或里程碑数量进入对应筛选列表 → 任务或里程碑操作成功后重查概览 → 离开时取消订阅。加载期间离开只停止 UI 接收结果，读取没有写入或运行服务副作用。

本轮没有趋势、历史完成记录、按日统计、日期窗口、项目自动完成／归档或今日／日历聚合。概览不统计文档、附件、子任务条数或服务状态；正式图形、导航布局和动效仍由 UI 实现。

## 3. 数据对象与字段

```ts
type ProjectOverview = {
  projectId: string;
  tasks: { open: number; completed: number; total: number };
  milestones: { open: number; achieved: number; total: number };
};
```

| 字段 | 类型／默认／可编辑性 | 含义与约束 |
| --- | --- | --- |
| projectId | 小写 UUID v4，必填，只读 | 已有项目稳定 ID，与查询 id 相同 |
| tasks.open | 非负安全整数，只读 | 当前属于本项目的 open 父任务数 |
| tasks.completed | 非负安全整数，只读 | 当前属于本项目的 completed 父任务数 |
| tasks.total | 非负安全整数，只读 | 恒等于 tasks.open + tasks.completed |
| milestones.open | 非负安全整数，只读 | 本项目当前手动状态为 open 的里程碑数 |
| milestones.achieved | 非负安全整数，只读 | 本项目当前手动状态为 achieved 的里程碑数 |
| milestones.total | 非负安全整数，只读 | 恒等于 milestones.open + milestones.achieved |

所有字段都返回，不使用 undefined／null 表示未加载。合法现存空项目返回六个 0；缺失项目返回错误。数量上限为 Number.MAX_SAFE_INTEGER。没有 revision、updatedAt、查询时刻或聚合版本，也没有可写统计字段；不能从本地保存一组计数覆盖核心。

输入仅 `{id:string}`，必填、无默认，严格拒绝未知字段。统计对象没有日期字段、时区或日界线转换；任务计划／截止日和里程碑目标日不参与当前计数。事件没有统计值，字段在第 7 节单列。

## 4. 查询能力

```ts
projects.getOverview(input: { id: string }): Promise<Result<ProjectOverview>>;
```

最小调用：`await workspace.projects.getOverview({id:projectId})`。导入 ProjectsClient 来自 organization.ts，ProjectOverview 来自 milestones.ts；真实 bridge 先判别 mode，完整 Mock 初始化见第 9 节。

一次读取事务检查项目存在，并读取任务、里程碑两组数量。没有查询筛选、排序、分页、cursor、时间窗口或 includeArchived 参数。归档项目也返回全部当前数量，归档不会把统计清零；不存在为 PROJECT_NOT_FOUND。查询无写副作用、不更新 revision，不发事件。

统计口径：

- 一个父任务只计一项；它属于多个清单或多个里程碑也只计一项。子任务仅通过父任务既有状态影响父任务归类，不另外计数。
- 重复任务仍是同一父任务；完成一期后若推进到下期，概览按推进后的当前状态计入 open；达到重复终止条件而保留 completed 时计入 completed。不累计以往期数。
- 里程碑全完成任务也可仍为 open，关联 open 任务也可为 achieved；统计读取手动状态。无关联任务的里程碑也计入总数。
- 任务移动到其他项目会从旧项目减去并加入新项目；移到全局则只从旧项目减去。里程碑解除任务关联不会改变其总数或达成状态。

返回是当次读取的当前一致结果；不保证随后导航列表与它处于同一跨请求快照。事件、操作返回成功、恢复连接与重新进入页面时重新读取；不能用某个 Project 或 Task 的 revision 表示整份概览的新鲜度。

## 5. 操作能力

本功能没有写操作、预览提交、CAS 或撤销接口。刷新只调用 getOverview，重复读取不改变数据；无需 expectedRevision，也无 no-op 写语义。核心状态由以下已交付功能修改，概览随后重读：

| 用户行为／实际接口 | 对概览的影响 | 并发、取消与失败 |
| --- | --- | --- |
| 完成／重新打开父任务：`tasks.setCompleted({id,expectedRevision,completed}): Promise<Result<Task>>` | 改变任务当前分组；重复任务可能推进后仍 open | 使用任务 revision；失败／未知结果遵循 [F-T06](todo-completion.md) 与 [F-T05](todo-recurrence.md)，不直接增减统计来代替重读 |
| 任务归属变更：`tasks.setProject({id,expectedRevision,projectId}): Promise<Result<Task>>`；跨项目 `setListMembership` | 旧、新项目任务计数都变；原里程碑仅解绑，状态计数不变 | 移动与解绑同事务；详见 [F-T02](todo-organization.md)，成功后刷新两边，不只刷新当前目的项目 |
| 创建／删除／切换里程碑：`milestones.create`、`delete`、`setAchieved` | 改变里程碑总数或状态分组；任务计数不变 | 里程碑自己的 CAS 与未知结果恢复见 [F-P02](project-milestones.md)；删除保留任务 |
| 归档／恢复：`projects.setArchived({id,expectedRevision,archived}): Promise<Result<Project>>` | 计数不变；普通任务列表默认可见性变化 | 使用项目版本，详见 [F-P01](project-lifecycle.md)；仍应重查概览及导航目的页 |

这些操作都没有由概览提供的取消句柄。提交前可取消 UI 意图，已发出后关闭概览不会停止操作；结果未知先按原实体 ID 读取确认，再刷新概览。一次 getOverview 失败不能回滚已经成功的任务／里程碑修改；UI 应显示统计暂未刷新而非“保存失败”。

## 6. 状态与 UI 对应行为

| 当前状态 | 触发／核心结果 | 新状态与 UI 行为 |
| --- | --- | --- |
| 未进入 | 打开项目 | 加载中，保持项目身份；不得先显示 0 作为已读值 |
| 加载中 | 成功六个 0 | 正常空项目，提供任务／里程碑入口；不是错误或未加载 |
| 加载中 | 成功有计数 | 两组分开显示；里程碑可显示“已达成／总数”，不合成进度百分比 |
| 已显示 | 三类事件／操作成功 | 刷新中；可以保留旧值并标明刷新，返回后整体替换两组计数 |
| 已显示／刷新中 | 基础设施错误 | 保留最后一次成功值并标为过期，提供重试；不要改为 0 |
| 任意读取 | PROJECT_NOT_FOUND | 退出无效项目并刷新项目列表，不能显示空项目 |
| 项目归档 | 项目事件 | 保持全部统计，显示归档标签；导航到任务时显式包含归档 |
| 快速切换项目 | 旧请求晚到 | 按 projectId 与请求序号丢弃旧结果，不能覆盖新项目 |
| 卸载／重新进入 | 取消订阅／新读取 | 作废旧回调；重进先订阅再读取，无持久订阅回放 |

计数不宜由 UI 乐观加减作为最终值：子任务联动、重复推进及并发移动都可能让直觉增减不成立。可在原操作界面预览状态，但概览以重查结果为准；失败时保留先前快照与错误状态。

点击任务计数使用 `tasks.list({view:{kind:'project',projectId},status:'open'|'completed'|'all',includeArchived:true})`，项目详情需要显式 true 才与归档项目统计口径一致。任务页默认 status=open、includeArchived=false，不能直接用默认值承接“总数”。点击里程碑计数使用 `milestones.list({projectId,status:'open'|'achieved'|'all'})`，默认 all，归档不影响读取；两类列表均默认 limit 50、范围 1–200，分别沿自身 nextCursor 翻页，筛选变化清空游标。

## 7. 事件与流

概览没有专用事件或聚合版本。需要订阅以下三个真实入口：

| 订阅 | 事件载荷 | 刷新规则与取消 |
| --- | --- | --- |
| `tasks.subscribe(listener)` | `{type:'task.changed',taskId,revision,reason:'created'|'updated'|'completed'|'reopened'|'organized'|'subtasks'|'recurrence'|'notes'}` | 任务事件没有 projectId 或旧／新归属；对于当前已挂载概览，收到任务变化即可使查询失效。缓存多个项目时同时刷新已知旧、新项目，无法确定归属时使相关缓存失效，不能只刷新任务当前所在项目 |
| `projects.subscribe(listener)` | `{type:'project.changed',projectId,revision,reason:'created'|'updated'|'archived'|'restored'|'notes'}` | 对当前 projectId 刷新项目状态与概览；归档只发项目事件，不能只监听 tasks |
| `milestones.subscribe(listener)` | `{type:'milestone.changed',milestoneId,projectId,revision,reason:'created'|'updated'|'membership'|'achieved'|'reopened'|'deleted'}` | 对当前 projectId 刷新；created／deleted／achieved／reopened 直接改变计数；其余可合并重查 |

每个 subscribe 都返回 `() => void`；卸载调用全部取消函数。先订阅再查询，读取期间再次收到通知就再查；用请求序号、当前项目 ID 和组件存活标记避免旧响应覆盖。不要把三个流的 revision 比较或相加，也不能假设多个事件会作为单一 UI 事务到达。

通知只是失效提示，无初始快照、持久回放或断线补发保证；重连和重新进入必须重新查询。慢消费者可合并多次通知为一次刷新，最终仍用完整 getOverview 返回替换。取消订阅不会取消已发读取或相关写操作；本功能没有日志、文件流、进度流或持续后台计时器。

## 8. 错误与恢复

| code | 结构化信息／触发 | 副作用与 UI 恢复 | 可重试条件 |
| --- | --- | --- | --- |
| VALIDATION_ERROR | issues:{field,message}[]；非法 ID、缺少 id、未知字段 | 无写入；修正调用输入，不能把 projectId 键误当 id | 修正后重查 |
| PROJECT_NOT_FOUND | projectId | 无写入；返回项目列表，不以零计数展示不存在对象 | 重新选择有效项目 |
| STORAGE_UNAVAILABLE | 明确存储读取失败 | 无写入；保留最后成功值与过期提示 | 数据库恢复后重查 |
| CORE_UNAVAILABLE | 核心不可用、传输失败或响应不可验证 | 无写入；保留页面身份，显示刷新失败 | 核心恢复／重新进入后重查 |

这些读取错误 writeOutcome 都为 not_committed。getOverview 不会发起写入，传输失败不会作为本查询的 OUTCOME_UNKNOWN；该错误属于触发刷新的外部写操作，应按其功能契约确认原实体结果后再读概览。message 仅用于展示，不用文本判断分支。没有文件／权限／选择器取消错误；离开页面是 UI 停止消费结果。

## 9. 调用示例与 Mock 场景

运行 `npm run example:projects` 获取完整资源操作与前后计数；[runProjectResourcesExample(workspace?)](../../../src/examples/project-resources-client.ts) 默认内存 Mock，显式传真实 workspace 会创建和修改真实数据。以下仓库 TypeScript 示例演示三类订阅、完整刷新、错误和取消订阅：

```ts
import { createMockWorkspaceClient } from './src/mocks/workspace';
import { sampleProjectResourcesWorkspace } from './src/mocks/project-resource-fixtures';

const workspace = createMockWorkspaceClient(sampleProjectResourcesWorkspace());
const projects = await workspace.projects.list();
if (!projects.ok) throw new Error(projects.error.message);
const project = projects.value.items[0];
if (project) {
  let active = true;
  let request = 0;
  const refresh = async () => {
    const current = ++request;
    const result = await workspace.projects.getOverview({ id: project.id });
    if (!active || current !== request) return;
    if (result.ok) console.log(result.value); // 包括全零；不是缺失
    else if (result.error.code === 'PROJECT_NOT_FOUND') console.log('返回项目列表');
    else console.error('保留旧值并提供重试', result.error);
  };
  const off = [
    workspace.tasks.subscribe(() => { void refresh(); }),
    workspace.projects.subscribe((event) => { if (event.projectId === project.id) void refresh(); }),
    workspace.milestones.subscribe((event) => { if (event.projectId === project.id) void refresh(); }),
  ];
  try {
    await refresh();
    // UI 保持挂载时继续接收事件；重试按钮调用 refresh。
  } finally { active = false; request++; off.forEach((unsubscribe) => unsubscribe()); }
} else console.log('尚无项目');
```

真实桌面先判别 `window.reiPanel.mode === 'tasks'` 再使用 `window.reiPanel.projects.getOverview`。片段的 finally 对应组件卸载；实际 UI 将同样的清理放在卸载回调，不能首次读取后立即断开需要持续更新的页面。

| 场景 | 夹具／操作 | 预期核心结果与 UI |
| --- | --- | --- |
| 活跃项目 | `sampleProjectResourcesWorkspace()` 的「产品发布」 | tasks={open:1,completed:1,total:2}；milestones={open:1,achieved:1,total:2} |
| 子任务不重复计数 | 同夹具的 open 父任务含两个子任务 | tasks.total 仍为 2；没有“加上子任务”的额外数量 |
| 归档项目 | 同夹具「上次发布」 | tasks={open:1,completed:0,total:1}；milestones={open:1,achieved:0,total:1}；普通任务默认页隐藏但概览保留 |
| 空项目 | 创建新项目后 getOverview | 六个 0，显示正常空状态 |
| 手动达成 | setAchieved 改为 true／false | 只改变里程碑 open／achieved，不改变 task 数量 |
| 同任务多里程碑 | 同一个父任务关联两项 | tasks.total 不增加；每个里程碑只计自己的状态 |
| 任务移动 | setProject 或加入另一项目清单 | 旧、新项目任务数更新；原里程碑状态不变，关联减少 |
| 重复任务推进 | 通过 tasks.setRecurrence 配置再完成一期，见 F-T05 示例 | 按当前父任务状态计一项，不累计一期完成历史 |
| 延迟／读取失败 | latencyMs:800；failure:STORAGE_UNAVAILABLE／CORE_UNAVAILABLE | 加载／过期状态；旧值不被零替代 |

各页面共用同一个 Mock 实例；重建实例清理内存，订阅自行取消。Mock 不证明桌面传输或落盘；真实验证见报告。

## 10. 跨模块影响

概览读取本身不改变任何模块。任务状态来自 [F-T01](todo-basics.md)、[F-T03 子任务](todo-subtasks.md)、[F-T05 重复任务](todo-recurrence.md)及 [F-T06 完成行为](todo-completion.md)；关联／移动来自 [F-T02](todo-organization.md)。不要为统计新增历史任务或将每个子任务当父任务。

里程碑状态来自 [F-P02](project-milestones.md)，项目归档来自 [F-P01](project-lifecycle.md)；二者均手动，不由统计触发自动达成或自动归档。[F-P04 项目说明](project-notes.md)与 [F-P05 文档](project-documents.md)不参与计数；文档事件无须成为概览依赖。

核心依赖均已实现；正式概览 UI、数字入口导航、今日和日历聚合未交付。当前 getOverview 的数量不能代替今日／日历按日期、时区与归档规则计算的内容。

## 11. 验证与验收

| 用例／需求 | 输入与期望 | 验证方式与实际状态 |
| --- | --- | --- |
| 当前父任务分组（R14、R30） | open／completed 父任务及子任务混合 | [里程碑存储测试](../../../tests/milestone-store.test.ts)与 [Mock／SQLite 一致性测试](../../../tests/project-resource-parity.test.ts)通过；子任务不重复计数 |
| 重复当前项（R30） | 完成一期并推进、撤销或到终止状态 | 存储／一致性测试通过，当前父任务仍只有一项 |
| 独立里程碑统计（R13、R30） | 无关联里程碑、已达成但有关联 open 任务 | 两组独立，手动状态计数；无合成百分比 |
| 归档与任务移动（R27、R29、R30） | 归档仍读取；两个项目间移动 | [集成测试](../../../tests/project-resource-integration.test.ts)及一致性测试通过；旧新项目刷新，解绑不改达成状态 |
| 空／缺失／错误 | 空项目、无效项目、坏输入／不可用 | 契约与客户端验证通过；空返回六个 0，缺失返回 PROJECT_NOT_FOUND |
| 真实桌面 | 开发版和打包版，双窗口、两次启动、移动与里程碑变化 | 已通过，见[实测报告](../project-resources-core.md) |
| 正式 UI | 加载与失败区分、晚到响应、归档数字导航、取消订阅、焦点／动效 | 未实现，不能由核心验证推断通过 |

UI 验收须确认“不知道结果”不会显示为 0，多流通知能重查全部统计，以及不存在项目不能误显示为空项目。

## 12. 已知限制与变更记录

没有历史趋势、日期区间、完成率、跨项目汇总、聚合 revision 或订阅回放；多次请求不是同一快照。未验证超大数据量性能；不承诺每次事件后以固定毫秒完成刷新。正式 UI 与今日／日历投影仍待实现。

| 日期／版本 | 变化 | 对 UI 的影响／迁移 |
| --- | --- | --- |
| 2026-10-19 / Organization 0.2.0、Milestones 0.1.0、app 0.0.7 | 新增 projects.getOverview，返回两组当前实体计数 | 同步 contracts／client／Mock；监听 tasks、projects、milestones，不寻找不存在的 overview 事件 |
| 2026-10-19 / schema 6 | 新增里程碑统计来源，任务仍读取现有父任务表 | 启动自动迁移；无需回填历史完成次数，不新增子任务重复记录 |
