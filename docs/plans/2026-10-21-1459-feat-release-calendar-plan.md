---
title: Release Calendar Ingestion - Plan
type: feat
date: 2026-10-21
artifact_contract: ce-unified-plan/v1
product_contract_source: ce-plan-bootstrap
execution: code
---

# Release Calendar Ingestion - Plan

## Goal Capsule

- **Objective:** 用户填入 Bell Alert 所在 Google 日历的 iCal 私密地址后，reiPanel 定期读取电子版整卷发售信息，按同一卷合并、取最早有效日期，在日历和今日“作品发售”分区展示，并在发售当天于“作品发售”清单生成一次待办；改期、移除和取消按规则反映。
- **Means:** Worker 内新增发售领域：纯 ICS 解析与归并规则、SQLite schema 14、下载与定时刷新、与任务同事务的待办生成；Schedule 聚合新增发售条目；通过版本化 `Releases` 0.1.0 契约交付 Mock、IPC 和示例（KTD1）。
- **Authority:** 用户明确指令优先；产品范围以 [RSS 需求](../modules/rss.md) RSS-R2—R32、[TODO-R2](../modules/todo.md)、[TODAY-R2](../modules/today.md)、[CALENDAR-R12](../modules/calendar.md) 为准。R-ID 细化行为，KTD 决定实现，U-ID 负责执行。
- **Execution profile:** 交付 F-R02—F-R04 的核心与前端对接能力；F-R01 通用 RSS 按 RSS-R21 暂缓。正式页面由 UI 工作消费本次接口。自动化验证只用合成 ICS，不访问用户真实日历。
- **Stop conditions:** 用户的 Bell Alert 日历没有 iCal 私密地址；或真实 ICS 的结构（UID 不稳定、无日期、全部为重复事件等）使 RSS-R24—R26 无法按本计划实现；或真实样本显示 A3 的版本判断大量误判。出现时停止相应实现并说明证据。
- **Completion owner:** 实施者完成 U1—U6、验证及功能交接；不得把 Mock 或合成 ICS 的结果描述为已验证真实 Google 日历同步。

---

## Product Contract

### Summary

接入一个 ICS 来源（Bell Alert 的 Google 日历私密地址），每次刷新把事件快照与上次比较，得出每一卷的当前状态（有效日期、已取消、来源已移除、版本未确认、用户排除），据此维护日历／今日的发售条目和唯一的发售待办。

### Requirements

**Source**

- R1. 设置、替换、清除私密地址；只接受 Google 日历 iCal 地址；地址明文入库、对外只显示掩码（RSS-R18、R19、A1、A7）。
- R2. 启动时、每 6 小时及手动刷新；失败保留上次结果并给出失败分类（RSS-R20、A2）。

**Recognition**

- R3. 排除单话与可明确判断的纸质版；无法判断的纳入并标“版本未确认”；用户可按卷排除（RSS-R8、R9、R22、R23、A3、A4）。
- R4. 按作品名＋卷号合并跨平台事件，取当前有效事件中最早的日本时间日期（RSS-R10、R11、R24、R25）。
- R5. 改期、来源移除、取消与恢复按事件 UID 跟踪（RSS-R15、R16、R26、A8）。

**Tasks and views**

- R6. 首次成功刷新的本地日期为接入日；有效日期不早于接入日且已到达时生成唯一待办，放入“作品发售”清单；删除后不重生；未完成待办随有效日期改期；取消时保留待办并加取消标记（RSS-R7、R13、R14、R16、R27—R29、R31、R32、A5）。
- R7. 日历新增 `release` 类型条目；今日快照新增“作品发售”分区；发售待办不再出现在日历任务条目、今日待办与未完成旧任务中（RSS-R2、R3、R12、R30、TODAY-R2、CALENDAR-R12）。
- R8. Mock、真实核心与客户端行为一致，提供示例、跨窗口／重启验证与交接；Mock 不访问网络。

### Assumptions

以下为本计划补充的实现默认值，**未经用户逐项确认**，审阅时可修改。

- A1. **地址校验：** 只接受 `https://calendar.google.com/calendar/ical/<id>/private-<token>/basic.ics` 形式；其他 ICS 地址首版拒绝。
- A2. **下载限制：** 单次超时 15 秒，响应最大 10 MB，失败分为 `network`／`http`／`invalid-data`；不自动重试，等待下一次定时或手动刷新。
- A3. **版本判断启发式：** 标题含「Kindle版」「電子版」「デジタル版」「電子書籍」，或描述中的 Amazon 链接为 `B0` 开头的 ASIN，视为电子版；Amazon 链接为 10 位 ISBN 形式（数字，末位可为 X）且没有电子标注时视为纸质并排除；其余为“版本未确认”。必须用真实样本复核（见停止条件）。
- A4. **生成待办后再排除：** 不删除待办，只把该卷从日历和今日分区隐藏；用户可自行删除待办。
- A5. **“作品发售”清单被用户删除：** 不自动重建，之后生成的待办不加入任何清单（进入全局 Inbox）。
- A6. **跨天检查：** Worker 每 60 秒比较一次 Mac 本地日期；主进程在系统唤醒和时区变化时通知 Worker 立即检查。
- A7. **清除地址：** 停止刷新，保留已有发售条目和待办；重新设置不改变首次接入日。
- A8. **取消后恢复：** 事件不再标记取消且带有日期时恢复正常流程，已有待办的取消标记清除。
- A9. **待办的来源标记：** Tasks 契约升级为 0.7.0，任务新增可空字段 `source`，发售待办为 `{ kind: 'release', volumeId, canceled }`；普通任务为 null。

### Acceptance Examples

| ID | Covers | 场景与结果 |
| --- | --- | --- |
| AE1 | R1 | 填入非 Google 地址被拒；填入合法地址后查询只看到掩码；清除后停止刷新，条目保留。 |
| AE2 | R2 | 下载超时或 HTTP 500 时上次结果不变，状态显示失败分类；响应超过 10 MB 被拒。 |
| AE3 | R3 | 「某作品（話売り）#27」「某作品【単話】(111)」被排除；带 ISBN 链接、无电子标注的事件被排除；无链接的「某作品 14」纳入并标“版本未确认”；手动排除后不再显示。 |
| AE4 | R4 | 「某作品 14」在 11 月 1 日（Kindle）与 11 月 3 日（其他平台）各有事件，只显示 11 月 1 日一条；日本时间零点的事件在台湾时区仍归入日本日期。 |
| AE5 | R5、R6 | 发售前同一 UID 由 11 月 1 日改为 11 月 5 日，11 月 1 日不生成待办，11 月 5 日生成；若另一平台仍为 11 月 3 日，则在 11 月 3 日生成。 |
| AE6 | R5 | 事件消失 1 次或 2 次不改变状态；连续 3 次且超过 48 小时后标“来源已移除”，不再触发生成；重新出现后恢复。 |
| AE7 | R5、R6 | 标题含「発売中止」的唯一事件使该卷“已取消”，已有待办保留并带取消标记，不视为完成；只有一个平台取消时用其他平台日期。 |
| AE8 | R6 | 11 月 1 日首次接入：10 月 31 日发售的卷不生成待办；11 月 1 日发售的卷当天生成；11 月 2 日发售、11 月 3 日才获取的卷在 11 月 3 日补生成，计划日期仍为 11 月 2 日，且不进入 11 月 3 日的今日分区。 |
| AE9 | R6 | 待办完成后再次刷新不重置状态、不重复生成；删除待办后不重新生成；未完成待办随改期更新计划日期。 |
| AE10 | R7 | 日历只显示发售条目，不再显示同一卷的任务条目；今日“作品发售”分区当天完成后仍显示并标记完成，次日消失，也不进入“未完成旧任务”。 |
| AE11 | R8 | 两窗口收到同一发售变更事件；重启后状态、首次接入日和待办关联保持。 |

### Scope Boundaries

不包含：通用 RSS（RSS-R21）、OAuth 与 Google Calendar API、邮件与乐天来源、修改 Google 日历、主动通知（RSS-R17）、跨卷手动合并／拆分、历史接入前的待办补生成、正式页面。

### Deferred to Follow-Up Work

- 正式发售设置页（地址输入、刷新状态）、日历发售条目和今日分区的视觉实现。
- 真实 Google 日历长期同步行为的观察（改期、移除的实际时效）。
- 通用 RSS 来源确定后另立计划。

---

## Planning Contract

### Key Technical Decisions

- KTD1. **发售领域放在 Worker。** 下载使用 Worker 内的 `fetch`（沿用 `HolidayRefresh` 的超时、大小与中止模式），解析与归并为纯函数供 Mock 共用。`ReleaseStore` 与任务共用 `TaskStore` 的连接，在一个事务内写入快照结果与待办变更，保证“同一卷只生成一次”。
- KTD2. **schema 14。** 新增 `release_source`（单行：私密地址、首次接入日、清单 ID、revision、最近刷新状态）、`release_events`（UID 主键：标题、描述摘要、日本日期、分类结果、卷键、最后出现时间、连续缺失次数、取消标记）、`release_volumes`（卷键主键：显示标题、卷号、用户排除、待办 ID、是否已生成）。任务表新增可空 `source_json` 列以支持 A9；既有行为 null。
- KTD3. **自写最小 ICS 解析器。** 不新增依赖。支持行折叠、`VEVENT` 的 `UID`、`SUMMARY`、`DESCRIPTION`、`URL`、`STATUS`、`DTSTART`（`VALUE=DATE`、带 `TZID` 或 UTC 时刻，按 Asia/Tokyo 取日期，使用已有 Temporal polyfill），转义字符与 UTF-8；遇到 `RRULE` 的事件记为不支持并跳过。
- KTD4. **快照归并是纯函数。** 输入上次的事件与卷状态、本次解析结果、刷新时间、本地今天和接入日；输出新的事件／卷状态及待办动作（创建、改日期、设置取消标记）。所有 RSS-R 规则与 A3—A8 在这里实现并以表驱动测试覆盖。
- KTD5. **待办生成与跨天。** 刷新提交后和每次本地日期变化时，对“有效日期 ≤ 今天、≥ 接入日、未生成、未排除、未取消、未移除”的卷生成待办；创建与卷记录更新同事务。主进程在 `resume`、时区变化时请求立即检查。
- KTD6. **聚合。** Schedule 升至 0.5.0：`scheduleKindSchema` 新增 `release`；日历条目 `{ kind: 'release', volume, task | null }`；今日快照新增 `releases`（当天发售的卷，含待办完成状态）；投影时排除 `source.kind === 'release'` 的任务。`holidays` 类元数据不变。
- KTD7. **公开契约 `Releases` 0.1.0。** `getSource()`（掩码、首次接入日、刷新状态）、`setSource({ url, expectedRevision })`、`clearSource({ expectedRevision })`、`refresh()`、`listVolumes({ startDate, endDate })`、`setExcluded({ volumeId, excluded, expectedRevision })`、`subscribe()`。错误、日志和事件不包含地址。

### Risks and Alternatives

- Google 私密 ICS 的更新有延迟（可能数小时），改期与移除的时效取决于 Google，不在本计划承诺范围内。
- 版本判断依赖标题与链接，A3 只能降低误判，不能保证准确；RSS-R23 的“版本未确认”与手动排除是兜底。
- 私密地址等同于读取凭据。明文保存与 env 一致（RSS-R19），并沿用数据库文件 0600 权限。
- 不选 OAuth：需要用户自建 Google Cloud OAuth 客户端并保存刷新令牌，复杂度与凭据面都更大。

---

## Implementation Units

### U1. Define release contracts and pure rules
契约（Releases 0.1.0、Tasks 0.7.0 的 `source`、Schedule 0.5.0 新类型）、ICS 解析器、单话／版本分类、卷键、快照归并与待办决策。**Tests:** AE3—AE9 的表驱动纯函数测试、ICS 折叠／转义／时区解析、契约严格性。**Files:** `src/contracts/releases.ts`、`src/contracts/releases-wire.ts`、`src/core/release-ics.ts`、`src/core/release-rules.ts` 及对应测试；更新 `src/contracts/tasks.ts`、`src/contracts/schedule.ts`。

### U2. Persist releases and task sources
schema 14、`ReleaseStore`、任务 `source` 列读写与迁移；既有任务契约测试与夹具同步。**Tests:** 13→14 升级与回滚、约束、只生成一次、删除待办后不重生。

### U3. Fetch, refresh and generate tasks
下载（A2）、启动／6 小时／手动刷新、跨天检查（A6）、与任务同事务的生成和改期、“作品发售”清单自动创建（A5）。**Tests:** 本地 HTTP 服务提供合成 ICS 的集成测试（超时、超限、500、成功后改期／移除／取消），跨天与重启。

### U4. Project releases into calendar and today
Schedule 投影与类型筛选、今日分区、排除发售待办；Mock 投影同步。**Tests:** AE10，日历筛选与项目筛选（发售条目无项目，按“未归属”处理），既有 schedule 测试回归。

### U5. Expose releases over IPC
wire、主进程路由、preload、客户端、共享 Mock、系统唤醒／时区变化通知。**Tests:** 客户端回包关联、Mock 与真实核心同一场景一致、两窗口事件。

### U6. Prove the workflow and deliver handoffs
`npm run example:releases`、客户端流程测试、`features/release-ingestion.md`、`release-tasks.md`、`release-updates.md` 与交付报告（影响范围、回归点、自测清单）；更新索引、架构、存储、README。桌面与打包验证运行前征得授权；真实日历验证由用户提供地址后在其本机执行，证据不记录地址。

### Phased Delivery

U1—U2 规则与存储；U3—U4 刷新、生成与展示；U5—U6 接口、验证与交接。

---

## Verification Contract

| Gate | 命令／证据 | 完成条件 |
| --- | --- | --- |
| 类型与浏览器边界 | `npm run typecheck`、`npm run test:contracts` | 新契约、纯规则、Mock 可浏览器打包 |
| 持久化与刷新 | `npm run test:task-schema`、`npm run test:core` | schema 14 升级回滚、合成 ICS 刷新集成、既有测试不退化 |
| 示例 | `npm run example:releases` | 不联网完成设置、刷新、生成、改期、取消 |
| 桌面 | `npm run test:desktop`、`npm run package`、`npm run test:desktop:packaged` | 运行前征得用户授权 |
| 真实来源 | 用户提供私密地址后的一次只读刷新 | 记录事件数量与分类统计，不记录地址与标题明细 |

## Definition of Done

- R1—R8 与 AE1—AE11 有实现与验证证据；U1—U6 完成。
- 地址不出现在日志、事件、错误、证据和测试输出中。
- 任何一卷最多一个发售待办；完成状态从不被刷新重置。
- 交接文档区分合成 ICS 验证与真实 Google 日历验证。

## Implementation Decision Record

- **2026-10-21 — 来源前提已确认：** 用户提供的 Google 日历设置截图显示，Bell Alert 日历「ベルアラート_20261018」归用户本人所有（日历 ID 为 `group.calendar.google.com` 下的自建日历），时区为日本标准时间，未公开，“集成日历”中提供 iCal 格式私密地址。停止条件中的第一项不成立，A1 的地址格式适用。私密地址本身不在对话或文档中出现，由用户在应用内填写。

- **2026-10-21 — U1 scope:** Tasks 的 `source` 字段（A9）与 Schedule 的发售类型一旦写进严格契约，现有存储与投影的输出会立即不符，因此分别移到 U2（随任务表迁移）与 U4（随投影）实施；U1 只交付 Releases 0.1.0、错误码、wire、ICS 解析与纯规则。卷在作品名变化后会形成新的卷键：旧卷转为“来源已移除”并保留其待办，新卷按规则重新判断，属已知边界。`setSource` 回包只允许掩码地址，客户端校验会拒绝回显完整地址的回包。

- **2026-10-21 — U2 storage:** schema 14 用 `ALTER TABLE tasks ADD COLUMN source_json` 给任务加可空来源，并新增 `release_source`（单行）、`release_events`、`release_volumes`；`release_volumes.task_id` 外键 `ON DELETE SET NULL`，`task_generated` 保持 1，从数据层保证删除后不重生。当前 Tasks 契约没有删除任务的操作，测试用 SQL 删除来模拟。任务写入集中在 `TaskStore` 提供的 `ReleaseTaskPort`，由 `ReleaseStore` 在同一事务内调用，任务 SQL 不外泄。Tasks 契约升为 0.7.0，`scheduleTaskSchema` 由任务契约派生，因此日程存储同步读出 `source`；共享 Mock、5 个夹具文件与 5 个测试中的任务字面量补 `source: null`。迁移测试调整：env 与 services 两个迁移测试固定到各自版本（12、13）；recurrence、task-notes、subtasks、today-ordering 四个“迁到最新版本后旧数据不变”的测试，预期任务行多出 `source_json: null`，其余字段仍逐一比对。todo 功能文档中的 Tasks 版本号在 U6 统一更新。

- **2026-10-21 — U3 refresh:** `ReleaseRefresh` 在 Worker 内运行：启动时先做一次日期检查，有地址时刷新一次，之后每 6 小时刷新、每分钟比较本地日期。设置新地址后立即刷新一次（计划未写明，属合理补充，避免用户等 6 小时）；同时中止旧地址的下载，旧下载既不应用也不记成失败。并发刷新共享同一次下载。下载失败只记录失败类型（`http`／`network`／`invalid-data`），日志不含地址；非 `BEGIN:VCALENDAR` 开头的响应（例如登录页）视为 `invalid-data`。新增 Worker 内部操作 `releases.checkDay`，供主进程在唤醒和时区变化时调用（U5 接线）。测试改用注入的 `fetch` 返回真实 `Response` 对象，未启动本地 HTTP 服务器，覆盖相同的流式读取与中止路径。

- **2026-10-21 — U4 aggregation:** Schedule 升为 0.5.0：类型新增 `release`，并加入默认类型；日历条目 `{ kind: 'release', project: null, release, task }`，键为 `release:<卷 ID>:<发售日>`，必须落在发售日、不能是已排除的卷；今日快照新增 `releases` 分区。发售待办（`source.kind === 'release'`）不再进入日历任务条目和今日的今日待办、未完成旧任务、今日已完成三组；契约校验也拒绝这种情况。发售待办按 ID 读取，不受其计划日期是否在范围内影响（已完成待办不随改期，日期可能与卷不同）。发售条目没有项目：项目筛选为“全部”或“未归属”时显示，指定项目时不显示。发售条目不可拖动改期（`calendar-rescheduling` 拒绝）。preload 中日程订阅新增发售变更通道。为保持编译，渲染端 `calendar.tsx` 增加了最小的发售显示（标签、书本图标、取消／移除／版本未确认说明、完成按钮），正式样式留给 UI；今日页尚未显示“作品发售”分区，因此发售待办在 UI 实现该分区前不会出现在今日页。旧测试：5 处手写快照补 `releases: []`、默认类型补 `release`，快照一致性测试的读取次数由 4 改为 5（新增发售卷读取，仍在同一快照内）；发售卷查询改用命名参数以兼容测试中的数据库包装。

- **2026-10-21 — U5 IPC and Mock:** 主进程把 6 个公开操作原样转给 Worker（输入与回包仍由 TaskCore 校验）；地址只在 `setSource` 时从渲染端流向核心，回包只有掩码。系统唤醒时主进程调用 `releases.checkDay`。A6 中“时区变化时通知”未实现：主进程没有可靠的时区变化事件，Worker 每分钟的日期检查兜底。共享 Mock 的发售实现放在 `workspace.ts` 内，因为生成的待办与清单必须进入同一份任务数据；它复用 U1 的纯规则，`releases.feed` 提供每次刷新的合成事件或失败类型，不联网；与真实核心一样，新地址在写入后异步刷新。Mock 的日程查询同步带上发售条目。一致性测试用进程内的 `TaskStore`＋`ReleaseRefresh`（注入 fetch）对比 Mock，未经过 Worker；经由 Worker 与 preload 的完整链路留到 U6 的桌面验证。

- **2026-10-21 — U6 handoff:** 三份十二节交接文档、`releases-core.md`（影响范围、回归点、已执行与未执行验证、自测清单，自测可在设置页实现前通过开发者工具控制台调用 `window.reiPanel.releases`）、证据文件、索引／存储／需求／README 更新；受行为变化影响的今日查询、日历查询、待办基础、完成四份旧文档补充版本变更说明，其余旧文档保留交付时的版本记录。应用升为 0.0.16。示例发现“版本已确认”按当前事件重新计算（来源去掉链接会变回未确认），已写入限制。经用户授权运行桌面与打包验证：开发版 9 次中 8 次通过，1 次在故意丢弃 env 提交回包后超时、未能复现；打包版 2 次通过。

## Implementation Progress

| 单元 | 状态与提交 | 实际证明 |
| --- | --- | --- |
| U1 | 完成，23cf9cf | Releases 契约与 wire、4 个错误码、ICS 解析（折叠、转义、VALUE=DATE、UTC／TZID／浮动时间按日本日期、跳过无 UID／无日期／重复事件）、单话与版本分类、卷键、事件归并（改期、取消、3 次＋48 小时移除、恢复）、卷派生与待办决策；新增 9 项纯函数测试，`test:contracts` 338 项全部通过 |
| U2 | 完成，c242308 | schema 13→14 升级与回滚（含新增列）、SQL 约束（地址前缀、来源 JSON、外键 SET NULL）、ReleaseStore（来源掩码与冲突、快照归并、首次接入日、同事务生成待办、“作品发售”清单只建一次、改期／完成不改／取消标记与恢复、删除后不重生、失败保留、按卷排除）、Tasks 0.7.0；`test:contracts` 338、`test:task-schema` 7、`test:core` 351 项全部通过 |
| U3 | 完成，ce4c1a5 | 下载（15 秒超时、10 MB 上限、严格 UTF-8、日历格式检查）、失败保留上次结果、并发共享、换地址时作废旧下载、设置地址后立即刷新、6 小时定时与每分钟跨天检查、关闭停止计时与下载、Worker 分发与生命周期；新增 3 项集成测试，`test:contracts` 338、`test:core` 354 项（连续 2 次）全部通过；日志中不含地址 |
| U4 | 完成，f66cef5 | Schedule 0.5.0、投影与存储加入发售条目和今日分区、排除发售待办、发售不可改期、日历页最小显示；新增纯投影 2 项与存储集成 1 项；`test:contracts` 340、`test:task-schema` 7、`test:core` 355 项（连续 2 次）全部通过 |
| U5 | 完成，5949706 | `ReleasesClient`、preload／桥接类型／主进程 IPC、唤醒触发日期检查、共享 Mock（来源、刷新、生成待办、清单、日程发售条目）；Mock 与真实核心同一场景 9 项结果一致；新增 3 项测试，`test:contracts` 342、`test:task-schema` 7、`test:core` 356 项（连续 2 次）全部通过 |
| U6 | 完成，736cb05；验证回填未提交 | 示例 `example:releases` 通过、客户端流程测试 2 项、三份交接文档与交付报告、证据、索引与 README；`test:contracts` 344、`test:task-schema` 7、`test:core` 356 项全部通过；13 份文档链接有效；开发版桌面 8／9 次通过（1 次超时未复现）、打包 0.0.16、打包版桌面 2／2 通过。**未执行：**真实 Google 日历读取、正式 UI |
