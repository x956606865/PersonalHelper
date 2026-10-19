# F-T05 重复任务与最近一次完成撤销

## 1. 交付状态与入口

| 项目 | 内容 |
| --- | --- |
| 版本 | Tasks 0.6.0；应用 0.0.7；Organization 0.2.0；schema 6；2026-10-19 |
| 核心 | 契约、共享日期规则、SQLite 事务、迁移、IPC、Mock 已实现；验证见[交付报告](../task-recurrence-core.md) |
| UI | 可接 Mock 或真实 preload；正式界面、交互和动效由 UI 开发者实现 |
| 需求 | [TODO-R17 至 R22、R49 至 R59](../../modules/todo.md)，时区沿用 PLATFORM-R14／TODO-R36，手工 DST 输入沿用 TODO-R38 |
| 公共代码 | [重复契约](../../../src/contracts/task-recurrence.ts)、[Task／TasksClient](../../../src/contracts/tasks.ts)、[错误](../../../src/contracts/result.ts) |
| 实现 | [共享重复规则](../../../src/core/task-recurrence.ts)、[TaskStore](../../../src/core/task-store.ts)、[迁移](../../../src/core/schema/0004-recurrence.sql) |
| Mock／示例 | [共享 Mock](../../../src/mocks/workspace.ts)、[场景夹具](../../../src/mocks/recurrence-fixtures.ts)、[可运行示例](../../../src/examples/recurrence-client.ts) |
| 负责人 | 核心：Codex；UI／交互：其他开发者 |

## 2. 功能目的与范围

任务可以按固定日程或实际完成时间间隔重复。用户先设置计划或截止日期，再选择其中一个作为重复基准并保存规则。保存保留当前日期和子任务进度；完成本期才计算下一期，并立即以相同任务 ID 显示下一期未完成任务。没有后台定时生成、待办积压或每期任务副本。

固定日程逾期完成会跳过已经错过的日期；提前完成也必须越过当前安排。固定每周可选多个星期几，其余周期为每 N 天／周／月／年。另一日期保留相隔的民用天数和当地时刻随同移动，允许早于基准、也允许与基准粒度不同。无另一日期就继续为空。

无结束、截至日期和完成次数均已实现；到最后一期保持已完成。最近一次推进或末期完成可以撤销，任何后续实际任务编辑使其失效。只保存一个恢复快照，没有逐期可浏览历史。提交规则前取消编辑只丢弃 UI 草稿；取消重复须显式调用 setRecurrence(null)。

复杂月规则、工作日／节假日、来源待办与日历重复未纳入本功能。日期与自动生成策略已确认，具体控件呈现仍由 UI 负责。

## 3. 数据对象与字段

每个 Task 新增两个必有字段：`recurrence: TaskRecurrence | null`、`canUndoRecurrence: boolean`。普通任务默认 null／false。两者只由核心维护，不是 create 或 changes 可写字段。其他字段沿用 [F-T01](todo-basics.md#3-数据对象与字段)。

```ts
type RecurrenceRule = {
  mode: 'fixed' | 'after_completion';
  anchor: 'planned' | 'due';
  schedule:
    | { unit: 'day' | 'month' | 'year'; interval: number }
    | { unit: 'week'; interval: number; weekdays?: number[] };
  end: { kind: 'never' } | { kind: 'until'; date: string }
    | { kind: 'count'; count: number };
};
type TaskRecurrence = {
  rule: RecurrenceRule;
  anchorDate: string;
  anchorTime: string | null;
  companion: { dayOffset: number; time: string | null } | null;
  scheduledDate: string;
  completedCount: number;
  ended: boolean;
};
```

| 字段 | 类型、范围与含义 |
| --- | --- |
| `mode`、`anchor`、`schedule`、`end` | 规则中必填；没有隐式业务默认值 |
| `interval` | 整数 1–10000；日／周／月／年均为民用历法间隔，不是固定毫秒时长 |
| `weekdays` | 仅 fixed + week 可提供；1=周一，7=周日，1–7 个不重复整数；核心升序规范化。省略时使用原始基准日的星期几；after_completion 必须省略 |
| `end.date` | 有效 YYYY-MM-DD，0001–9999，包含该日；以基准日期的民用日比较，不使用另一日期或 UTC 日期 |
| `end.count` | 整数 1–1000000；设置规则后实际完成的次数，包含当前一期，跳过的日程不计数 |
| `anchorDate`／`anchorTime` | 设置规则或 series 改期时保存的原始当地日期和 HH:mm:ss.sss；time=null 表示仅日期。固定月／年计算始终从这里出发 |
| `companion` | 另一日期的模板；不存在为 null，dayOffset 为相隔民用天数（可负），time=null 表示另一日期仅日期，否则是当地 HH:mm:ss.sss |
| `scheduledDate` | 本期原安排的民用日期；仅本期改期不改变它。用于越过本期并保持固定日程身份，不是历史实例 ID |
| `completedCount` | 只读非负安全整数；推进／末期完成 +1，撤销恢复，重新设置规则归零；series 改期保留 |
| `ended` | 规则已经结束；末期完成后为 true。结束后的普通恢复操作不启动新系列，重新设置规则才重新开始计次 |
| `canUndoRecurrence` | 当前保存了一次撤销快照；快照不向 UI 暴露，撤销仍要检查最新 revision。跨任务复用已删子任务 ID 等冲突可导致撤销拒绝 |

没有 occurrenceId；Task.id 和 Subtask.id 始终不变，父任务 revision 标识当前可写快照。一次推进只加一个 revision，包括日期、计数和全部子任务。不要用日期或 completedCount 代替并发版本。

当前任务的具体时刻仍保存 UTC instant；切换 Mac 时区不改已保存瞬间。生成新一期时读取当前 Mac 时区，固定模式使用原始当地时刻模板；按完成时间模式使用实际完成的当地时刻。仅日期不换算时区。夏令时跳时向前移动缺口长度，重叠取较早一次；固定模板不因这一期调整而改变。手工录入仍使用 [F-T01 日期消歧](todo-basics.md#3-数据对象与字段)，不能把自动策略套到手工输入。

## 4. 查询能力

仍通过 `tasks.get({ id }): Promise<Result<Task>>` 和 `tasks.list(input?): Promise<Result<TaskPage>>` 读取；完整筛选、排序、分页及默认值见 [F-T01 第 4 节](todo-basics.md#4-查询能力)。重复状态随每个 Task 返回，读取事务覆盖父任务、归属、子任务及重复状态；查询不推进、不计次、不生成任务。

进行中的重复任务始终只有当前一个 open 任务，立即生成的下一期可能很远。完成次数达到上限或没有截止日期内的下一期后，该任务进入 completed 查询。期间不会出现上一期完成记录。无匹配返回空页，找不到 ID 返回 NOT_FOUND。归档项目默认隐藏，但直接 get、includeArchived=true 和修改方法仍可用。

```ts
const current = await client.get({ id });
const open = await client.list({ status: 'open', includeArchived: false });
```

不提供历史、未来展开、按重复筛选或预览下一期 API。今日和日历应消费已保存日期，自己的聚合契约仍待交付。

## 5. 操作能力

所有方法经 `window.reiPanel.tasks` 或 Mock 调用，返回 `Promise<Result<Task>>`；id 为小写 UUID v4，expectedRevision 必填。

| 方法及完整输入 | 行为与校验 |
| --- | --- |
| `setRecurrence({ id, expectedRevision, rule: RecurrenceRule \| null })` | 非 null 规则必须有对应基准日期。以当前日期／当前 Mac 时区建立模板，completedCount=0、ended=false，保留当前完成状态与子任务进度；null 取消重复并保留任务。结束日期早于当前安排允许保存，完成当前任务时结束 |
| `setCompleted({ id, expectedRevision, completed: true })` | 从 open 完成时，完成剩余步骤并执行一次重复计算。还有下一期则日期移动、步骤全部 open、父任务仍 open；否则父子保持 completed 并标记 ended。无子任务也适用 |
| `setSubtaskCompleted(...)`／`deleteSubtask(...)` | 最后一个未完成步骤完成，或删除后剩余非空步骤全部完成时，同一事务完成本期并推进。删除最后一个步骤仍保留原父状态，不自行推进 |
| `undoRecurrenceCompletion({ id, expectedRevision })` | 恢复最近一次完成动作之前的日期、规则、计数、父子状态、顺序及被该动作删除的子任务；父 revision 继续 +1，不倒退。一次成功后清除快照 |
| `update({ id, expectedRevision, changes, recurrenceScope?: 'current' \| 'series' })` | 普通任务／仅标题编辑无需 scope；重复任务实际改变 planned 或 due 必须显式提供。current 只改本期；series 以新日期建立后续模板、保留次数与 ended。清空另一日期可行；清空基准前先取消重复 |

`setRecurrence` 是重新设置操作：即使传回同一 rule，只要模板或计次会变化，也会重建。若整个结果恰与现状相同，才是无变化。UI 在加载表单或普通刷新时不能自动调用它；保存规则前应提示重新计次。已完成任务设置规则仍保持已完成，不会立即生成；先恢复任务，再完成才参与新规则。

普通 `setCompleted(false)` 对已经 open 的下一期是无变化，不能代替 undoRecurrenceCompletion。结束后的 completed 任务可按普通规则恢复，全部步骤恢复 open，但 ended 仍为 true，之后的完成不再推进；要继续重复须显式重新设置规则。旧撤销快照随这种实际修改失效。

固定模式选择严格晚于本期 scheduledDate、且晚于实际完成时刻的下一次安排；仅日期则必须晚于完成当天。定时任务允许选择完成当天尚未到来的下一时刻。周周期以原始基准所在周的周一为起点，每 N 周选择指定星期几；初始任务日期不必恰好命中选中星期几。

按完成时间间隔从实际完成当地日及钟点加 N 单位，因此提前完成可能得到比原计划更早的新日期。月末夹到当月末；固定模式以后仍从原始月日计算，完成间隔模式每次从新的实际完成日期计算。计划／截止相隔的民用天数与另一日期的当地钟点保持，不保证 UTC 小时差保持不变。

成功表示同一事务提交了所有变化，无部分成功。先验版本检查优先，过期无变化输入也返回 CONFLICT。当前版本的真正无变化操作不改时间、版本、事件或撤销资格；实际标题、日期、规则、子任务、排序、归属、清单删除导致的成员变化都会使旧撤销失效。项目自身重命名／归档不编辑 Task，保留撤销。

重复完成不是按“最新版本无限重试”的幂等调用；每次使用最新 revision 都代表完成当前一期。双击应锁住提交按钮，第二次沿用旧 revision 会被拒绝。取消等待、关闭弹层、离开页面不取消核心写入。未知结果先重读，不能自动更新 revision 后再次完成。

## 6. 状态与 UI 对应行为

| 状态／触发 | 核心结果 | UI 行为 |
| --- | --- | --- |
| 加载、空数据 | get／list 返回结果 | 读取完整对象，普通任务 recurrence=null |
| 规则编辑未保存 | 仅 UI 草稿 | 展示重复基准、模式、周期及结束方式；取消不写入 |
| 日期编辑 | 实际改重复日期且没有 scope 会拒绝 | 明确选择仅本期或重设后续；保留两种日期粒度 |
| 提交中 | 等待真实保存 | 暂停同任务的再次完成／改期，不自行推算下期作为保存结果 |
| 本期完成后还有下一期 | 返回 open、新日期、新计数、canUndoRecurrence=true | 用完整返回替换旧快照；可短暂反馈“本期已完成”，展示下一期和撤销入口 |
| 最后一期完成 | completed、ended=true | 进入已完成结果，仍可撤销最近完成 |
| 撤销成功 | 恢复上次动作前状态、canUndoRecurrence=false | 恢复日期和部分步骤进度；不额外调用 setCompleted(false) |
| 后续实际编辑 | 旧快照失效 | 更新撤销按钮；不可用时说明已发生后续修改 |
| 冲突／失败／未知 | 第 8 节错误 | 保留草稿并按错误分支恢复，未知完成结果先核对计数、日期和 revision |
| 项目归档或页面重进 | 当前任务可能隐藏 | 重新查询；组件卸载取消订阅，忽略晚到结果 |

不提供乐观推进或乐观撤销的业务实现。UI 可做加载反馈，但日期、计数和步骤以核心成功返回为准。

## 7. 事件与流

沿用 `tasks.subscribe(listener): () => void`，事件为 `{ type: 'task.changed', taskId, revision, reason }`，新增 reason=`'recurrence'`。设置／取消规则、实际推进、末期完成及撤销均发一次 recurrence 事件，子任务触发推进也只有这一条父任务事件。其他步骤修改仍为 subtasks，普通任务或已经结束系列的状态切换仍为 completed／reopened；日期编辑仍为 updated。

事件只在实际提交后发出；拒绝、回滚和无变化不发。UI 对所有 reason 都应使任务和相关查询失效。先订阅再查询，合并刷新并用请求序号避免旧结果覆盖；事件可早于调用方 await 恢复，没有初始快照、回放或断线补发。重订阅／重连时重新读取。单个存活连接按提交顺序广播，监听异常不影响已经成功的事务。

## 8. 错误与恢复

统一 `Result<Task>`。失败包含 code、message、writeOutcome；只用 code 和结构化字段分支。

| code | 条件／字段 | 写入与恢复 |
| --- | --- | --- |
| VALIDATION_ERROR | `issues[]`；非法周期、无基准日期、缺 scope、清空基准、未知字段 | not_committed；修正字段。rule.anchor 或 recurrenceScope 定位相关控件 |
| NOT_FOUND | `taskId` | not_committed；刷新，不用同 ID 创建替代 |
| CONFLICT | `taskId, expectedRevision, currentRevision` | not_committed；重读并让用户核对当前一期；不静默重发完成 |
| RECURRENCE_DATE_RANGE | `taskId`；下一基准、另一日期或具体瞬间越过 0001–9999，或无法生成有效未来日期 | not_committed；当前期、计数和步骤保留；调整规则、结束条件或日期 |
| RECURRENCE_UNDO_UNAVAILABLE | `taskId`；快照已失效／不存在，或恢复子任务 ID 与另一任务冲突 | not_committed；重新读取。已删除 ID 不应复用；不覆盖其他任务 |
| STORAGE_UNAVAILABLE | 存储拒绝、版本上限等 | 确定未提交；保留当前值，排除问题后重读再操作 |
| CORE_UNAVAILABLE | 核心不可用 | 未提交；恢复连接后重读 |
| OUTCOME_UNKNOWN | 请求超时、线程退出、坏写响应 | unknown；可能已推进或已撤销。按原任务 ID 重读，比较旧 revision、日期、计数；禁止自动再次完成／撤销 |

子任务专用错误与组织错误仍见 [F-T03](todo-subtasks.md#8-错误与恢复)、[F-T02](todo-organization.md#8-错误与恢复)。日期范围失败与版本冲突不会清除已有撤销快照。

## 9. 调用示例与 Mock 场景

`npm run example:recurrence` 运行[完整示例](../../../src/examples/recurrence-client.ts)：建任务与步骤、启用规则、推进、撤销、仅本期改期、取消规则、清理订阅。默认内存和固定时钟；显式传入真实 tasks 会创建真实示例任务。当前没有顶层删除接口，不要在真实日常库用示例做临时清理测试。

独立 UI 初始化方式（按工程调整相对路径）：

```ts
import { createMockWorkspaceClient } from './src/mocks/workspace';
import { sampleRecurrenceWorkspace } from './src/mocks/recurrence-fixtures';
const { tasks } = createMockWorkspaceClient(sampleRecurrenceWorkspace());
const off = tasks.subscribe(() => { void tasks.list({ status: 'all' }).then(console.log); });
const page = await tasks.list({ status: 'all' });
if (page.ok) {
  const task = page.value.items.find((item) => item.canUndoRecurrence);
  if (task) {
    const result = await tasks.undoRecurrenceCompletion({ id: task.id, expectedRevision: task.revision });
    if (!result.ok) {
      // 包括冲突和未知结果：保留草稿，重读；不自动重发。
      console.log(result.error.code, await tasks.get({ id: task.id }));
    }
  }
}
off();
```

| 场景 | 切换方式／实际结果 |
| --- | --- |
| 活跃、结束、完成后间隔、可用撤销 | sampleRecurrenceWorkspace() 返回三项任务及一项内部撤销夹具，已验证可撤销 |
| 无数据 | createMockWorkspaceClient() |
| 新建固定规则 | 示例或手动调用 setRecurrence；create 不能写 recurrence |
| 延迟／失败 | Mock options 的 latencyMs 或 failure；语义见 F-T01 |
| 时钟／时区变化 | Mock options 的 now、timeZone 回调每次调用读取；回调需返回有效 UTC 毫秒字符串／IANA 时区 |
| 编辑后撤销失效 | 推进后修改标题，再调用 undo 返回 RECURRENCE_UNDO_UNAVAILABLE |
| 并发／快速双击 | 同 revision 同时完成两次，恰好一次成功 |
| 自定义撤销夹具 | initialTasks 中 canUndoRecurrence=true 必须配 initialRecurrenceUndo 中同 ID、revision 少 1、canUndoRecurrence=false 的完整前态；非法构造抛错 |

Mock 纯内存，重建即重置；正式数据库的快照跨重启保存。Mock 没有模拟未知写结果，真实 Worker 故障测试覆盖该路径。

## 10. 跨模块影响

[F-T01 日期修改](todo-basics.md)、[F-T03 父子完成](todo-subtasks.md)、[F-T06 完成](todo-completion.md)共享同一 Task。推进保留项目和清单关系，不触碰其修订号；[F-T02](todo-organization.md)仍按当前任务查询。实际更改归属和删除所在清单会使撤销失效；[F-P01](project-lifecycle.md)归档只影响可见性，不触碰任务快照。

项目统计已由 [F-P03](project-overview.md)只计当前父任务，推进后仍 open 的同一任务不会累计为历史完成数。今日和日历尚无正式聚合 API；不能把本期完成后仍 open 理解为未保存。RSS 来源规则及日历系列／例外模型未接入本功能。

## 11. 验证与验收

| 范围／需求 | 实际检查 |
| --- | --- |
| R49–R50 周期和双日期 | 月末、闰年、N 周多星期几、默认星期几、完成间隔日／周／月／年、due 基准、负天数及混合日期粒度 |
| R19–R22、R51–R52 | 逾期跳过、提前完成、只有一个当前任务、全部子任务重置、最后步骤／删除触发原子推进 |
| R53 最近撤销 | 日期／计数／部分步骤／被删步骤恢复；无变化和失败保留，实际编辑失效；跨任务 ID 冲突拒绝 |
| R54–R57 边界 | 次数／包含结束日、末期完成、月末／闰日恢复、DST 跳时／重叠、实际完成钟点、模拟时区变化 |
| R58–R59 编辑与重设 | 缺 scope 拒绝、current 保持模板、series 重设日期并保留次数、规则重设归零、取消保留任务 |
| 工程一致性 | Mock／SQLite 相同场景，迁移保留与失败回滚，SQL 约束，事务故障无部分写入／事件，并发版本保护 |
| 真实客户端 | Worker 重启；推进响应丢失的超时／崩溃／坏响应；撤销丢响应恢复；开发／打包双窗口和重启 |

完整运行数、环境及证据见[交付报告](../task-recurrence-core.md#5-实际验证)。正式 UI 控件、键盘／动效和真实修改 macOS 时区的人工操作未验收。

## 12. 已知限制与变更记录

每 N 单位和固定周选日覆盖本轮范围；未实现工作日、节假日跳过、每月多个日期、第几个星期几、批量修改、历史与后台生成。没有未来日期预览接口。任务与步骤返回完整快照，大清单性能及其他 CPU 架构、签名／公证尚未验收。

| 日期／版本 | 变化 | UI／迁移要求 |
| --- | --- | --- |
| 2026-10-19／Tasks 0.4.0、应用 0.0.5 | 新增 recurrence、canUndoRecurrence、两个方法、日期 scope、两个错误码和 recurrence 事件原因；完成语义扩展 | 同步共享类型与 Mock，自定义普通夹具补 null／false，清空旧 Task 快照并重读；按返回整体状态刷新，不自动重试完成；数据库自动应用 0004，0001–0003 原样保留 |
