# F-D03 今日待办手动排序

更新日期：2026-10-20。

## 1. 交付状态与入口

| 项目 | 内容 |
| --- | --- |
| 文档／核心状态 | 核心已实现；验证与审查记录见[交付报告](../today-ordering-core.md) |
| UI 状态 | 正式 Today 页面、拖动手势、键盘、焦点和动效未实现 |
| 契约／版本 | TodayOrdering 0.1.0、Schedule 0.4.0；应用 0.0.13、schema 11；Tasks 保持 0.6.0 |
| 需求 | [TODAY-R3](../../modules/today.md)；已采用的细节见该文档“排序规则” |
| 核心 | [排序变换](../../../src/core/today-ordering.ts)、[SQLite owner](../../../src/core/today-ordering-store.ts)、[Today 查询](../../../src/core/schedule-store.ts) |
| 公共类型／客户端 | [契约](../../../src/contracts/today-ordering.ts)、[客户端](../../../src/client/today-ordering-client.ts)；`window.reiPanel.todayOrdering`，mode 为 tasks |
| Mock／夹具 | [共享工作区](../../../src/mocks/workspace.ts)、[样例任务](../../../src/mocks/today-ordering-fixtures.ts) |
| 完整流程 | [客户端示例](../../../src/examples/today-ordering-client.ts)，`npm run example:today-ordering` |
| 分工 | Codex 提供核心、可运行流程和对接说明；UI 开发者负责正式交互 |

## 2. 功能目的与范围

用户安排今日待办的处理次序；刷新、其他窗口和重启均能读取保存的顺序。仅调整完整 `todayTasks`，不改任务日期、完成状态、修订、更新时间、重复计数、最近完成撤销或子任务顺序。日程、旧任务、已完成任务、里程碑及 Todo／日历排序保留原规则。

进入页面 → 先订阅再读取完整 Today → 开始排序时捕获快照 → 本地预览 → 提交一次完整排列 → 按真实结果刷新。取消未提交预览没有写入。提交后离开页面不撤销核心操作。

实施计划中的 A1–A7 已作为本功能边界采用：按日期和时区原字符串隔离，隐藏项保留槽位，新成员接在已记录成员后，完整集合校验，同序不写入，草稿保守失效。这些是经计划采用的具体方案，原始 TODAY-R3 只要求调整展示顺序且不改日期。

## 3. 数据对象与字段

所有对象严格校验，未知字段拒绝；不接受 null 或隐式日期／时区。修订使用 JavaScript 安全整数。

| 对象／字段 | 类型及必填规则 | 含义 |
| --- | --- | --- |
| 查询上下文 `date` | 必填 `YYYY-MM-DD`，0001–9999 的真实民用日期 | 显示日，不是 UTC 午夜或历史状态快照 |
| 查询上下文 `timeZone` | 必填有效 IANA 时区字符串 | 使用查询捕获的原字符串；`UTC` 与 `Etc/UTC`、有效的大小写别名分别存储 |
| `TodaySnapshot.taskOrder.revision` | 必有 `{revision:number}`，0 至 MAX_SAFE_INTEGER | 0 表示从未保存该上下文；不是任务 revision |
| `ReorderTodayTasksInput.expectedRevision` | 必填非负安全整数 | 从完整快照捕获的排序修订 |
| `ReorderTodayTasksInput.taskIds` | 必填唯一 UUID 数组，允许空数组，无分页数量上限 | 当前全部 `todayTasks` 的目标顺序；不能提交筛选子集、其他分组或重复 ID |
| `TodayOrderingResult` | `{date,timeZone,revision,taskIds}` | 同上下文、当前排序修订及本次请求的完整可见排列；不暴露隐藏 ID |
| `TodayOrderingChangedEvent` | `{type:'today-ordering.changed',date,timeZone,revision}` | revision 为正整数；无任务修订、原因或完整数组 |

排序身份只有 `task.id`，同一天的重复推进和撤销沿用该 ID；不能拼接任务修订、日期或计数伪造期次身份。排序 API 没有标题、文件、附件和可清空字段；`[]` 只有在当前今日待办为空时合法。

## 4. 查询能力

```ts
import type { ScheduleClient, TodaySnapshot } from '../../../src/contracts/schedule';
// schedule: ScheduleClient，来自共享 Mock 或真实桥接。
const reply = await schedule.today({ date: '2026-10-20', timeZone: 'Asia/Taipei' });
if (reply.ok) console.log(reply.value.todayTasks, reply.value.taskOrder.revision);
```

签名为 `schedule.today(input: TodayQueryInput): Promise<Result<TodaySnapshot>>`。完整分组、日期边界与字段见 [F-D01](today-query.md)。无项目筛选、分页或 200 条截断；空结果仍返回排序元数据。

核心在同一读事务中读取来源、项目、节假日和排序记录。先按既有规则分组，再叠加当前上下文的排列：

1. 保存记录中当前可见的任务按记录次序排在前面。
2. 没有被记录的当前成员按原默认比较器接在后面：当日匹配字段仅日期优先，再按具体时刻和 ID。没有首见／到达先后保证。
3. 完成、改期、项目归档等让任务隐藏时，记录保留；再次符合此日的 `todayTasks` 时恢复原槽位。

例如记录 A、B、C，B 隐藏后把可见项排为 C、A，保存后完整记录为 C、B、A；B 恢复显示 C、B、A。新加入但未手动保存的 D 可见于尾部，读取和同序提交都不会补记 D。跨日或换时区不复制旧顺序。

查询不插入、不清理记录、不更新来源、不联网。历史日期仍使用当前来源状态，不能还原历史任务版本。

## 5. 操作能力

`todayOrdering.reorder(input: ReorderTodayTasksInput): Promise<Result<TodayOrderingResult>>`

| 项目 | 行为 |
| --- | --- |
| 前置条件 | 捕获成功、完整 Today 快照及其上下文／排序版本；排序仅包含该集合 |
| 校验顺序 | 输入格式 → 同一写事务重读 Today 与记录 → 排序修订 → 完整成员集合 → 当前顺序 |
| 实际变化 | 原子替换可见槽位，隐藏槽位不动；新成员先补入末尾；排序修订加一，提交后发事件 |
| 同序 | 在版本及成员校验后成功返回当前修订；不创建记录、不补记新成员、不增修订、不发事件 |
| 过期输入 | 旧修订即使排列相同也冲突；缺少新增成员或包含已隐藏成员同样冲突 |
| 重复调用 | 不是可盲目重试的请求；成功实际写后使用旧修订会冲突。UI 锁定一次提交 |
| 失败 | 已知拒绝整次不变；传输中断或不可信回复可能已经提交，返回 OUTCOME_UNKNOWN |
| 取消 | 本地预览可取消；已经发出的写入没有取消接口，取消等待／卸载不回滚 |

只检查保存瞬间的 ID 集合和排序版本。期间改标题、成员离开后返回，不必导致核心排序冲突；UI 的更保守失效规则见下一节。排序依赖完整 Today 读取，无关日程／节假日存储损坏也可能导致写前拒绝。安全修订达到上限时，真实变化拒绝为存储错误，同序仍可成功。

## 6. 状态与 UI 对应行为

示例状态完全由调用方维护；`loading` 表示当前查询，`snapshot` 属于当前页面上下文，`captured/input/write/readback` 属于捕获的排序动作。

| 状态／触发 | 后续状态与 UI 行为 |
| --- | --- |
| 首次读取／空集合 | 加载后显示数据或空态；成功快照才能 `begin()` |
| `draft`／`preview(ids)` | 只改本地排列；非法或不完整数组返回 false |
| 刷新中 `loading` | 暂停提交，`submit()` 返回 undefined 且不写入；等刷新结束核对基准后再操作 |
| 取消／未改变排列提交 | 回到 idle；无排序写入 |
| `submitting` | 禁用再次开始、预览、取消；重复 `submit()` 共用在途结果 |
| 成功 | saved；保留已保存事实并读回。重查失败仍显示保存成功与刷新失败 |
| 已知普通拒绝 | 未失效时 rejected，可修正再提交；保存中已失效则 invalidated |
| 排序冲突／未知结果 | reconciling 后 conflict／unknown；只查询原上下文，不重放；必须从新快照显式开始新动作 |
| 草稿外部变化 | invalidated；保留原基准用于说明，禁止继续提交 |
| 换日期／时区 | 旧草稿失效；查询使用代次丢弃迟到回复。旧写回复只能更新原动作结果，不能覆盖新页面列表 |
| 卸载 | dispose 取消订阅及后续渲染；在途核心写入仍可能成功 |

任何 task.changed、project.changed，或同上下文 today-ordering.changed 都使可编辑草稿失效。其他资源及其他排序上下文通知只刷新。主动刷新若发现排序修订、完整成员集合、成员任务或关联项目修订变化，也失效；即使刷新与普通保存拒绝同时完成，也不能恢复旧草稿的可编辑状态。成功且未变化的刷新不替换捕获基准，结束后可继续提交；刷新失败不能使旧草稿重新有效。

拖动预览可以立即显示；持久化成功不能乐观假定。即使未知结果读回恰好相同的排列，也不能证明该请求成功，仍保留 unknown。

## 7. 事件与流

`schedule.subscribe(listener)` 返回取消函数；没有独立的 `todayOrdering.subscribe`。

| 事件 | 时机／作用 | 接入 |
| --- | --- | --- |
| today-ordering.changed | 实际排序写入提交后；仅对应 date＋timeZone | 重查匹配的 Today；当前草稿按第 6 节失效 |
| task.changed／project.changed | 来源可能改变成员或展示 | 重查；可编辑排序草稿保守失效 |
| calendar-event.changed／milestone.changed／holidays.changed | 刷新其他 Today 内容 | 不直接使排序草稿失效；成功刷新仍核对基准 |

先订阅再查询；不保证写回复先于事件，没有事件回放或全局序号。重复／并发刷新用查询代次合并结果。恢复前台、日期／时区切换、漏事件后主动重查。取消订阅后不再收到新回调。日历改期示例会响应排序事件刷新，但不因此丢弃其改期草稿。

## 8. 错误与恢复

| code | 信息与副作用 | 恢复 |
| --- | --- | --- |
| VALIDATION_ERROR | `issues[{field,message}]`；格式、重复 ID、非法日期／时区、未知字段；not_committed | 修正输入，仍需有效基准 |
| TODAY_ORDERING_CONFLICT | `date,timeZone,expectedRevision,currentRevision,reason:'revision'|'membership'`；not_committed，无部分保存 | 查询该上下文，展示变化，再开始新排序 |
| STORAGE_UNAVAILABLE | 读取／写入／损坏记录／修订上限；正常回滚时 not_committed | 恢复存储后重查；不能把旧快照当作当前 |
| CORE_UNAVAILABLE | 请求未能交给核心时 not_committed；查询中断也是此类读取错误 | 重查后开始新动作 |
| OUTCOME_UNKNOWN | 请求发出后超时、退出、错误回复，或无法确认写事务结果；writeOutcome:unknown | 只重查原日期／时区；禁止自动重试或声称未保存 |

客户端还核对写回复与请求的上下文、完整 ID 次序和允许的修订；不可信的“成功”按 OUTCOME_UNKNOWN 处理。按 code／writeOutcome 分支，不解析中文 message。

## 9. 调用示例与 Mock 场景

以下代码可作为仓库内 TypeScript 入口打包运行；更完整的固定场景由 `npm run example:today-ordering` 执行：

```ts
import { createMockWorkspaceClient } from '../../../src/mocks/workspace';
import { createTodayOrderingFixtures, todayOrderingExampleContext } from '../../../src/mocks/today-ordering-fixtures';
import { createTodayOrderingExample } from '../../../src/examples/today-ordering-client';

const clients = createMockWorkspaceClient();
await createTodayOrderingFixtures(clients);
const view = createTodayOrderingExample(clients, todayOrderingExampleContext, console.log);
try {
  await view.ready;
  const state = view.getState();
  if (state.snapshot?.ok && state.snapshot.value.todayTasks.length > 1 && view.begin()) {
    view.preview(state.snapshot.value.todayTasks.map(entry => entry.task.id).reverse());
    await view.submit(); // 内部保存一次并读回；失败结果保留在 getState().write
  }
} finally {
  view.dispose();
}
```

真实环境先判断 `window.reiPanel.mode === 'tasks'`，将桥接对象传给 controller；不调用样例任务创建函数来初始化用户页面。

| 场景 | Mock／测试入口 | 期望 |
| --- | --- | --- |
| 空、混合、新成员 | 共享工作区及 `createTodayOrderingFixtures` | 无排序记录为 revision 0，新成员接在记录后 |
| 已保存且含隐藏项 | `initialTodayOrders:[{date,timeZone,revision,taskIds}]` | fixture 保存完整隐藏序列；revision 必须正数；同上下文夹具不得重复 |
| 延迟／取消／双击 | `latencyMs`、controller 的 preview/cancel/submit | 预览不写，提交仅一次 |
| 已知存储失败 | 可变 options.failure | not_committed；移除 failure 后主动刷新 |
| 冲突 | 其他客户端先排序或新增任务后提交旧输入 | revision 或 membership 冲突 |
| 未知结果 | [示例测试](../../../tests/today-ordering-example.test.ts)包装写客户端；[真实故障测试](../../../tests/today-ordering-integration.test.ts) | 未提交与已提交丢回复都不重发 |

Mock 输入、夹具、结果与事件克隆隔离；排序 Map 参与现有事务回滚。`refresh()` 重新查询，`whenIdle()` 等当前查询稳定；`begin()` 不更新来源，失败返回 false；`setContext()` 切换上下文，`dispose()` 结束 UI 生命周期。

## 10. 跨模块影响

任务来源操作仍遵循 [F-D02](today-actions.md)和 [F-T05](todo-recurrence.md)。排序不触发 task.changed，也不清除重复完成撤销。重复推进后仍匹配今日的任务保留位置；离开时隐藏，撤销回来后恢复。

Calendar 快照、Todo 清单、子任务、已完成组和旧任务组不套用今日排序。Schedule 仍只读；独立 TodayOrdering 拥有写入。前端必须同步更新 Schedule 严格快照夹具和事件联合分支。RSS／发售来源尚未接入本集合。

## 11. 验证与验收

| 用例 | 需求 | 实际验证 |
| --- | --- | --- |
| 保存、重查、跨窗口和重启 | TODAY-R3／R1–R3 | SQLite、Worker、双窗口两次启动；见报告 |
| 隐藏槽位、恢复、新成员和时区隔离 | R3、A1–A4 | 纯函数、存储、Mock、parity、桌面场景 |
| 完整 251 项排列 | R1、A5 | Mock／SQLite／Worker 同一场景完整对比，无分页截断 |
| 任务与附件／重复撤销不变 | R2 | 完整来源比较、真实附件引用、排序后成功撤销最近完成 |
| 版本、成员冲突、no-op、失败回滚 | R4、R6、R7 | 同一事务、触发器故障、双连接快照和迁移验证 |
| 迟到结果、取消、未知结果、刷新失败 | R5、A7 | controller 行为与真实写入后超时／退出／损坏回复 |

完整命令、环境、数量和证据路径以[交付报告](../today-ordering-core.md)及[证据](../evidence/today-ordering-2026-10-20.json)为准。正式 UI 的拖动、键盘、焦点、可访问性和动效尚未验收。

## 12. 已知限制与变更记录

历史偏好不是历史任务快照。排序记录不会在读取时清理；没有排序重置、自动合并、后台重试或跨日继承接口。完整列表及完整 Today 来源读取已验证 251 项，不据此承诺无限规模性能。父任务删除未来交付时需另行定义清理策略。

| 日期／版本 | 变化 | UI 影响／迁移 |
| --- | --- | --- |
| 2026-10-20／TodayOrdering 0.1.0、Schedule 0.4.0、应用 0.0.13 | 新增独立排序、必有 taskOrder、排序事件与冲突类型 | 更新严格快照、事件联合及错误分支；schema 11 自动追加表，schema 1–10 checksum 不变，原任务和附件保留 |
