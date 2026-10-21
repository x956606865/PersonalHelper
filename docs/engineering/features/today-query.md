# F-D01 今日聚合查询

更新日期：2026-10-20。

## 1. 交付状态与入口

| 项目 | 内容 |
| --- | --- |
| 文档／核心状态 | 核心可联调；三来源验证见[原报告](../schedule-queries-core.md)，节假日接线及本轮验证见[节假日报告](../holidays-core.md) |
| UI 状态 | 正式今日首页、布局与动效未实现 |
| 契约／版本 | Schedule 0.5.0（2026-10-21，见文末）；原交付 Schedule 0.4.0；TodayOrdering 0.1.0；Holidays 0.1.0；应用 0.0.13；SQLite schema 11 |
| 需求 | [TODAY-R2、R6–R13](../../modules/today.md)、TODO-R5、R6、R34、CALENDAR-R5、R28、[HOLIDAY-R3](../../modules/holidays.md) |
| 代码／客户端 | [契约](../../../src/contracts/schedule.ts)、[投影](../../../src/core/schedule-projection.ts)、[SQLite](../../../src/core/schedule-store.ts)；`window.reiPanel.schedule`，mode 必须为 tasks |
| Mock／示例 | [共享工作区](../../../src/mocks/workspace.ts)、[夹具](../../../src/mocks/schedule-fixtures.ts)、[示例](../../../src/examples/schedule-client.ts) |
| 分工 | Codex 交付核心；UI 开发者负责页面和交互 |

## 2. 功能目的与范围

一次获取当前显示日的日程、今日待办、未完成旧任务、今日已完成和里程碑。日期上下文由调用方明确传入，默认跟随 Mac 当前时区。事项来源包括已有父任务、手动日程和项目里程碑，另固定提供当天节假日／补班元数据。手动排序核心已由 [F-D03](today-ordering.md) 提供；默认首页、作品发售和正式页面尚未实现。

进入时获取当前日期／时区 → 订阅失效 → today 查询 → 展示五组及日期标记 → 使用来源客户端操作 → 事件后重查。离开时取消订阅并忽略在途结果；无保存或撤销动作。

## 3. 数据对象与字段

| TodaySnapshot 字段 | 类型／含义 |
| --- | --- |
| `date,timeZone` | 回显必填查询上下文；没有隐式默认 |
| `events` | `CalendarEventEntry[]`，每项 kind/key/date/project/event，date 恒为查询日 |
| `todayTasks` | `TodayTaskEntry[]`，每项 `{task:ScheduleTask,project:Project|null}` |
| `taskOrder` | 必有 `{revision:number}`，非负安全整数；0 表示此 date/timeZone 尚无保存记录；写入使用独立 TodayOrdering 客户端 |
| `overdueTasks` | 同上，未完成且日期早于查询日 |
| `completedTasks` | 同上，当日完成的普通非重复父任务 |
| `milestones` | `TodayMilestoneEntry[]`，每项 `{milestone:ScheduleMilestone,project:Project}` |
| `recurrenceCoverage` | 重复日程 `{missingYears:number[],dateRangeExceeded:boolean}`；即使无事项也要显示覆盖不足 |
| `holidays` | 必有且不可 null 的 `HolidaySnapshot`，startDate/endDate 均为 date，days 恰好当天一项；字段和完整性规则见[节假日](holidays.md#3-数据对象与字段) |

五组都是必有数组，空数组合法；holidays 独立于这五组，不能因全部事项为空而隐藏日期状态。同一父任务在三个任务集合中最多出现一次。TodayTaskEntry 没有 roles、key 或 date；使用 task.id 作为本组渲染身份，展示原 planned/due。摘要的全部字段、枚举、时间与 null 语义见[共享数据字段](calendar-query.md#3-数据对象与字段)，不返回正文、附件、子任务、清单成员或关联任务列表。返回值只读；省略与清空规则属于来源写接口。

## 4. 查询能力

```ts
import type { ScheduleClient, TodayQueryInput, TodaySnapshot } from '../../../src/contracts/schedule';
// schedule: ScheduleClient，来自真实桥接或共享 Mock
const result = await schedule.today({ date: '2026-10-19', timeZone: 'Asia/Taipei' });
if (result.ok) console.log(result.value.todayTasks, result.value.overdueTasks);
```

签名 `today(input:TodayQueryInput):Promise<Result<TodaySnapshot>>`。date 必须是 0001–9999 年的真实 YYYY-MM-DD；timeZone 必须是有效 IANA 名称。拒绝未知字段，无项目／类型／归档筛选，无分页或数量截断。当天 holidays 固定返回，没有关闭选项；它是全局日期信息，不受项目归档影响。

分组先应用项目归档隐藏，再按以下顺序判断：

| 来源状态 | 结果 |
| --- | --- |
| 定时／全天日程与查询日相交 | events；全天含末日，定时终点排除；今天较早结束仍保留 |
| 未完成任务任一显示日期为今天 | todayTasks，优先于另一个过去日期 |
| 未完成任务没有今天日期，但任一日期在过去 | overdueTasks；比较民用日期，今天较早的时刻不算旧任务 |
| 普通非重复任务 completedAt 在查询日 | completedTasks，任意入口完成均收集，无日期和未来任务也包含 |
| 已完成重复任务 | 不进入普通已完成组；当前重复任务推进后的日期重新参与未完成判断 |
| 里程碑目标日为今天 | milestones，包括提前达成者 |
| 里程碑目标日已过 | 未达成或查询日达成才显示；今天达成的次日移出 |
| 里程碑无目标日／目标在未来 | 不显示，即使今天达成 |

撤销普通完成后按当前两个日期重新分组；撤销里程碑达成后按目标日重判。归档隐藏优先于当天保留；恢复项目后按原记录和新查询上下文重新判断。

日程使用日历顺序；todayTasks 按当日匹配字段排序，仅日期优先，再按具体时刻和 ID；overdueTasks 按最早过去字段日期、仅日期优先、时刻和 ID；completedTasks 按完成时刻倒序、ID 升序；milestones 按目标日期、ID 升序。todayTasks 在此默认顺序之上叠加 [F-D03](today-ordering.md) 的已保存排列，未记录成员仍按默认规则接在后面；其他组不变。

每次调用使用同一读事务读取事项来源、项目、节假日年度缓存和排序记录，返回完整当前快照，不写日期、状态、修订、检查时间或事件，也不联网刷新节假日。具体时刻按查询时区归日，仅日期不移动。DST、午夜和极限年份处理沿用[日历规则](calendar-query.md#4-查询能力)。节假日按查询 date 原样分类，不随时区换日；12 月需要本年和次年覆盖（9999 例外），缺资料返回 unknown 而非猜测工作日。指定历史日期不表示恢复历史版本。

## 5. 操作能力

Schedule 保持只读；独立 `todayOrdering.reorder` 保存完整今日待办排列，详见 [F-D03](today-ordering.md)。创建、修改、完成、撤销和里程碑达成使用[直接编辑接线](today-actions.md)。读取不需要确认，可安全重试。没有中止在途查询的方法，UI 用代次和卸载状态忽略晚到结果。

## 6. 状态与 UI 对应行为

| 状态／触发 | UI 行为 |
| --- | --- |
| 初次加载／成功空结果 | 显示加载，成功后分别展示五组空态；不要把无事项当作错误 |
| 普通完成 | 以新查询显示 completedTasks；原待办／旧任务位置移除 |
| 重复完成／撤销 | 读取当前期次，不复制旧条目或自行生成下一期 |
| 达成／撤销 | 用新快照判断保留和移出，不只在本地切换图标 |
| 归档／恢复 | 重查所有分组；隐藏不是删除 |
| 跨日／时区变化／恢复前台 | 重新取得本机日期上下文并查询；不要把民用日期存成 UTC 午夜 |
| 节假日缺失／检查失败 | 显示 missing／unknown；有旧缓存时保留标记并提示 lastError，不能将 unknown 当工作日 |
| 读取失败 | 保留上次快照并标记陈旧，保留上下文和重试入口 |
| 离开／重进 | 取消监听，使在途请求失效；重新进入重新订阅和查询 |

草稿由 UI 维护。源操作期间可显示 pending，但成功后的分组以新快照为准；冲突保留草稿，不自动覆盖较新版本。

## 7. 事件与流

调用 `schedule.subscribe(listener)`，返回取消函数。完整 `ScheduleChangedEvent` 六类载荷及 reason 见[事件协议](calendar-query.md#7-事件与流)。先订阅再查询；每次事件开始新代次，忽略较早回复。项目变化也要刷新全部分组，不按项目载荷过滤。holidays.changed 只含 year/reason，没有 revision；updated 和 checked 都需重查以更新分类或来源检查状态。不提供回放或全局事件序号，漏事件后通过重查恢复。

today-ordering.changed 携带 date、timeZone、正整数 revision；同上下文排序保存后重查。草稿失效规则见 [F-D03](today-ordering.md#6-状态与-ui-对应行为)。

日期／时区和恢复前台不一定触发来源事件，UI 必须主动重查。示例 `createScheduleExampleView` 提供 ready、refresh、whenIdle、setContext、dispose，正式 UI 负责连接系统／页面生命周期。

## 8. 错误与恢复

VALIDATION_ERROR 含 issues，修正日期／时区后重试；STORAGE_UNAVAILABLE 表示存储不可用；CORE_UNAVAILABLE 表示核心超时、退出或无效回复。这些读取失败均为 writeOutcome:not_committed，无部分结果，无 OUTCOME_UNKNOWN。错误结构来自 [Result](../../../src/contracts/result.ts)；按 code 分支，保留查询上下文。来源写错误依照[操作文档](today-actions.md#8-错误与恢复)。

## 9. 调用示例与 Mock 场景

```ts
import { createMockWorkspaceClient } from '../../../src/mocks/workspace';
import { sampleScheduleWorkspace, sampleScheduleContext } from '../../../src/mocks/schedule-fixtures';
const workspace = createMockWorkspaceClient(sampleScheduleWorkspace());
const reply = await workspace.schedule.today(sampleScheduleContext);
if (reply.ok) console.log(reply.value);
```

运行 `npm run example:schedule` 验证订阅、来源操作、冲突恢复与清理。完整刷新生命周期示例见[日历文档](calendar-query.md#9-调用示例与-mock-场景)。默认夹具提供今天／过去日期重叠、今日完成的无日期和未来任务、当前及结束重复任务、跨日与午夜日程、提前／逾期达成及归档数据。空 workspace、latencyMs、failure 的用法与日历相同。空 workspace 仍提供默认内置节假日；通过 options.holidays 注入缺失、失败、修订等[场景](holidays.md#9-调用示例与-mock-场景)，同一 workspace.holidays.refresh 更新后可在今日查询中读取。Mock 的 now/timeZone 固定为夹具上下文，方便跨日断言。

## 10. 跨模块影响

Todo、项目、日历入口使用同一来源对象，因此完成日期不依赖操作入口。项目改名只更新展示元数据，归档隐藏其所有来源。详细写规则保留在原功能契约；今日查询不会改动原计划／截止或里程碑目标日期。节假日与日历共用缓存，刷新只更新分类和来源状态，不自动修改用户事项。RSS 尚未接入，UI 不应将其空缺伪装成已同步。

## 11. 验证与验收

| 用例 | 需求 | 实际验证 |
| --- | --- | --- |
| 昨天计划＋今天截止只进今日；当日较早时刻不算旧任务 | TODAY-R13 | 独立投影、SQLite、Mock／Worker parity 通过 |
| 无日期／未来普通任务从其他入口完成与撤销 | TODAY-R7 | Store 与跨层行为测试通过 |
| 目标今天提前达成保留、逾期当天达成次日移出、撤销重判 | TODAY-R6、R11、R12 | 投影与 parity 通过 |
| 归档优先、恢复、修改项目名 | TODAY-R8 | 来源事件与重查测试通过 |
| 初始查询期间失效、旧上下文迟到、取消订阅 | 刷新约定 | Mock 生命周期测试通过 |

原三来源命令、双窗口及重启证据见[报告](../schedule-queries-core.md)；Schedule 0.2.0 的当天节假日固定元数据、unknown 和修订事件验证见[本轮报告](../holidays-core.md)。持久排序核心与桌面验证见[排序报告](../today-ordering-core.md)；正式 UI 布局、拖动手势、焦点和动效未验收。

## 12. 已知限制与变更记录

大量旧任务会完整返回，性能样本及局限见报告。当前记录不包含可还原任意历史日期的状态。F-D01 已交付三来源事项与当天节假日元数据查询，默认首页和正式展示仍需 UI 实现，RSS 需后续模块实现。

| 日期／版本 | 变化 | 迁移 |
| --- | --- | --- |
| 2026-10-19／Schedule 0.1.0 | 五组聚合、今日优先、任意入口普通完成与目标日期达成保留 | UI 新增 schedule.today 调用；数据库自动升级 schema 8 索引 |
| 2026-10-20／Schedule 0.2.0 | 必有 holidays 当天元数据与 holidays.changed | 更新严格快照／夹具和事件分支；保留原五组，单独展示日期标记与 unknown；不要假定所有事件都有 revision；schema 9 自动迁移 |

Schedule 0.3.0：events 按根加 occurrence 去重，同根不同实例可以在当天重叠。编辑保留 event.recurrence.occurrence；全部编辑先读根，单次/未来读实例。工作日资料不足与实际项目归档行为见 [F-C02](calendar-recurrence.md)，当前验证见[报告](../calendar-event-recurrence-core.md)。

Schedule 0.4.0：Today 必有 taskOrder 排序修订（未保存为 0），todayTasks 返回最终排列；新增 today-ordering.changed。同步升级严格快照与事件消费者，schema 11 自动追加排序表；详细迁移见 [F-D03](today-ordering.md)。

## 2026-10-21 变更：Schedule 0.5.0

今日快照新增 `releases`（TODAY-R2 的“作品发售”分区，当天发售的卷及其待办）。`source.kind === 'release'` 的任务不再出现在 `todayTasks`、`overdueTasks`、`completedTasks` 中。详见 [作品发售待办与展示](release-tasks.md)。
