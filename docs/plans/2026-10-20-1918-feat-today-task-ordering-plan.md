---
title: Today Task Ordering Core - Plan
type: feat
date: 2026-10-20
artifact_contract: ce-unified-plan/v1
product_contract_source: ce-plan-bootstrap
execution: code
---

# Today Task Ordering Core - Plan

## Goal Capsule

- **Objective:** UI 开发者能够让用户安排今日待办的处理顺序，并在刷新、另一个窗口和应用重启后读到保存的顺序。
- **Means:** 独立排序状态、现有 Today 投影与带冲突检查的原子保存（KTD1–KTD4）。
- **Authority:** 用户同意继续 F-D03；TODAY-R3 和核心／UI 分工保持不变。尚未逐项确认的产品细节集中列为推荐假设 A1–A7，不能将其描述成用户原始需求。
- **Execution profile:** 本地核心交付，包含契约、Mock、SQLite、真实 IPC、可运行客户端示例和完整对接文档。
- **Stop conditions:** 如实现必须改变任务日期、完成／重复模型，或扩大为其他分组的排序，先指出与 R1、R2 的冲突。
- **Completion owner:** 核心执行者完成 U1–U6、验证、审查和本地提交；UI 开发者负责正式页面、拖动手势、键盘和动效。

---

## Product Contract

### Summary

为今日待办提供独立保存的手动顺序。
Today 查询返回最终展示顺序和排序版本，调用方提交完整排列后得到明确的保存、冲突或未知结果。

### Problem Frame

今日查询已能正确分组任务，但目前只按日期类型、时刻和任务 ID 排序。
用户希望按当天的处理安排调整顺序；仅在页面内重新排列，会在刷新或重启后丢失。
把顺序写入任务本身还会干扰任务修订及重复完成撤销，而排序没有修改这些内容的意图。

### Requirements

**Scope and preservation**

- R1. 支持 TODAY-R3 的今日待办手动排序，排序对象是当前 Today 快照的完整 `todayTasks` 集合。
- R2. 排序不修改计划／截止日期、完成状态、任务修订、更新时间、重复状态、最近完成撤销或子任务顺序；其他分组及其他页面的排序保持原行为。
- R3. 保存后的顺序可跨窗口和重启读取；上下文范围、默认顺序、新任务位置和暂时隐藏后的归位按推荐 A1–A4 明确实现。

**Save and recovery**

- R4. 一次排序原子保存；提交时重新检查排序版本与当前成员集合，旧排列不能覆盖新排序或遗漏新增成员。
- R5. 未提交的拖动预览和取消不写入；保存期间保留真实结果，冲突或结果未知不自动重放。
- R6. 查询返回同一读快照中的任务成员、展示顺序和排序版本；读取本身不插入或清理排序记录。
- R7. 成功保存后通知其他窗口重查；未改变顺序或明确失败时不产生排序修订和通知。

**Integration**

- R8. 提供浏览器可用契约、共享 Mock、真实客户端、可运行示例及十二节 UI 对接文档，明确正式 UI 未交付。
- R9. 通过追加迁移保留现有数据和行为；验证迁移、事务回滚、真实通信、跨窗口和重启，而非仅验证内存排列。

### Acceptance Examples

- AE1. **Covers R1–R3、R6.** 今日任务默认 A、B、C，保存 C、A、B 后，刷新、另一个窗口及重启都读到 C、A、B；三项任务的内容和修订均未改变。
- AE2. **Covers R3；A1、A2.** 已保存 C、A、B 后新建今日任务 D，显示 C、A、B、D。第二天使用独立上下文；没有第二天记录时按既有默认规则展示，不复制昨日顺序。
- AE3. **Covers R3；A3.** 已保存 A、B、C，B 完成或被归档而隐藏；把可见项改成 C、A 后，保存序列保留为 C、B、A。B 当天恢复并重新符合分组条件时显示 C、B、A。
- AE4. **Covers R2、R3；A4.** 重复任务 T 完成后仍因另一日期字段属于今日待办时保留原位置；若推进后移出，则隐藏。排序不会清除该任务的最近完成撤销，撤销后仍可按原来源规则恢复。
- AE5. **Covers R4.** 两窗口读取同一版本；第一窗口成功排序后，第二窗口的旧版本提交返回冲突且不改数据。若期间新增今日任务，漏掉该任务的旧排列同样拒绝，即使排序版本未变。
- AE6. **Covers R5.** 排序已提交但回复丢失，只重查原日期／时区；不自动补发保存。读到相同顺序不能证明这次请求成功，界面仍保留结果未知的提示。
- AE7. **Covers R5、R7.** 拖动期间切换日期、时区或来源发生变化，未提交草稿失效；同序提交没有写入和事件。已经提交后切换上下文，不得把原请求结果应用到新日期的列表。

### Scope Boundaries

正式首页、拖动手势、键盘操作、焦点和动画由 UI 工作者接入（COLLAB-R1–R3）。
本计划不修改旧任务、已完成、日程、里程碑、Todo 清单或子任务的排序。

#### Deferred to Follow-Up Work

- env、本地服务和 RSS／作品发售继续按已约定的后续阶段推进。
- 父任务删除目前没有公共操作；未来新增时再决定排序引用清理，不为本功能新增删除接口。

#### Considered and Not Built

- 不新增任务优先级字段或跨页面全局排名：它们会扩大 TODAY-R3，并可能改变其他查询。
- 不新增逐期任务身份、每日任务历史或首见时间：Today 仍投影当前来源状态，A2、A4 不需要这些数据。
- 不增加读时落库、自动继承昨日顺序、后台清理或排序重置接口：当前保存与恢复规则不依赖这些机制。
- 不增加自动合并、重试队列或 CRDT：本机单核心可用明确冲突与重新操作解决并发。

### Sources

需求依据为 `docs/modules/today.md` 的 TODAY-R3、R7、R8、R13，以及 `docs/engineering/core-ui-contract.md` 的 COLLAB-R1–R3。
已有查询与来源操作见 `docs/engineering/features/today-query.md`、`docs/engineering/features/today-actions.md`；F-D03 入口已预留在 `docs/engineering/feature-index.md`。

---

## Planning Contract

### Assumptions

以下为本计划提出的推荐方案，尚未由用户逐项选择；进入实施时以获接受的计划为准，并同步到今日模块文档。

- A1. **按日期和显示时区分别保存。** 排序上下文使用有效 date 与 timeZone 原字符串；不合并时区别名或大小写。跨日／换区切换到另一记录，不自动继承。调用方沿用已捕获的查询时区；API 与既有 Today 一样支持显式日期，不以宿主墙钟阻止查询或排序。
- A2. **已记录任务在前，未记录任务按默认规则接在后面。** 没有记录时完整沿用现有比较器。未记录任务之间仍按当前匹配字段的仅日期／具体时刻／ID 排序；不承诺首见或到达先后，直到一次实际手动排序将它们写入记录。
- A3. **暂时移出保留槽位。** 完成、归档、改期等来源操作只影响当前可见性，不清除排序记录；再次符合该上下文的 `todayTasks` 条件时恢复记录中的位置。对当前可见项排序时，隐藏项在保存序列中的槽位保持不变，语义如 AE3。
- A4. **顺序归属于任务 ID。** 同一天的重复推进、当前期修改或撤销沿用同一个任务位置，不使用 revision、scheduledDate 或 completedCount 伪造期次身份。另一天由 A1 决定。
- A5. **仅支持完整今日待办集合的排列。** 保存不接受筛选子集、跨分组拖动或插入其他来源；重复 ID／非法 UUID 属于输入错误，当前成员集合不符属于冲突。
- A6. **实际无变化不写入。** 先验证输入、排序版本和成员集合，再比较当前可见顺序。相同排列成功返回当前版本，但不创建记录、不补记未记录成员、不更新时间或发送事件。
- A7. **草稿与上下文绑定。** 任意 task.changed 或 project.changed 都可使未提交草稿失效，因为它们可能改变完整成员集合；同上下文排序事件也失效。其他日程、里程碑、节假日及其他排序上下文的事件不使排序草稿失效。刷新不得偷偷替换草稿版本或重放排列。

漏收事件后，前台恢复或主动刷新取得的同上下文成功快照，若与捕获值的排序修订、完整成员集合或成员任务／关联项目修订不同，也须按 A7 使草稿失效。
刷新失败只表示无法取得新证据，不能据此宣称原草稿已重新有效。

### Key Technical Decisions

- KTD1. **独立写入所有权，Schedule 保持只读。** 新增 `TodayOrderingClient`／`todayOrdering.reorder`，Today 快照增加 `taskOrder` 修订元数据。来源和展示仍由 Schedule 负责，排序不经过 Tasks.update，避免破坏 R2。对应 A1、R6、R8。
- KTD2. **一个上下文保存一条排序聚合。** 追加 `0011-today-ordering.sql`，以 date、time_zone 为复合主键，保存唯一任务 ID 数组 JSON 和正整数 revision；不存在记录时返回 revision 0。沿用 STRICT 表及运行时校验，排序 ID 不要求当前可见，不设会抹去隐藏槽位的级联删除。对应 A1–A4、R9。
- KTD3. **共享纯排序变换，复用来源分组。** SQLite 和 Mock 在既有 `projectToday` 分组及默认排序之后叠加排序；共享 helper 负责展示排列与保存序列合并，不复制任务资格判定。实际保存先按 A2 补入未记录的当前成员，再以用户排列填入可见槽位，其余槽位保留；读取不得改变数组或存储。对应 A2、A3、R6。
- KTD4. **同一写事务重新判断成员。** 通过现有 `ResourcePorts.transaction` 进入 BEGIN IMMEDIATE，同步重读 Today 与排序记录，检查 expectedRevision 和提交 ID 集合，按 A6 决定 no-op 或一次写入。调用 Schedule 的嵌套读使用同连接 savepoint，不嵌套第二个写事务，不跨 await。对应 R4、R7。
- KTD5. **独立冲突类型和可验证写回复。** 新增 `TODAY_ORDERING_CONFLICT`，包含上下文、预期／当前排序修订和 revision／membership 原因；已有 task-scoped CONFLICT 不改义。输入修订允许 0，写回复包含同一上下文、当前修订及可见 taskIds；客户端校验其与请求关联，实际保存修订加一、no-op 不变。传输中断或不可信回复沿用 OUTCOME_UNKNOWN，禁止当成未保存。对应 R4、R5。
- KTD6. **提交后广播排序失效。** 新增 `today-ordering.changed`，携带 date、timeZone、revision；由排序 owner 产生，通过现有 resource-event 和 Schedule 订阅到达 UI。修改 main 中默认落向 project-content 的路由，显式接入新事件。Calendar 改期示例对排序通知只刷新、不使草稿失效。对应 R7、A7。
- KTD7. **新状态进入既有 Mock 事务与通信边界。** Mock 排序 Map 参与克隆、回滚、夹具和事件批次；写回调内调用同步 Today 投影，不调用异步 public client。Worker、主进程、preload 和写客户端复用既有请求校验、调用方验证及不确定结果分类。对应 R8、R9。

存储整数达到安全上限时按现有修订保护拒绝，不能回绕。
成员检查只承诺保存时当前 ID 集合相同，不承诺来源从捕获以来从未变化；标题修改或成员离开后又返回不等同于排序冲突。
客户端的保守失效和核心的最终合法性检查承担不同责任（A7、KTD4）。

### High-Level Technical Design

组件关系：

```mermaid
flowchart TB
  UI[今日排序示例或正式 UI] --> Q[Schedule.today]
  UI --> W[TodayOrdering.reorder]
  Q --> P[既有 Today 分组]
  P --> H[共享纯排序变换]
  Q --> O[排序记录]
  W --> Q
  W --> H
  W --> O
  W --> E[提交后排序事件]
  E --> UI
```

保存协议：

```mermaid
sequenceDiagram
  participant UI as 调用方
  participant Core as 排序核心
  participant DB as SQLite
  UI->>Core: 上下文、捕获版本、完整排列
  Core->>DB: 开始写事务
  Core->>DB: 同连接读取来源与排序
  Core->>Core: 检查版本、成员、当前排列
  alt 冲突
    Core->>DB: 回滚
    Core-->>UI: 已知未提交的冲突
  else 无变化
    Core->>DB: 结束事务，不写记录
    Core-->>UI: 当前版本和顺序
  else 有变化
    Core->>DB: 更新排序并提交
    Core-->>UI: 写回复与排序失效事件
  end
```

客户端状态：

```mermaid
stateDiagram-v2
  [*] --> Reading
  Reading --> Ready: 快照成功
  Ready --> Draft: 本地排列
  Draft --> Ready: 取消
  Draft --> Invalidated: 来源或上下文改变
  Draft --> Saving: 明确保存
  Saving --> Saved: 写成功
  Saving --> Draft: 已知未提交且草稿仍有效
  Saving --> Invalidated: 已知拒绝且期间已失效
  Saving --> Reconciling: 冲突或结果未知
  Reconciling --> NeedsNewAction: 重查完成或失败
  Saved --> Reading: 刷新
  Invalidated --> Reading: 重新获取快照
```

历史上下文记录仅保存排列偏好；读取过去日期仍按当前任务状态分组，不是历史任务快照（A1）。
保存期间的取消等待或切换上下文不能撤销已发请求；客户端应观察原写结果，用请求代次阻止旧结果替换新列表（R5）。

### Research and Tradeoffs

- `src/core/schedule-projection.ts` 的 `projectToday` 已实现 TODAY-R13 及默认比较器；`tests/schedule-projection.test.ts` 覆盖匹配字段排序。排序只叠加到 todayTasks，其他分组输出作为回归基线。
- `src/core/task-recurrence.ts` 与 `src/core/task-store.ts` 表明重复任务复用 task.id；实际任务保存会增加修订并可能清除 undo。独立排序状态因此是 R2 所需边界。
- `src/core/task-subtasks.ts`、`tests/subtasks.test.ts` 有完整排列、no-op、事务和版本检查先例，但子任务父修订不能直接复用到 Today。
- `src/core/task-store.ts` 的 read／transaction 及已安装 better-sqlite3 事务实现支持 KTD4；[官方 transaction 文档](https://github.com/WiseLibs/better-sqlite3/blob/master/docs/api.md#transactionfunction---function)亦说明嵌套 savepoint 和同步回调边界。
- 复用完整 Today 读取意味着无关日程或节假日数据读取失败时，排序也可能明确失败。接受这一窄交付的耦合，保证拒绝发生在写入前；不另建容易漂移的资格查询。
- 整体 ID 数组适合既有完整快照和本机单写核心；按任务全局 rank 会丢失 A1 的上下文隔离，稀疏排名增加隐藏槽位和新成员合并规则而没有已证实收益，因此不采用。此选择可由已有模式和约束判断，无需并行实现多种存储方案。
- `src/contracts/task-dates.ts` 只校验、不规范化时区；A1 保持读、写、事件和 Mock 一致。时区别名统一不是本次隐含迁移。
- `src/contracts/task-wire.ts`、`src/main/app.ts`、`src/preload/index.ts` 和 `tests/fixtures/fault-worker.ts` 均有显式路由；只增加类型不会自动接通新操作与事件。

### Compatibility and Delivery

计划新增 TodayOrdering 0.1.0、Schedule 0.4.0 和 schema 11，应用更新为 0.0.13。
Tasks 与 CalendarEvents 不改变协议形状；不得仅因全库 schema 更新而虚增其版本。
Today 严格快照增加必有排序元数据，Schedule 事件联合增加一类，需同时更新所有消费者、Mock、示例、精确测试夹具及对接文档。
历史交付报告保留原版本；只修正当前入口文档的过期描述。

---

## Implementation Units

### U1. Ordering contract and shared transformation

**Goal:** 固化排序上下文、修订、输入／回复／事件和无副作用的排列变换。

**Requirements:** R1–R7；A1–A6；KTD1–KTD3、KTD5、KTD6。

**Dependencies:** 无。

**Files:** 新建 `src/contracts/today-ordering.ts`、`src/contracts/today-ordering-wire.ts`、`src/core/today-ordering.ts`、`tests/today-ordering-contract.test.ts`、`tests/today-ordering.test.ts`；修改 `src/contracts/schedule.ts`、`src/contracts/result.ts`、`src/core/schedule-projection.ts`、`tests/schedule-contract.test.ts`、`tests/schedule-projection.test.ts`、`scripts/test-contracts.mjs`。

**Approach:**

1. 定义 KTD1、KTD5、KTD6 的公共形状，保留现有错误的身份要求。
2. 实现 KTD3 的纯变换，统一读时叠加和写时隐藏槽位合并。
3. 为 Today 投影提供无记录默认元数据，更新严格快照夹具并注册浏览器打包。

**Patterns to follow:** `src/contracts/schedule.ts`、`src/contracts/result.ts`、`src/core/task-subtasks.ts`。

**Test scenarios:**

- Covers AE1、AE2。无记录与既有默认顺序一致；保存 ID 排前，未记录 ID 按默认次序接后。
- Covers AE3。隐藏 B 后重排 C、A，保存及恢复结果精确为 C、B、A；全部隐藏与空集合不丢原数组。
- 非法日期／时区、负数或非安全整数修订、重复 ID、非法 UUID、未知字段均拒绝。
- 修订 0、空排列和单项合法；纯变换不修改输入数组。
- 只改变 todayTasks 次序和排序元数据，其他分组、精确日期及来源字段不变。

**Verification:** 契约、纯变换和既有投影回归通过；浏览器入口不引入 SQLite、Node 或 IPC 依赖。

### U2. SQLite persistence and atomic ordering

**Goal:** 在真实存储中保存排序，并与当前成员和修订一致地提交。

**Requirements:** R2–R7、R9；A1–A6；KTD2–KTD5。

**Dependencies:** U1。

**Files:** 新建 `src/core/schema/0011-today-ordering.sql`、`src/core/today-ordering-store.ts`、`tests/today-ordering-store.test.ts`、`tests/today-ordering-schema.test.ts`；修改 `src/core/task-migrations.ts`、`src/core/task-store.ts`、`src/core/project-resource-ports.ts`、`src/core/schedule-store.ts`、`tests/schedule-store.test.ts`、`scripts/test-core.mjs`。

**Approach:**

1. 追加 KTD2 的迁移和排序 owner，接入现有端口及资源事件类型。
2. 把排序记录与来源放入同一 Today 读事务。
3. 按 KTD4 完成版本、成员、no-op、写标记、回滚和提交后通知；沿用安全修订上限及存储错误处理。

**Execution note:** 先用存储行为测试证明排序保存、隐藏恢复和失败整次不变，再接入公开通信。

**Patterns to follow:** `src/core/schema/0010-calendar-event-recurrence.sql`、`src/core/task-store.ts` 的 transaction、`tests/schedule-schema.test.ts`。

**Test scenarios:**

- Covers AE1、AE5。保存后关闭重开保持顺序；旧版本和成员变化分别返回排序冲突且原记录不变。
- Covers AE4。排序前后任务完整记录及 recurrence undo 不变，随后立即撤销完成仍成功。
- 读取未排序上下文不插行；同序提交不写记录、不增修订、不发事件。
- 日期、时区及有效别名字符串对应独立记录；跨日不复制排序。
- 在同一数据库的第二连接修改来源时，Today 成员、排序与版本仍来自一致快照。
- 新增、完成、子任务引发父完成、改期、归档／恢复后的完整集合校验及隐藏恢复均正确。
- 注入写失败、损坏排序 JSON／修订、修订上限和无关来源读取失败，不能出现部分更新或成功事件。
- schema 10 含真实任务、重复状态和附件引用的库升级到 11 后保留数据；新库、重复打开、历史 checksum、更新版本拒绝均遵循既有迁移规则。

**Verification:** 真实 SQLite 测试及迁移回归通过；schema 1–10 内容和 checksum 未改变。

### U3. Mock and public transport integration

**Goal:** UI 经共享 Mock 或真实 preload 调用同一排序契约，并收到可靠通知。

**Requirements:** R4–R9；KTD1、KTD5–KTD7。

**Dependencies:** U1、U2。

**Files:** 新建 `src/client/today-ordering-client.ts`、`tests/today-ordering-client.test.ts`、`tests/today-ordering-mock.test.ts`、`tests/today-ordering-integration.test.ts`；修改 `src/mocks/workspace.ts`、`src/contracts/task-wire.ts`、`src/contracts/desktop.ts`、`src/core/tasks-worker.ts`、`src/main/app.ts`、`src/preload/index.ts`、`src/examples/calendar-rescheduling-client.ts`、`tests/fixtures/fault-worker.ts`、`tests/schedule-client.test.ts`、`tests/schedule-mock.test.ts`、`tests/calendar-rescheduling-client.test.ts`、`scripts/test-contracts.mjs`、`scripts/test-core.mjs`。`src/main/task-core.ts` 仅在现有集中校验无法直接承接时最小调整。

**Approach:**

1. 新 Mock Map 接入 KTD7 的事务、夹具和克隆；共用 U1 变换和同步投影。
2. 串联 write operation、输入／回复关联校验、Worker 分发、主进程调用方校验和 preload 暴露。
3. 按 KTD6 路由新事件，更新现有 Schedule 消费者的穷举分支。
4. 故障 Worker 实际执行排序写入后再制造断连，避免测试走旧的 list 回退。

**Patterns to follow:** `src/client/milestones-client.ts`、`src/contracts/task-wire.ts`、`tests/schedule-integration.test.ts`。

**Test scenarios:**

- Mock 的排序、来源变化、冲突和 no-op 与真实语义一致；失败恢复完整 Map，结果和事件无可变引用泄漏。
- 畸形输入不调用传输；错上下文、错 ID 次序、错修订和畸形成功回复不能被接受为可信成功。
- Covers AE6。真实写入后超时、Worker 退出或回复损坏返回 OUTCOME_UNKNOWN；重启后可读到已提交排列，不自动重写。
- 来源事件继续驱动 Schedule；排序事件到达正确频道，不误投 project-content。
- 排序事件不使日历改期草稿失效；取消订阅后没有新回调。
- 相同输入经过不同 transport 边界使用同一错误形状；读取故障和写入不确定结果不混淆。

**Verification:** 浏览器契约／客户端测试、真实 Worker 集成及既有通信回归通过。

### U4. Executable client flow

**Goal:** UI 可照搬完整的本地排列、单次提交和失败恢复流程。

**Requirements:** R5、R8；A5–A7；KTD1、KTD5、KTD6。

**Dependencies:** U3。

**Files:** 新建 `src/examples/today-ordering-client.ts`、`src/mocks/today-ordering-fixtures.ts`、`tests/today-ordering-example.test.ts`、`scripts/today-ordering-example.mjs`；修改 `package.json`、`scripts/test-contracts.mjs`。

**Approach:**

1. 注入公开客户端，订阅后读取完整快照，捕获排序上下文、修订和完整成员。
2. 按 A7 管理可取消草稿与查询代次；预览只调整本地数组，提交锁定一次操作。
3. 区分已保存但刷新失败、已知拒绝、冲突和未知结果；恢复只查询，重新操作必须从新快照开始。

**Patterns to follow:** `src/examples/schedule-client.ts`、`src/examples/calendar-rescheduling-client.ts`。

**Test scenarios:**

- Covers AE1。同一示例可运行共享 Mock，实际更新调用一次，返回最终排序。
- Covers AE6。未提交的未知结果、实际提交但丢回复、读回失败都不自动重放。
- Covers AE7。取消和未改变排列零额外写入，连点只提交一次；迟到查询和旧上下文写回复不覆盖新列表。
- 草稿期间 task／project／同上下文排序变化使其失效；无关资源及其他排序上下文不会误伤。
- 漏收来源或排序事件后，主动刷新发现修订或成员改变仍使草稿失效；未变化的成功刷新不替换捕获基准。
- 保存中来源／上下文变化后若已知拒绝，旧草稿不能重新可编辑；若成功则保留成功事实。
- 保存成功而重查失败不显示“未保存”；dispose 后停止渲染和订阅，不误称取消了核心写入。

**Verification:** 示例脚本通过；测试断言调用次数、捕获版本和跨异步状态，而非只匹配内部方法。

### U5. Cross-layer and desktop proof

**Goal:** 证明排序、来源保留、冲突和重启行为在真实应用中一致。

**Requirements:** R2–R4、R7–R9。

**Dependencies:** U4。

**Files:** 新建 `tests/today-ordering-parity.test.ts`、`src/examples/today-ordering-desktop-smoke.ts`；按需扩展 `tests/fixtures/schedule-parity-worker.ts`；修改 `src/contracts/task-smoke.ts`、`src/renderer/index.tsx`、`scripts/desktop-smoke.mjs`、`scripts/test-core.mjs`。更新受新 schema 影响的明确版本断言。

**Approach:**

1. 对 Mock、SQLite 和真实 Worker 运行同一排序／来源场景。
2. 复用两窗口、两次完整进程启动的隔离桌面框架，通过公开 preload 操作。
3. 保留既有诊断夹具断言；新增场景以明确阶段握手，不以固定等待时间猜测另一窗口已刷新。

**Test scenarios:**

- Covers AE1–AE5。相同数据和操作在三个后端得到相同排序、版本、冲突和来源记录。
- 超过 200 个今日任务仍返回和保存完整排列，不出现隐式截断。
- driver 保存、observer 收到排序事件并读到新排列；observer 旧修订保存被拒绝。
- 重启后顺序及隐藏恢复行为保持，日期、完成状态、重复计数和附件引用与排序前一致。
- 新增及归档导致的成员变化在真实路径下拒绝旧完整排列；失败没有半保存。
- 开发与最终打包应用均完成两窗口／两次启动；正常用户数据不受测试影响。

**Verification:** 三后端一致性与开发／打包桌面证据均通过；实际环境、数量和限制记录到交付报告。

### U6. Handoff and version record

**Goal:** UI 工作者无需重新推导排序规则即可接入，交付状态可追溯。

**Requirements:** R1–R9；A1–A7。

**Dependencies:** U5。

**Files:** 新建 `docs/engineering/features/today-ordering.md`、`docs/engineering/today-ordering-core.md`、`docs/engineering/evidence/today-ordering-2026-10-20.json`；修改 `docs/engineering/features/today-query.md`、`docs/engineering/features/today-actions.md`、`docs/engineering/features/calendar-query.md`、`docs/engineering/feature-index.md`、`docs/modules/today.md`、`docs/requirements.md`、`README.md`、`package.json`、`package-lock.json`。证据文件日期使用实际验证日。

**Approach:**

1. 按 `docs/engineering/feature-handoff-template.md` 补齐字段、状态、事件、错误、调用顺序与恢复示例。
2. 同步已采用推荐边界及版本；明确新排序事件、未排序版本 0、隐藏槽位和无到达先后保证。
3. 记录实际验证、审查处理和限制，区分核心可联调与正式 UI 未实现。

**Test expectation:** 文档不新增测试；核对相对链接、版本、完整十二节及可运行代码片段。

**Verification:** 完整入口可发现；文档与最终契约、测试和打包产物一致。

---

## Verification Contract

| 检查 | 覆盖 | 完成信号 |
| --- | --- | --- |
| `npm run typecheck` | 新契约和所有穷举消费方 | 类型检查通过 |
| `npm run test:contracts` | 纯排序、Mock、客户端、示例与浏览器边界 | 新测试已注册且全量通过 |
| `npm run test:core` | SQLite、迁移、Worker、故障与 parity | 真实存储和通信场景通过 |
| `npm run test:task-schema` | 既有任务 schema 基础约束 | 既有检查通过；feature migration 另由 core 检查 |
| `npm run example:today-ordering` | 公开接口对接流程 | 保存、冲突和恢复示例通过 |
| `npm run test:desktop` | 跨窗口、来源保留及重启 | 开发版两窗口／两次启动通过 |
| `npm run package`、`npm run test:desktop:packaged` | 最终产物 | 最终代码构建的包通过同类证明 |

本计划不执行实现测试，也不继承上一阶段的测试数量作为本次证明。
代码简化与审查后有行为修复时，重跑受影响检查；最终包必须对应最终生产代码。

---

## Definition of Done

- R1–R9、A1–A7 和 AE1–AE7 均有对应实现或验证；U1–U6 无未决实现阻碍。
- 排序只改变排序聚合，任务字段、修订、重复撤销及其他分组行为保留。
- schema 11 可从现有库升级，历史迁移 checksum 不变；读路径无持久化副作用。
- Mock、真实客户端及最终开发／打包双窗口重启证明一致。
- 新契约、严格快照、错误、事件及所有路由同步，未知写结果不得自动重放。
- 对接文档完整，审查发现得到处理；正式 UI 与其他模块的未交付边界明确。
- 无死分支、未使用替代实现或实验残留；仅提交本轮所属变更。
