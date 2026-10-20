# F-C02 重复手动日程

更新日期：2026-10-20。

## 1. 交付状态与入口

| 项目 | 内容 |
| --- | --- |
| 核心状态 | 契约、纯引擎、SQLite、共享 Mock、IPC 与桌面接线已实现；实际验证见[报告](../calendar-event-recurrence-core.md) |
| UI 状态 | 正式规则编辑、范围选择与日历页面尚未实现；开发壳用于验证 |
| 版本 | CalendarEvents 0.2.1；Schedule 0.3.0；应用 0.0.12；SQLite schema 10 |
| 需求 | [CALENDAR-R3、R16–R19](../../modules/calendar.md)，沿用 R24–R28 与 [PLATFORM-R14](../../modules/platform.md) |
| 公共入口 | [CalendarEventsClient](../../../src/contracts/calendar-events.ts)、[规则与身份](../../../src/contracts/calendar-event-recurrence.ts)、[ScheduleClient](../../../src/contracts/schedule.ts)；桌面 `window.reiPanel.calendarEvents` 与 `schedule` |
| 核心 | [范围转移与展开](../../../src/core/calendar-event-recurrence.ts)、[日期候选](../../../src/core/calendar-event-recurrence-dates.ts)、[存储](../../../src/core/calendar-event-store.ts) |
| Mock | [共享工作区](../../../src/mocks/workspace.ts)、[夹具](../../../src/mocks/calendar-event-recurrence-fixtures.ts) |
| 责任 | 核心执行者维护契约、存储、测试；正式 UI 工作者负责规则表单、范围选择及交互验收 |

## 2. 功能目的与范围

创建一条系列，在今日与日历中按范围读取其多次安排。用户编辑或删除时选择仅本次、本次及以后或全部；图片、项目、Markdown 与时间仍沿用[手动日程](calendar-events.md)。

完整流程：先订阅 Schedule，再查询范围，使用条目的实例选择器读取详情；用户选择范围后，单次/未来使用该实例，全部重新读取根模板；以最新根修订提交，再重新查询。取消表单或范围选择不调用写入。提交后离开页面不会撤销已提交动作。

本轮默认选择依据用户授权采用，详细依据见[计划 Assumptions](../../plans/2026-10-20-0255-feat-calendar-event-recurrence-plan.md)：周一为一周开始，无效月日期跳过，计次包括取消项，显式例外保留，缺少工作日资料时不猜测。没有 ICS、外部日历、提醒、邀请、逐次完成状态或回收站。

## 3. 数据对象与字段

### 规则输入

`recurrenceRule` 是创建字段或 `update.changes` 字段。创建省略或 null 表示普通日程；更新省略表示保持，null 表示取消重复。不是任意多个独立规则的叠加。

| 字段 | 取值／默认 | 约束与含义 |
| --- | --- | --- |
| schedule.unit | day / week / month / year / workday | 必填；workday 为每 N 个确认工作日 |
| schedule.interval | 整数 1–10000 | 必填；单位由 unit 决定 |
| week.weekdays | 1–7 数组；省略为首次的星期几 | 周一=1；非空、唯一、规范化升序 |
| month.on | 省略为首次月日 | month-days 或 nth-weekday |
| month-days.days | 1–31 数组 | 非空、唯一、规范化升序；没有该日的月份跳过 |
| nth-weekday.ordinal / weekday | 1–5 或 -1 / 1–7 | -1 为最后一个；第五个不存在时跳过 |
| end | never；until + date；count + count | 必填；date 为 YYYY-MM-DD，count 为 1–1000000 |

首次日期必须匹配已知规则和结束条件；仅工作日的未知首次允许保存待解析系列。until 包含原定开始日，不截断跨日结束；count 包括首次、取消、移动的位置，无效月日不占次数。每年 2 月 29 日在非闰年跳过。

### 身份与只读输出

| 字段 | 类型／可空 | 含义 |
| --- | --- | --- |
| id、revision | UUID、正整数 | 整个根系列共享；任一范围真实修改只增加一次根 revision |
| recurrence | null 或元数据 | null 是普通日程；取消重复后若仍保存分段/例外，元数据仍非 null |
| recurrence.rule | 规则或 null | 根读为第一模板规则；实例读为当前所属段规则；独立例外为 null |
| recurrence.occurrence | null 或 `{segmentId, originalDate}` | 根读为 null；实例读必有；segmentId 是根内正整数，originalDate 是原定民用日期 |
| recurrence.truncatedBefore | 可省略的 YYYY-MM-DD | 删除未来留下的排期截止日，不包含当天；独立例外的实际时间不受这个日期截断 |
| recurrence.detached | boolean | 已修改实例不再匹配当前规则时为 true；没有后续序列 |
| recurrence.coverage | `{missingYears:number[], dateRangeExceeded:boolean}` | 当前详情的覆盖情况；根详情不代表整个未来范围的覆盖 |
| Snapshot.recurrenceCoverage | 同上 | 查询范围所有系列计算依赖的合并状态；即使关闭 holiday 装饰仍保留 |

实例移到别的日期后，原选择器不变。未来分段会为未修改的虚拟实例产生新段身份；已保存例外保留原身份。不要自行拼装或更改实例标识；使用最新查询返回的选择器。`calendarEventIdentity(event)` 提供根加实例的稳定比较键；Calendar 条目 key 还包括显示日。一个系列在同一天可以有多个相交实例。

根 `images` 仅是根模板可见图片，并非整个池；单次详情包含该次可见集合。一个根图片池最多 50 张、单张 100 MiB，格式仍限 PNG/JPEG/GIF/WebP。预览、导出及定位按根图片池授权，持有 root ID 与池内 image ID 即可，不是实例权限边界。

全天保持含末日的民用跨度。定时模板记录创建/重新设置时当前 Mac 上下文中的日期和钟点，生成时使用当前 Mac 时区，保持实际经过毫秒数；查询的 timeZone 只控制显示。已保存首次和显式修改的实际时刻固定，其余虚拟实例（包括未修改历史）会随系统时区重新解释。生成遇 DST 缺口向后调整、重叠选较早时刻；显式用户输入仍按原日期工具拒绝缺口并要求选择重叠。此策略不宣称 RFC/ICS 全兼容。

## 4. 查询能力

- `calendarEvents.get({id}) -> Promise<Result<CalendarEvent>>`：根模板、根版本及当前根规则；不存在返回 CALENDAR_EVENT_NOT_FOUND。
- `calendarEvents.get({id, occurrence}) -> Promise<Result<CalendarEvent>>`：有效实例详情，包含单次覆盖内容与根版本。取消或已失效的位置返回 CALENDAR_OCCURRENCE_NOT_FOUND；工作日依赖不足可能返回 CALENDAR_RECURRENCE_COVERAGE。
- `calendarEvents.list(input?)`：沿用[根日程分页](calendar-events.md)，不展开，也不根据单次项目替代根项目筛选。
- `schedule.calendar({startDate,endDate,timeZone,...})`：1–62 个包含端点的日期，沿用类型/项目/归档筛选和排序；展开后按实际实例项目及时间筛选。根被归档但单次属于活动项目时，该次仍可见。
- `schedule.today({date,timeZone})`：当天实例集合，按实例身份去重；同根不同实例不合并，归档实例隐藏。

查询只读本地快照，不联网、不物化未来行、不增加版本。recurrenceCoverage 合并全部系列的计算依赖，再对条目做项目/归档筛选；筛选结果为空时，也可能报告其他系列的缺失年度。空 entries 可能同时带缺资料状态，不能仅按“暂无日程”呈现。跨日定时仍遵循开始包含、结束不包含的[相交规则](calendar-query.md)。

## 5. 操作能力

所有写入沿用 `Result`，系列操作必须显式传 `target`。普通日程可省略 target 或传 all。仅本次禁止同时修改 recurrenceRule。

| 方法 | 输入及成功结果 | 行为 |
| --- | --- | --- |
| create | 根字段 + recurrenceRule；返回 CalendarEvent | 首次创建 revision=1；ID 重复拒绝 |
| update | `{id,expectedRevision,target,changes}`；返回 `{event,cleanupPending}` | event 始终为规范根模板，不是被选中实例；成功后按最新 Schedule 重读详情 |
| delete | `{id,expectedRevision,target}`；返回 `{id,projectId,cleanupPending}` | 单次取消通常保留根；future 删除全部剩余安排且没有存活例外时也删除根；all 删除整个聚合 |
| importImage | `{eventId,expectedRevision,imageId,selectionId,target}`；返回根 write | 范围从选择文件后的检查贯穿复制和发布，复制期间的并发修改拒绝发布 |

`target` 三种形状：`{scope:'all'}`、`{scope:'this',occurrence}`、`{scope:'future',occurrence}`。all 不允许 occurrence；只针对当前实例读出的字段直接提交 all 会错误覆盖根，因此选择 all 后必须读取根。

仅本次编辑保存显式字段，时间视为整个联合对象；移动后仍以原选择器访问。仅本次删除保存取消标记，不追加一个替代次数。普通无变化写入不加版本、不发事件；再次使用旧 expectedRevision 会冲突，不能盲目双击重试。

未来范围以选中位置的原定顺序划分，已经移到很晚的较早实例不被后续删除。仅改标题/项目/正文/图片时保留周期相位及原计次基准；修改时间或规则时生成新起点，未显式指定新次数则继承剩余次数，明确给出的次数从新段计数。删除未来留下的 truncatedBefore 在后续时间/规则编辑中继续生效；新起点达到或越过截止日返回 VALIDATION_ERROR，如需新排期请创建新日程。

CalendarEvents 0.2.1：future 显式提交 time 时，选中且仍存活的已保存例外也采用新时间，保留原 occurrence、项目、正文、图片及其他非时间覆盖。其他例外、只改规则未传 time、all 的保留规则不变。日期格改期的完整准备与恢复见 [F-C04](calendar-rescheduling.md)。

全部元数据修改传播到未覆盖字段，单次已改字段保留。全部结构重设（时间/规则）替代之前各未来段模板，按仍存在的原定日期重新绑定单次例外；已修改但无法绑定的实例保留为独立例外，取消项不会恢复为可见。多个旧例外映射到同一位置时原子拒绝，返回冲突身份；实际时间相交允许。

取消全部重复保留一次根安排和其他已修改实例；取消未来重复保留此前、选中位置的一次安排和相关例外。删除范围会删除受影响例外。独立例外只支持 this 或 all，future 返回范围错误。

图片新增/移除对所选范围生效，all 作用于所有视图，允许移除仅在其他视图存在的池内图片。单次或未来仍引用的图片继续保存；最后引用消失才清理内部文件。仅删除 Markdown 标记不会删图片。cleanupPending 表示逻辑写入已经提交、清理稍后恢复，不能重做业务写入。

操作在事务内保存根、系列、项目引用及图片归属；确定失败不改变数据且不发事件。提交中没有取消接口；取消等待不会取消提交。图片选择框取消是正常结果；选择句柄生命周期沿用基础日程接口。

## 6. 状态与 UI 对应行为

| 状态 | 核心结果／转移 | UI 行为 |
| --- | --- | --- |
| 加载／空范围 | 查询成功且 entries 为空 | 同时检查 recurrenceCoverage；保留日期和筛选 |
| 正常实例 | recurrence.occurrence 有值 | 用实例身份作为选中对象；展示本次/未来/全部范围 |
| 独立例外 | detached=true | 解释规则变更后保留；禁用未来范围 |
| 未保存编辑 | 仅客户端草稿 | 取消不提交；外部更新不覆盖草稿 |
| 提交中 | 等待 Result | 防止重复提交；成功后重查根与范围 |
| 缺少年度 | missingYears 非空 | 显示缺资料；可调用 Holidays.refresh 对应年度后重查 |
| 日期越界 | dateRangeExceeded=true | 提示部分实例无法生成，允许缩短跨度/结束条件 |
| 冲突／被删 | typed error | 保留草稿，读取最新目标，再让用户决定范围或合并 |
| cleanupPending | 已提交但文件清理未完 | 显示已保存，不回滚内容或重复删除 |

默认等待核心结果再替换视图。若 UI 预演单次拖动，失败需还原，并刷新实际实例身份；本轮没有交付拖动交互。组件卸载取消订阅和丢弃迟到回复，重新进入从新快照恢复。

## 7. 事件与流

`calendarEvents.subscribe(listener)` 返回取消函数；`schedule.subscribe` 同样接收日程、项目、任务、里程碑和节假日失效。

日程事件仍为 `{type:'calendar-event.changed',eventId,projectId,revision,reason}`。载荷 projectId 是根项目，不能用它提前忽略可能影响其他项目的单次例外。创建 reason=created，范围编辑/取消/截断为 updated，图片导入为 image，整个根删除为 deleted。事务提交后发事件；根内 revision 增长，没有无变化事件。

事件是失效提示，不是实例增量列表，不回放。先订阅后查询，查询途中收到失效时重查；用请求代次丢弃旧结果。节假日缓存修订会重新解释工作日排期，不更改根 revision；`holidays.changed` 也必须触发 Schedule 重查。回到前台、系统时区变化及重订阅后主动查询，不能仅等待写入事件。

## 8. 错误与恢复

以下业务错误均 `writeOutcome:not_committed`；共享错误继续沿用基础日程文档。

| code | 结构化信息／条件 | 恢复 |
| --- | --- | --- |
| VALIDATION_ERROR | issues；无效规则/首日、this 改规则、all 携带实例、新起点进入已删除未来范围等 | 标注字段，修正输入；不要按自然语言分支 |
| CALENDAR_EVENT_CONFLICT | eventId、expectedRevision、currentRevision | 读取根和实例，保留草稿后重新选范围 |
| CALENDAR_OCCURRENCE_NOT_FOUND | eventId；取消、规则变化或过期虚拟身份 | 重查范围；不能把当前显示日期当作原身份替代 |
| CALENDAR_RECURRENCE_SCOPE | eventId；缺少范围、独立例外请求 future 等 | 选择有效范围；all 需读取根 |
| CALENDAR_RECURRENCE_COVERAGE | eventId、missingYears | 刷新年度缓存后重试读取，再提交；未知前缀不能猜测次数 |
| CALENDAR_RECURRENCE_CONFLICT | eventId、occurrenceKeys | 多例外重新绑定冲突；先分别处理这些实例，再重做结构修改 |
| CALENDAR_RECURRENCE_DATE_RANGE | eventId | 调整起点、跨度或结束条件至支持的 0001–9999 |
| STORAGE_UNAVAILABLE / CORE_UNAVAILABLE | 确认未提交或只读传输失败 | 保留草稿，恢复后重读 |
| OUTCOME_UNKNOWN | writeOutcome:unknown；提交/传输结果不能确认 | 先重查根版本和范围，不自动重复写入 |

工作日间隔>1 或 count 需要从原起点至目标的已知前缀。缺失历史年度时可以看到更早的确定部分，但后续未知相位不生成。返回的 missingYears 可能是最先阻断的年度；刷新后重查，仍可能提示下一个缺失年度。12 月普通日期按假日契约还需次年；explicit 放假/补班记录可独立确认。

## 9. 调用示例与 Mock 场景

运行 `npm run example:calendar-recurrence`，对应[完整示例](../../../src/examples/calendar-recurrence-client.ts)。它创建周一/周三、共四次系列，移动单次，再修改未来和全部，展示根返回、实例重读、范围快照及订阅清理。默认使用浏览器 Mock；桌面传入 tasks 模式的 window.reiPanel 即使用真实客户端。

```ts
import { createMockWorkspaceClient } from '../../../src/mocks/workspace';
import { sampleCalendarRecurrenceWorkspace, sampleCalendarRecurrenceContext } from '../../../src/mocks/calendar-event-recurrence-fixtures';
const c = createMockWorkspaceClient(sampleCalendarRecurrenceWorkspace());
const result = await c.schedule.today(sampleCalendarRecurrenceContext);
if (result.ok) console.log(result.value.events, result.value.recurrenceCoverage);
```

| 场景 | 配置／操作 | 期望 |
| --- | --- | --- |
| 同日重叠 | sampleCalendarRecurrenceWorkspace | 10 月 22 日三次不同起点的跨日实例全部保留 |
| 移动与归档 | 同夹具，查询 11 月 2 日 | 活动项目单次可见，归档根默认隐藏 |
| 调休补班 | 同夹具，查询 10 月 9–12 日 | 10 月 10 日补班计入；周日排除 |
| 缺资料 | holidays.initialYears=[]；创建 workday 规则 | 保存待解析系列；查询返回缺失年度，不虚构普通工作日 |
| 失败与恢复 | options.failure，之后删除该字段 | 共享 Mock 操作失败后可恢复，不破坏系列状态 |
| 延迟／时区 | latencyMs；timeZone 函数返回可变值 | 验证迟到结果与系统上下文改变；查询显示区独立 |
| 图片 | attachmentFiles 和真实 chooseImages/importImage 流程 | 范围可见集合与根池约束一致；Mock 不操作真实文件 |

`initialCalendarSeries` 是测试夹具内部聚合格式，用于预装完整系列；生产 UI 只用公共客户端。不要把其 state 当作公开序列化接口。已有普通 initialCalendarEvents 仍可用，但不应重复提供同一个根。

## 10. 跨模块影响

[今日](today-query.md)与[日历](calendar-query.md)现在包含实例身份和独立 recurrenceCoverage；用根 ID 去重会丢失同日重叠实例。[今日直接编辑](today-actions.md)必须保留实例选择器。[节假日](holidays.md)的缓存与工作日引擎共用，关闭 holiday 装饰不会关闭工作日判断。

项目筛选与归档在展开后对实际项目执行；项目修改不改变项目本身 revision。图片仍由根持有，删除系列不影响任务或项目附件。Todo 重复的完成推进及撤销机制不改变。

## 11. 验证与验收

| 需求／场景 | 预期 | 依据 |
| --- | --- | --- |
| R16/R17 月 31、闰日、nth、次数、末日 | 无效日期跳过，取消不补次数 | [纯引擎测试](../../../tests/calendar-event-recurrence.test.ts) |
| R18 三范围、移动、规则关闭、冲突 | 原身份与顺序稳定，原子拒绝冲突 | 纯引擎及[存储测试](../../../tests/calendar-event-recurrence-store.test.ts) |
| R19 调休、缺年、修订 | unknown 不变工作日，缓存修订后重新计算 | [Mock 测试](../../../tests/calendar-event-recurrence-mock.test.ts)与[三入口一致性](../../../tests/calendar-event-recurrence-parity.test.ts) |
| R14 图片与并发 | 最终引用清理、发布冲突不丢图 | [图片测试](../../../tests/calendar-event-images.test.ts) |
| R5/R21 多实例和有效项目 | SQLite/Worker/Mock 输出一致 | 三入口一致性测试 |
| IPC 身份与损坏回复 | 错误实例不被当作成功 | [客户端测试](../../../tests/calendar-event-recurrence-client.test.ts) |
| 双窗口、完整进程重启 | 规则/例外/图片持久且跨窗失效 | [桌面验证](../../../src/examples/calendar-recurrence-desktop-smoke.ts)与[报告](../calendar-event-recurrence-core.md) |

实际执行数量、命令与环境由报告集中记录。正式表单、键盘、焦点、拖动和月/日视图尚未验收。

## 12. 已知限制与变更记录

按范围即时展开，密集且跨度极长的系列可能返回很多真正相交实例，没有静默截断或声称已验证的大规模性能上限。工作日资料依赖现有年度源；未来缺资料是正常状态。虚拟历史不冻结，时区和年度修订会改变未编辑实例；明确单次修改保留。

| 日期／版本 | 变化 | UI 与迁移 |
| --- | --- | --- |
| 2026-10-20／CalendarEvents 0.2.0 | 新规则、实例 get、三范围、覆盖与错误 | 旧非重复调用保留；系列写入显式 target；update/import 返回根 |
| 2026-10-20／Schedule 0.3.0 | 条目键含实例，新增 recurrenceCoverage | 更新严格快照/夹具，按实例去重；日程失效不按根项目过滤 |
| 2026-10-20／schema 10 | 系列 JSON 与项目引用表 | 自动迁移；保留旧迁移校验和，不复制普通事件或图片 |
