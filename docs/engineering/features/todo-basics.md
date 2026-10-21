# F-T01 普通任务创建、编辑与读取

## 1. 交付状态与入口

| 项目 | 内容 |
| --- | --- |
| 文档／契约 | 当前子集契约已定，版本 `0.7.0`（2026-10-21 新增只读 `source`，见文末；原交付 `0.6.0`），2026-10-19 |
| 核心／UI | 真实 SQLite 服务、IPC、运行时校验和 Mock 已实现；开发壳联调通过，产品 UI 未实现 |
| 需求 | [TODO-R1、R3、R4、R14、R23、R24、R35 至 R38](../../modules/todo.md) |
| 公共代码 | [tasks.ts](../../../src/contracts/tasks.ts)、[result.ts](../../../src/contracts/result.ts)、[task-dates.ts](../../../src/contracts/task-dates.ts) |
| Mock／夹具／示例 | [tasks.ts](../../../src/mocks/tasks.ts)、[task-fixtures.ts](../../../src/mocks/task-fixtures.ts)、[task-client.ts](../../../src/examples/task-client.ts) |
| 负责人 | 核心：Codex；UI／交互：其他开发者 |
| 真实核心 | [TaskStore](../../../src/core/task-store.ts)、[Worker](../../../src/core/tasks-worker.ts)、[preload](../../../src/preload/index.ts) |
| 最近验证 | 类型检查、19 项契约测试、7 组 SQL 检查、152 项核心测试及开发／打包双窗口重启通过，见[项目资源核心报告](../project-resources-core.md) |

## 2. 功能目的与范围

用户先记下任务，再独立补充计划与截止日期；可读取未完成、已完成或全部任务。支持手工普通任务及 [F-T05 重复任务](todo-recurrence.md)，可选项目与多个清单；子任务见 [F-T03](todo-subtasks.md)；来源、备注和附件尚未接入。组织和 Inbox 查询见 [F-T02](todo-organization.md)，今日／日历不属于此处的任务查询。没有优先级、标签、主动提醒或顶层任务删除方法。

流程：UI 获得一个 `TasksClient` → 订阅变化并查询 → 新建草稿生成一次 ID → 选择日期并消歧 → 提交 create → 以返回对象刷新 → 修改时携带所读 revision。提交前取消只丢弃 UI 草稿；调用已经发出后，关闭编辑器不能撤销写入。

## 3. 数据对象与字段

完整类型以 [tasks.ts](../../../src/contracts/tasks.ts) 为准，字段均为可序列化值，不传 `Date`、Temporal 对象或数据库行。

| Task 返回字段 | 类型／默认 | 编辑规则与含义 |
| --- | --- | --- |
| `id` | 小写 UUID v4 | 创建草稿调用 `newTaskId()`；创建后不变 |
| `title` | string，必填 | 首尾空白修整后非空，最多 500 Unicode 码点，拒绝 NUL |
| `projectId` | string 或 null，默认 null | 创建可指定，后续通过 F-T02 的 setProject／加入项目清单改变 |
| `listIds` | 唯一 ID 的升序数组，默认 [] | 创建可指定，后续通过 F-T02 改变；不是显示顺序 |
| `recurrence`、`canUndoRecurrence` | TaskRecurrence 或 null、boolean，必有 | 新建 null／false；通过 F-T05 设置规则和撤销，update 不直接写入 |
| `subtasks` | 有序 Subtask 数组，新建 []，必有 | F-T03 创建／修改／排序；不由顶层 create／update 批量写入 |
| `planned` | TaskDate 或 null，默认 null | 计划处理日期；create／update 可设置和清空 |
| `due` | TaskDate 或 null，默认 null | 截止日期；独立于 planned，允许早于 planned |
| `status` | `open` 或 `completed`，新建为 open | 通过 F-T06 或 F-T03 自动联动改变；不由 update 直接写入 |
| `completedAt` | UTC 毫秒字符串或 null | open 时必须 null；completed 时必须是具体时刻 |
| `createdAt`、`updatedAt` | UTC 毫秒字符串 | 核心时钟生成，只读；新建相同，实际修改才更新 updatedAt |
| `revision` | 1 至 9007199254740991 的整数 | 只读，新建 1，实际修改递增；用于父任务及全部子任务的并发控制 |

`TaskDate` 的两个分支分别为 `{ kind: 'date', date: '2026-10-19' }` 和 `{ kind: 'datetime', instant: '2026-10-19T07:00:00.000Z', timeZone: 'Asia/Taipei' }`。仅日期为有效 `YYYY-MM-DD`，年份 0001–9999；instant 必须为相同年份范围的规范 UTC 毫秒格式，不能省略毫秒或使用数字偏移。timeZone 必须是命名 IANA 时区，支持 UTC。

创建时省略日期或传 null 都表示未设置；更新时省略／undefined 保留旧值，显式 null 清空。空 changes 被拒绝，title 不接受 null。所有输入对象及日期分支拒绝未知字段。

UI 默认以当前 Mac 时区显示具体时刻，存储的 instant 保持不变；例如台北 15:00 到东京显示 16:00。仅日期不换算。输入时区保留用于解释原始录入上下文，不能强制覆盖当前系统展示时区。

日期工具完整签名及行为：

```ts
resolveLocalTaskTime(input: {
  localDateTime: string; // YYYY-MM-DDTHH:mm，本地日期及分钟
  timeZone: string;
}): Result<LocalTimeResolution>;
// LocalTimeResolution:
// { kind: 'resolved'; value: TimedTaskDate }
// { kind: 'ambiguous'; choices: [TimedTaskDate, TimedTaskDate]; offsets: [string, string] }
// { kind: 'nonexistent' }

taskDateForDisplay(input: { value: TaskDate; timeZone: string }): Result<{
  date: string; time: string | null; offset: string | null;
}>;
```

`nonexistent` 要求用户重选；`ambiguous` 的两个候选按时间先后排列，UI 展示 offset 并让用户选择，提交选中的完整 TaskDate。不能默认选第一项。工具输入错误返回 `VALIDATION_ERROR`。展示工具的 time 精确到分钟，仅日期返回 time／offset 均为 null；保存仍保留 instant 的秒和毫秒。系统时区变化后重新展示即可，不发送任务修改。重复自动日期边界见 [F-T05](todo-recurrence.md)；今日分区、截止逾期定义、完成日期归属和日程边界继续细化。

## 4. 查询能力

```ts
get(input: { id: string }): Promise<Result<Task>>;
list(input?: {
  status?: 'open' | 'completed' | 'all';
  limit?: number;
  view?: TaskView; // 默认 { kind: 'all' }，完整联合定义见 F-T02
  includeArchived?: boolean; // 默认 false
  cursor?: TaskCursor | null; // { filter, view, includeArchived, createdAt, id }
}): Promise<Result<TaskPage>>;
```

`TaskPage` 包含 `items: Task[]` 和 `nextCursor`（与输入 cursor 同形或 null）。`get` 可读取归档项目内任务，找不到返回 NOT_FOUND；`list` 无匹配返回 `{ items: [], nextCursor: null }`。默认 status=open、limit=50；limit 范围 1–200。排序为 createdAt 倒序，再按小写 ID 字符序倒序，分页与同时间记录顺序稳定；查询不写数据。每个 Task 都带完整有序的 subtasks，父任务及其关系／步骤由同一读取事务组成快照；分页按父任务计数。

下一页原样传 nextCursor，切换 status、view 或 includeArchived 后清空 cursor；页大小可改变。末页 nextCursor 为 null。不提供跨请求快照，分页期间新建、完成、移动或归档可能使旧分页失效，收到事件后从第一页刷新。默认 view=all、includeArchived=false，排除归档项目任务；查看归档内容显式传 true。Inbox／项目／清单范围与完整 TaskView 定义见 [F-T02 第 4 节](todo-organization.md#4-查询能力)。

最小调用：`await client.get({ id })`、`await client.list({ status: 'all', limit: 50 })`；完整可执行初始化见第 9 节。

## 5. 操作能力

```ts
create(input: { id: string; title: string; planned?: TaskDate | null; due?: TaskDate | null;
  projectId?: string | null; listIds?: string[] }): Promise<Result<Task>>;
update(input: {
  id: string; expectedRevision: number;
  changes: { title?: string; planned?: TaskDate | null; due?: TaskDate | null };
  recurrenceScope?: 'current' | 'series';
}): Promise<Result<Task>>;
```

| 行为 | create | update |
| --- | --- | --- |
| 前提／校验 | ID 尚不存在，输入满足第 3 节 | 对象存在、expectedRevision 与当前一致；已完成任务也可改标题／日期 |
| 成功 | 新建 open 任务，revision=1 | 保存改动后的 Task；createdAt、完成状态不变 |
| 副作用 | 发 created 事件 | 实际变化发 updated；无关联文件或进程操作 |
| 重复／并发 | 相同 ID 返回 ALREADY_EXISTS，不覆盖 | 先检查版本；旧版本返回 CONFLICT，当前版本相同内容直接返回原值 |
| 时间／版本 | 由核心生成 | 实际变化才增加 revision、刷新 updatedAt；到修订上限拒绝写入 |
| 失败／取消 | 确定失败不创建；未知结果按原 ID 查询 | 确定失败不修改；未知结果查询版本和字段 |

创建可同时保存项目和清单：所有项目清单需属于同一项目，省略 projectId 时从清单推导；显式项目矛盾、重复或不存在的清单拒绝整次创建。具体规则见 [F-T02](todo-organization.md#5-操作能力)。update 修改标题与日期，保留项目、清单关系及完整子任务；重复任务实际改日期须传 recurrenceScope=current 或 series，后者更新后续模板并保留计次，清空重复基准前先取消规则。任何实际编辑会清除最近推进撤销资格，见 F-T05；追加／编辑步骤使用 F-T03 的五个独立方法。

两个方法没有取消句柄；取消 UI 等待不能取消已经提交的调用。未知结果下不自动生成新 ID 或重发更新。Mock 保存到内存；真实桌面客户端在 SQLite 提交后返回成功，已接入持久化。

## 6. 状态与 UI 对应行为

| 状态 | 核心结果／触发 | UI 行为 |
| --- | --- | --- |
| 首次加载／空列表 | list 成功且 items=[] | 展示空态及新增入口，不当作错误 |
| 编辑未保存 | 仅 UI 草稿 | 保留原 revision；取消可丢弃草稿 |
| 选择日期 | nonexistent／ambiguous | 重选时间或显示两种 offset 供选择，未选择前不保存该时间 |
| 提交中 | 请求尚未结束 | 防止重复点击；可保留草稿但不能宣称已保存 |
| 成功 | 返回 Task | 使用核心规范化后的字段和新 revision |
| 冲突 | CONFLICT | 保留本地草稿，get 最新值，用户重新选择保存内容；不静默覆盖 |
| 确定失败 | not_committed | 保留草稿，显示对应错误，恢复可编辑状态 |
| 结果未知 | OUTCOME_UNKNOWN | 保留原 ID／revision，重连后查询实际状态 |
| 外部变化／返回页面 | 事件或重新挂载 | 重新查询，避免晚到旧请求覆盖新结果 |

默认等待真实返回再更新保存状态；UI 可自行做可回滚的显示预览，但不得把预览当作核心成功。卸载时取消订阅并忽略晚到结果，重新进入重新查询。顶层任务没有删除方法；项目归档由 [F-P01](project-lifecycle.md)操作，归档后任务仍可编辑。

## 7. 事件与流

`subscribe(listener: (event: TaskChangedEvent) => void): () => void` 返回取消函数。事件为 `{ type: 'task.changed', taskId, revision, reason: 'created' | 'updated' | 'completed' | 'reopened' | 'organized' | 'subtasks' | 'recurrence' | 'notes' }`。只在实际变更成功后产生，无变化操作不通知。organized 表示归属变化；subtasks 表示步骤变化，包括普通父任务自动完成／恢复；触发重复推进或末期完成时只发 recurrence，详见 F-T05；notes 表示备注或附件关系变化，见 [F-T04](todo-notes.md)。里程碑视图还应订阅 milestones，见 [F-P02](project-milestones.md)。任务视图还应订阅 projects 与 taskLists；项目归档不改任务版本，仅发项目事件，详见 [F-T02 事件](todo-organization.md#7-事件与流)。

Mock 对当前客户端内的所有任务按变更顺序通过微任务通知；真实核心提交后经 Main 广播给已登记的可信窗口。监听函数异常不会使写入失败。无初始快照、回放或持久化历史，不保证事件晚于调用方的 await。先订阅再查询；新事件使查询失效，UI 可合并刷新。取消订阅后不再收到该订阅通知；重订阅需重新查询。具体恢复模式见[基础说明](../task-foundation.md#5-并发失败与刷新约定)。

## 8. 错误与恢复

统一结构：`{ ok: false, error: { code, message, writeOutcome, ... } }`。message 仅展示，不作为分支判断条件。

| code | 结构化字段／触发 | 副作用和恢复 |
| --- | --- | --- |
| VALIDATION_ERROR | `issues: { field, message }[]`；例如 `changes.due.instant` | 未提交；修正字段再试 |
| NOT_FOUND | `taskId` | 未提交；刷新列表，不直接创建同 ID 替代 |
| ALREADY_EXISTS | `taskId`；重复创建 | 本次未提交；读取原记录，核对是否为前次结果 |
| CONFLICT | `taskId, expectedRevision, currentRevision` | 未提交；保留草稿、重读、重新选择，不自动覆盖 |
| PROJECT_NOT_FOUND／LIST_NOT_FOUND | `projectId`／`listId`；创建或查询指定的范围不存在 | 未提交；刷新目标选项与当前视图 |
| STORAGE_UNAVAILABLE | 存储拒绝或修订上限；Mock 可注入 | 本次未提交；排除故障后重试，上限不靠重试解决 |
| CORE_UNAVAILABLE | 核心尚不可用；Mock 可注入 | 本次未提交；等待恢复后重读 |
| OUTCOME_UNKNOWN | 调用中断，无法判断是否提交 | 可能已写入；按原 ID 和版本查询，禁止盲目重放 |

子任务专用方法还会返回 SUBTASK_NOT_FOUND／SUBTASK_ALREADY_EXISTS，字段见 [F-T03](todo-subtasks.md#8-错误与恢复)；本页 create／update／get／list 不产生这两个业务错误。重复日期重新建立模板时还可能返回 RECURRENCE_DATE_RANGE（taskId，not_committed），见 [F-T05](todo-recurrence.md#8-错误与恢复)。

除最后一项外 writeOutcome 都是 not_committed。未知结果已通过提交后超时、线程崩溃和坏响应的故障注入验收；按原 ID 重查可恢复。无权限、来源、文件和用户取消错误，因为当前方法不涉及这些动作。非法 Mock 初始数据或延迟配置在构造时抛异常；调用期间时钟或内部错误回滚并返回 STORAGE_UNAVAILABLE，不作为用户字段错误。

## 9. 调用示例与 Mock 场景

真实 Electron 窗口使用 `window.reiPanel.mode === 'tasks'` 分支下的 `window.reiPanel.tasks`。无需先等待 core.info，任务方法会等待启动；完整[桌面接入与数据目录](../task-core.md#1-ui-接入入口)。

独立 UI 工程可用以下 Mock 初始化（相对路径按文件位置调整）：

```ts
import { createMockTasksClient } from './src/mocks/tasks';
import { newTaskId } from './src/contracts/result';

const client = createMockTasksClient();
const unsubscribe = client.subscribe(() => { void client.list().then(console.log); });
const firstPage = await client.list();
const created = await client.create({ id: newTaskId(), title: '准备资料' });
if (created.ok) {
  await client.update({ id: created.value.id, expectedRevision: created.value.revision,
    changes: { planned: { kind: 'date', date: '2026-10-20' } } });
}
unsubscribe();
```

项目内已提供完整可运行示例：安装后执行 `npm run example:tasks`；源码覆盖冲突、完成恢复和失败。示例只使用内存，结束或重新创建客户端即清理；需要 `crypto.randomUUID`、structuredClone 和微任务等标准浏览器 API。

| 场景 | 实际切换方式 | UI 期望 |
| --- | --- | --- |
| 空列表 | `createMockTasksClient()` | 空态 |
| 两个未完成、一个已完成 | `createMockTasksClient({ initialTasks: sampleTasks() })` | 按 status 查询，双日期和时刻显示 |
| 加载／提交等待 | `{ latencyMs: 800 }` | loading／saving，延迟允许 0–60000 ms |
| 存储／核心不可用 | `{ failure: 'STORAGE_UNAVAILABLE' }` 或 CORE_UNAVAILABLE | 确定失败，草稿保留 |
| 冲突 | 保存一次后用旧 revision 再保存 | CONFLICT，重新读取最新任务 |
| 固定时钟 | `{ now: () => '2026-10-19T01:00:00.000Z' }` | 可复现时间；回调必须返回有效 UTC 字符串 |
| 夏令时 | 纽约 `2026-03-08T02:30`／`2026-11-01T01:30` | 前者重选，后者两候选供选 |

## 10. 跨模块影响

完成状态由 [F-T06](todo-completion.md)操作，使用同一 Task 和 task.changed 事件。项目、清单与 Inbox 已由 [F-T02](todo-organization.md)和 [F-P01](project-lifecycle.md)接入同一任务事实；创建初始清单关系会更新清单版本。今日、日历、来源和统计仍待各自契约，不能把通用 list 当作这些聚合。

## 11. 验证与验收

| 用例／需求 | 预期与实际结果 |
| --- | --- |
| 双日期独立、可空（R3、R4、R23、R37） | 计划晚于截止可创建；省略保留、null 清空；测试通过 |
| 无优先级／标签（R14、R35） | 未知字段拒绝；测试通过，无相应 schema 字段 |
| 时区与 DST（R36、R38） | 同一 instant 换时区显示、仅日期不移位、跳过／重复时刻明确返回；测试通过 |
| 编辑与并发（R1，工程并发约束） | 同 revision 两次保存只有一次成功，旧版本无变化输入仍冲突；测试通过 |
| 查询／事件 | 分页排序、筛选游标、对象隔离、取消订阅和嵌套变更顺序通过 |

命令、代码和完整范围见[验证记录](../task-foundation.md#6-本轮验证与复现)。真实数据库服务、迁移、跨窗口读写／事件及重启持久化已验收，见[核心验证](../task-core.md#5-命令与实际验证)。没有主动通知实现；正式输入交互、键盘和视觉仍未验收。

## 12. 已知限制与变更记录

UI 可选择 Mock 或真实 preload 客户端；开发诊断页已验证后者。保存／刷新说明不能被当作正式产品 UI 已实现；产品日期聚合边界仍由对应需求控制。

| 日期／版本 | 变化 | UI／迁移影响 |
| --- | --- | --- |
| 2026-10-19 / 0.1.0 | 初始独立普通任务契约、Mock、日期工具和 SQL | 新增能力；初始 SQL 和 Mock 交付 |
| 2026-10-19 / 应用 0.0.2，契约仍为 0.1.0 | 同一契约接入 SQLite 与 IPC，加入响应校验及故障恢复 | UI 可将 Mock 替换为 window.reiPanel.tasks；正式库自动应用初始迁移，不导入 Mock／Spike 数据 |
| 2026-10-19 / Tasks 0.2.0，应用 0.0.3 | 增加项目／清单字段、组织查询与事件 | UI 同步类型、共享 Mock 和归档过滤，清空旧游标；0002 保留旧任务字段和版本 |
| 2026-10-19 / Tasks 0.3.0，应用 0.0.4 | Task 增加 subtasks，新增步骤操作和父子完成联动 | UI 刷新旧快照、更新夹具和事件／错误分支；0003 保留全部旧任务及归属 |
| 2026-10-19 / Tasks 0.4.0，应用 0.0.5 | Task 增加 recurrence、canUndoRecurrence；重复日期编辑增加 scope | 同步类型和夹具，普通夹具补 null／false；实际编辑清除旧推进撤销；0004 自动迁移 |

## 2026-10-21 变更：Tasks 0.7.0

任务新增只读字段 `source`：普通任务为 null，作品发售生成的待办为 `{ kind: 'release', volumeId, canceled }`。创建与修改接口不接受该字段；其余行为不变。详见 [作品发售待办与展示](release-tasks.md)。
