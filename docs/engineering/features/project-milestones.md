# F-P02 项目里程碑

## 1. 交付状态与入口

| 项目 | 内容 |
| --- | --- |
| 文档／核心／UI 状态 | 核心可联调；SQLite、Worker、IPC、Mock 及任务里程碑视图已实现；正式里程碑 UI 未实现 |
| 契约版本 | Milestones 0.1.0、Tasks 0.6.0、Organization 0.2.0；应用 0.0.7；schema 6 |
| 对应需求 | [PROJECT-R10–13、R26–29](../../modules/projects.md)；计数见 [F-P03](project-overview.md) |
| 核心 | [MilestoneStore](../../../src/core/milestone-store.ts)、[任务查询与移动](../../../src/core/task-store.ts)、[schema 6](../../../src/core/schema/0006-project-resources.sql) |
| 公共类型／客户端 | [milestones.ts](../../../src/contracts/milestones.ts) 的 MilestonesClient、Milestone、MilestonePage、MilestoneChangedEvent；[客户端](../../../src/client/milestones-client.ts)；关联任务查询使用 [TasksClient](../../../src/contracts/tasks.ts) |
| 实际入口 | `window.reiPanel.mode === 'tasks'` 后使用 `window.reiPanel.milestones` 和 `window.reiPanel.tasks` |
| Mock／示例 | [workspace.ts](../../../src/mocks/workspace.ts)、[资源夹具](../../../src/mocks/project-resource-fixtures.ts)、[可运行示例](../../../src/examples/project-resources-client.ts)；`npm run example:projects` |
| 核心／UI 负责人 | 核心维护者／后续 UI 接入开发者 |
| 最近验证 | 2026-10-19：类型检查、152 项核心、19 项契约、7 组 SQL schema 检查及示例通过；开发／打包版均完成双窗口、两次进程启动验证，见[项目资源实现报告](../project-resources-core.md)；正式 UI、今日页和日历未验收 |

## 2. 功能目的与范围

项目里程碑表达阶段目标，可独立存在，也可关联同项目的一组父任务。目标日期可空；达成状态始终由用户手动切换，关联任务全完成不会自动达成，存在未完成任务也允许手动达成。归档项目仍可增删、编辑、改关联和切换状态。

完整流程：进入项目 → 订阅并 list → 新草稿分配稳定里程碑 ID → create（可同时给目标日期和父任务 ID）→ 使用返回版本 update／setTasks／setAchieved → tasks.list 读取关联父任务及其子任务 → 操作成功刷新详情和概览。未提交前可取消；请求已发出后退出页面不撤销保存。删除仅删除里程碑及其关联，不删除任务，不设回收站。

本轮不实现今日／日历投影、提醒、里程碑依赖或层级、自动达成、项目删除。目标日期已具备存储契约，不能据此把今日／日历入口标成可用。

## 3. 数据对象与字段

| Milestone 返回字段 | 类型／默认／可空 | 可编辑性与约束 |
| --- | --- | --- |
| id | 小写 UUID v4，必填 | 新草稿使用 `newMilestoneId()`；稳定且不复用已删 ID |
| projectId | 小写 UUID v4，必填 | 创建时指定已有项目；不可通过 update 更换项目 |
| title | string，必填 | 首尾 trim 后非空，最多 200 Unicode 码点，禁止 NUL；同名允许；create／update 可写 |
| targetDate | `YYYY-MM-DD` 或 null，create 默认 null | 合法公历日期，年份 0001–9999；仅年月日，不附加时刻／时区，不做 UTC 换算；create／update 可写 |
| taskIds | string[]，create 默认 [] | 同项目父任务的小写 UUID v4，不重复；返回按 ID 升序；不表达展示排序；create／setTasks 可写 |
| status | `'open' | 'achieved'`，新建 open | 只由 setAchieved 切换，不接受 create／update 直接提交 status |
| achievedAt | open 时 null；achieved 时 UTC 毫秒瞬间 | 核心在达成时生成；重新打开清空，再次达成生成新时刻；不保留历次达成历史 |
| revision | 安全整数 1–9007199254740991，初始 1 | 里程碑独立版本；自身修改及任务跨项目导致解绑时递增 |
| createdAt／updatedAt | `YYYY-MM-DDTHH:mm:ss.sssZ` | 核心生成的 UTC 毫秒瞬间，年份 0001–9999；实际修改更新 updatedAt；展示可转换时区 |

日期没有范围端点、跨天事件或日界线计算；只保存目标日，不计算“逾期”或“今日”。UI 应原样用 date input 处理 targetDate，不能将当地零点转换成 UTC 后再截日期。

update.changes 省略字段保持原值，`targetDate:null` 明确清空；title 不接受 null 或空白。changes 至少有一个非 undefined 字段。`setTasks.taskIds` 必填，是完整替换集合，`[]` 清空全部关联，不是增量追加。所有输入严格拒绝未知字段。taskIds 无单独分页；列表返回的是里程碑及完整 ID 集合，关联任务实体按第 4 节分页读取。

`MilestonePage={items:Milestone[], nextCursor:z.infer<typeof milestoneCursorSchema>|null}`。游标为 `{projectId, status:'open'|'achieved'|'all', taskId:string|null, createdAt, id}`；契约导出 milestoneCursorSchema，没有独立导出的 MilestoneCursor 类型。删除返回 `DeletedMilestone={id,projectId}`，不含任务副本或撤销令牌。事件字段在第 7 节。

## 4. 查询能力

```ts
milestones.get(input: { id: string }): Promise<Result<Milestone>>;
milestones.list(input: {
  projectId: string; status?: 'open' | 'achieved' | 'all'; // 默认 all
  taskId?: string | null; // 默认 null，不筛选关联任务
  limit?: number; // 默认 50，整数 1–200
  cursor?: { projectId: string; status: 'open'|'achieved'|'all';
    taskId: string|null; createdAt: string; id: string } | null;
}): Promise<Result<MilestonePage>>;
tasks.list(input?: ListTasksInput): Promise<Result<TaskPage>>;
// ListTasksInput 中本功能使用：
// { view:{kind:'milestone',milestoneId}, status?:'open'|'completed'|'all',
//   includeArchived?:boolean, limit?:number, cursor?:z.infer<typeof taskCursorSchema>|null }
```

`get({id})` 不存在返回 MILESTONE_NOT_FOUND。`list({projectId})` 不存在项目返回 PROJECT_NOT_FOUND；项目存在但无里程碑或不匹配返回 items:[]、nextCursor:null。status 与 taskId 组合为 AND；taskId 过滤仅查关联，不要求另行读取该任务，不存在或未关联的 taskId 会得到空页。归档不影响这两个查询，没有 includeArchived 参数。

里程碑按 createdAt DESC、id DESC，改标题、日期、关联或达成状态不改变创建排序。nextCursor 原样回传，改变 projectId／status／taskId 后从第一页开始；limit 可以改变。分页不是跨请求快照；创建、删除或筛选状态变化后刷新第一页。单个读取及每页为当前一致读取，无写副作用。

关联任务通过 `await workspace.tasks.list({view:{kind:'milestone',milestoneId}, status:'all', includeArchived:true})` 返回完整父任务，子任务在每个 Task.subtasks 内；不单独关联或双计子任务。此视图遵循普通任务查询：status 默认 open，limit 默认 50、范围 1–200，includeArchived 默认 false；即使明确指定 milestone，归档项目任务默认仍隐藏。项目详情要展示完整关联任务时显式设 status:'all'、includeArchived:true，不能将默认空页误判为关联丢失。

任务分页按 createdAt DESC、id DESC；taskCursorSchema 定义的任务游标为 `{filter,view,includeArchived,createdAt,id}`，filter 对应 status，游标绑定完整视图／筛选。改变任一筛选清空游标。里程碑不存在返回 MILESTONE_NOT_FOUND，有效里程碑但无匹配任务是成功空页；页内 Task 状态、子任务及重复规则见 [F-T01](todo-basics.md)、[F-T03](todo-subtasks.md)、[F-T05](todo-recurrence.md)。最小可运行初始化见第 9 节。

## 5. 操作能力

```ts
milestones.create(input: {
  id: string; projectId: string; title: string;
  targetDate?: string | null; // 默认 null
  taskIds?: string[]; // 默认 []
}): Promise<Result<Milestone>>;
milestones.update(input: {
  id: string; expectedRevision: number;
  changes: { title?: string; targetDate?: string | null };
}): Promise<Result<Milestone>>;
milestones.setTasks(input: {
  id: string; expectedRevision: number; taskIds: string[];
}): Promise<Result<Milestone>>;
milestones.setAchieved(input: {
  id: string; expectedRevision: number; achieved: boolean;
}): Promise<Result<Milestone>>;
milestones.delete(input: {
  id: string; expectedRevision: number;
}): Promise<Result<DeletedMilestone>>;
```

| 操作 | 前置条件、校验及成功副作用 | 重复、并发与恢复 |
| --- | --- | --- |
| create | 新 ID、已有项目、合法标题／日期；所有 taskIds 存在且为同项目父任务。事务创建 open／achievedAt:null／revision:1，可无关联 | 同名允许，同 ID MILESTONE_ALREADY_EXISTS；任何任务无效整次拒绝。未知结果按原 ID get，不生成第二个 ID |
| update | 里程碑存在、版本匹配；只修改标题与目标日，实际变化增版并更新 updatedAt，发 updated | 同值 no-op；空 changes 无效；项目归属、状态与关联不通过此接口修改 |
| setTasks | 最新版本，完整 taskIds 集合都合法；原子替换关系并增版，发 membership；多个里程碑可以包含同一父任务 | 输入顺序不影响集合，相同集合 no-op；不支持子任务 ID，父任务缺失返回 NOT_FOUND，异项目返回 VALIDATION_ERROR。失败保留原集合；不改变任务 revision 或达成状态 |
| setAchieved(true) | 最新版本；不检查任务完成比例。设置 achievedAt 与 updatedAt 为当前时刻，status=achieved，增版，发 achieved | 已达成且当前版本时 no-op，保留原 achievedAt；未完成任务不阻止达成 |
| setAchieved(false) | 最新版本；清空 achievedAt，status=open，增版，发 reopened | 已 open 且当前版本时 no-op；任务状态不随之改变 |
| delete | 最新版本；事务删除里程碑及全部关联，任务原值保留；发 deleted，事件版本为旧版本+1 | 无撤销、回收站或历史。重复删除 MILESTONE_NOT_FOUND；未知结果按原 ID get，缺失即达到期望不存在状态（ID 不复用），仍存在则重读后重新确认 |

所有 CAS 都先于 no-op 判断；使用旧版本重做相同操作仍 MILESTONE_CONFLICT。需要变更时 revision 到达安全整数上限会拒绝为 STORAGE_UNAVAILABLE。成功代表事务已提交，失败无部分关系或字段保存；不因关闭面板而回滚。各操作都没有取消句柄，取消只适用于尚未发出的 UI 草稿，取消等待不代表取消核心请求。

任务通过 `tasks.setProject` 移出项目，或通过 `tasks.setListMembership` 加入另一个项目的清单而改变项目归属时，核心在同一个任务移动事务中解除原里程碑关联，更新每个受影响里程碑 revision／updatedAt 并发 membership。移动失败则任务和解绑一并回滚。只改变同项目清单、修改任务标题或完成任务不会解绑；任务移回旧项目不会自动恢复旧关联。手动达成状态在解绑后保持原值。

## 6. 状态与 UI 对应行为

| 当前状态 | 触发／核心结果 | 新状态与 UI 行为 |
| --- | --- | --- |
| 首次加载 | 成功空页／有数据 | 显示创建入口或列表；无关联任务是正常状态 |
| 新建／编辑草稿 | 本地修改标题、日期或任务选择 | UI 保存草稿和基准版本；取消未提交选择不写核心 |
| 草稿／当前对象 | 提交中 | 防重复提交，保持选择，不把选框动画视为已保存 |
| open | setAchieved(true) 成功 | 显示已达成与 achievedAt，保留未完成任务；刷新概览 |
| achieved | setAchieved(false) 成功 | 显示未达成，清空达成时刻；刷新概览 |
| open／achieved | 所有关联任务完成 | 里程碑状态不变，保留手动切换入口 |
| 有任务关联 | 任务迁出引发 membership | 重新读取里程碑与任务页；该任务消失，草稿基准可能冲突 |
| 编辑／删除中 | MILESTONE_CONFLICT | 保留草稿或删除意图，get 当前版本与集合后由用户重新决定 |
| 提交中 | OUTCOME_UNKNOWN | 原 ID 重读并比较字段／关联／状态；不能自动重放 |
| 删除中／外部删除 | 成功／MILESTONE_NOT_FOUND | 返回列表，移除旧任务视图；任务仍存在于项目或其他视图 |
| 已归档项目 | get／list 成功 | 继续可编辑；关联任务视图显式 includeArchived:true |
| 失败／离开页面 | 错误／卸载 | 保留可恢复草稿；取消订阅并忽略晚到读取，重新进入重查 |

状态可以乐观预览，但达成时刻、revision、关联集合和删除终态以返回值为准；失败必须回滚临时显示或标记未保存。导航离开不会自动保存草稿或取消已发操作。任务选择器提交完整集合时，遇到外部解绑必须先重新核对，不能直接用新 revision 覆盖旧集合将已迁出的任务重新加入。

## 7. 事件与流

```ts
milestones.subscribe(listener: (event: MilestoneChangedEvent) => void): () => void;
// { type:'milestone.changed', milestoneId:string, projectId:string, revision:number,
//   reason:'created'|'updated'|'membership'|'achieved'|'reopened'|'deleted' }
```

| 来源 | 触发／载荷作用 | UI 刷新范围 |
| --- | --- | --- |
| milestones.subscribe | 本体实际提交；手动关系修改或任务跨项目解绑发 membership；删除版本为删除前+1 | 当前项目里程碑列表、当前里程碑详情、关联任务页、概览 |
| tasks.subscribe | `{type:'task.changed',taskId,revision,reason}`；reason 包括 created／updated／completed／reopened／organized／subtasks／recurrence／notes | 关联任务的标题、状态及子任务来自 Task，不能只等里程碑事件；任务移动不携带旧／新 projectId |
| projects.subscribe | 项目归档、恢复或元数据／说明变化 | 归档标签与任务默认可见性；不会自动发逐里程碑状态变化 |

事件仅作为失效提示，无初始快照、回放和断线补发保证；先订阅再 list／get，读取期间有变化再查。按对象 ID／revision 去重，查询按请求序号丢弃晚到结果；不要把不同事件流的 revision 比较，也不能依赖通知与 await 的固定先后。一次移动的变更事务原子，但跨流不存在 UI 可使用的聚合版本。

慢消费者可以合并刷新；重订阅、恢复连接、重新进入页面都应重查第一页和当前对象。取消函数停止该订阅，不能取消已发写请求。没有日志流、文件流或里程碑进度事件。

## 8. 错误与恢复

统一 [Result](../../../src/contracts/result.ts)；除 OUTCOME_UNKNOWN 的 writeOutcome:unknown 外均为 not_committed，明确拒绝不改变字段、关联或任务。按 code 和结构化字段处理，不解析 message。

| code | 触发／结构化信息 | UI 恢复与重试条件 |
| --- | --- | --- |
| VALIDATION_ERROR | issues:{field,message}[]；标题、日期、ID、空 changes、重复 taskIds、未知字段、游标不匹配或跨项目关联 | 修正字段；异项目任务重新选择，筛选变化清游标；不自动重试 |
| PROJECT_NOT_FOUND | projectId；create／list 项目不存在 | 刷新项目，关闭无效入口 |
| NOT_FOUND | taskId；create／setTasks 引用不存在的父任务（包括把子任务 ID 当父任务） | 重查候选任务并重新选择；原关联集合不变 |
| MILESTONE_NOT_FOUND | milestoneId；详情、操作或任务视图对象不存在 | 返回列表；未知删除结果重读缺失可视为目标已不存在，前提 ID 未复用 |
| MILESTONE_ALREADY_EXISTS | milestoneId | 读取原 ID 核对先前创建；真正新建才生成新 ID |
| MILESTONE_CONFLICT | milestoneId、expectedRevision、currentRevision | 保留草稿，get 后比较；外部任务迁出也可导致冲突，不能直接换版本重放 |
| STORAGE_UNAVAILABLE | 明确存储失败／回滚，或修订号到上限 | 重读并排除原因后重试；上限需维护处理 |
| CORE_UNAVAILABLE | 核心不可用或读取响应无效 | 恢复后查询当前对象，不以空集合替代失败 |
| OUTCOME_UNKNOWN | 写响应丢失或终态不明 | 使用原 ID 读取字段、状态、taskIds；删除检查是否缺失，确认后再决定操作 |

没有“归档不可编辑”“关联任务未全部完成”错误，因为这些不是拒绝条件。里程碑不涉及文件权限、附件清理或用户原生对话框取消；关联任务操作的其他错误见对应 Todo 交接。

## 9. 调用示例与 Mock 场景

运行 `npm run example:projects`；[runProjectResourcesExample(workspace?)](../../../src/examples/project-resources-client.ts) 默认内存 Mock，展示手动达成、任务完成不自动达成、任务迁出解绑和概览变化。传真实 workspace 会实际创建和修改数据；完整资源示例也会打开附件选择器。以下片段在仓库 TypeScript 环境使用：

```ts
import { createMockWorkspaceClient } from './src/mocks/workspace';
import { sampleProjectResourcesWorkspace } from './src/mocks/project-resource-fixtures';
import { newMilestoneId } from './src/contracts/milestones';

const workspace = createMockWorkspaceClient(sampleProjectResourcesWorkspace());
const projects = await workspace.projects.list();
if (!projects.ok) throw new Error(projects.error.message);
const project = projects.value.items[0];
if (project) {
  const off = workspace.milestones.subscribe((event) => {
    if (event.projectId === project.id) void workspace.milestones.list({ projectId: project.id }).then(console.log);
  });
  try {
    const page = await workspace.milestones.list({ projectId: project.id });
    if (page.ok) console.log(page.value.items.length ? page.value.items : '暂无里程碑');
    const created = await workspace.milestones.create({ id: newMilestoneId(), projectId: project.id, title: '完成发布准备' });
    if (created.ok) {
      const achieved = await workspace.milestones.setAchieved({ id: created.value.id,
        expectedRevision: created.value.revision, achieved: true });
      if (achieved.ok) console.log(achieved.value.status, achieved.value.achievedAt);
      else if (achieved.error.code === 'MILESTONE_CONFLICT' || achieved.error.code === 'OUTCOME_UNKNOWN') {
        console.log('重新读取供比较', await workspace.milestones.get({ id: created.value.id }));
      } else console.error(achieved.error);
      const tasks = await workspace.tasks.list({ view: { kind: 'milestone', milestoneId: created.value.id },
        status: 'all', includeArchived: true });
      if (tasks.ok) console.log(tasks.value.items.length ? tasks.value.items : '未关联任务');
    } else console.error(created.error);
  } finally { off(); }
}
```

| 场景 | 夹具／操作 | 核心结果与 UI 预期 |
| --- | --- | --- |
| 未达成／已达成／无日期 | `sampleProjectResourcesWorkspace()` | 活跃项目两个里程碑，其中已达成仍关联 open 父任务；目标日有日期与 null，分别显示 |
| 子任务随父任务 | 夹具父任务有两个子任务；tasks.list milestone view | 返回一个父任务和内部子任务，不生成子任务关联行 |
| 空状态 | 新项目 list；新里程碑默认 taskIds:[] | 成功空页／空关系，提供添加入口 |
| 全量替换与 no-op | setTasks 使用同集合不同顺序；随后 [] | 同集合不增版，[] 原子清空；任务不删除 |
| 跨项目／子任务拒绝 | setTasks 传归档项目父任务或某 child.id | VALIDATION_ERROR／NOT_FOUND；原集合保持 |
| 移出项目 | tasks.setProject；加入另项目清单 | 旧关系全部原子解除，受影响版本递增，已达成状态保留 |
| 归档项目任务视图 | 夹具归档项目里程碑；分别使用默认和 includeArchived:true | 默认任务页空，显式包含后返回任务；里程碑本身始终可读写 |
| 冲突／失败／等待 | 旧 revision；failure；latencyMs:800 | 保留选择与草稿，提示重新读取或等待 |
| 删除 | delete 后 get 和 tasks.get | 里程碑缺失，任务仍存在；没有撤销入口 |

各页面共用一个 Mock 实例；事件取消在 finally 执行，重建实例清理内存。Mock 不能证明真实进程持久化或多窗口传输，桌面证据另记。

## 10. 跨模块影响

[F-T02 任务组织](todo-organization.md)的两条跨项目路径会自动解绑；同项目任务可同时关联多个里程碑。子任务随父任务展示和完成规则见 [F-T03](todo-subtasks.md)，不独立关联。里程碑保存不改变任务版本，任务的普通完成也不增加里程碑版本；跨项目解绑属于例外，会增加受影响里程碑版本。

手动达成、新建和删除会改变 [F-P03 概览](project-overview.md)；更新日期或关联不改变其里程碑数量／达成数，但仍应按事件刷新以取得当前值。[F-P01 项目](project-lifecycle.md)归档只改变任务默认可见性，不冻结里程碑，不改变里程碑计数。

今日页和日历纳入有目标日期里程碑是已确认需求，但本轮未实现对应聚合查询／投影；UI 不能仅用本页列表宣称已完成这两个模块。核心依赖已交付，正式任务选择器和里程碑 UI 待接入。

## 11. 验证与验收

| 用例／需求 | 输入与期望 | 验证依据与实际状态 |
| --- | --- | --- |
| 基本 CRUD／日期（R10、R12、R28） | 同名、合法日期／null、非法日历日期 | [里程碑存储测试](../../../tests/milestone-store.test.ts)、[契约测试](../../../tests/project-resource-contract.test.ts)基线通过 |
| 关联约束（R11、R29） | 同项目父任务、多里程碑、异项目／子任务拒绝、[] 清空 | 存储测试通过；拒绝原子保留旧集合 |
| 手动达成与归档（R13、R27） | 未完成父任务也可达成；完成任务不自动达成；归档编辑 | 存储与 [一致性测试](../../../tests/project-resource-parity.test.ts)通过 |
| 删除保留任务（R26） | delete 后查任务和里程碑 | 存储测试通过，任务仍存在 |
| 两条移动路径与回滚（R29） | setProject／跨项目清单；故障导致回滚；版本上限 | [集成测试](../../../tests/project-resource-integration.test.ts)、存储及一致性测试通过 |
| 分页／CAS／事件 | 绑定游标、旧 no-op 冲突、实际变更通知、任务页归档过滤 | 存储／集成测试通过 |
| 真实桌面 | 双窗口事件、重启达成持久化、归档编辑、任务迁出解绑与删除保留父子任务 | 开发版与打包版均通过，见[实测报告](../project-resources-core.md) |
| 正式 UI／今日／日历 | 选择器草稿、日期输入、焦点／导航、外部解绑及聚合展示 | 未实现，未验收 |

本文变更为交接文档，已核对源码签名和相对链接，不另增或运行测试。UI 验收重点是集合全量替换、迁出后不误补回、归档显式包含、删除后仍能在任务入口读取，以及不同流 revision 不能混用。

## 12. 已知限制与变更记录

没有自动达成、日期提醒、今日／日历投影、排序拖拽、依赖关系、层级、回收站或任务历史累计；任务 ID 集合可随读取返回，未验证超大关联数量性能。分页不提供跨请求快照。达成时刻是当前状态记录，不是完成历史。

| 日期／版本 | 变化 | UI／迁移影响 |
| --- | --- | --- |
| 2026-10-19 / Milestones 0.1.0、Tasks 0.6.0、app 0.0.7 | 新增里程碑 CRUD、手动达成、父任务集合与 milestone 任务视图 | 同步 milestones 客户端及 TaskView 联合类型；订阅里程碑和任务流，归档详情显式 includeArchived:true |
| 2026-10-19 / schema 6 | 新增 milestones、milestone_tasks；任务跨项目同事务解绑 | 启动自动迁移；旧任务／子任务不新增重复记录，不改既有迁移 |
