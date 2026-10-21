# F-C03 日历聚合查询

更新日期：2026-10-20。

## 1. 交付状态与入口

| 项目 | 内容 |
| --- | --- |
| 文档／核心状态 | 核心可联调；三来源初始验证见[原交付报告](../schedule-queries-core.md)，节假日接线及本轮验证见[节假日报告](../holidays-core.md) |
| UI 状态 | 正式月／日视图未实现；开发壳用于桥接验证 |
| 契约 | Schedule 0.5.0（2026-10-21，见文末）；原交付 Schedule 0.4.0；Holidays 0.1.0；应用 0.0.13；SQLite schema 11 |
| 对应需求 | [CALENDAR-R5–R10、R12、R20、R21、R28](../../modules/calendar.md)、[HOLIDAY-R3](../../modules/holidays.md) |
| 公共接口 | [schedule.ts](../../../src/contracts/schedule.ts)、[客户端](../../../src/client/schedule-client.ts)；`window.reiPanel.schedule`，先确认 `mode === 'tasks'` |
| 核心代码 | [只读存储](../../../src/core/schedule-store.ts)、[共享投影](../../../src/core/schedule-projection.ts) |
| Mock／示例 | [共享工作区](../../../src/mocks/workspace.ts)、[混合来源夹具](../../../src/mocks/schedule-fixtures.ts)、[完整示例](../../../src/examples/schedule-client.ts) |
| 分工 | Codex 交付核心、Mock、验证与文档；UI 开发者负责页面、交互和动效 |

## 2. 功能目的与范围

按日期范围统一读取父任务、手动日程和项目里程碑，并提供全局节假日／补班元数据。输入显示时区后，核心负责事项归日、同日双日期合并、项目过滤和稳定排序；节假日按民用日期原样匹配。重复日程已按 [F-C02](calendar-recurrence.md) 展开；[F-C04](calendar-rescheduling.md)已提供日期格改期准备与来源保存示例；RSS 发售、正式日历和拖动 UI 尚未接入。

页面先订阅变化，再查询当前日期窗口；成功后按 `kind` 展示条目，并从独立 `holidays` 展示日期标记；打开事项详情时调用来源的 `get`。改变月份或筛选即发起新查询；离开页面取消订阅并忽略旧请求。查询无写入副作用，退出不会修改来源。

## 3. 数据对象与字段

所有方法返回 `Promise<Result<T>>`：`{ok:true,value:T}` 或 `{ok:false,error:TaskError}`。事项来源 ID 为小写 UUID v4；revision 为正安全整数。以下摘要都是只读，写入使用来源客户端。节假日按 date／year 标识，没有来源 ID 或 revision。

| CalendarSnapshot 字段 | 类型／含义 |
| --- | --- |
| `startDate,endDate,timeZone` | 回显查询日期范围和 IANA 时区 |
| `types,project,includeArchived` | 回显补齐默认值后的筛选条件 |
| `entries` | `CalendarEntry[]`，完整事项结果，空数组合法，无游标；不包含 holiday 条目 |
| `recurrenceCoverage` | `{missingYears:number[],dateRangeExceeded:boolean}`，独立于 holiday 装饰，提示重复展开所需资料与越界 |
| `holidays` | `HolidaySnapshot` 或 null；types 包含 holiday 时必有且覆盖相同范围，否则为 null；完整字段与 unknown 规则见[节假日](holidays.md#3-数据对象与字段) |

| CalendarEntry 字段 | 类型／含义 |
| --- | --- |
| `kind` | `event`、`task` 或 `milestone`，用于联合类型收窄 |
| `key` | 普通来源为 `kind:来源id:显示日期`；重复日程为 `event:根id:segmentId:originalDate:显示日期`，不能作为写入 ID |
| `date` | 当前条目所在的民用日期 |
| `project` | 项目完整元数据；无项目任务／日程为 null，里程碑必有项目 |
| `event` | 仅 event：`CalendarEventSummary` |
| `task,roles` | 仅 task：`ScheduleTask`；roles 是 `['planned']`、`['due']` 或 `['planned','due']`，仅标记本显示日承载的字段 |
| `milestone` | 仅 milestone：`ScheduleMilestone` |

| 来源摘要 | 完整字段及空值语义 |
| --- | --- |
| `ScheduleTask` | `id,title,projectId,planned,due,status,completedAt,recurrence,canUndoRecurrence,revision,createdAt,updatedAt`。projectId、两日期可 null；status 为 open/completed，completedAt 仅完成时非 null；recurrence 为当前重复状态或 null，canUndoRecurrence 表示能否撤销最近推进。没有 subtasks、listIds 或备注 |
| `CalendarEventSummary` | `id,title,projectId,time,recurrence,revision,createdAt,updatedAt`。projectId 可 null，time 必填；没有 markdown 或 images |
| `ScheduleMilestone` | `id,projectId,title,targetDate,status,achievedAt,revision,createdAt,updatedAt`。targetDate 可 null（不会生成日历条目）；status 为 open/achieved，achievedAt 仅达成时非 null；没有 taskIds |
| `Project` | `id,name,category,status,archivedAt,revision,createdAt,updatedAt`。category 为 software/study/travel/other；status 为 active/archived，archivedAt 仅归档时非 null。项目 revision 与来源 revision 独立 |

字段文本限制、创建默认值、重复状态结构和写校验沿用[任务](todo-basics.md)、[重复](todo-recurrence.md)、[日程](calendar-events.md)、[里程碑](project-milestones.md)、[项目](project-lifecycle.md)。摘要保留原值，不另设标题截断。createdAt、updatedAt、completedAt、achievedAt、archivedAt 均为 UTC ISO 毫秒时刻；不存在的状态时间为 null。

`TaskDate` 为 `{kind:'date',date}` 或 `{kind:'datetime',instant,timeZone}`。仅日期保持原民用日期；具体时刻按查询时区转换。原计划和截止字段始终保留，不因显示合并而互相覆盖。

日程 `time` 为 `{kind:'all-day',startDate,endDate}` 或 `{kind:'timed',startInstant,endInstant,timeZone}`。全天含末日；定时采用 `[startInstant,endInstant)`，恰好午夜结束不占次日。日程跨越的每个显示日各产生一条，当天较早结束仍在该日返回。只在请求窗口内展开，不按整个多年时段生成条目。

## 4. 查询能力

```ts
import type { ScheduleClient, CalendarQueryInput, CalendarSnapshot } from '../../../src/contracts/schedule';
// schedule: ScheduleClient，来自共享 Mock 或 window.reiPanel.schedule
const result = await schedule.calendar({
  startDate: '2026-10-01', endDate: '2026-10-31', timeZone: 'Asia/Taipei',
});
if (result.ok) console.log(result.value.entries);
```

签名为 `calendar(input: CalendarQueryInput): Promise<Result<CalendarSnapshot>>`。

| 输入 | 必填／默认 | 校验与组合 |
| --- | --- | --- |
| `startDate,endDate` | 必填 | 真实 YYYY-MM-DD，0001–9999 年，首尾均包含；共 1–62 个民用日期，结束不早于开始 |
| `timeZone` | 必填 | 有效 IANA 名称，如 Asia/Taipei、UTC；数字偏移不是时区名 |
| `types` | 默认四类全部 | event/task/milestone/holiday 数组；不得重复；`[]` 返回空 entries 和 null holidays。holiday 只控制独立元数据，不扩展 CalendarEntry.kind |
| `project` | 默认 `{kind:'all'}` | 也可 `{kind:'unassigned'}` 或 `{kind:'project',projectId}`；与类型、归档条件共同生效 |
| `includeArchived` | 默认 false | true 包含归档项目；无项目来源不受归档影响 |

拒绝未知字段；没有 limit、cursor 或事项数量截断。超过 62 天可分窗调用，各次调用是独立快照。每次查询在一个 SQLite 读事务中读取事项来源、项目元数据及节假日年度缓存，不复用旧聚合快照，也不修改源日期、状态、修订、检查时间或历史。节假日查询不联网；更新由独立[刷新接口](holidays.md#5-操作能力)触发。

排序依次为显示日期、全天／仅日期在前、实际时刻、类型 event/task/milestone、来源 ID。同日双日期任务以该日匹配角色的最早排序值为准；跨日定时日程以当天可见起点排序。

已完成普通任务仍按原计划／截止显示。重复任务只显示当前记录，包括已结束的当前记录；不生成未来期次或完成历史。里程碑按目标日显示并保留达成状态。无项目过滤不可能包含里程碑。不存在的指定项目返回 PROJECT_NOT_FOUND，即使 types 为空；存在但归档的项目在默认条件下返回空 entries；若选中 holiday，仍返回全局节假日元数据。project 的 all／unassigned／指定项目及 includeArchived 均不隐藏节假日。

DST 日界按真实当地日期计算，不假定一天 24 小时。少数历史午夜回拨会让同一日期对应多段时间，日程与任一段相交即在该日显示一次，按最早可见起点排序。被时区跳过的民用日不承载具体时刻，但仅日期事项仍可显示。有效源时刻转换到 0000／10000 年时不会生成非法日历日期。

## 5. 操作能力

Schedule 不提供写方法。条目携带来源 ID 和 revision，可复用[直接编辑接线](today-actions.md)中的方法；详情需要先读取完整来源，不用摘要补造缺失字段。读取可重复调用，失败重试无写入风险；API 没有 AbortSignal，取消等待只影响 UI 接收结果。

## 6. 状态与 UI 对应行为

| 状态／触发 | UI 行为 |
| --- | --- |
| 首次加载 | 建立订阅，开始查询；显示加载状态 |
| 成功空数组 | 显示该范围无匹配内容，不作为错误 |
| 切换范围／筛选／时区 | 增加请求代次，重新查询，只接收最新代次 |
| 外部变化 | 标记当前数据待刷新，发起新查询；项目移出、节假日 updated／checked 都必须刷新 |
| 节假日缺年／检查失败 | 显示 missing／unknown 或保留缓存并展示 lastError；空 entries 不代表没有节假日，unknown 不作为工作日 |
| 失败 | 保留筛选与已有数据并标记陈旧，显示结构化错误和重试入口 |
| 编辑未保存／冲突 | 保留本地草稿，读取来源最新版本，按来源功能说明处理 |
| 卸载／重新进入 | 取消订阅并使在途代次失效；重进时重新订阅和读取 |

不通过事件推测跨日条目增删或自动修改分组。源操作提交成功后等待新的完整结果；渲染过渡由 UI 决定。

## 7. 事件与流

`subscribe(listener:(event:ScheduleChangedEvent)=>void):()=>void` 汇合以下现有通知，不另建持久事件流。

| type | 其余完整载荷 | reason |
| --- | --- | --- |
| `task.changed` | taskId、revision | created/updated/completed/reopened/organized/subtasks/recurrence/notes |
| `project.changed` | projectId、revision | created/updated/archived/restored/notes |
| `calendar-event.changed` | eventId、projectId（可 null）、revision | created/updated/image/deleted |
| `milestone.changed` | milestoneId、projectId、revision | created/updated/membership/achieved/reopened/deleted |
| `holidays.changed` | year；没有 revision | updated/checked |
| `today-ordering.changed` | date、timeZone、正整数 revision | 无 reason |

通知表示来源已变化，不是完整快照或补丁。不提供全局序号、回放或跨来源总顺序；重订阅需重查。不要按载荷中的新 projectId 过滤通知，否则可能漏掉从当前项目移出的内容。项目改名或归档也会影响条目，而不改变来源 revision。节假日事件是全局年度失效，checked 也可能改变刷新错误状态；按 type 收窄后读取字段，不能假定全部事件都有 revision。

先订阅再发首次查询；每次失效立即开始新代次，忽略较早请求的迟到结果。慢查询期间再次失效同样处理。恢复前台、当地午夜、系统时区变化时重新获取 Mac 日期上下文并查询。取消订阅移除六种监听，但不会终止在途读取。示例中的 `createScheduleExampleView` 展示全部生命周期接口。

## 8. 错误与恢复

| 错误码 | 结构化信息／情形 | UI 恢复 |
| --- | --- | --- |
| VALIDATION_ERROR | issues：日期、范围、时区、筛选或未知字段不合法 | 修正请求，不依赖自然语言 message 分支 |
| PROJECT_NOT_FOUND | projectId：指定项目不存在 | 刷新项目选择，重新选择或回到全部 |
| STORAGE_UNAVAILABLE | 存储读取不可用 | 保留页面上下文，恢复后重试 |
| CORE_UNAVAILABLE | Worker 超时、退出、异常或畸形回复 | 提供重新读取；核心恢复后可重试 |

查询失败的 writeOutcome 为 not_committed，无部分结果或副作用；这两个只读操作不会被中断分类为 OUTCOME_UNKNOWN。来源写操作的冲突、未知结果与文件错误另按各来源契约处理。

## 9. 调用示例与 Mock 场景

以下导入路径按本文目录定位；在项目 TypeScript 中按文件位置调整相对路径。

```ts
import { createMockWorkspaceClient } from '../../../src/mocks/workspace';
import { sampleScheduleWorkspace, sampleScheduleContext } from '../../../src/mocks/schedule-fixtures';
import { createScheduleExampleView } from '../../../src/examples/schedule-client';
const workspace = createMockWorkspaceClient(sampleScheduleWorkspace());
const view = createScheduleExampleView(workspace.schedule, sampleScheduleContext, console.log);
await view.ready;
await view.setContext({ date: '2026-10-20', timeZone: 'Asia/Taipei' });
await view.refresh(); // 前台恢复或手动重试
view.dispose();
```

`npm run example:schedule` 运行完整来源编辑、冲突恢复、归档／恢复、日期切换及取消订阅示例，无需 Electron。`whenIdle()` 等待当前查询及期间产生的刷新；这只是示例工具，不是 ScheduleClient 方法。

| 场景 | 实际入口 | 预期 |
| --- | --- | --- |
| 空工作区 | `createMockWorkspaceClient()` | 日历 entries 和今日五组均为空，默认仍有内置节假日元数据 |
| 混合来源 | `sampleScheduleWorkspace()` + sampleScheduleContext | 同日双角色、跨日全天、午夜结束、普通完成、当前重复及里程碑 |
| 归档 | 夹具内归档项目 + includeArchived 开关 | 默认隐藏；打开后参与日历 |
| 延迟 | Mock options 的 latencyMs | 显示加载，只接收最新代次 |
| 失败／恢复 | options.failure=`'STORAGE_UNAVAILABLE'`，随后 delete options.failure | 失败后可重试；校验错误优先于注入失败 |
| 跨入口编辑 | 同一 workspace 的 tasks/projects/calendarEvents/milestones | 收到失效并读取最新投影；返回对象修改不污染 Mock |
| 节假日缺失／修订／恢复 | workspace options.holidays；[场景与示例](holidays.md#9-调用示例与-mock-场景) | 与 holidays 客户端共享缓存，刷新后重读；项目筛选不隐藏全局元数据 |

## 10. 跨模块影响

任务改日期、完成、重复推进／撤销、项目移动，以及日程编辑／删除、里程碑修改／达成、项目改名／归档均需重查。来源的独立列表与详情仍使用各自客户端。节假日年度刷新使元数据及其来源状态失效，不自动改期用户事项。清单名或文档正文变化没有新增聚合字段；不需要把其他功能的资源分页拼成日历。

## 11. 验证与验收

| 用例 | 对应需求 | 结果与依据 |
| --- | --- | --- |
| 同日双日期合并并保留原值 | CALENDAR-R20 | projection、Store、Mock／Worker parity 测试通过 |
| 全天含末日、午夜结束不占次日、DST 与年份边缘 | CALENDAR-R6、R24、R28 | 独立边界期望值测试通过 |
| 三来源、项目与类型筛选、归档切换 | CALENDAR-R7–R10、R21 | Store 与跨层 parity 通过 |
| 超过 200 条完整返回、事务中并发写入 | 聚合一致性 | Store 测试通过，无来源详情加载 |
| 只读中断恢复和真实桌面刷新 | 核心／UI 约定 | 证据、命令及限制见[交付报告](../schedule-queries-core.md) |

Schedule 0.2.0 新增节假日类型、项目筛选独立性、与 Today 一致性及修订失效验证，实际结果见[节假日报告](../holidays-core.md)。正式 UI 的月网格、键盘、拖动、焦点和动效尚未验收。

## 12. 已知限制与变更记录

完整轻量快照没有数量截断，但不承诺任意数据规模性能；大量旧任务会增加今日读取开销，实测样本见报告。跨次请求不是同一个数据库快照。查询指定过去日期只按当前源记录计算，不提供历史状态还原。

| 日期／版本 | 变化 | UI 与迁移 |
| --- | --- | --- |
| 2026-10-19／Schedule 0.1.0 | 首次提供三类来源的日历与今日聚合 | 新增 workspace.schedule；schema 8 仅增加查询索引，自动升级 |
| 2026-10-20／Schedule 0.2.0 | 默认 types 增加 holiday、独立 holidays 元数据及 holidays.changed | 更新严格快照／事件 schema；显式旧三类 types 会隐藏节假日；CalendarEntry 联合保持三类，事件不再全部含 revision；schema 9 自动升级 |

Schedule 0.3.0：重复日程按实际实例项目与时间筛选，先展开再过滤；同根同日可有多项，不能按 event.id 去重。查询显示区与 Mac 重复上下文独立；工作日缺资料通过 recurrenceCoverage 表达，即使 holiday 隐藏也必须处理。事件 projectId 是根项目，不能据此忽略单次跨项目的失效。详情与当前验证见 [F-C02](calendar-recurrence.md)和[报告](../calendar-event-recurrence-core.md)。

Schedule 0.4.0 新增 today-ordering.changed 订阅和 Today 的 taskOrder 字段；CalendarSnapshot 和日历排序不变。日历改期草稿遇此事件只刷新，不失效。完整排序接入见 [F-D03](today-ordering.md)。

## 2026-10-21 变更：Schedule 0.5.0

`types` 新增 `release` 并加入默认值；条目新增 `{ kind: 'release', project: null, release, task }`，键为 `release:<卷 ID>:<发售日>`，不可拖动改期。发售没有项目：项目筛选为“全部”或“未归属”时显示。发售待办不再作为 `task` 条目出现。按条目类型分支的代码需处理新类型。详见 [作品发售待办与展示](release-tasks.md)。
