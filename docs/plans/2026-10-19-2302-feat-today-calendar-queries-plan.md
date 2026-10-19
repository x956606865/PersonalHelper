---
title: Today and Calendar Queries - Plan
type: feat
date: 2026-10-19
artifact_contract: ce-unified-plan/v1
product_contract_source: module-requirements
execution: code
---

# Today and Calendar Queries - Plan

## Goal Capsule

- **Objective:** UI 开发者可以直接展示一致的今日分组和日历条目，并从条目调用既有编辑操作。
- **Means:** 共享投影规则与单次事务快照（KTD1、KTD2）。
- **Authority:** 用户已确认规则、本文 Product Contract、Planning Contract、单元说明依次约束实施。
- **Execution:** 核心、Mock、示例和完整对接文档由核心开发者交付；正式 UI、交互与动效由其他开发者负责。
- **Stop conditions:** 若现有数据无法表达已确认行为，先报告具体冲突；不暗改产品规则。
- **Delivery:** 完成 U1–U5，运行 Verification Contract，提交验证后的改动。

---

## Product Contract

### Summary

提供 F-D01 今日聚合、F-C03 日历来源聚合的首批核心接口，并为 F-D02 直接编辑给出既有操作接线说明。
数据来源为当前已有的父任务、手动日程和项目里程碑。

### Problem Frame

各来源已提供 CRUD，但 UI 仍需自行判断日期相交、去重、完成保留及归档隐藏，容易在不同页面得到相互矛盾的结果。
现有列表还具有不同的筛选和分页方式，不能作为一致的跨来源快照。

### Requirements

**Calendar**

- R1. 按包含首尾的民用日期范围返回日历条目，具体时刻根据查询 IANA 时区归日；仅日期值不随时区移动。依据 CALENDAR-R6–R10、R20、R24、R25。
- R2. 同一父任务的计划和截止在同一显示日期时只占一条，同时保留两个角色及原始 TaskDate；不同日期各占一条。
- R3. 日程在所占每一天显示，全天含末日，定时时段为起点包含、终点不包含；当天结束后仍保留到当地当天结束。
- R4. 日历支持日程／任务／里程碑类型和全部项目／单项目／无项目筛选，默认隐藏归档项目，显式开关可包含归档内容。
- R5. 有目标日期的里程碑在目标日显示，保留达成状态；无目标日期不产生条目。
- R6. 普通已完成父任务仍在原日期显示。重复任务只投影当前记录，包括结束的当前记录，不生成未来期次或历史副本。

**Today**

- R7. 今日快照包含今日日程、今日待办、未完成旧任务、今日已完成和里程碑五个独立集合；每个父任务最多进入其中一个任务集合。
- R8. 未完成任务任一显示日期为当天时进入今日待办；否则任一日期早于当天时进入旧任务。当天较早时刻不算旧任务。
- R9. 任意入口在查询日完成的普通非重复父任务进入今日已完成，即使无日期或日期在未来；再次查询次日时不再保留。撤销完成后按 R8 重新分组。
- R10. 目标日为当天的里程碑始终显示，包含提前达成者；目标日已过时，仅未达成或查询日达成者显示。无目标日和未来目标不因今天达成而进入今日；撤销后按目标日期重判。
- R11. 今日始终隐藏归档项目的全部内容，优先于当天完成和达成保留规则。取消归档后按当前日期和原记录重新判断。

**Handoff and consistency**

- R12. 聚合结果为只读投影，保留来源身份和修订号以调用现有 Tasks、CalendarEvents、Milestones 客户端；读取不写日期、状态、修订或历史。
- R13. 真实 SQLite、Worker／preload 客户端和共享 Mock 遵守同一契约与业务规则；返还所有匹配条目，不静默截断。
- R14. 提供完整字段、排序、错误、刷新、跨入口操作、Mock 场景和可执行示例，明确尚未交付的 UI 与来源。

### Key Decisions

- **午夜结束不占次日。** Governs R3. (session-settled: user-directed — chosen over including the midnight end date: user selected end-exclusive timed occupancy.)
- **今日待办优先。** Governs R8. (session-settled: user-directed — chosen over overdue-first grouping: user selected one appearance in today's tasks.)
- **所有入口的普通父任务完成都收集。** Governs R9. (session-settled: user-directed — chosen over Today-only origin or date eligibility: user selected completion-date collection.)
- **里程碑保留按目标日期判断。** Governs R10. (session-settled: user-directed — chosen over collecting every milestone achieved today: user selected target-today plus overdue-achieved-today behavior.)

### Acceptance Examples

- AE1. Covers R2. 上海当天 09:00 计划与仅日期当天截止生成一条任务条目，roles 同时包含计划和截止，两个原字段不丢失。
- AE2. Covers R3. 10 月 19 日 23:00 到 20 日 00:00 的定时日程只占 19 日；全天 19–20 日占两日。
- AE3. Covers R8. 昨天计划、今天截止的未完成任务只在今日待办；今天 09:00 截止在今天 17:00 查询仍在今日待办。
- AE4. Covers R9. 无日期任务经 Todo 完成后进入当天已完成；撤销后从今日页移出，但任务保留。
- AE5. Covers R10. 昨天提前达成、今天目标的里程碑今天显示；昨天目标、今天达成的里程碑今天显示、明天隐藏。
- AE6. Covers R11. 项目归档后所有今日集合移除其内容；日历默认隐藏但 includeArchived 可以显示。

### Scope Boundaries

本轮交付上述核心查询与直接编辑的接口复用，不建立新的聚合写接口。

**Deferred to Follow-Up Work**

- 正式今日／日历 UI、默认首页、分区布局、折叠、虚拟滚动和动效。
- F-D03 手动排序的持久化，以及 F-C04 拖动改期和合并条目的交互选择。
- 重复手动日程、RSS 作品发售、节假日与调休来源接入。

**Considered and not built**

- 聚合分页、快照令牌和结果数量截断：本地工作台本轮采用完整轻量快照，避免跨页状态不一致；实际规模出现响应或内存瓶颈时再设计分页契约。
- 新的完成入口记录、重复期次历史和聚合缓存：现有时间字段足够表达规则，缓存会增加失效状态。
- 新的持久化聚合事件：现有来源变更已能通知重新查询。

### Sources

`docs/modules/today.md`、`docs/modules/calendar.md`、`docs/modules/todo.md`、`docs/modules/projects.md`、`docs/engineering/core-ui-contract.md`。

---

## Planning Contract

### Key Technical Decisions

- KTD1. **一个 ScheduleClient，两种查询。** Calendar 接收显式起止日期与时区，日期范围最多 62 天以覆盖月份网格；Today 接收显式日期与时区。请求不依赖执行机器的隐式日期，结果回显上下文。宽于 62 天的日历调用可分窗，匹配记录数不设上限。R1、R7、R13。
- KTD2. **同一次 SQLite 读取事务取三个来源。** 新 ScheduleStore 使用 TaskStore 提供的 ResourcePorts.read，直接读取轻量列和最少关联。浏览器安全的纯投影模块同时供 Store 与 Mock 使用。R12、R13。
- KTD3. **不加载详情。** Task 摘要携带原计划／截止、完成状态、当前重复状态与可撤销标记，不带子任务、列表或备注；Milestone 摘要不带关联任务列表；Event 摘要复用现有类型，不带正文图片。项目展示字段由同次读取提供。R12、R14。
- KTD4. **条目键由来源和显示日期确定。** 日历条目含 kind、date、来源摘要和项目摘要；同源跨日为多个条目。任务 roles 精确表明本显示日期承载的原字段。Today 任务保存独立来源摘要。R2、R7、R12。
- KTD5. **定义可重复的默认顺序。** 日历按日期、全天／仅日期在前、当天可见实际时刻、类型和来源 ID 排序；同日任务使用两个角色中的最早排序时刻。Today 日程沿用日历顺序，今日待办按当日匹配字段，旧任务按最早过期字段，已完成按完成时刻倒序，里程碑按目标日与 ID。此默认顺序不实现 F-D03。R14。
- KTD6. **使用现有日期工具，不按 24 小时推算一天。** 计算本地日界和相交时保留 DST 的 23／25 小时差异，跨年限时不输出非法民用日期；实际跳过的当地日期不承载定时事项，但仅日期内容仍按民用日期显示。R1、R3。
- KTD7. **复用四种失效事件。** Schedule.subscribe 汇合 task.changed、project.changed、calendar-event.changed、milestone.changed，不按新归属过滤。订阅先于查询，UI 使用请求代次丢弃晚到结果，并在日期／时区变化、恢复前台和事件后重查。R13、R14。
- KTD8. **轻量候选查询与针对性索引。** SQL 先筛日期、状态和归档候选，再投影；索引只覆盖实际候选谓词，并通过查询计划验证。若添加索引，新增 schema 8，不改既有迁移字节。R13。

### High-Level Technical Design

```mermaid
flowchart TB
  UI[UI / runnable example] --> Client[ScheduleClient]
  Client --> Preload[Validated preload IPC]
  Preload --> Worker[TaskCore / Worker]
  Worker --> Store[ScheduleStore read transaction]
  Store --> Sources[Tasks / Events / Milestones / Projects]
  Sources --> Projection[Pure schedule projection]
  Mock[Shared Mock workspace] --> Projection
  Projection --> Snapshot[Today sections / Calendar entries]
```

```mermaid
flowchart TB
  T[Task candidate] --> Archive{Project archived?}
  Archive -->|yes| Hidden[Hidden from Today]
  Archive -->|no| Completed{Completed?}
  Completed -->|yes| Ordinary{Ordinary and completed on query date?}
  Ordinary -->|yes| Done[Today completed]
  Ordinary -->|no| Hidden
  Completed -->|no| Today{Any date is query date?}
  Today -->|yes| Open[Today tasks]
  Today -->|no| Old{Any date before query date?}
  Old -->|yes| Overdue[Overdue tasks]
  Old -->|no| Hidden
```

### System-Wide Impact

新增只读协议需加入 task-wire 操作、结果验证和中断分类，否则超时会被误判成写入结果未知。
项目归档或改名不会更新来源修订号，因此刷新必须订阅项目变化。
索引迁移只改善读取，不变更现有数据和写行为。

### Assumptions

Today 的 date 是调用者当前民用日期；允许测试指定日期，但这是按当前记录计算的视图，不是历史快照。
采用完整轻量结果适合本轮本地工作台；不声称已验证任意数据量的性能。
现有三种来源均已有本地日期和读事务模式，本轮不新增第三方库或外部服务。

---

## Implementation Units

### U1. Query contract and pure projection

**Goal:** 固定查询协议与可复用日期分组，供真实核心和 Mock 接入。
**Requirements:** R1–R14；Key Decisions governing R3、R8、R9、R10。
**Dependencies:** 无。
**Files:** `src/contracts/schedule.ts`、`src/contracts/schedule-wire.ts`、`src/core/schedule-projection.ts`、`tests/schedule-contract.test.ts`、`tests/schedule-projection.test.ts`、`scripts/test-contracts.mjs`。
**Approach:** 按 KTD1、KTD3–KTD6 定义严格输入输出和投影，复用现有 TaskDate、CalendarEventSummary、Project 与错误契约。
**Patterns:** `src/contracts/calendar-events.ts`、`src/contracts/task-dates.ts`、`src/core/task-recurrence.ts`。
**Execution note:** 先写边界行为测试并观察缺失功能的失败，再实现纯投影。
**Test scenarios:**

1. AE1–AE6 的输入对应精确条目、集合和保留字段。
2. 上海／洛杉矶跨日显示、夏令时前进和回退、午夜结束、仅日期保持不动。
3. 只投影当前重复任务，结束重复任务不进入普通已完成集合。
4. 空范围结果、非法日期／时区／类型／未知字段、范围倒置和超过 62 天拒绝。
5. 多年日程只展开查询窗口；0001／9999 年边缘与跳过的当地日期不溢出。
6. 相同输入顺序打乱后仍有稳定键和顺序，原始来源对象不被修改。

**Verification:** 浏览器 bundle 和契约／投影测试通过，真实核心无需重新实现归日逻辑。

### U2. SQLite snapshot queries

**Goal:** 以一致事务返回真实持久化数据的聚合结果。
**Requirements:** R1–R13。
**Dependencies:** U1。
**Files:** `src/core/schedule-store.ts`、`src/core/task-store.ts`、`src/core/task-migrations.ts`、`src/core/schema/0008-schedule-indexes.sql`、`tests/schedule-store.test.ts`、`tests/schedule-schema.test.ts`。
**Approach:** 按 KTD2、KTD8 查询必要字段，避免详情 hydration；先验证指定项目存在，再应用归档和类型条件。索引以实际 SQL 查询计划为准。
**Patterns:** CalendarEventStore.list 的摘要列；ResourcePorts.read 的事务；现有 migration checksum 管理。
**Test scenarios:**

1. 真实库创建三种来源后查询，改日期／完成／达成／归档后结果符合 AE1–AE6。
2. 无项目过滤没有里程碑；不存在项目返回 PROJECT_NOT_FOUND，已有归档项目默认返回空。
3. 超过 200 条匹配数据全部返回，长正文和大量子记录不进入投影。
4. 重启后结果保留；schema 7 数据升级仍可写读，重复运行迁移安全。
5. 查询不改变源修订或产生事件，关闭数据库后返回稳定只读错误。
6. Date/instant 候选过滤在 DST、极限年份和跨午夜仍与纯投影结果一致。

**Verification:** Electron SQLite 下的 Store／迁移测试通过，查询计划和样本规模证据记录在报告。

### U3. Shared Mock and executable example

**Goal:** UI 能用同一工作区联调来源编辑与聚合刷新。
**Requirements:** R7–R14。
**Dependencies:** U1。
**Files:** `src/mocks/workspace.ts`、`src/mocks/schedule-fixtures.ts`、`src/examples/schedule-client.ts`、`scripts/schedule-example.mjs`、`tests/schedule-mock.test.ts`。
**Approach:** 从共享 Maps 生成 KTD3 摘要，复用投影；保持失败注入、延迟、深克隆和四类通知语义。示例走既有写接口，展示查询和清理。
**Patterns:** `src/mocks/calendar-event-fixtures.ts`、`src/examples/calendar-events-client.ts`。
**Test scenarios:**

1. 每个来源通过公开客户端编辑后聚合立即反映。
2. 项目移动、归档／恢复、改名触发失效；取消订阅后不再收到通知。
3. 返回值修改不污染 Mock；先校验再失败注入，慢查询有可处理的结果。
4. 示例验证空数据、混合来源、错误恢复和订阅清理。

**Verification:** 独立 Mock 测试和浏览器 bundle 通过，可执行示例运行成功。

### U4. Desktop transport and parity

**Goal:** renderer 经真实 preload 调用同一 ScheduleClient。
**Requirements:** R12–R14。
**Dependencies:** U1、U2、U3。
**Files:** `src/client/schedule-client.ts`、`src/contracts/task-wire.ts`、`src/contracts/desktop.ts`、`src/core/tasks-worker.ts`、`src/preload/index.ts`、`src/main/app.ts`、`tests/schedule-integration.test.ts`、`tests/schedule-parity.test.ts`、`tests/fixtures/fault-worker.ts`、`scripts/test-core.mjs`、`scripts/test-contracts.mjs`、`package.json`。
**Approach:** 复用固定 IPC 路由和验证，按 KTD7 汇合已有事件；两个操作明确属于只读。为 Mock／Worker 运行同一行为矩阵。
**Patterns:** MilestonesClient、task-wire 的 validateCoreReply、Calendar 真实适配器 parity。
**Test scenarios:**

1. 三来源投影和全部筛选在 Mock／Worker 返回等价业务内容。
2. 输入与输出畸形、超时、Worker 退出均返回只读失败，不出现 OUTCOME_UNKNOWN。
3. 事件处理者抛错不阻止其他订阅者，清理解除全部来源监听。
4. 真实任务重复完成推进后新日期立即反映，旧期次不残留。

**Verification:** 完整 contract／core 套件、typecheck 和 build 通过。

### U5. Desktop smoke and UI handoff

**Goal:** 交付可验证、可独立接入的核心功能。
**Requirements:** R14。
**Dependencies:** U4。
**Files:** `src/examples/schedule-desktop-smoke.ts`、`src/contracts/task-smoke.ts`、`src/renderer/index.tsx`、`scripts/desktop-smoke.mjs`、`docs/engineering/features/today-query.md`、`docs/engineering/features/calendar-query.md`、`docs/engineering/schedule-queries-core.md`、`docs/engineering/evidence/schedule-queries-2026-10-19.json`、`docs/engineering/feature-index.md`、`docs/engineering/core-ui-contract.md`、`docs/modules/today.md`、`docs/modules/calendar.md`、`docs/modules/todo.md`、`README.md`；更新受影响旧对接说明。
**Approach:** 开发壳只用于真实桥接验证；文档按既有完整模板记录字段、排序、刷新、操作复用和未交付项，同步用户决策。
**Test scenarios:**

1. 真实桌面创建来源，聚合读取、完成刷新、跨窗口通知、重启后结果可见。
2. 开发构建与打包构建走同一 preload API，结果不依赖 Mock。
3. 文档所有方法和字段与当前契约一致，示例成功执行，功能索引区分核心可联调与 UI 未实现。

**Verification:** 开发和打包 smoke 有实际通过证据，文档中的能力与结果可追溯。

---

## Verification Contract

- U1／U3：`npm run test:contracts`，覆盖浏览器可导入和行为测试。
- U2／U4：`npm run test:core`、`npm run test:task-schema`，使用 Electron 对应的 SQLite ABI。
- 集成：`npm run typecheck`、`npm run build`、`npm run example:schedule`。
- U5：`npm run test:desktop`、`npm run package`、`npm run test:desktop:packaged`。
- 质量：完成有界简化与代码审查，修复实际发现的回归；只在变更、失败或未解决问题需要时重复验证。

---

## Definition of Done

U1 的规则由独立期望值验证；U2 的真实持久化结果完整且只读；U3 与 U4 具有来源写操作到聚合的跨层一致性；U5 交付完整对接和真实桌面证据。
所有适用验证通过，已确认业务规则已写回模块文档，正式 UI 与后续来源仍明确标记未交付。
移除放弃方案的代码与临时产物，只提交本轮改动，工作区保持可继续开发。

---

## Implementation Record

2026-10-20：U1–U5 实现和本地验证已完成。完整结果、性能限制与证据见[聚合交付记录](../engineering/schedule-queries-core.md)。

| 单元 | 状态与实际结果 |
| --- | --- |
| U1 | 完成：严格查询契约、日期投影、稳定顺序；独立边界断言通过 |
| U2 | 完成：单次读取事务、轻量 SQL 候选、八个 schema 8 索引；迁移和查询计划已验证 |
| U3 | 完成：共享 Mock、混合夹具、订阅先于读取的生命周期示例；失败、延迟和初始失效测试通过 |
| U4 | 完成：Worker／主进程／preload 的只读路由与四类通知；跨层行为、读取中断和重启测试通过 |
| U5 | 完成：今日、日历、直接编辑三份文档；五段文档示例类型检查通过；开发／打包双窗口与两次启动通过 |

R1–R6 由日期投影、Store 与跨层测试覆盖；R7–R11 由五组分类和来源操作测试覆盖；R12–R13 由只读事务、无详情载荷、完整结果、Mock／Worker 行为和故障测试覆盖；R14 由三份对接文档、可运行示例及真实桌面检查覆盖。

Verification Contract 已运行：typecheck、61 项契约、212 项核心、7 组任务 schema、示例、构建与打包通过。第一次核心运行的一个旧故障读取时限失败及无代码变更重跑结果已如实记录。两轮简化与 ce-code-review 已完成（status: complete，run_id: 20261020-000518-98faea1a）。审查 #1／#2 已在 b526d68 修复并重跑相关完整验证，没有遗留可执行发现。完整回执、处置和最终桌面结果见交付报告。

最终核对：R1–R14、U1–U5 与 Definition of Done 均已满足；历史午夜回拨使用实际区间投影，parity 使用固定时钟。正式 UI 和扩展来源仍属于已定义后续范围。
