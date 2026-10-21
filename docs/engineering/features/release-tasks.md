# F-R03 发售待办生成与日历、今日展示

更新日期：2026-10-21。

## 1. 交付状态与入口

| 项目 | 内容 |
| --- | --- |
| 文档／核心状态 | 核心可联调：同事务生成待办、“作品发售”清单、跨天检查、日历发售条目、今日发售分区 |
| UI 状态 | 日历页有最小显示（作品名、取消／移除／版本未确认说明、完成按钮）；今日页“作品发售”分区未实现 |
| 契约／版本 | Releases 0.1.0、[Tasks 0.7.0](../../../src/contracts/tasks.ts)、[Schedule 0.5.0](../../../src/contracts/schedule.ts)，schema 14 |
| 对应需求 | [RSS-R2—R7、R12—R14、R27—R32](../../modules/rss.md)、[TODO-R2](../../modules/todo.md)、[TODAY-R2](../../modules/today.md)、[CALENDAR-R12](../../modules/calendar.md) |
| 核心代码 | [待办决策](../../../src/core/release-rules.ts)、[ReleaseStore](../../../src/core/release-store.ts)、[TaskStore 写入端口](../../../src/core/task-store.ts)、[日程投影](../../../src/core/schedule-projection.ts)、[日程存储](../../../src/core/schedule-store.ts) |
| 公共类型／入口 | `Task.source`、`CalendarReleaseEntry`、`TodaySnapshot.releases` |
| Mock／示例 | 共享工作区（发售待办写入 Mock 任务数据）、[客户端示例](../../../src/examples/releases-client.ts) |
| 分工／最近验证 | Codex 交付核心；2026-10-21 验证见[交付报告](../releases-core.md) |

## 2. 功能目的与范围

每一卷在发售当天生成一条待办（RSS-R7），用户手动勾选完成（RSS-R5）。待办是普通任务：标题为“作品名 卷号”，计划日期为发售日（仅日期），不属于项目，放入自动创建的全局清单“作品发售”（RSS-R28）。

生成条件（[decideTasks](../../../src/core/release-rules.ts)）：卷未排除、状态为 `scheduled`、发售日 ≤ 今天、发售日 ≥ 首次接入日、尚未生成过。检查时机：每次成功刷新后、应用启动、Mac 本地日期变化（每分钟比较一次）、系统唤醒（RSS-R32、A6）。发售日之后才获取到的卷会补生成，计划日期仍是实际发售日（RSS-R14）。

展示（RSS-R30）：日历显示“作品发售”条目，今日页通过“作品发售”分区显示当天发售的卷；生成的待办不会再作为普通任务出现在日历任务条目，以及今日的今日待办、未完成旧任务、今日已完成中。在 Todo 列表（“作品发售”清单、全部）中照常显示。

## 3. 数据对象与字段

**`Task.source`**（Tasks 0.7.0，只读）：普通任务为 null；发售待办为 `{ kind: 'release', volumeId, canceled }`。用户可以照常编辑标题、日期、完成状态，`source` 不变。

**`ReleaseVolume.taskId`／`taskGenerated`**：生成后 `taskGenerated` 永远为 true；待办被删除时 `taskId` 变为 null 但不再生成（RSS-R29）。

**日历条目** `{ kind: 'release', key: 'release:<卷 ID>:<发售日>', date, project: null, release: ReleaseVolume, task: ScheduleTask | null }`。

**今日分区** `TodaySnapshot.releases: { release, task }[]`：当天发售且未排除的卷，按作品名排序；包含已取消与来源已移除的卷，以便显示标记。

## 4. 查询能力

- `schedule.calendar`：`types` 默认包含 `release`。发售没有项目：项目筛选为“全部”或“未归属”时显示，指定项目时不显示；不受“显示已归档项目”影响。
- `schedule.today`：总是包含 `releases`。
- 待办列表：`tasks.list` 照常返回发售待办，可用 `source` 区分。

## 5. 操作能力

本功能没有新的写接口：

- 完成／撤销：使用 `tasks.setCompleted`（今日分区与日历条目提供的 `task.id`、`revision`）。
- 生成、改期、取消标记由核心在刷新或跨天时完成，同一事务内更新卷记录，保证一卷最多一条待办。
- 发售条目不能在日历中拖动改期（`calendar-rescheduling` 拒绝）。

## 6. 状态与 UI 对应行为

| 情况 | UI |
| --- | --- |
| 今日分区条目 `task` 为 null | 尚未生成（例如首次接入前已发售、已取消）或已被删除；不提供完成按钮 |
| `task.status === 'completed'` | 当天仍显示并标记已完成（RSS-R12） |
| 次日 | 不再出现在今日页，也不进入“未完成旧任务”（RSS-R3） |
| `task.source.canceled` | 待办显示“已取消”标记，不视为完成（RSS-R16） |

## 7. 事件与流

生成或更新待办时发出 `task.changed`，首次创建清单时发出 `task-list.changed`，并发出 `releases.changed`（`refreshed` 或 `tasks`）。日程订阅已包含这些通道。

## 8. 错误与恢复

不新增错误码。完成待办使用任务接口的错误与冲突规则。

## 9. 调用示例与 Mock 场景

```ts
const today = await window.reiPanel.schedule.today({ date, timeZone });
for (const { release, task } of today.ok ? today.value.releases : [])
  if (task) await window.reiPanel.tasks.setCompleted({ id: task.id, expectedRevision: task.revision, completed: task.status !== 'completed' });
```

Mock 中用 `releases.today` 固定日期即可重复演示生成时机。

## 10. 跨模块影响

- Tasks 0.7.0：所有任务新增 `source`；UI 直接解析任务的代码需接受该字段。
- Schedule 0.5.0：日历条目新增 `release` 类型，今日快照新增 `releases`；按条目类型分支的 UI 代码需处理新类型。
- “作品发售”清单只创建一次；用户删除后不再重建，之后的待办进入全局 Inbox（A5）。

## 11. 验证与验收

| 用例 | 需求 | 结果 |
| --- | --- | --- |
| 首次接入日规则、补生成、同一快照不重复、跨天生成、重启后保持 | RSS-R13、R14、R31、R32 | 通过：`tests/release-store.test.ts`、`tests/release-refresh.test.ts` |
| 清单只建一次、删除后不重建、待办删除后不重生 | RSS-R28、R29、A5 | 通过：`tests/release-store.test.ts`、`tests/release-schema.test.ts` |
| 日历发售条目、项目筛选、今日分区、发售待办不进普通分组、次日不成为旧任务 | RSS-R3、R12、R30 | 通过：`tests/release-schedule.test.ts`、`tests/release-schedule-integration.test.ts` |
| 正式今日页分区与日历样式 | TODAY-R2 | 未实现（UI） |

## 12. 已知限制与变更记录

- 当前 Tasks 契约没有删除任务的操作，“删除后不重生”由数据层保证，测试用 SQL 模拟删除。
- 今日页尚未显示“作品发售”分区，发售待办在该分区实现前不会出现在今日页。

| 日期／版本 | 变化 | 对 UI 的影响 |
| --- | --- | --- |
| 2026-10-21 / Tasks 0.7.0、Schedule 0.5.0 | 任务新增 `source`；日历新增 `release`、今日新增 `releases` | 需要处理新字段与新类型 |
