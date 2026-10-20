# F-C04 日历改期

更新日期：2026-10-20。

## 1. 交付状态与入口

| 项目 | 内容 |
| --- | --- |
| 文档／核心 | 核心可联调；共享纯计算、客户端示例、Mock、SQLite、Worker 和桌面验证已实现 |
| UI | 正式月／日页面、鼠标／键盘拖动、范围与时间选择组件未实现 |
| 版本 | CalendarRescheduling 0.1.0；CalendarEvents 0.2.1；Tasks 0.6.0；Schedule 0.3.0；应用 0.0.12；schema 10 |
| 需求 | [CALENDAR-R11、R18、R20、R24、R25、R28](../../modules/calendar.md)及 [TODO-R49–R59](../../modules/todo.md)；[计划 R1–R9／AE1–AE8](../../plans/2026-10-20-1532-feat-calendar-rescheduling-plan.md) |
| 计算与类型 | [calendar-rescheduling.ts](../../../src/contracts/calendar-rescheduling.ts)：`prepareCalendarReschedule`、`CalendarRescheduleInput`、`CalendarReschedulePreparation` |
| 来源写入 | [TasksClient](../../../src/contracts/tasks.ts)、[CalendarEventsClient](../../../src/contracts/calendar-events.ts)；没有新增 Schedule 写接口 |
| 示例／Mock | [客户端流程](../../../src/examples/calendar-rescheduling-client.ts)、[夹具](../../../src/mocks/calendar-rescheduling-fixtures.ts)、[共享工作区](../../../src/mocks/workspace.ts) |
| 责任 | 核心执行者维护算法、来源接口、事务与证据；UI 工作者接入正式手势、选择、反馈与无障碍操作 |
| 验证 | [本轮报告](../calendar-rescheduling-core.md)、[结构化证据](../evidence/calendar-rescheduling-2026-10-20.json) |

## 2. 功能目的与范围

把一个可见任务或手动日程从日期格拖到另一日期格，保存用户明确选择的字段和重复范围。仅支持日期格改期，不包含按时分拖动、调整边缘时长、全天／定时转换、里程碑、节假日或发售来源编辑。

流程为：订阅并查询 → 拖动开始捕获完整快照、条目 key 和显示时区 → 松手提供被抓日期与目标日期 → 明确字段／范围／DST 选择 → 展示准备结果 → 一次来源 update → 读回来源及重查日历。未提交时取消只销毁本地草稿；已经提交的请求不能通过取消等待撤销。

日期差是目标格减被抓取格的民用日差。跨天条目可从任意显示格抓取，不能把目标格直接当新开始日。全天两端同移并包含末日；定时开始保留显示时区中的完整钟点，结束保留实际经过时长，原存储 timeZone 元数据不变。相同日期格直接 noop，不要求重复范围、不清除任务完成撤销。

本节及下述范围、默认建议依据用户授权采用[计划 A1–A8](../../plans/2026-10-20-1532-feat-calendar-rescheduling-plan.md)，属于实现选择，不冒充用户逐条确认。建议合并任务选择“两者”、重复任务选择 current，但调用方仍须取得明确选择。

## 3. 数据对象与字段

准备函数签名为 `prepareCalendarReschedule(input: CalendarRescheduleInput): Result<CalendarReschedulePreparation>`，无存储、IPC、订阅或输入对象修改。

| 输入字段 | 必填／默认 | 约束与含义 |
| --- | --- | --- |
| snapshot | 必填 | 完整 CalendarSnapshot；保留捕获时的 revision、筛选、日期范围和条目，不用刷新结果替换 |
| entryKey | 必填 | snapshot.entries 中的 key；包含显示日，不能作为来源 ID |
| grabbedDate / targetDate | 必填 | YYYY-MM-DD，0001–9999；grabbedDate 必须是该条目的显示日 |
| timeZone | 必填 | 合法 IANA zone，与 snapshot.timeZone 一致；决定移动后的当地钟点 |
| taskRole | 可省略 | planned / due / both；双角色条目必须明确；单角色默认唯一角色，不能新增不存在的日期 |
| taskScope | 普通任务省略 | 重复任务明确 current / series；对应 Tasks.update.recurrenceScope |
| eventScope | 普通日程省略 | 重复日程明确 this / future / all；detached 不提供 future |
| rootEvent | all 时提供或请求读取 | 同根 ID、同捕获 revision、非实例详情；不能拿新 revision 自动升级草稿 |
| recurrenceRule | 省略为保留 | 仅重复日程 future／all 接受；null 表示取消重复；对象为用户明确修正后的完整规则 |
| timeChoices | 可省略 | planned / due / start 各自为 earlier 或 later；重复钟点按字段单独确认 |
| timeOverrides | 可省略 | 对应字段完整 `HH:mm:ss.SSS`；只替换钟点，保留移动后日期与日程时长，用于不存在时刻的恢复 |

非法字段、非成员、错显示日／角色／根身份、越界日期通过 `VALIDATION_ERROR` 和 `issues[{field,message}]` 拒绝。事件的 stable ID 为根 id 加 recurrence.occurrence，后者包含 segmentId 与 originalDate；来源 revision 仍属于整个根。规则结构、大小限制和图片归属沿用 [F-C02](calendar-recurrence.md)，本功能不传标题、正文、项目或图片。

| 准备结果 kind | 数据与调用方行为 |
| --- | --- |
| noop | 同格；不读取根、不更新 |
| needs-choice | choice 为 task-role / task-scope / event-scope，options 为允许值；取得选择后重新准备 |
| needs-root | eventId、expectedRevision；读取根，检查请求仍有效且版本一致，再准备 |
| needs-time | fields 数组：field、localDateTime 和 LocalTimeResolution；不存在需编辑，ambiguous 含两个候选；不能提交半成品 |
| ready | source 为 task / event；update 是准确来源更新输入；preview 含 before、after、scope、basis；warnings 为模板／规则说明 |

ready 仅表示结构与日期可提交，不代表核心已接受重复规则、覆盖、截断或版本。preview.basis 为 entry 或 root；all 使用 root。准备结果不进入数据库或传输协议。日期解析另导出 `resolvePreciseLocalTaskTime` 支持秒／毫秒；原分钟输入 `resolveLocalTaskTime` 兼容保留。

## 4. 查询能力

没有新增查询。使用 `schedule.calendar(input: CalendarQueryInput): Promise<Result<CalendarSnapshot>>`，参数、1–62 日窗口、默认类型、筛选、排序及空结果见 [F-C03](calendar-query.md)。该查询为本地只读；归档默认隐藏，includeArchived 显示的任务和日程允许来源接口已支持的改期。

all 使用 `calendarEvents.get({id})` 读取根，this／future 读回使用 `{id,occurrence}`；任务使用 `tasks.get({id})`。字段与找不到错误见 [F-C01](calendar-events.md)和 [F-C02](calendar-recurrence.md)。成功 future 可能替换未保存虚拟实例的选择器，旧 occurrence 读回可能返回 `CALENDAR_OCCURRENCE_NOT_FOUND`，应从最新 Schedule 获取新身份；这不会否定已成功的写入。已保存例外继续保留原选择器。

## 5. 操作能力

保存 ready.update：source=task 调用 `tasks.update(update): Promise<Result<Task>>`；source=event 调用 `calendarEvents.update(update): Promise<Result<CalendarEventWrite>>`。日程返回规范根和 cleanupPending，不直接返回被选实例。来源事务负责最终校验；两任务字段用同一次 update，禁止拆成两次写入补偿。

| 情形 | 保存语义 |
| --- | --- |
| 单角色任务 | 只改该字段；另一字段及状态不动，不新增计划早于截止约束 |
| 合并任务 | 明确 planned / due / both；各自保留仅日期／时刻粒度、原 zone、秒／毫秒 |
| 重复任务 current | 只调整当前期日期，后续完成仍沿旧模板推进 |
| 重复任务 series | 重设后续日期模板，保留已完成次数、ended 与完成状态；真实改期按原接口清除最近完成撤销 |
| 日程 this | 修改原 occurrence；移动后选择器不变 |
| 日程 future | 从原成员顺序切分，以选中实例为新模板；显式 time 也更新所选存活例外的时间，保留其身份和非时间覆盖 |
| 日程 all | 读取匹配版本根，以相同日差移动根模板；重设各段，保留既有单次时间覆盖，不承诺被抓例外到达目标格 |

其他例外、取消项、图片引用继续按 F-C02 保留／清理；本次规则修改没有显式 time 时也沿用旧语义。根 rule 为 null 而仍有例外时，all 仍可用，detached 的 future 不可用。

不自动旋转星期或月规则，until 和 truncatedBefore 不平移。规则未改必须省略 recurrenceRule；显式 count 是用户输入的新段总次数，不能把根总次数当剩余次数。规则生成使用当前核心 Mac 时区，与捕获的显示时区分开；不匹配时可修改规则与时间后一次保存，或改为 this。

update 不具备重放幂等性；旧 expectedRevision 会冲突。示例锁定一次提交，重复点击返回同一等待结果。已确认失败没有部分写入；OUTCOME_UNKNOWN 不能假设未保存。保存成功后刷新失败只影响展示，不得提示再次提交。

## 6. 状态与 UI 对应行为

`createCalendarReschedulingExample(clients, query, render?)` 为示例拥有的本地状态控制器。生产 UI 可以照此接线，不必保存该控制器对象到全局。

| phase | 意义／UI 行为 |
| --- | --- |
| idle | 无草稿；calendar 为 null、成功或读取失败的 Result |
| preparing | 计算或等待 all 根；取消／上下文变更使迟到响应无效 |
| draft | 检查 preparation：选择、编辑时间、noop、无效或 ready；仅 ready 能保存 |
| submitting | 禁止修改、取消和重复写入；离开页面不能撤销已提交请求 |
| rejected | 核心确认未保存，保留意图及捕获版本，可修正规则或选择后重新提交 |
| invalidated | 来源／上下文已变；保留意图，但不能 choose／submit，重新捕获快照后 begin |
| saved | 事务成功；readback／calendar 可失败，反馈“已保存，刷新失败”并仅重查 |
| reconciling | 冲突／未知写入后读回与刷新；仍锁定动作 |
| conflict / unknown | 保留写错误与读回结果；人工重新开始，不自动补 revision 或重放 |

`begin`、`choose` 返回 Promise<void>；`submit` 返回写 Result 或 undefined（不可提交）；`ready` 等待首次查询，`refresh` 重查，`whenIdle` 等待当前查询及随后接续查询，`setContext` 更新查询上下文，`cancel` 返回是否取消，`dispose` 取消订阅并停止渲染。保存期间 cancel 返回 false；setContext 可以换视图，但仍观察原写入结果。期间发生失效且最终已知拒绝时进入 invalidated，不重新开放旧草稿。

`choose({ eventScope: 'this' })` 清除此前 future／all 草稿中的规则修改，只保存本次时间。字段或范围改变会清除旧 DST 选择，修改钟点会清除该字段的重叠选择，均须重新确认。查询上下文按日期、时区、项目、归档与类型集合比较；对象字段顺序、类型顺序和显式默认值不使等价草稿失效。

示例复制输入和读取状态，外部修改不会改掉已捕获请求。组件卸载调用 dispose；重新进入重新订阅／查询，无持久未保存草稿。若预演拖动，正式视图只在确认成功后采用来源数据，失败恢复或标注未保存。

## 7. 事件与流

订阅 `schedule.subscribe(listener)` 在首次查询之前建立，返回取消函数；来源通知是提交后的失效提示，不回放。载荷沿用 ScheduleChangedEvent：task.changed(taskId, revision)、calendar-event.changed(eventId 为根, projectId, revision)、project.changed(projectId)、milestone.changed(milestoneId)、holidays.changed(year, reason)。

所有通知刷新日历，查询代次丢弃旧回复。明确其他任务、其他日程根或里程碑的通知保留当前草稿和选择；当前来源、关联项目、重复日程的节假日依赖使未提交草稿失效。日程通知不按根项目过滤实例。系统／显示时区、视图范围和筛选变化调用 setContext；恢复前台或重订阅时主动 refresh。对核心 Mac 时区改变的主动重查由宿主负责。

## 8. 错误与恢复

| 分类／code | 信息与副作用 | 恢复 |
| --- | --- | --- |
| 准备 VALIDATION_ERROR | issues 指向输入字段；无副作用 | 修改输入，重新计算 |
| needs-time | 正常准备结果，非业务写错误 | 重叠逐字段选择；不存在时编辑完整钟点；未解决不保存 |
| 来源 VALIDATION_ERROR | 不匹配首日／规则／结束边界等；整次拒绝 | 保留草稿，显式修正规则或 this |
| CONFLICT / CALENDAR_EVENT_CONFLICT | 原 revision 过期，未提交 | 重读来源和范围，再由用户开始新动作 |
| CALENDAR_RECURRENCE_CONFLICT / COVERAGE / DATE_RANGE | 冲突身份／缺失年度／日期问题，未提交 | 按 [F-C02](calendar-recurrence.md)修正；数据变化后重新捕获 |
| NOT_FOUND / CALENDAR_EVENT_NOT_FOUND / CALENDAR_OCCURRENCE_NOT_FOUND | 目标删除、取消或旧虚拟身份消失 | 重查范围；不把显示日期冒充 occurrence |
| CORE_UNAVAILABLE / STORAGE_UNAVAILABLE | 按 Result.writeOutcome 判断；已知未提交可保留草稿 | 恢复后重读，再明确提交 |
| OUTCOME_UNKNOWN | 提交结果未知，可能已经保存 | 读回版本和实际字段、刷新范围；值相同也不能证明本次请求成功，不自动重放 |
| cleanupPending | 业务已提交，文件清理待恢复 | 显示成功；不重做改期 |

示例使用错误码分支，不解析 message。核心／客户端的公共约定为返回 Result；自行注入的客户端也应遵守此约定。

## 9. 调用示例与 Mock 场景

运行 `npm run example:calendar-rescheduling`。完整程序默认创建共享 Mock，种入新 UUID 样例，然后演示双字段、已移动例外 future、周规则拒绝及显式修复。可传入 tasks 模式的 `window.reiPanel` 运行真实来源；这会创建示例记录，不是只读演示。正常应用启动不执行夹具。

下面可独立打包运行，导入路径以本文所在目录为基准：

```ts
import { createMockWorkspaceClient } from '../../../src/mocks/workspace';
import { runCalendarReschedulingExample } from '../../../src/examples/calendar-rescheduling-client';
await runCalendarReschedulingExample(createMockWorkspaceClient({ timeZone: () => 'UTC' }));
```

| 场景 | 入口／证据 | 预期 |
| --- | --- | --- |
| 混合日期、移动例外、周规则恢复 | createCalendarReschedulingFixtures、runCalendarReschedulingExample | 明确选择后一次保存，规则失败可修正 |
| DST 双字段／不存在时刻 | [纯计算](../../../tests/calendar-rescheduling.test.ts)、[流程测试](../../../tests/calendar-rescheduling-client.test.ts) | 独立解析，不写半成品；结束按时长 |
| 冲突／提交后丢回复 | 流程测试注入公开客户端 Result | 读回一次动作，不自动重放 |
| 迟到根／无关通知／视图切换 | 流程测试 gate、真实共享 Mock 事件 | 相关草稿失效，无关刷新保留选择 |
| 真实客户端 | [桌面脚本](../../../src/examples/calendar-recurrence-desktop-smoke.ts) | controller 经 sandboxed preload 更新任务，helper 草稿改日程 |

程序 finally 中 dispose；Mock 为内存工作区，退出即释放。真实样例记录由调用者管理，本功能不提供批量回滚。正文、图片的验证沿用来源 API，不拼内部聚合对象。

## 10. 跨模块影响

来源更新沿用 Tasks／CalendarEvents 修订、事务、通知。今日与日历、任务详情和独立日程列表需按通知重查。任务重复次数与完成推进沿用 [F-T05](todo-recurrence.md)；all／future 不改变 [F-C02](calendar-recurrence.md) 的其他例外规则。项目归档仅影响筛选，节假日更新可能改变工作日排期，Schedule 始终只读。没有迁移、依赖增加或图片文件格式变化。

## 11. 验证与验收

| 验收 | 覆盖 | 实际证明 |
| --- | --- | --- |
| AE1／R1、R3 | 跨天中间格、跨月、午夜结束 | 纯计算、三后端 parity、桌面 |
| AE2／R2、R7 | 混合双日期、单字段拆分、单 revision | 纯计算、客户端、三后端、真实 IPC |
| AE3／R4 | gap、fold、秒毫秒、时长、范围两端 | 纯计算及客户端；历史午夜回拨相交也有回归 |
| AE4／R5、R7 | 已移动例外 future 到目标、恰好一次、覆盖／图保留 | 纯引擎、SQLite reopen、三后端、开发／打包桌面 |
| AE5／R5 | all 用根差值，保留例外 | 纯计算及 detached 流程 |
| AE6／R8 | 规则拒绝整次回滚、显式规则修复 | 客户端、示例、三后端 |
| AE7／R6 | current／series 模板、count／ended／完成、undo | 客户端及既有来源回归 |
| AE8／R8 | 迟到根、原版本冲突、未知结果不重放 | 客户端、真实 Worker 与跨窗过期写 |

命令、数量、环境和审查结果集中在[报告](../calendar-rescheduling-core.md)，不把模拟输入测试当作正式拖动 UI 验收。

## 12. 已知限制与变更记录

正式手势、选择器、焦点／键盘／动效尚未实现或验收。准备时验证整份 CalendarSnapshot，尚未声称极密集长跨度快照的性能上限；来源规则、覆盖及版本以保存时为准。all／future 重设模板，并不逐项平移全部历史安排。实例身份可能在结构重设后改变，应重查使用。

| 日期／版本 | 变化 | UI 与迁移 |
| --- | --- | --- |
| 2026-10-20／CalendarRescheduling 0.1.0 | 新纯准备、完整精度解析及示例 | 可用同一 helper 接 Mock 或真实来源 |
| 2026-10-20／CalendarEvents 0.2.1 | 显式 future time 覆盖所选存活例外时间，保留非时间覆盖 | 原调用形状不变；所选实例现在实际到达提交时间 |
| 2026-10-20／应用 0.0.12 | 新增可运行示例、三后端与桌面证明 | schema 10 保持；无需迁移 |
