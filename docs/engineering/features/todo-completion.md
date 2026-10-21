# F-T06 普通任务完成与撤销完成

## 1. 交付状态与入口

| 项目 | 内容 |
| --- | --- |
| 文档／契约 | 当前子集契约已定，`0.7.0`（2026-10-21 新增只读 `source`，见文末；原交付 `0.6.0`），2026-10-19 |
| 核心／UI | SQLite 操作、IPC、校验与 Mock 已实现；开发壳联调通过，产品 UI 未实现 |
| 需求 | [TODO-R1、TODO-R10、TODO-R11、TODO-R33、TODO-R44、TODO-R45、TODO-R47](../../modules/todo.md)；今日保留部分尚未交付 |
| 类型／实现 | [TasksClient](../../../src/contracts/tasks.ts)、[TaskStore](../../../src/core/task-store.ts)、[Mock](../../../src/mocks/tasks.ts) |
| 夹具／示例 | [sampleTasks](../../../src/mocks/task-fixtures.ts)、[可运行示例](../../../src/examples/task-client.ts) |
| 负责人／验证 | Codex 负责核心，其他开发者负责 UI；本轮验证见[最新核心报告](../project-resources-core.md) |

## 2. 功能目的与范围

用户可以将普通非重复任务标记完成（包括有项目／清单及已归档项目中的任务），在已完成列表查看，并撤销完成恢复未完成。任务记录保留，日期不被重写成完成时间。已包含父子自动联动；重复任务的同一完成方法会执行 [F-T05 推进逻辑](todo-recurrence.md)，本页状态表描述普通或已结束系列的完成切换。作品发售规则和今日已完成分区未实现。子任务方法及完整数据结构见 [F-T03](todo-subtasks.md)。

流程：get／list 获取任务及 revision → setCompleted(true) → 按返回状态刷新未完成和已完成查询 → 在已完成列表 setCompleted(false)。提交前可取消 UI 操作；请求发出后没有取消写入接口。

## 3. 数据对象与字段

完整 Task、Result 和日期字段沿用 [F-T01 第 3 节](todo-basics.md#3-数据对象与字段)，不创建另一份完成记录 DTO。

| 对象 | 字段 | 约束 |
| --- | --- | --- |
| 输入 | `id: string` | 已存在任务的小写 UUID v4 |
| 输入 | `expectedRevision: number` | 必填当前安全整数修订号；省略、null 或过期均不可保存 |
| 输入 | `completed: boolean` | true=完成，false=撤销；不能传字符串或 null |
| 返回 | `status, completedAt` | completed 对应核心 UTC 时刻，open 对应 null |
| 返回 | `revision, updatedAt` | 实际状态改变时递增／更新；重复当前状态保留原值 |
| 事件 | `taskId, revision, reason` | reason=completed／reopened，仅实际状态改变发送 |

对本页普通任务，创建、标题、计划、截止、项目和清单归属均不受状态切换修改。有子任务时，父任务完成会一起完成剩余步骤，保留先前已完成步骤的完成时刻；撤销已完成父任务时所有步骤一起恢复未完成。恢复未完成后清空当前 completedAt；再次完成记录新完成时间，不保存反复勾选的审计流水。按完成日期归入今日哪一天仍待今日契约定义，不以本接口擅自决定。

## 4. 查询能力

使用 `get({ id }): Promise<Result<Task>>` 或 `list({ status: 'completed' }): Promise<Result<TaskPage>>`。完整输入、分页签名及默认值见 [F-T01 第 4 节](todo-basics.md#4-查询能力)。

默认 list() 仅未完成；completed 只返回已完成；all 返回两者。均按 createdAt 倒序、ID 倒序，不按 completedAt 排序。无匹配返回空 items，不是 NOT_FOUND；get 未找到才返回 NOT_FOUND。查询无副作用；完成事件后从第一页刷新。默认排除归档项目任务，包括 completed／all 查询；查看归档内容显式 includeArchived=true。归档不阻止父任务或子任务的完成／恢复；查询仍按父任务计数，步骤随 Task.subtasks 返回。

## 5. 操作能力

```ts
setCompleted(input: {
  id: string; expectedRevision: number; completed: boolean;
}): Promise<Result<Task>>;
```

| 项目 | 行为 |
| --- | --- |
| 前置与校验 | 对象存在、输入合法、expectedRevision 与现状一致；禁止未知字段 |
| 完成成功 | open → completed；completedAt 与 updatedAt 写入同一个核心时刻，revision+1；剩余未完成子任务同一事务完成 |
| 恢复成功 | completed → open；completedAt=null，全部子任务也恢复未完成并清空各自完成时刻，父任务更新 updatedAt、revision+1 |
| 相同状态 | 当前版本请求当前状态为成功无变化；保留原 completedAt／updatedAt／revision，不发事件；已经 open 的父任务请求 false，不清空已有的部分子任务进度 |
| 并发／双击 | 始终先查 revision；第一次已改变状态后，沿用旧版本的第二次调用返回 CONFLICT |
| 副作用 | 变化事件使父任务及其子任务快照、任务查询失效；不修改任务日期、不创建新任务或文件 |
| 失败 | 确定拒绝无修改；结果未知需重新 get，不能直接切换本地状态后重发 |
| 取消 | 无取消句柄；离开页面或停止等待不代表取消核心操作 |

普通任务自动联动：最后一步完成时父任务自动完成，新增或撤销未完成步骤时父任务自动恢复；删除后仍有步骤且全完成也自动完成，删除最后一步保留父任务原状态。步骤操作只发送 reason=subtasks 的一次父任务事件，见 [F-T03](todo-subtasks.md#7-事件与流)。

进行中的重复任务完成后可能仍为 open：新日期、计数和步骤在一次提交更新，发 recurrence 事件；末期保持 completed。撤销本期完成调用 undoRecurrenceCompletion，不能对新一期调用 setCompleted(false) 代替。重复日期越界返回 RECURRENCE_DATE_RANGE，不提交任何变化，详见 [F-T05](todo-recurrence.md)。

Mock 成功表示修改其内存任务；真实实现已在 SQLite 事务提交后返回成功。修订号达到上限且需要变化时返回 STORAGE_UNAVAILABLE，不溢出。

## 6. 状态与 UI 对应行为

| 当前状态 | 调用／结果 | 新状态及 UI |
| --- | --- | --- |
| open | completed=true 成功 | completed；刷新列表，以返回时间和 revision 为准 |
| completed | completed=false 成功 | open；从已完成列表移出，刷新未完成列表 |
| 任意状态 | 当前版本请求相同状态 | 不变，避免重复动画和虚构时间变更 |
| 保存中 | 等待结果 | 禁止重复提交；保留原任务快照供失败恢复 |
| 冲突 | CONFLICT | get 最新任务，展示现状；由用户重新决定操作 |
| 确定失败／未知 | 错误 | 保留可恢复 UI；未知结果先查实际状态 |

可以在 UI 做可撤回的勾选预览，但成功标记必须依据返回的整个 Task。对父任务的完成／撤销预览应明确表达会影响哪些步骤，不能只更新父任务图标。组件卸载取消事件订阅；重新挂载重读数据，忽略旧请求晚到结果。任务为空、加载失败等沿用 F-T01；项目归档由 F-P01 处理，本操作不改变项目归档状态。

## 7. 事件与流

沿用 `client.subscribe(listener)`，载荷为 `{ type: 'task.changed', taskId, revision, reason: 'completed' | 'reopened' }`。实际变更提交后通知，真实核心向已登记的可信窗口广播；Mock 内按变更顺序排队，无变化不通知；事件和 await continuation 的先后不作依赖。监听函数不能阻塞核心完成结果。

无初始快照或历史回放，先订阅再查询，漏事件／重新订阅后重查。返回的取消函数用于卸载清理。普通子任务导致的自动完成／恢复使用 reason=subtasks，而不是另发 completed／reopened；UI 必须处理此原因并重读完整 Task。触发重复推进／末期完成时用 recurrence；UI 应处理所有原因。此事件只表示任务变化，不代表今日或日历聚合已联调。任务视图还需订阅 projects 的归档／恢复通知，见 [F-T02](todo-organization.md#7-事件与流)。

## 8. 错误与恢复

错误完整结构沿用 [F-T01 第 8 节](todo-basics.md#8-错误与恢复)。本操作可能返回 VALIDATION_ERROR（issues）、NOT_FOUND（taskId）、CONFLICT（taskId／expectedRevision／currentRevision）、STORAGE_UNAVAILABLE、CORE_UNAVAILABLE，均表示此次未提交；不返回创建专用的 ALREADY_EXISTS。

OUTCOME_UNKNOWN 表示可能已提交。重连后 get，核对当前状态与版本，保留用户意图，再决定是否发起新操作。不能把 unknown 当作确定失败而自动反向切换。当前 Mock 的固定故障仅覆盖确定拒绝；真实核心的提交后超时／线程崩溃／坏响应均已验证为结果未知，并按原 ID 重查恢复。message 不作为分支条件。

## 9. 调用示例与 Mock 场景

内存示例执行 `npm run example:tasks` 或 `npm run example:subtasks`，真实桌面流程执行 `npm run test:desktop`；正常 UI 使用 `window.reiPanel.tasks`，见[接入说明](../task-core.md#1-ui-接入入口)。以下普通非重复任务示例接续创建或读取所得 task；重复任务使用 [F-T05 示例](todo-recurrence.md#9-调用示例与-mock-场景)：

```ts
const completed = await client.setCompleted({ id: task.id, expectedRevision: task.revision, completed: true });
if (completed.ok) {
  const page = await client.list({ status: 'completed' });
  const reopened = await client.setCompleted({ id: task.id,
    expectedRevision: completed.value.revision, completed: false });
  console.log(page, reopened);
} else if (completed.error.code === 'CONFLICT') {
  console.log(await client.get({ id: task.id }));
}
```

| 场景 | 切换方式 | 预期 |
| --- | --- | --- |
| 待完成／已完成 | `sampleTasks()` 中分别取 open／completed 任务 | 对应勾选状态和操作 |
| 重复当前状态 | 使用最新 revision 连续请求 true | 保留首次完成时间，无第二个事件 |
| 过期提交 | 完成后仍用原 revision 恢复 | CONFLICT，不覆盖已保存状态 |
| 保存失败／等待 | Mock 的 failure／latencyMs，见 F-T01 | 可恢复错误／提交中 |
| 完成后撤销 | 用完成响应的新 revision 请求 false | open、completedAt=null，原日期保留；全部步骤恢复未完成 |
| 父子状态 | `sampleSubtaskTasks()`，见 F-T03 | 部分完成、全部完成，以及新增／撤销步骤后的自动联动 |

Mock 与示例仅使用内存，重建客户端即可重置。订阅与清理由 F-T01 的示例演示。

## 10. 跨模块影响

当前更新同一任务对象及未完成／已完成查询。TODO-R10／R11 与 R44／R45／R47 的普通父子联动已经实现；TODO-R34 的今日保留与次日移出，以及日历仍未实现；项目统计已按 [F-P03](project-overview.md)接入父任务当前状态；后续需消费同一任务事实，不能在 UI 另建一份完成状态。

当前不生成完成历史表；保留普通任务本体及当前完成时刻，满足当前可查看、可恢复的子集。重复任务无逐期历史的规则继续由 F-T05 负责。

## 11. 验证与验收

| 用例／需求 | 实际结果 |
| --- | --- |
| 完成、保留并查看、撤销（R1、R33） | Mock 与真实桌面测试通过，completed 列表纳入／移出正确 |
| 重复完成 | 新时钟下重复 true 保留原时间和版本；测试通过 |
| 日期保留 | 完成／恢复不修改计划日期；Mock 与 SQLite 条件更新检查通过 |
| 并发保护 | 旧修订请求拒绝，SQL 条件更新不影响行；通过 |
| 父子联动（R10、R11、R44、R45、R47） | Mock／SQLite、回滚、并发及开发／打包双窗口重启通过，见 F-T03 |
| 今日当天保留（R34） | 未实现／未验证，本子集不宣称覆盖 |

命令与测试入口见[基础验证记录](../task-foundation.md#6-本轮验证与复现)。真实 IPC、双窗口更新、落盘及整个 Electron 进程重启已通过[核心验收](../task-core.md#5-命令与实际验证)；正式 UI 的键盘／视觉反馈待 UI 联调。

## 12. 已知限制与变更记录

完成记录只包含当前状态和当前完成时刻；没有操作审计、顶层任务删除、多个父任务批量完成或撤销整批操作接口；单个父任务内部的全部步骤联动已实现，子任务删除见 F-T03。今日完成日期在时区变化后的归属仍需产品规则，不能用 createdAt 排序推导。

| 日期／版本 | 变化 | UI／迁移影响 |
| --- | --- | --- |
| 2026-10-19 / 0.1.0 | 独立普通任务手动完成与恢复契约、Mock、SQL 约束 | 初始 Mock／SQL 子集交付 |
| 2026-10-19 / 应用 0.0.2，契约仍为 0.1.0 | 完成／恢复接入真实 SQLite、preload 与提交后事件 | 与 Mock 方法兼容；真实数据库自动迁移，跨窗口和重启已验证 |
| 2026-10-19 / Tasks 0.2.0，应用 0.0.3 | 带项目／清单的任务继续共用完成方法；归档任务仍可操作 | Task 增加归属字段，已完成查询默认排除归档项目，显式 true 可查看 |
| 2026-10-19 / Tasks 0.3.0，应用 0.0.4 | 手动完成／撤销联动全部步骤；步骤变化自动联动父任务 | Task 增加 subtasks，处理新事件原因并替换完整父子快照；自动迁移 schema 3 |
| 2026-10-19 / Tasks 0.4.0，应用 0.0.5 | 同一完成命令接入重复推进及末期结束 | UI 根据返回的整个 Task 刷新；重复完成不自动重发，专用撤销与错误见 F-T05 |

## 2026-10-21 变更：Tasks 0.7.0

任务新增只读字段 `source`：普通任务为 null，作品发售生成的待办为 `{ kind: 'release', volumeId, canceled }`。创建与修改接口不接受该字段；其余行为不变。详见 [作品发售待办与展示](release-tasks.md)。
