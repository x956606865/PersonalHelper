---
title: Calendar Event Recurrence - Plan
type: feat
date: 2026-10-20
artifact_contract: ce-unified-plan/v1
product_contract_source: project-module-requirements
execution: code
origin: docs/modules/calendar.md
---

# Calendar Event Recurrence - Plan

## Goal Capsule

- **Objective:** 用户能创建重复手动日程，在今日与日历中看到各次安排，并按仅本次、本次及以后或全部修改、删除。
- **Means:** 在现有日程聚合内保存系列分段及单次例外，按查询范围展开（KTD1、KTD2）。
- **Authority:** 用户本轮同意继续 F-C02，并将抉择委托给推荐方案；原有模块需求优先，本文补齐边界。推荐默认值集中列于 Assumptions，不冒充用户逐项确认。
- **Execution profile:** 原生实现流程；契约和纯引擎先确定，再按依赖并行接入 SQLite、Mock 与桌面链路。
- **Completion owner:** 本轮执行者负责实现、验证、审查、本地提交与前端交接；正式 UI 由既有前端工作继续。
- **Stop conditions:** 仅在无法保全已有用户数据或缺少无法从仓库取得的必要信息时停止；节假日缺失属于可表达的业务状态。

---

## Product Contract

### Summary

交付 F-C02 的可调用核心、共享 Mock、桌面验证入口和完整交接文档。
重复手动日程沿用独立日程的项目、Markdown、图片、时区显示和聚合查询能力。

### Problem Frame

现有日历只查询单个已保存的时间区间，无法表达多个重复实例或单次例外。
Todo 重复在完成时推进当前任务，其计次与历史语义不能直接用于会议、生日等手动日程。

### Requirements

**Rules and endings**

- R1. 支持日、周、月、年及正整数间隔，包含每周多个星期几、每月多个日期、每月第几个星期几和仅工作日规则（CALENDAR-R16、R19）。
- R2. 提供不结束、包含指定末日、指定实例总次数三种结束条件（CALENDAR-R17）。
- R3. 修改或删除提供仅本次、本次及以后、全部三种范围（CALENDAR-R18）。
- R4. 工作日依赖现有中国大陆节假日缓存，纳入补班、排除放假；缺失数据必须保持未知（CALENDAR-R19、HOLIDAY-R7）。

**Content and integration**

- R5. 全天、定时、跨日、项目关联、Markdown、图片及链接继续可用（CALENDAR-R2、R13—R15、R24—R28）。
- R6. 今日和日历显示范围内的重复实例，并按实例实际项目执行筛选与归档隐藏（CALENDAR-R5、R12、R21）。
- R7. 用户的单次修改保留独立身份；移动后仍可准确读取、编辑和删除该次。
- R8. SQLite、Worker/IPC 客户端和共享 Mock 的行为一致，旧的非重复日程可继续读取和编辑。
- R9. 提供可运行示例、真实桌面与打包验证，以及遵循现有十二节结构的前端交接。

### Acceptance Examples

- AE1. **Covers R1、R2:** 1 月 31 日起、每月 31 日、共三次的全天日程，生成 1 月、3 月、5 月三次；取消 3 月 31 日实例后，只剩 1 月 31 日与 5 月 31 日两个可见实例，不追加 7 月 31 日的替代实例。
- AE2. **Covers R3、R7:** 把 10 月 20 日的单次会议移到 11 月 2 日，11 月查询能找到它；后续操作仍使用原实例标识。
- AE3. **Covers R5、R6:** 每日重复的三天全天日程在同一天可有三个相交实例，不因同一系列 ID 被去重。
- AE4. **Covers R4:** 只查询日程、不显示节假日装饰时，补班周六仍能生成；缺失计次所需的历史年度时返回覆盖不足，不能给出伪确定末次。
- AE5. **Covers R3、R7:** 修改全部标题后，单独改过标题的实例保留其标题，其他实例采用新标题；规则变化使已修改实例不再属于新规则时，保留为独立例外。
- AE6. **Covers R3、R5:** 删除本次及以后只删除该原定位置后的安排；一个较早实例即使被移到未来也不因此删除。

### Scope Boundaries

本轮不增加个人外部日历、ICS 交换、通知、邀请、多人协作或 Todo 的新重复能力。
不引入新的日期依赖、后台物化任务或永久冻结未编辑实例历史的机制；查询本身能确定默认排期，现有需求未要求保存每次虚拟展开结果。

### Deferred to Follow-Up Work

正式月/日视图、拖动改期、今日排序及后续 env、服务、RSS 模块继续按各自功能阶段推进。

---

## Planning Contract

### Assumptions

以下为依据用户授权采用的推荐默认值；不是用户逐条确认的需求。

- A1. 周从周一开始；缺失的月日期、第五个星期几和非闰年的 2 月 29 日跳过，不挤到月底。首次日期须匹配已知规则；工作日数据未知时允许保存待解析规则，返回覆盖状态。
- A2. 次数按有效原定位置计算，包含首次、取消和移动的实例；无效月日期不消耗次数。末日约束原定开始日期，不截断跨日结束时间。
- A3. 自动生成使用当前 Mac 时区的原始民用日期/钟点模板，独立于查询显示时区；已保存的首次与单次修改时刻不被重新换算。未编辑的虚拟历史也随当前 Mac 上下文重新投影。
- A4. 自动生成采用 Temporal `compatible`：缺口向后调整、重复时刻取较早值；显式输入继续使用现有缺口拒绝/重叠选择。定时重复保留实际经过时长，全天保留包含末日的民用日期跨度。
- A5. “全部”编辑针对根模板，必须先读取不带实例选择器的根日程；其请求不得同时携带实例。“本次及以后”针对选中实例的原定位置，不能以移动后的时间决定边界。
- A6. 仅改内容的未来分段保持原规则相位和计次基准。重新设置未来时间或规则时，从新起点生成，未明确修改结束次数则继承尚未消耗的次数；明确给出的次数从新段开始计算。
- A7. 元数据编辑保留单次显式字段。改变规则时，按仍存在的原定日期重新绑定例外，不按序号错配；不再匹配的已修改实例保留快照，取消项永不变成可见例外。
- A8. 取消整个系列的重复后，根模板成为一次安排，已修改的其他实例仍保留；未来取消重复则保留此前安排、选中位置的一次安排及相关已修改例外。独立例外可仅本次或全部处理，没有可定义的未来序列时拒绝未来范围。
- A9. 图片池继续每个根日程最多 50 张，各段/例外保存图片可见集合；从某范围移除只影响该范围，最后一个引用消失后才清理文件。预览、导出、定位保持根图片池权限，不引入实例级访问控制。
- A10. 工作日间隔表示每 N 个确认工作日。间隔大于一或次数结束需要可信的前缀计数；未知前缀后不猜测相位或末次。年度缓存修正会重算未编辑排期，并保留显式例外。
- A11. 多个旧例外映射到同一新位置时，整次结构编辑返回包含原实例标识的冲突，不任意合并；实际时间重叠仍然允许。结构性全部重设覆盖此前未来分段的模板差异，保留单次显式修改；删除范围则删除受影响修改，不把它们再次保留为可见例外。

### Key Technical Decisions

- KTD1. **稳定根聚合。** 沿用 `calendar_events` 的 ID、修订和图片所有权；新增 schema 10 的系列 JSON 状态表及项目引用 FK 表。现有 `calendar_event_images.asset_id` 全局唯一且所有者不可变，克隆根行会破坏资产生命周期；因此不采用复制日程/文件的分段方案。相关模型已有充分本地证据，不需要竞争原型。
- KTD2. **纯函数负责规则与转移。** 新建浏览器可用的日历重复模块，SQLite 与 Mock 共用展开、定位及范围变更算法；不复用 Todo 的完成推进模型。复用 Temporal、现有假日分类和最终日程相交逻辑。
- KTD3. **身份与当前归属分开。** 实例外部身份由段 ID 与原定日期构成；例外保留不可变原始身份，并可绑定到新段的位置。未来分段迁移绑定，不改已保存例外的外部身份；每个活动位置最多一个绑定。无法绑定的修改有快照，取消仅有墓碑。依据 [RFC 5545 3.8.4.4](https://www.rfc-editor.org/rfc/rfc5545#section-3.8.4.4) 的原位置身份原则，按 A7 处理本地范围编辑。
- KTD4. **明确 API 目标。** 扩展现有 create/get/update/delete/importImage 输入，而非增加并行的第二套日程客户端。根查询返回根模板；带实例选择器的查询返回有效内容、根修订和实例元数据。系列写操作显式携带范围，普通日程旧调用保持兼容；完整内部状态不进入 Schedule 摘要（A5）。
- KTD5. **读取先展开再筛选。** 普通日程继续使用已有 SQL 时间条件；系列候选不能被根时间/项目提前排除。收集其有效项目、生成与查询相交的实例，再交给共享投影筛选；独立收集移入范围的例外。条目键包含实例身份和显示日，今日按实例身份去重。
- KTD6. **覆盖是结果的一部分。** Schedule 返回日程重复覆盖信息，与节假日装饰是否开启无关；定位/变更若依赖未知工作日前缀，返回带缺失年度的类型化错误且不写入。读取不刷新网络、不改变修订；`holidays.changed` 让现有订阅重新查询（R4、A10）。
- KTD7. **有界日期算法。** 以原始周期直接定位查询附近；日/周使用算术序号，月/年按日历周期计数，工作日采用已缓存年度的复用分类。跨日实例按跨度向前取候选，最后使用现有相交判定。支持日期仍为 0001—9999，不静默截断有效结果；越界返回明确状态。间隔与次数沿用现有契约量级 10,000 与 1,000,000。
- KTD8. **时间策略沿用本地默认。** 采用 A3、A4；[Temporal 0.5.1](https://github.com/js-temporal/temporal-polyfill/blob/v0.5.1/CHANGELOG.md) 支持所需 API。RFC 的生成缺口跳过与本地待办 `compatible` 不同，本功能明确采用后者，不宣称完整 RFC/ICS 兼容。用 [Instant](https://tc39.es/proposal-temporal/docs/instant.html) 加经过时长，避免分别消歧首尾后出现零/负时长。
- KTD9. **事务与图片发布。** 状态、根内容、项目引用、有效图片引用、修订和提交后事件在一个事务内更新。导入范围贯穿检查、暂存、发布，继续使用 `AttachmentCoordinator`；冲突时不把文件发布到错误的实例。无变化不增加修订，任何真实变化仅增加一次。

### High-Level Technical Design

组件关系（KTD1、KTD2）：

```mermaid
flowchart TB
  Client[Typed calendar and schedule clients] --> Worker[Worker services]
  Worker --> Store[SQLite root and recurrence state]
  Store --> Engine[Pure recurrence engine]
  Mock[Shared Mock workspace] --> Engine
  Engine --> Holiday[Cached holiday classifier]
```

读取数据流（KTD5、KTD6）：

```mermaid
flowchart TB
  Candidates[Ordinary rows and series candidates] --> Expand[Resolve nominal slots and overrides]
  Expand --> Effective[Effective time and project]
  Effective --> Projection[Existing day overlap and filters]
  Projection --> Snapshot[Entries plus recurrence coverage]
```

写入协议（KTD9）：

```mermaid
sequenceDiagram
  participant C as Client
  participant S as Store transaction
  participant E as Pure transition
  C->>S: Target and expected root revision
  S->>E: Current state and validated dependencies
  E-->>S: New root, state and references
  S->>S: Save once and commit
  S-->>C: Canonical root result
  S-->>C: Root invalidation after commit
```

范围选择（A5—A8）：

```mermaid
flowchart TB
  Target{Scope} -->|all| Root[Load root template]
  Target -->|this| Instance[Resolve original identity]
  Target -->|future| Bound{Active sequence exists?}
  Bound -->|yes| Split[Split at nominal boundary]
  Bound -->|no| Error[Typed scope error]
```

例外状态（KTD3）：

```mermaid
stateDiagram-v2
  [*] --> Virtual
  Virtual --> BoundOverride: edit this
  Virtual --> Canceled: delete this
  BoundOverride --> Detached: rule removes slot
  BoundOverride --> BoundOverride: rebind after split
  Detached --> Canceled: delete this
```

图片生命周期（A9、KTD9）：

```mermaid
flowchart TB
  Selected[Selected local image] --> Staged[Staged copy]
  Staged --> Publish{Revision and target still valid?}
  Publish -->|yes| Ready[Root owned; selected views reference]
  Publish -->|no| Cleanup[Existing orphan cleanup]
  Ready --> Removed{Any retained view references?}
  Removed -->|no| Cleanup
  Removed -->|yes| Ready
```

API 使用关系（方向性语法；KTD4）：

```text
create: root fields + optional recurrence rule
get/list root: canonical template, no unbounded expansion
get instance: root ID + immutable occurrence reference
update/delete/import: expected root revision + all OR this/future reference
calendar/today: bounded date query -> effective occurrence summaries + coverage
```

### System-Wide Impact

CalendarEvents 与 Schedule 输出版本升级；旧非重复输入的兼容性在契约测试中保留。
两道 wire 校验、主进程图片导入映射、预览协议、Worker 注入、Mock 回滚快照和浏览器导出均需覆盖。
项目 FK 引用来自所有保留段及例外，不能只看根项目。
旧迁移校验和保持不变。

### Risks and Dependencies

跨度非常长的密集重复可能返回大量真正相交实例；不以静默限量掩盖结果，重点验证直接定位和远年查询。
动态系统时区和节假日修正会影响未编辑虚拟排期；其边界按 A3、A10 在交接中说明。
图片清理与未来分段最容易造成用户数据丢失，必须通过跨段共享、仅本次移除、最后引用清理和发布冲突测试。

---

## Implementation Units

### U1. Contracts and pure recurrence model

**Goal:** 建立可由核心及 Mock 共用的规则、实例与范围转移语义。

**Requirements:** R1—R4、R7；A1—A8、A10；KTD2—KTD4、KTD7、KTD8。

**Dependencies:** 无。

**Files:** `src/contracts/calendar-events.ts`, `src/contracts/calendar-event-recurrence.ts`, `src/contracts/result.ts`, `src/core/calendar-event-recurrence.ts`, `src/core/holiday-projection.ts`, `tests/calendar-event-recurrence.test.ts`, `tests/calendar-event-contract.test.ts`, `scripts/test-contracts.mjs`。

**Approach:**

1. 定义规则、选择器、覆盖和错误，保留非重复默认值。
2. 实现日期候选、计次、时间物化、例外身份与分段转移。
3. 复用假日单日分类，并保持公共假日查询行为。

**Patterns:** `task-recurrence.ts` 的原始模板与周期定位；`task-dates.ts` 的输入/显示分工。

**Test scenarios:**

- Covers AE1：31 日、2 月 29 日、第五/最后星期几、多个选择器和三种结束条件。
- 两周一三五在周三分段，未修改规则时下周仍为空，次数不重置。
- Covers AE2、AE5：移动身份稳定，内容修改保留字段，规则删除位置后只保留修改、不复活取消。
- 不同 Mac/显示时区、纽约缺口和重叠、Lord Howe 非整小时、Apia 跳日、跨日经过时长及日期边界。
- 已知补班、缺失历史年度、12 月次年依赖及远年查询，不发生逐日扫描整个系列年龄。

**Verification:** 纯算法在浏览器 bundle 内可运行；输入错误不产生状态，所有已规定边界有行为断言。

### U2. Persistent series and scoped images

**Goal:** 可靠保存系列与例外，并保全跨段共享图片。

**Requirements:** R3、R5、R7、R8；A9；KTD1、KTD9。

**Dependencies:** U1 契约和转移接口。

**Files:** `src/core/schema/0010-calendar-event-recurrence.sql`, `src/core/task-migrations.ts`, `src/core/calendar-event-store.ts`, `src/core/calendar-event-ports.ts`, `src/core/calendar-event-images.ts`, `src/core/task-store.ts`, `tests/calendar-event-recurrence-store.test.ts`, `tests/calendar-event-images.test.ts`, `tests/calendar-event-schema.test.ts`, `scripts/test-core.mjs`。

**Approach:**

1. 新增状态及项目引用存储，迁移既有数据不改变旧日程。
2. 将转移结果映射为一次事务和根事件。
3. 图片导入携带目标，移除时计算所有保留视图的引用。

**Patterns:** 现有资源端口、根修订保护、附件协调器与提交后事件。

**Test scenarios:**

- schema 9 升级、重复打开、旧迁移校验和与 FK 拒绝无效引用。
- 过期修订、无变化写入、未来分段中途失败的完整回滚。
- Covers AE6：移动跨过边界不改变删除归属。
- 同图在历史段/未来段/单次例外间共享，逐次移除不提前删除；最后引用清理。
- 文件复制期间另一窗口改系列，发布失败且不泄漏可见图片。
- 多个旧段的例外映射到同一新位置时，冲突不改变任何段、图片或修订。

**Verification:** 重启后系列、例外、项目与图片一致；写入失败不发变更事件。

### U3. Aggregation and Mock parity

**Goal:** 让今日、日历和离线前端 Mock 展示相同的重复安排。

**Requirements:** R4、R6—R8；KTD5、KTD6。

**Dependencies:** U1；运行时集成依赖 U2。

**Files:** `src/contracts/schedule.ts`, `src/core/schedule-store.ts`, `src/core/schedule-projection.ts`, `src/mocks/workspace.ts`, `src/mocks/calendar-event-recurrence-fixtures.ts`, `tests/calendar-event-recurrence-parity.test.ts`, `tests/schedule-parity.test.ts`, `tests/schedule-store.test.ts`, `scripts/test-core.mjs`, `scripts/test-contracts.mjs`。

**Approach:**

1. 输入系列候选及所有有效项目，展开后执行已有投影。
2. 扩展条目身份和覆盖元数据，假日装饰与计算依赖分离。
3. 将系列 Map 纳入 Mock 回滚与 fixture 校验，共用纯引擎。

**Patterns:** 共享 workspace、既有 schedule parity 场景及克隆/提交后通知。

**Test scenarios:**

- Covers AE2、AE3：移入/移出窗口、跨日重叠、同根多实例同日。
- 根关联归档项目但单次关联活动项目，按实际项目显示；反向场景隐藏。
- Covers AE4：隐藏假日装饰不影响工作日依赖，覆盖不足不伪装完整。
- 缓存更新后重新查询改变排期但根修订不变。
- 相同脚本运行 SQLite/Worker 与 Mock，结果及错误一致。

**Verification:** 三个入口产出相同实例身份与内容，现有非重复聚合测试继续通过。

### U4. Runtime delivery and runnable proof

**Goal:** 将新能力贯通真实桌面客户端并提供前端可运行示例。

**Requirements:** R8、R9；KTD4、KTD9。

**Dependencies:** U1—U3。

**Files:** `src/contracts/calendar-events-wire.ts`, `src/contracts/schedule-wire.ts`, `src/contracts/task-wire.ts`, `src/client/calendar-events-client.ts`, `src/preload/index.ts`, `src/main/task-notes-host.ts`, `src/core/tasks-worker.ts`, `src/examples/calendar-recurrence-client.ts`, `src/examples/calendar-recurrence-desktop-smoke.ts`, `src/renderer/index.tsx`, `scripts/calendar-recurrence-example.mjs`, `scripts/desktop-smoke.mjs`, `tests/calendar-event-host.test.ts`, `tests/calendar-event-integration.test.ts`, `package.json`。

**Approach:**

1. 贯通输入、输出校验和图片目标转发，保留未知写入结果语义。
2. 提供 Mock 示例及两窗口冲突/刷新/重启桌面场景。
3. 升级本次版本并验证开发和打包资源。

**Test scenarios:**

- 合法但错误实例的回复、损坏回复和丢失写入回复不得被当成成功或安全重试。
- 图片导入目标穿过主进程至 Worker，当前窗口和第二窗口刷新一致。
- 创建周重复、单次移动、未来分段、刷新假日、退出重启后结果一致。

**Verification:** 开发与打包各完成两窗口、两次进程启动；浏览器示例无需 Node/Electron 可运行。

### U5. Review, evidence and frontend handoff

**Goal:** 交付可核查结果和足够直接接 UI 的文档。

**Requirements:** R9。

**Dependencies:** U1—U4。

**Files:** `docs/engineering/features/calendar-recurrence.md`, `docs/engineering/calendar-event-recurrence-core.md`, `docs/engineering/evidence/`, `docs/engineering/feature-index.md`, `docs/engineering/features/calendar-events.md`, `docs/engineering/features/calendar-query.md`, `docs/engineering/features/today-query.md`, `docs/engineering/core-architecture.md`, `docs/engineering/data-storage.md`, `docs/modules/calendar.md`, `docs/modules/platform.md`, `docs/requirements.md`, `README.md`。

**Approach:** 记录已验证能力、版本、错误恢复、范围选择、图片行为和未编辑虚拟时刻边界；修复审查发现并保存证据。

**Test expectation:** 不额外为文档写测试；核对十二节、链接、示例编译与实际报告一致。

**Verification:** 正式 UI 工作者可据文档完成范围选择、读取与提交，无需猜测根/实例或未知覆盖语义。

---

## Verification Contract

| Gate | Command / proof | Expected outcome |
| --- | --- | --- |
| Types | `npm run typecheck` | 所有客户端和示例类型一致 |
| Pure contracts | `npm run test:contracts` | 规则、边界校验、Mock 与浏览器 bundle 通过 |
| Core | `npm run test:core` | 新重复测试及既有 SQLite/Worker/资产测试通过 |
| Migration | `npm run test:task-schema` | 既有结构及 schema 10 升级验证通过 |
| Example | 新增 recurrence example 命令 | 可运行的明确行为断言 |
| Development desktop | `npm run test:desktop` | 两窗口、两次启动的新旧场景通过 |
| Packaged desktop | `npm run package` 后 `npm run test:desktop:packaged` | 实际打包产物验证通过 |
| Review and handoff | 简化、代码审查、十二节/链接/示例核查 | 无未处理的必要修改，证据不夸大覆盖 |

新增测试必须登记到显式测试入口，不能仅创建文件而未执行。
先做与新增行为相关的验证，最终运行上述整合门禁；通过后仅在变更或未解决问题需要时重跑。

---

## Definition of Done

所有 U-ID 的可观察结果与 R1—R9 均已覆盖，迁移能保全原有数据。
核心、Mock、IPC、桌面与文档的语义一致，所有采用默认值有明确交接。
必要审查问题已修复并验证，实验代码和放弃方案已移除。
本地提交清晰、工作区无未解释变更；没有配置远端时不声称已发布 PR。

## Execution record

- U1 完成：规则、实例身份、纯展开/转移及假日计数；提交 8fc6f03、e25d91f。
- U2 完成：schema 10、事务、项目引用和范围图片；提交 11b1bde。
- U3 完成：Schedule 0.3.0、实际项目筛选、Mock 和三入口一致性；提交 d5bf1e5。
- U4 完成：回复关联、导入 target、示例和开发/打包双窗口两次启动；提交 828d99d、3ce7306。
- U5 完成：十二节交接、相关文档、审查回执及六项修复归档；155 契约 / 250 核心、迁移、示例、开发与打包桌面验证通过。

实现冻结后明确了 KTD4 的响应语义：update/importImage 统一返回规范根模板及根 revision，选中实例由 get 或重查 Schedule 取得；范围删除的确认本身不判断根是否消失；future 覆盖全部剩余安排且无存活例外时也删除根。该选择避免未来分段重编号时返回语义不明确。代码与交接已统一。U4 的通信子单元只依赖已提交 U1，因文件互斥可与 U2/U3 并行；实际桌面证明在三者整合后执行。

审查后补齐：未来删除保存独立 truncatedBefore 边界（即使只剩独立例外），后续结构编辑不扩展它；新起点越过该边界拒绝，另建日程承载新排期。读取返回可选 truncatedBefore 供 UI 明示；工作日转移依赖统一计算包含移动后的有效日期与新规则计数前缀。
