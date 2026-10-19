# F-T03 一层子任务与父子状态联动

## 1. 交付状态与入口

| 项目 | 当前内容 |
| --- | --- |
| 版本 | Tasks 0.6.0；应用 0.0.7；schema 6；2026-10-19 |
| 核心 | SQLite、正式迁移、IPC、运行时校验、共享 Mock、双窗口通知与重启验证已完成 |
| UI | 可接真实客户端或 Mock；正式产品界面、拖拽和动效由 UI 开发者实现 |
| 需求 | [TODO-R9 至 R13、R44 至 R48](../../modules/todo.md)；与 [F-T06](todo-completion.md) 共用父任务完成操作 |
| 契约／代码 | [tasks.ts](../../../src/contracts/tasks.ts)、[纯业务规则](../../../src/core/task-subtasks.ts)、[TaskStore](../../../src/core/task-store.ts) |
| Mock／夹具 | [共享 Mock](../../../src/mocks/workspace.ts)、[sampleSubtaskTasks](../../../src/mocks/subtask-fixtures.ts) |
| 示例／验证 | [可运行示例](../../../src/examples/subtasks-client.ts)、[核心报告](../task-subtasks-core.md) |

## 2. 功能目的与范围

把手工任务拆成一层执行步骤，普通和重复任务均可使用。支持追加、改名、分别完成／恢复、删除，以及同一父任务内排序；子任务没有独立日期、项目、清单、优先级或标签。项目和清单沿用父任务的关系，不复制到子任务记录。备注／附件以及跨父任务移动、转换为独立任务留到后续。

用户读取父任务 → 追加步骤 → 按需要排序和勾选 → 最后一个步骤完成时父任务自动完成。新增未完成步骤或撤销一个步骤时父任务自动恢复未完成，先前其他步骤状态保留。父任务手动完成／撤销可以一次操作全部步骤，详见第 5 节。

这里的普通父子完成规则先确定是否完成父任务；进行中的重复任务接着按 [F-T05](todo-recurrence.md) 在同一事务推进或结束。作品发售事项仍须按 RSS-R5 手动完成，不能把本规则直接应用到该来源。

## 3. 数据对象与字段

父任务 `Task` 增加必有的 `subtasks: Subtask[]`，无步骤为 `[]`，不能为 null 或省略。数组顺序就是保存后的手动顺序；不额外公开 position 字段。Task 的其他字段见 [F-T01](todo-basics.md#3-数据对象与字段)。

```ts
type Subtask = {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
} & (
  | { status: 'open'; completedAt: null }
  | { status: 'completed'; completedAt: string }
);
```

| 字段／关系 | 规则 |
| --- | --- |
| `id` | 调用方用 `newSubtaskId()` 为每个新草稿生成一次小写 UUID v4；在全部子任务中唯一，且不等于自己的父任务 ID；创建后保留，不复用已删除 ID |
| `title` | 必填字符串，Unicode 首尾空白修整后 1–500 码点，不含 NUL；可改名，不接受空字符串或 null |
| `status`／`completedAt` | 核心维护；open 时完成时刻为 null，completed 时为规范 UTC 毫秒字符串 |
| `createdAt`／`updatedAt` | 核心 UTC 毫秒字符串；标题或状态实际改变时更新 updatedAt；仅排序、删除其他步骤或更改父任务归属不重写这些字段 |
| 父任务身份 | 由外层 Task.id 表达，子任务不能作父任务，也不能在 update 输入中变更所属父任务 |
| 版本 | 子任务没有单独 revision；每次实际变化只使父任务 revision+1、updatedAt 更新一次，包括自动联动 |
| 共享属性 | 日期、项目和清单只保存在父任务；子任务不作为独立行进入顶层任务分页、Inbox 或已完成列表 |

所有输入均严格拒绝未知字段。写入时间来自同一次核心调用；先前已经完成的步骤在父任务“完成全部”时保留原 completedAt。时钟回拨不影响 revision 的单调增长，不用时间代替版本判断。

## 4. 查询能力

继续使用 `tasks.get({ id: parentId })` 和 `tasks.list(...)`，两者返回的每个 Task 都有完整、有序的 subtasks，不新增子任务查询通道或分页。

父子数据和归属在同一个 SQLite 读取事务内构成快照。现有 get 及 list 的默认状态、项目／清单／Inbox 过滤、归档过滤和游标规则见 [F-T01 第 4 节](todo-basics.md#4-查询能力)。分页按父任务计数；子任务状态变化导致父任务切换状态时，父任务会进入／移出对应状态查询。对子任务 ID 直接调用 get 不是子任务查询。

进行中的重复任务本期完成后仍可能返回 open 和下一期日期，末期才进入 completed；无子任务时返回空数组；父任务不存在返回 NOT_FOUND。子任务列表的长度不另设业务上限，当前完整随父任务返回，大量步骤的性能尚未验收。

## 5. 操作能力

正常入口为 `window.reiPanel.tasks`，所有新增方法返回 `Promise<Result<Task>>`，成功值是一次提交后的完整父任务和全部步骤。下表的 id 始终是父任务 ID；expectedRevision 为最新父任务版本，必填且是 1 至 Number.MAX_SAFE_INTEGER 的整数。

| 方法 | 完整输入字段 | 结果／副作用 |
| --- | --- | --- |
| `createSubtask` | `{ id, expectedRevision, subtaskId, title }` | 新步骤追加到末尾，初始未完成；已完成父任务会恢复未完成；ID 冲突拒绝，不覆盖 |
| `updateSubtask` | `{ id, expectedRevision, subtaskId, title }` | 只修改该步骤标题，状态和位置保持 |
| `setSubtaskCompleted` | `{ id, expectedRevision, subtaskId, completed }` | completed 为 boolean；修改该步骤状态，重新确定有步骤父任务的完成状态 |
| `deleteSubtask` | `{ id, expectedRevision, subtaskId }` | 删除指定步骤；其他步骤保持相对顺序；没有通用撤销删除接口；若删除触发本期完成，可通过 F-T05 撤销整个完成动作 |
| `reorderSubtasks` | `{ id, expectedRevision, subtaskIds }` | subtaskIds 必须是当前父任务下全部步骤 ID 的完整排列，每个恰好一次；空清单只接受 [] |
| `setCompleted` | `{ id, expectedRevision, completed }` | 现有父任务完成方法；行为扩展见下表及 [F-T06](todo-completion.md) |

| 触发 | 父任务与步骤状态 |
| --- | --- |
| 完成最后一个未完成步骤 | 普通父任务自动完成；进行中的重复任务接着推进或结束，见 F-T05 |
| 已完成父任务新增未完成步骤／撤销某一步 | 父任务恢复未完成并清空 completedAt，其他步骤状态保留；自动或手动完成的父任务均适用 |
| 手动完成未完成父任务 | 所有剩余未完成步骤一起完成；先前已完成步骤的完成时间保留 |
| 撤销已完成父任务 | 所有步骤一起恢复未完成并清空当前完成时间 |
| 请求父任务当前状态 | 当前 revision 下无变化；对已经 open 且部分步骤完成的父任务请求 false，不重置已有进度 |
| 删除后还有步骤且全部完成 | 父任务自动完成；父任务本来已完成时保留其 completedAt |
| 删除最后一个步骤 | 保留父任务删除前的完成状态及 completedAt；父任务本身仍存在 |
| 改名／排序 | 不改变完成状态和完成时间 |

每个动作在一个事务中检查父任务版本、修改步骤及父任务、提交后发一次 task.changed。失败不会留下只完成了一半的父子数据。所有子任务操作、父任务编辑和组织变更共用版本锁：两个窗口编辑不同步骤仍可能冲突，核心不自动合并。

相同标题、相同状态和相同完整顺序在当前版本下为成功无变化，不增加版本或发事件；过期版本即使请求相同内容仍返回 CONFLICT。达到修订号上限且需要保存变化时拒绝。清单／项目 revision 不因子任务变化增加。

提交前可取消本地草稿／拖动；请求发出后没有取消句柄。离开页面或卸载组件不取消已经发送的保存。删除立即保存，没有回收站或恢复接口；UI 的确认样式自行设计，但必须表达删除目标。

## 6. 状态与 UI 对应行为

| 状态／事件 | UI 行为 |
| --- | --- |
| 加载／空步骤 | 先订阅再读取；显示加载或“添加步骤”入口；空步骤不意味着父任务完成 |
| 正常／部分完成／全部完成 | 使用返回的父任务 status 和子任务 status 渲染；数量可从数组计算，完成判定由核心提供 |
| 编辑标题／排序草稿 | 在 UI 保留草稿和完整原顺序；拖动只发完整 ID 顺序，不顺带改标题或日期 |
| 提交中 | 锁定同一个父任务的写操作，避免自己产生过期版本；保留原快照 |
| 父任务完成／恢复 | 预览应清楚表达会影响全部剩余步骤或全部步骤；成功后替换完整 Task |
| 冲突／外部修改 | 读取最新 Task，保留未提交的标题意图；重新呈现变化，用户决定后用新版本提交，不自动覆盖 |
| 确定失败 | 回到已确认快照，保留草稿，展示可恢复错误 |
| 未知结果 | 显示待核实，重新读取父任务并核对子任务 ID／状态／顺序；不能盲目重发 |
| 父任务归档／从查询移出 | 默认列表按父任务可见性刷新；归档详情仍可编辑步骤，见 F-P01 |

勾选和排序可做本地预览，但不得把动画结束当作保存成功；失败要能回滚到最后确认的完整快照。异步读取加请求序号，防止旧结果覆盖新状态。组件卸载取消订阅，晚到保存结果不写入已卸载组件；重新进入重新读取。

重复任务最后一步完成或删除导致父任务完成时，返回值可能已是下一期 open、步骤全部 open；这是已保存成功。错误范围新增 RECURRENCE_DATE_RANGE；单次失败不删除步骤或改变父状态。撤销使用 undoRecurrenceCompletion，可恢复被触发动作删除的步骤，完整规则见 [F-T05](todo-recurrence.md)。

## 7. 事件与流

仍用 `tasks.subscribe(listener): () => void`。子任务的任何实际写入（包括父任务因此自动完成／恢复）提交后发送：

```ts
{ type: 'task.changed', taskId: parentId, revision: newParentRevision, reason: 'subtasks' }
```

手动调用父任务 setCompleted 使用既有 reason=`completed`／`reopened`，即使同时改变多个子任务也只有一次父任务事件。UI 不能只监听 completed／reopened 来判断哪些列表要刷新，必须处理 subtasks；也不能仅凭 reason 推导最终父任务状态，应重读 Task。

事件为失效通知，无初始快照、历史回放或可靠离线队列；先订阅再查，重连／重挂载重新查。存活连接内按核心提交顺序广播，监听取消函数负责清理。Mock 在微任务中按变化顺序通知，真实 IPC 中事件可能先于操作 Promise 的续执行到达。查询页面继续订阅项目归档／恢复和清单变化，见 [F-T02](todo-organization.md#7-事件与流)。

触发重复推进／末期完成的子任务操作只发 reason=recurrence 的一条父任务事件，不再另发 subtasks。其他步骤修改仍按上文发送。

## 8. 错误与恢复

所有确定拒绝都带 `writeOutcome: 'not_committed'`；错误消息只用于展示，分支看 code。具体字段类型见 [result.ts](../../../src/contracts/result.ts)。

| code | 结构化字段／触发 | 恢复方式 |
| --- | --- | --- |
| VALIDATION_ERROR | issues[] 中 field、message；非法标题、未知字段、错误排列、父子同 ID、缺少版本等 | 修正草稿；排列必须基于最新父任务完整步骤集合 |
| NOT_FOUND | taskId；父任务不存在，或把步骤 ID 当父任务 | 返回任务列表重新选择 |
| CONFLICT | taskId、expectedRevision、currentRevision；任何父任务版本过期 | get 最新 Task；保留草稿，经用户决定后提交新版本 |
| SUBTASK_NOT_FOUND | taskId、subtaskId；指定步骤不在此父任务下或已被删除 | 重新读取父任务，移除失效选中项；不自动把步骤重新创建 |
| SUBTASK_ALREADY_EXISTS | taskId 为本次目标父任务、subtaskId 为冲突 ID；创建 ID 在任一父任务下已存在 | 对重试草稿先查原父任务；确定是另一个草稿的碰撞后才重新分配 ID；不暴露其他父任务身份 |
| STORAGE_UNAVAILABLE | 数据库未提交／回滚成功、修订或内部顺序值溢出 | 保留草稿，恢复存储后重读；不自行降低 revision |
| CORE_UNAVAILABLE | 请求未派发或读取失败 | 重开／重连后重新读取 |
| OUTCOME_UNKNOWN | writeOutcome='unknown'；写请求超时、Worker 中断、坏响应或提交无法确认 | 原父任务 ID 重读；核对子任务 ID、标题、顺序与状态，确认意图后才发新命令 |

重复创建不是幂等成功：响应丢失后用原 ID 找回，而不是生成新 ID 自动重试。删除未知后发现该步骤不在父任务中，说明当前已不存在；仍需刷新剩余步骤和父任务状态。所有路径不自动重放写请求。

## 9. 调用示例与 Mock 场景

运行 `npm run example:subtasks`，完整代码在 [subtasks-client.ts](../../../src/examples/subtasks-client.ts)。默认只修改内存；显式传入真实 TasksClient 会创建真实示例任务，正式页面不自动运行它。

```ts
import { createMockTasksClient } from '../../../src/mocks/tasks';
import { sampleSubtaskTasks } from '../../../src/mocks/subtask-fixtures';
import { newSubtaskId } from '../../../src/contracts/tasks';

const client = createMockTasksClient({ initialTasks: sampleSubtaskTasks(), latencyMs: 250 });
const off = client.subscribe(() => { /* 使已加载父任务和相关查询失效并重读 */ });
const page = await client.list({ status: 'all' });
if (page.ok && page.value.items[0]) {
  const parent = page.value.items[0];
  const saved = await client.createSubtask({ id: parent.id, expectedRevision: parent.revision,
    subtaskId: newSubtaskId(), title: '检查资料' });
  if (saved.ok) console.log(saved.value.subtasks);
  else if (saved.error.code === 'CONFLICT') console.log(await client.get({ id: parent.id }));
}
off();
```

| 场景 | 实际入口 | 预期 |
| --- | --- | --- |
| 空／部分／全部完成 | sampleSubtaskTasks() 三个父任务 | 空输入区、部分完成步骤、已完成父任务 |
| 慢响应 | latencyMs | 同一父任务提交中，其他页面仍可查询 |
| 存储／核心失败 | failure='STORAGE_UNAVAILABLE'／'CORE_UNAVAILABLE' | 确定未提交，可恢复草稿 |
| 过期标题／顺序 | 保存后用旧 expectedRevision 再写 | CONFLICT，重新读取，不覆盖 |
| 已删除步骤 | 删除后以最新父版本再次修改该 ID | SUBTASK_NOT_FOUND |
| 未知写结果 | [真实 Worker 故障测试](../../../tests/subtasks.test.ts) | 提交后丢失响应仍可按原父／子 ID 找回；固定故障 Mock 不模拟未知结果 |

Mock 重建即重置，可传 now 固定时钟；夹具每次返回新对象。所有输入／输出与内部对象隔离。

## 10. 跨模块影响

完成状态和步骤共用同一父任务身份、revision 和事务。父任务进入／移出未完成或已完成查询，项目／清单／Inbox 中同一任务同步刷新。组织变化只改变父任务归属，子任务自动跟随，不产生独立 Inbox 行；归档详情继续允许编辑。

项目统计已按 [F-P03](project-overview.md)只计父任务，里程碑只关联父任务、通过父任务查看子任务。今日和日历仍未接入。重复任务步骤重置已由 [F-T05](todo-recurrence.md)交付，发售事项规则留给 F-R03。附件关联与跨父任务转换均无当前接口。

## 11. 验证与验收

| 范围／需求 | 实际结果 |
| --- | --- |
| 一层、标题、排序、归属跟随（R9、R12、R13、R46、R48） | Mock／SQLite、严格输入校验、SQL FK／顺序约束及真实 IPC 通过 |
| 自动完成／恢复（R10、R11、R44） | 最后一步完成、新增步骤、撤销步骤，以及手动完成后新增均通过 |
| 手动完成／恢复全部（R44、R45） | 一次保存、保留先前完成时间、撤销全部清空、相同状态无变化均通过 |
| 删除（R47） | 删除最后一个未完成步骤触发完成、删除最后一个步骤保留父任务两种状态均通过 |
| 并发／失败 | 同父不同步骤冲突、错误排列拒绝、部分 SQL 失败全回滚、版本溢出无部分保存、无多余事件均通过 |
| 迁移／重启 | schema 2 升级保留全部旧数据；故障迁移回滚；开发／打包双窗口两次进程启动通过 |
| UI | 真实 preload／React 诊断壳通过；产品拖拽、键盘、焦点及动效尚待 UI 验收 |

当前完整 95 项核心测试，包含子任务 20 项及重复 40 项；13 项契约与浏览器打包验证通过。实际命令、环境和报告见[当前核心交付说明](../task-recurrence-core.md)。

## 12. 已知限制与变更记录

支持普通和重复手工任务；重复末期前的完成会重置全部步骤，撤销恢复动作前进度，详见 [F-T05](todo-recurrence.md)。无第二层、跨父移动、转换、独立备注附件、子任务分页、撤销删除或操作审计。完整步骤随任务查询返回；大数据性能、其他 CPU 架构与签名分发未验收。普通子任务保留当前状态和完成时刻；重复推进清空步骤完成时刻，只保留一次撤销快照，不构建逐次完成历史。

| 日期／版本 | 变化 | UI／迁移影响 |
| --- | --- | --- |
| 2026-10-19 / Tasks 0.3.0，应用 0.0.4 | Task 增加必有 subtasks；新增五个方法、两个子任务错误码、subtasks 事件原因；setCompleted 扩展为父子原子联动 | 同步客户端和 Mock，清空旧 Task 快照重新读取；为自定义夹具补 subtasks: []，更新事件和错误分支；数据库自动迁移到 schema 3，不修改 0001／0002 |
| 2026-10-19 / Tasks 0.4.0，应用 0.0.5 | 父子完成接入重复推进，重置步骤及单次撤销 | 消费 recurrence 原因、新状态和日期；以整个 Task 返回刷新；0004 保留步骤 |
