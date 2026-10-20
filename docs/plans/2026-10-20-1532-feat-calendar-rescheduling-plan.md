---
title: Calendar Rescheduling Core - Plan
type: feat
date: 2026-10-20
artifact_contract: ce-unified-plan/v1
product_contract_source: ce-plan-bootstrap
execution: code
---

# Calendar Rescheduling Core - Plan

## Goal Capsule

- **Objective:** UI 开发者能够接入可靠的日历拖动改期，让任务或日程按用户选择保存到目标日期，并明确显示未保存、冲突和保存结果不确定的状态。
- **Means:** 共享改期草稿计算、既有来源写接口及选中重复例外的窄修正（KTD1、KTD3）。
- **Authority:** 用户同意继续 F-C04，沿用此前“抉择项按推荐方案”的授权；模块已确认需求优先于本计划。新增推荐边界集中在 Assumptions，不冒充用户逐项确认。
- **Execution profile:** 本地核心交付，包含浏览器可用契约、Mock／真实客户端示例、持久化验证和 UI 对接文档。正式页面、拖动手势和动效由 UI 开发者接入。
- **Stop conditions:** 若必须改变 F-C02 的全部范围例外保留、未来删除边界或 Todo 重复推进模型，先记录冲突并重新确定范围。
- **Completion owner:** 核心执行者完成 U1–U5、验证、代码审查及本地提交；UI 工作者负责正式页面交互验收。

---

## Product Contract

### Summary

为日历任务和手动日程提供日期拖动的可复用计算及保存流程。
界面得到明确的字段／范围选择、时间解析结果和保存草稿，提交继续使用现有来源接口。

### Problem Frame

今日与日历已经能查询任务、日程和里程碑，重复手动日程也已交付。
日期拖动仍缺统一规则；各页面自行计算会在跨天日程、任务双日期、夏令时和重复范围上产生不同结果。
现有 future 时间更新还有一个具体缺口：选中的实例若已有时间覆盖，未来模板改变后，该实例可能仍停在原时间。

### Requirements

**Source and date behavior**

- R1. 支持拖动手动日程和顶层 Todo 的日历条目调整日期（CALENDAR-R11）；保持其他来源的编辑边界。
- R2. 单角色任务条目只修改其计划或截止字段；同日合并条目必须明确选择修改哪个字段（CALENDAR-R8、R20）。具体推荐选择见 A2。
- R3. 日程保留全天／定时类型和原有时长，支持从跨天日程任一显示日期拖动（CALENDAR-R2、R13、R24、R28；推荐计算见 A1）。
- R4. 日期移动遵守既有日期范围和显式输入 DST 规则；时间不存在时要求修改，重叠时要求明确选择（CALENDAR-R25、TODO-R35 至 R38）。

**Recurrence and preservation**

- R5. 重复手动日程支持仅本次、本次及以后、全部，继续使用原实例选择器和 F-C02 范围语义（CALENDAR-R18；边界见 A4、A5）。
- R6. 重复 Todo 改期继续使用当前期／重新设置后续日期模型，不创建日历式历史实例，也不通过改期重启计数或完成状态（TODO-R49 至 R59；A3）。
- R7. 改期只提交日期／时间及用户明确修正的重复规则，保留标题、正文、图片、项目、任务完成状态和其他单次覆盖。选中 future 时间例外的特例见 A5。

**Save and handoff**

- R8. 一次改期原子保存；取消和未解决的选择不写入，版本冲突不覆盖他人修改，结果不确定时不得自动重放。
- R9. 提供浏览器可用计算、可运行 Mock／真实客户端示例、跨层验证和完整对接说明，明确正式 UI 尚未交付。

### Acceptance Examples

- AE1. **Covers R1、R3.** 10 月 20–22 日的全天旅行，从 21 日格拖到 24 日格，保存为 23–25 日，包含末日。
- AE2. **Covers R2、R7.** 同一任务计划日和截止日均为 20 日，分别为仅日期和 18:30；选择“两者”移到 22 日后，两种粒度和原钟点保留，仅增加一次修订。
- AE3. **Covers R3、R4.** 跨 DST 的定时日程移动后开始钟点按显示时区解释，结束由原经过时长计算；不存在的开始时刻不提交，重叠开始时刻选择后才提交。
- AE4. **Covers R5、R7.** 某次日程已从 20 日移到 25 日，再拖到 27 日并选择 future；原选择器读到 27 日，选中实例只出现一次，其项目／正文／图片覆盖保留，其他时间例外不被强行移动。
- AE5. **Covers R5.** 从后续实例选择 all，以拖动日期差移动根模板；预览说明这是全部模板重设，已有单次时间覆盖可能仍留原时间。
- AE6. **Covers R5、R8.** 每周一日程拖到周二并选择 future，保留规则的提交被拒绝时无变化；用户显式改为周二并明确结束条件后，时间与规则一次保存。
- AE7. **Covers R6.** 重复任务选择 current 改期后，下次完成仍按旧模板推进；选择 series 时按新日期重设模板，保留已完成次数和结束状态。
- AE8. **Covers R8.** 选择范围期间另一个窗口编辑了同一根，旧草稿提交返回冲突；不能把新 revision 填入旧草稿后自动提交。

### Scope Boundaries

交付日期格到日期格的改期核心及对接流程，正式月／日视图和鼠标／键盘拖动由另一位开发者实现。

#### Deferred to Follow-Up Work

- 日视图内按时分移动、拖边调整时长、全天与定时互换，由后续交互需求决定。
- F-D03 今日排序、env、服务和发售来源仍按各自阶段推进。

#### Considered and Not Built

- 不新增 Schedule 写 API、数据库拖动会话或持久草稿：既有来源更新已提供原子性和版本保护。
- 不新增自动重试队列或通用撤销系统：现有 OUTCOME_UNKNOWN 恢复约定要求先读回，任务完成撤销仍由原模块维护。
- 不平移所有历史分段和例外：那会改变 F-C02 结构更新语义；需要这种能力时另立需求。
- 里程碑、节假日、未来的发售来源不通过本能力改期；目前 CALENDAR-R11 授权对象为任务和手动日程。

### Sources

需求：`docs/modules/calendar.md`、`docs/modules/todo.md`、`docs/modules/platform.md`。
已有行为：`docs/engineering/features/calendar-recurrence.md`、`docs/engineering/features/todo-recurrence.md`、`docs/engineering/features/calendar-query.md`。

---

## Planning Contract

### Assumptions

以下是授权下采用的推荐方案，实施时应同步到模块文档并标明来源。

- A1. 日期格拖动以目标格日期减被抓取格日期得到民用日差。全天两端同移；定时开始保留拖动时显示时区中的完整钟点，结束保留原实际经过时长。保持原存储 timeZone 元数据，不通过分钟显示字符串重建时间。相同日期格直接 no-op，不出现范围选择，也不改变任何值。
- A2. 同日合并任务提供“计划／截止／两者”，默认推荐两者但仍需明确选择。两者各自保留类型和完整钟点、独立解决 DST，再用一次 Tasks.update 保存。不存在的字段不凭空创建；不新增计划必须早于截止的约束。
- A3. 重复任务明确选择 current 或 series，推荐 current。真实修改沿用既有清除最近完成撤销的行为；完成或已经结束的任务允许改日期但不自动恢复。日历显式显示的归档项目任务和日程同样允许来源接口已支持的编辑。
- A4. 日程 this 修改实例，future 以选中实例为新模板重设后续，all 按相同民用日差移动新读取的根模板。all／future 预览说明分段重设和例外保留，不声称整个系列逐项平移；all 不承诺选中的已有例外移动到目标格。detached 不允许 future，但不能因根 rule 为 null 就判定 all 不可用。
- A5. future 明确提交 time 时，选中且仍存活的例外必须采用新的时间，并保留 origin 身份和非时间覆盖。没有明确 time 的规则修改及其他例外继续使用既有保留语义；all 的例外行为不变。
- A6. 拖动不自动旋转星期选择或改写月规则。future／all 的规则或结束边界不匹配时保留草稿，让用户修正规则并一次保存，或选择 this。规则未修改时省略 recurrenceRule；若显式修改 count，要求明确输入新段总次数，不能复制根的总次数并冒充剩余次数。until 和 truncatedBefore 不随拖动平移。
- A7. 时区、视图上下文或当前来源变化时，尚未提交的草稿失效；界面保留用户意图供重新开始，但不自动换版本重试。明确属于其他任务、其他日程根或里程碑的通知只刷新日历，保留草稿和已有选择。当前对象、关联项目或节假日依赖变化，以及无法判断关联性的通知，仍可保守地使草稿失效；提交始终使用捕获的版本。
- A8. 日期计算保留秒和毫秒。目标开始时刻不存在时返回需编辑状态；重叠时按受影响字段返回两个候选，由用户明确选择。日程只解析开始时刻；结束从时长推导。需要改钟点的恢复流程保留目标日期和原时长，并重新验证整个草稿。

### Key Technical Decisions

- KTD1. **纯计算与来源写入分开。** 在浏览器可用的共享模块返回改期准备结果，保存沿用 TasksClient.update／CalendarEventsClient.update。ScheduleClient 保持只读。现有 `src/core/task-store.ts`、`src/core/calendar-event-store.ts` 和 `src/mocks/workspace.ts` 已提供同类版本与事务路径（R8、R9）。
- KTD2. **复用日期类型，增加精度完整的解析底层。** `src/contracts/task-dates.ts` 现有 resolveLocalTaskTime 只接受分钟；为 A8 抽出内部解析逻辑，保留原函数输入兼容性。新改期 helper 使用完整时刻，所有日期、UTC 两端和最终联合对象都验证，越界返回结构化失败而非抛异常（R3、R4）。
- KTD3. **在共享聚合转换修正选中 future 例外。** `src/core/calendar-event-recurrence.ts` 的结构分支在显式 time 存在时更新所选存活例外的时间覆盖及快照，随后使用原有 rebind／finish 和事务。这个窄修正同时覆盖 Mock 和 SQLite，不用连续两次 update 补偿（A5、R5、R8）。
- KTD4. **保留快照版本直到写入。** 准备输入来自完整 CalendarSnapshot 及其条目，校验成员关系、身份、角色和显示日期。all 所需根详情必须与抓取时 revision 相同；新读取结果不能替换预期版本。助手只做结构／日期准备，核心仍是规则、覆盖、截断和并发校验的最终依据（R8）。
- KTD5. **不新增迁移或依赖。** 保留 schema 10；新 helper 独立导出并注明版本，CalendarEvents 的选中 future 行为修正记录补丁版本。Tasks 和 Schedule 没有协议形状变化，不为新 helper 虚增版本（R9）。
- KTD6. **示例承担可执行对接流程。** 共享 helper 不持有全局状态、不调用 IPC。示例注入现有客户端，演示选择、根读取、迟到结果丢弃、单次提交和重查；UI 工作者可用相同 helper 和接口接入正式手势（R9）。

### High-Level Technical Design

组件边界及数据流：

```mermaid
flowchart TB
  V[日历快照与拖动意图] --> H[共享纯计算 helper]
  H --> D[选择或编辑中的本地草稿]
  D --> H
  H --> C[来源更新草稿]
  C --> T[TasksClient.update]
  C --> E[CalendarEventsClient.update]
  T --> S[既有事务及版本保护]
  E --> S
  S --> Q[重新查询 Schedule]
```

异步所有权与版本：

```mermaid
sequenceDiagram
  participant UI as 界面或示例
  participant H as 纯计算
  participant Source as 来源客户端
  participant Schedule as 查询客户端
  UI->>UI: 捕获条目版本与上下文代次
  opt all 需要根
    UI->>Source: 读取根
    Source-->>UI: 根与版本
    UI->>UI: 检查原版本及代次
  end
  UI->>H: 意图及明确选择
  H-->>UI: 需编辑或就绪草稿
  UI->>Source: 一次带原版本的更新
  Source-->>UI: 成功或结构化错误
  UI->>Schedule: 成功、冲突或未知结果后读回
```

草稿生命周期与分支：

```mermaid
stateDiagram-v2
  [*] --> Captured
  Captured --> Noop: 同格
  Captured --> Choosing: 缺字段或范围选择
  Captured --> Preparing
  Choosing --> Preparing: 明确选择
  Preparing --> Editing: DST 或字段需修正
  Editing --> Preparing: 重新解析
  Preparing --> Ready
  Ready --> Submitting: 明确提交
  Submitting --> Saved: 写成功
  Submitting --> Editing: 确认未提交且可修正
  Submitting --> Reconcile: 冲突或结果未知
  Saved --> [*]: 刷新或显示已保存但刷新失败
  Reconcile --> [*]: 读回后重新开始
  Captured --> [*]: 取消或失效
  Choosing --> [*]: 取消或失效
  Editing --> [*]: 取消或失效
  Ready --> [*]: 取消或失效
  Noop --> [*]
```

准备结果的公共形状以辨识字段区分，具体命名在 U1 固化；这不是新增传输协议。

| 结果 | 必要内容 | 调用方行为 |
| --- | --- | --- |
| no-op | 原身份、未改变 | 不读取根、不写入 |
| needs-choice | 字段／范围及允许值 | 获取明确选择后重算 |
| needs-time-resolution | 受影响字段、当地完整时刻、候选实际时刻或不存在原因 | 各字段独立选择或编辑，不提交半成品 |
| ready | 来源、原 revision、最小 update 草稿、前后时间及范围说明 | 允许一次提交；不等同于核心已验证可保存 |
| unsupported／invalid | 稳定原因及字段信息 | 不写入，允许修正输入 |

日程规则不匹配仍可由既有 update 返回 VALIDATION_ERROR 并进入 Editing；不新增只为预判规则可用性的 IPC。
规则生成按核心当前 Mac 时区解释，拖动钟点按捕获的显示时区解释，两者不可混为一谈。
保存失败返回既有 Result，不把准备状态塞进公共错误码。

### Research and Risks

- `src/core/task-recurrence.ts` 的 changeTaskDetails 和 `tests/recurrence.test.ts` 已证明 current／series 的不同模板行为；拖动不能调用 setRecurrence 代替更新。
- `src/core/calendar-event-recurrence.ts` 的 selected／validateSeed／rebind 说明 all 是根模板重设、future 按原成员顺序切分。公开根详情不足以展示全部分段差异，因此预览只承诺具体新模板与保留例外规则。
- `src/contracts/schedule.ts` 的条目携带来源版本和任务角色；跨天的 entry.date 不是日程开始日期，entry.key 也不是来源 ID。
- `src/examples/schedule-client.ts` 可复用订阅优先和请求代次模式；`scripts/test-contracts.mjs` 与 `scripts/test-core.mjs` 显式列出测试文件，新增文件必须注册。
- 不需要外部资料或新库选择；本计划依据现有日期解析、来源更新、Mock 和事务实现。准备结果不保证核心提交成功，节假日覆盖和核心时区仍可能在提交时改变。
- 采用既有来源接口而非新写服务的选择可由上述调用路径直接判断，不需要并行开发两套持久化机制。

---

## Implementation Units

### U1. Pure rescheduling preparation

**Goal:** 为日期拖动提供共享的输入验证、完整精度计算及可辨识准备结果。

**Requirements:** R1–R5、R7–R9；A1、A2、A4、A6–A8；KTD1、KTD2、KTD4。

**Dependencies:** 无。

**Files:** 新建 `src/contracts/calendar-rescheduling.ts`、`tests/calendar-rescheduling.test.ts`；修改 `src/contracts/task-dates.ts`、`tests/task-contract.test.ts`、`scripts/test-contracts.mjs`。

**Approach:**

1. 固化准备输入和结果，关联快照条目、原 revision、被抓取日期、目标日期、显示时区和明确选择。
2. 以来源类型分支生成最小更新草稿；all 必须提供匹配身份和版本的根证据。
3. 抽出精度完整的时间解析逻辑供原分钟输入和新 helper 共用；按 A8 返回逐字段解析结果。

**Patterns to follow:** `src/contracts/task-dates.ts`、`src/contracts/calendar-events.ts`、`src/contracts/schedule.ts`。

**Test scenarios:**

- Covers AE1、AE2。跨天中间格拖动与混合粒度双字段结果准确；单角色不触碰另一字段。
- Covers AE3。DST 缺口无 ready 草稿，重叠按字段选择，日程结束仅由时长推导。
- 同格 no-op 保留原值、原 zone 和精度；反向跨月／闰日及 0001、9999 两端越界不抛异常。
- 源秒／毫秒非零时保持；两个 datetime 字段分别存在重叠时不得共用未确认选择。
- 非快照成员、错角色、伪造显示日、非法根身份／版本、里程碑输入均拒绝，不产生写草稿。
- Covers AE5。晚期实例的 all 草稿按根日期加相同差值生成，且不带实例正文／项目覆盖。
- 显示时区与核心时区星期不同，不声称 helper 已验证规则可保存；旧分钟解析 API 行为不变。

**Verification:** 新测试及浏览器打包检查通过；准备过程无存储、网络、IPC 或输入对象修改。

### U2. Selected future exception correction

**Goal:** 显式 future 时间修改使选中例外准确采用新时间。

**Requirements:** R5、R7、R8；A5；KTD3。

**Dependencies:** 无，可与 U1 独立进行。

**Files:** 修改 `src/core/calendar-event-recurrence.ts`、`src/contracts/calendar-events.ts`、`tests/calendar-event-recurrence.test.ts`、`tests/calendar-event-recurrence-store.test.ts`、`tests/calendar-event-recurrence-parity.test.ts`。

**Approach:** 按 KTD3 修正聚合转换；仅处理明确提交 time 的选中存活例外，继续使用既有验证、图片引用与存储路径。更新补丁版本及相关严格版本断言（实现时定位）。

**Execution note:** 先用已移动例外的 future 显式时间更新构造失败断言，证明选中实例实际位置，而不只检查返回根时间。

**Patterns to follow:** updateCalendarAggregate 的 selected、freezeExceptions、rebind、finish；现有真实 Worker／Mock 一致性测试。

**Test scenarios:**

- Covers AE4。已有时间覆盖及仅元数据覆盖的实例分别改 future 时间；旧选择器读取新时间，投影恰好一条，非时间覆盖保留。
- 更早和更晚的其他时间例外、取消项和图片引用保留；未来范围仍按原成员顺序。
- 规则修改未传 time、all 结构修改、取消未来重复的现有测试保持原行为。
- 绑定冲突、缺工作日资料、不匹配首日及 truncatedBefore 越界均整次回滚，版本和事件不变。
- SQLite 关闭重开及 Mock／Worker 得到相同结果。

**Verification:** 缺陷回归与既有重复日程测试通过，无迁移、无第二次补偿写入。

### U3. Client usage and save reconciliation

**Goal:** 提供 UI 可照搬的准备、选择、单次提交及读回流程。

**Requirements:** R2、R5–R9；A2–A7；KTD1、KTD4、KTD6。

**Dependencies:** U1、U2。

**Files:** 新建 `src/examples/calendar-rescheduling-client.ts`、`src/mocks/calendar-rescheduling-fixtures.ts`、`tests/calendar-rescheduling-client.test.ts`、`scripts/calendar-rescheduling-example.mjs`；修改 `scripts/test-contracts.mjs`、`package.json`。

**Approach:**

1. 示例注入现有工作区客户端，复用查询订阅模式；由调用方显式提供字段、范围、时刻和规则修正，不创建通用弹窗框架。
2. 保留捕获版本和请求代次，all 根读取、范围或 DST 选择完成后均检查草稿有效性。按 A7 区分日历刷新与草稿失效，用现有通知身份排除明确无关的更新。
3. 区分写成功但刷新失败、已知未提交、并发冲突及结果未知；提交期间锁定同一动作，不因取消等待补发写入。

**Patterns to follow:** `src/examples/schedule-client.ts`、`src/examples/calendar-recurrence-client.ts`、既有 Result／OUTCOME_UNKNOWN 约定。

**Test scenarios:**

- Covers AE6。规则不匹配保留草稿，修正规则和明确结束条件后一次提交；未修正规则时不传 recurrenceRule。
- Covers AE7。current／series 分别调用原任务更新，次数／ended／完成状态按来源语义保留；真实修改清除原完成撤销，no-op 不清除。
- Covers AE8。根读取期间和选择期间来源变更，迟到响应不能恢复旧草稿；最终写入竞争仍由来源版本拒绝。
- 其他任务、日程根或里程碑更新会刷新查询但保留当前草稿及字段／范围／DST 选择；当前来源、关联项目或节假日依赖变化仍按 A7 失效，刷新不能替换草稿原版本。
- 两个字段任一 unresolved 或取消选择时零写入；合法双字段只有一次更新。
- 重复点击零额外提交；OUTCOME_UNKNOWN 只读回，不自动重试；已保存但刷新失败不标成未保存。
- detached 无 future，rule 为 null 的合法根仍可按来源 all 语义准备；完成及显式显示的归档来源不被擅自禁用。

**Verification:** 可执行示例在共享 Mock 和真实客户端使用相同准备入口；客户端流程测试断言写入次数及参数。

### U4. Persistence and desktop proof

**Goal:** 证明草稿经现有 IPC 保存后，日历／今日、另一窗口和重启结果一致。

**Requirements:** R3、R5–R9；KTD1、KTD3、KTD4。

**Dependencies:** U3。

**Files:** 新建 `tests/calendar-rescheduling-parity.test.ts`；修改 `tests/fixtures/schedule-parity-worker.ts`、`scripts/test-core.mjs`、`src/examples/calendar-recurrence-desktop-smoke.ts`、`scripts/desktop-smoke.mjs`；桌面接线按现有调用点最小修改。

**Approach:** 将 U1 草稿通过 Mock、SQLite 和 Worker 送入既有来源 update，再用 Schedule 验证实际日期与身份。桌面证明复用现有双窗口、两次进程启动框架，不增加正式产品拖动界面。

**Patterns to follow:** `tests/calendar-event-recurrence-parity.test.ts`、`tests/schedule-parity.test.ts`、既有桌面 smoke。

**Test scenarios:**

- Covers AE1、AE2、AE4。跨天中间格、混合双字段和选中 future 例外经过真实保存后投影正确。
- 任务改期导致同日合并／拆分；午夜结束的日程不占次日；移出当前范围不被误判为删除。
- 修改发出来源失效并刷新另一窗口；重启后时间、例外、完成状态和图片引用一致。
- 真实旧版本提交不改变数据；失败事务无半更新；前后 schema 仍为 10。

**Verification:** 核心一致性测试及开发／打包双窗口重启验证通过，记录实际环境和结果。

### U5. Handoff and delivery record

**Goal:** 让 UI 开发者按公开契约完成接入，无需重新推导改期规则。

**Requirements:** R1–R9；A1–A8。

**Dependencies:** U4。

**Files:** 新建 `docs/engineering/features/calendar-rescheduling.md`、`docs/engineering/calendar-rescheduling-core.md`、`docs/engineering/evidence/calendar-rescheduling-2026-10-20.json`；修改 `docs/engineering/feature-index.md`、`docs/modules/calendar.md`、`docs/engineering/features/calendar-recurrence.md`、`docs/engineering/features/calendar-query.md`、`README.md`；按最终交付更新应用版本。

**Approach:** 按 `docs/engineering/feature-handoff-template.md` 提供完整字段、入口、结果、恢复、示例和验收说明；模块文档补齐推荐边界来源，明确 F-C04 核心与正式 UI 的不同状态。修正 F-C02 对选中 future 显式 time 的描述，保留其余已交付语义。

**Test expectation:** 不为文字新增测试；核对代码链接、调用示例和记录的验证数量。

**Verification:** 文档入口完整，正式 UI 未实现的状态清楚；审查发现得到处理，遗留限制如实记录。

---

## Verification Contract

| 检查 | 覆盖 | 完成信号 |
| --- | --- | --- |
| `npm run typecheck` | 公共准备类型、示例、既有调用 | 类型检查通过 |
| `npm run test:contracts` | U1、U3、浏览器可用性 | 已注册的新测试及现有契约通过 |
| `npm run test:core` | U2、U4、真实事务与 Worker | 新回归和现有核心通过 |
| `npm run test:task-schema` | 无迁移约定 | 现有 schema 验证通过 |
| 新增 example:calendar-rescheduling 脚本 | U3 | 演示双字段、重复范围及保存恢复 |
| `npm run test:desktop` | U4 | 开发版跨窗口与重启证据通过 |
| `npm run package` 与 `npm run test:desktop:packaged` | U4 | 最终代码构建的包通过同类验证 |

本计划阶段不运行这些实现验证；交付报告记录实施后真实结果，不继承上一功能的测试数字作为本次证明。
代码简化和审查后若修改行为，重跑受影响检查并保证最终包对应最终代码。

---

## Definition of Done

- U1–U5 的行为和验收例全部有对应实现／证据，AE4 必须验证选中实例位置与数量。
- 共享准备入口可在浏览器使用；保存继续经过现有来源验证和事务。
- 正式 UI 接入文档明确 all／future 的模板重设及保留例外语义。
- 回归、跨层及最终开发／打包验证通过；发现的问题已修复或明确说明实际限制。
- 无实验残留、无未使用替代实现；仅提交本轮所属变更。
