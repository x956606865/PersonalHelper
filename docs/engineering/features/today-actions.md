# F-D02 今日与日历条目的直接编辑

更新日期：2026-10-20。

## 1. 交付状态与入口

| 项目 | 内容 |
| --- | --- |
| 文档／核心状态 | 既有写接口可直接复用；原接线验证见[报告](../schedule-queries-core.md)，节假日加入后的本轮验证见[节假日报告](../holidays-core.md) |
| UI 状态 | 正式表单、行内编辑、确认交互与动效未实现 |
| 契约 | Schedule 0.4.0、TodayOrdering 0.1.0、Holidays 0.1.0、Tasks 0.6.0、CalendarEvents 0.2.1／Milestones 0.1.0；应用 0.0.13／schema 11 |
| 需求 | [TODAY-R4、R5](../../modules/today.md)，沿用各来源规则 |
| 入口 | tasks、calendarEvents、milestones、projects，来自 `window.reiPanel` 的 tasks 模式或共享 WorkspaceClient |
| 示例 | [schedule-client.ts](../../../src/examples/schedule-client.ts)，`npm run example:schedule` |
| 分工 | Codex 提供核心及接线；UI 开发者实现交互 |

## 2. 功能目的与范围

从聚合条目直接创建、编辑、完成或达成来源对象，并重新展示结果。没有 Schedule 写接口，不保存额外今日副本。节假日独立元数据只读，不是可编辑事项；其手动刷新使用[Holidays](holidays.md#5-操作能力)，没有完成、删除或拖动接口。重复日程已按 [F-C02](calendar-recurrence.md) 支持三范围；[F-C04](calendar-rescheduling.md) 已提供日历改期准备，[F-D03](today-ordering.md) 已提供独立持久排序；正式拖动交互尚未实现。

选择条目 → 必要时 get 完整详情 → 本地编辑 → 使用来源 id/revision 提交 → 收到成功或失效后重查。取消草稿没有持久副作用；已经提交的来源修改不会因页面关闭回滚。

## 3. 数据对象与字段

聚合摘要字段见[日历](calendar-query.md#3-数据对象与字段)和[今日](today-query.md#3-数据对象与字段)。写入 ID 使用 `entry.task.id`／`entry.event.id`／`entry.milestone.id`，expectedRevision 使用对应来源 revision，不使用条目 key 或项目 revision。

完整输入 schema、标题限制、可选默认、状态和错误分别见[任务创建编辑](todo-basics.md)、[任务完成](todo-completion.md)、[重复](todo-recurrence.md)、[日程](calendar-events.md)、[里程碑](project-milestones.md)。update 的省略字段保留原值，允许 null 的日期用 null 清空；日程 time 必须整体替换。摘要没有的字段不能用空数组／空文本补回请求。

## 4. 查询能力

先调用 schedule.today/calendar 获取摘要。打开任务／日程／里程碑详情分别调用 `tasks.get({id})`、`calendarEvents.get({id,occurrence?})`、`milestones.get({id})`，返回 `Result<Task>`、`Result<CalendarEvent>`、`Result<Milestone>`。找不到来源时停止旧草稿提交并重查聚合；归档隐藏不等于对象被删除。

## 5. 操作能力

所有方法返回 `Promise<Result<T>>`，完整参数类型由各来源契约导出 schema 的 input 类型定义。

| 方法／必要参数 | 成功结果与作用 |
| --- | --- |
| `tasks.create({id,title,planned?,due?,projectId?,...})` | Task；新 ID 一次生成；可按今日预填日期，省略仍遵循任务默认值 |
| `tasks.update({id,expectedRevision,changes,recurrenceScope?})` | Task；修改标题／原日期等。重复日期修改使用 current/series 范围，遵循重复契约 |
| `tasks.setCompleted({id,expectedRevision,completed})` | Task；普通完成／恢复，重复完成按规则推进；父子联动由核心处理 |
| `tasks.undoRecurrenceCompletion({id,expectedRevision})` | Task；仅可撤销最近重复完成。canUndoRecurrence 为 true 时使用此操作，不用普通 completed:false 替代 |
| `tasks.setProject({id,expectedRevision,projectId})` | Task；移动项目或 null 解除归属，可能同时改变清单／里程碑关联 |
| `calendarEvents.create({id,title,time,projectId?,markdown?})` | CalendarEvent；创建无完成状态的日程 |
| `calendarEvents.update({id,expectedRevision,target?,changes})` | `{event,cleanupPending}`；修改标题、时间、归属、Markdown 或移除图片 |
| `calendarEvents.delete({id,expectedRevision,target?})` | `{id,projectId,cleanupPending}`；直接删除，无回收站，日历和今日随重查移除 |
| `milestones.update({id,expectedRevision,changes})` | Milestone；修改标题或目标日；关联任务另用 setTasks |
| `milestones.setTasks({id,expectedRevision,taskIds})` | Milestone；整体替换关联父任务列表，空数组清空 |
| `milestones.setAchieved({id,expectedRevision,achieved})` | Milestone；手动达成／撤销，聚合按目标日期重新分组 |

操作前核对当前来源版本；提交中阻止快速重复动作。当前版本 no-op 保持版本和事件语义，过期版本即使内容相同仍冲突。创建相同 ID 再次发送不会另建副本，应读取原 ID。日程图片选择、导入、预览与移除按[日程完整流程](calendar-events.md#5-操作能力)，不通过 Schedule 传文件。

具体时刻输入先用 `resolveLocalTaskTime`，nonexistent 重新选择，ambiguous 明确选择偏移；不在 UI 假定 DST。普通任务允许计划晚于截止。聚合中双日期合并没有改变两个字段身份；普通编辑要显式指定 planned 或 due，不推断拖动应改哪个字段。

成功表示来源事务已提交。文件清理 pending 表示保存成功且后台清理待完成，不是保存失败。API 无取消已提交写入的能力；取消等待或卸载只停止 UI 接收，不撤销实际动作。

## 6. 状态与 UI 对应行为

| 状态／结果 | UI 行为 |
| --- | --- |
| 编辑草稿 | 保留本地修改，明确保存与取消 |
| 提交中 | 标记该来源 pending，防止同动作重复发送 |
| 成功 | 保留返回的最新 revision；刷新聚合，按新结果重排分组 |
| CONFLICT | 保留草稿，get 最新来源，呈现差异；合并由用户决定 |
| 明确拒绝 | 显示字段或状态错误，修正后再提交 |
| OUTCOME_UNKNOWN | 按原 ID 查询实际状态，不盲目重放完成、推进或创建 |
| 外部删除／归档 | 取消无效提交或更新可见性；不把隐藏当作删除 |
| 离开 | 取消订阅并忽略迟到结果；已发出的操作可能继续完成 |

可以即时显示输入草稿；完成、重复推进、删除和跨组移动以真实结果为准。不要先乐观复制一个重复期次。

## 7. 事件与流

使用 `schedule.subscribe` 统一接收六类失效，协议见[事件与流](calendar-query.md#7-事件与流)。订阅必须在首次查询前建立，写操作后不要假设回复一定早于事件。刷新使用最新请求代次；项目移动、归档与改名必须重查。holidays.changed 没有 revision，按 type 区分；updated／checked 均刷新独立节假日元数据，不用它覆盖草稿或用户日期。卸载取消全部监听；重进不回放事件，重新读取。

## 8. 错误与恢复

来源写接口使用原有 TaskError：VALIDATION_ERROR 含 issues，CONFLICT 含来源最新版本相关信息，NOT_FOUND 类错误携带来源 ID；具体联合字段以[Result 契约](../../../src/contracts/result.ts)为准。先依据 code 和 writeOutcome 判定，不能只显示 message 后自动重试。

not_committed 表示本次未提交，修正／刷新后可重试明确动作；OUTCOME_UNKNOWN 必须先核对原 ID、revision 和状态。重复完成可能已推进，不能自动再次完成。文件操作还需核对原 imageId 或目标文件；恢复规则详见来源文档。Schedule 查询本身失败不会变成写入结果未知。holidays.refresh 是独立缓存写操作，需区分逐年 lastError 与整次 OUTCOME_UNKNOWN，按[节假日恢复说明](holidays.md#8-错误与恢复)处理。

## 9. 调用示例与 Mock 场景

```ts
import { createMockWorkspaceClient } from '../../../src/mocks/workspace';
import { sampleScheduleWorkspace, sampleScheduleContext } from '../../../src/mocks/schedule-fixtures';
const workspace = createMockWorkspaceClient(sampleScheduleWorkspace());
const before = await workspace.schedule.today(sampleScheduleContext);
if (before.ok && before.value.todayTasks[0]) {
  const { task } = before.value.todayTasks[0];
  const saved = await workspace.tasks.setCompleted({
    id: task.id, expectedRevision: task.revision, completed: true,
  });
  if (!saved.ok) console.log(saved.error); // 正式 UI 按第 8 节恢复
  const after = await workspace.schedule.today(sampleScheduleContext);
  console.log(after);
}
```

完整可执行示例 `npm run example:schedule` 展示先订阅、查询期间失效、来源编辑、制造陈旧版本、明确冲突后读取再完成、日程编辑、里程碑达成、归档／恢复及清理。示例的自动冲突重试只用于已知未提交且意图不变的演示动作；编辑草稿合并由产品 UI 决定。

| 场景 | 入口与结果 |
| --- | --- |
| 完成与撤销 | 共享 Mock 的 tasks 写入后查询新分组 |
| 版本冲突 | 使用旧聚合 revision，先通过其他入口更新来源 |
| 未完成旧任务／重复任务 | 混合夹具，完成后展示普通完成或当前下一期 |
| 失败恢复 | 注入 Mock failure 后移除并重新读取；未知写结果另由 Worker 故障测试覆盖 |
| 取消 | 取消本地草稿或 dispose 示例 view，不删除来源 |

## 10. 跨模块影响

这些操作与 Todo、项目和日程入口操作相同，立即影响下一次来源查询与聚合。普通任务从任何入口当天完成都进入今日已完成；归档优先隐藏；重复只保留当前期次；里程碑达成保留依照目标日期。日期修改不会因为来自今日入口而暗改另一个字段。节假日缓存修订只改变日期标记与工作日判定，当前不会自动改期或生成重复日程。

## 11. 验证与验收

Mock／真实 Worker 共享行为测试已覆盖条目 revision 写入、完成／撤销、重复推进／撤销／结束、日程修改与删除、里程碑达成／恢复、项目移动／改名／归档。真实桌面桥接、跨窗口及重启检查见[交付报告](../schedule-queries-core.md)。正式表单取消、焦点、键盘和拖动行为未验收。

## 12. 已知限制与变更记录

F-D02 的核心写接口复用与刷新接线已提供；UI 需要自行实现表单与草稿合并。F-C04 改期准备与 F-D03 持久排序核心和示例已交付，分别参见[改期](calendar-rescheduling.md)和[排序](today-ordering.md)；正式拖动、键盘和动效仍未实现。

| 日期／版本 | 变化 | 迁移 |
| --- | --- | --- |
| 2026-10-19／Schedule 0.1.0 | 新增从聚合摘要复用原写接口的接入说明 | 来源写契约不变；新增聚合刷新 |
| 2026-10-20／Schedule 0.2.0 | 追加独立节假日元数据及事件 | 来源写接口不变；节假日标记不提供事项编辑菜单，事件按 type 收窄后读取 revision |

重复日程选择实例后先保留 occurrence。this/future 使用它并读取该次详情；all 重新读取不带选择器的根。系列必须显式 target；update/importImage 的成功 event 为根模板，需重查 Schedule 与单次详情。范围删除返回 id 不等于根消失。参见 [F-C02](calendar-recurrence.md#5-操作能力)。

2026-10-20／Schedule 0.4.0：排序使用独立 TodayOrdering 0.1.0，不调用 tasks.update。它不修改来源修订或清除重复完成撤销；新增 today-ordering.changed 只要求重查排序上下文。
