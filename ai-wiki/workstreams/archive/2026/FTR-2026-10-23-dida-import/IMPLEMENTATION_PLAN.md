# 滴答清单单向导入（Dida Import）

- Workstream ID：`FTR-2026-10-23-dida-import`
- 创建日期：2026-10-23
- 状态：M1（已完成）、M2（已完成）
- Completed：2026-10-23（已归档；代码提交 d9a2f43）

## 背景

生日、纪念日、定期支出等循环事项一直记在滴答清单（国内版 dida365）里，reiPanel 的日历和待办看不到。2026-10-23 已通过滴答 Open API 只读核对了真实数据（见 [NOTES.md](NOTES.md)）：

- “🎂生日提醒”清单：7 条公历生日（`RRULE:FREQ=YEARLY…`）+ 5 条农历生日（滴答私有的 `LUNAR:FREQ=YEARLY;BYMONTH=m;BYMONTHDAY=d`），全部为全天任务。
- “💰定期支出”清单：2 条按月重复的全天任务（其中一条每 3 个月一次）。
- iCal 订阅无法表达农历规则，只有 Open API 的 `repeatFlag` 完整保留，所以数据源选 Open API。

## 目标（Goals）

1. **M1**：在 reiPanel 中连接滴答账号（OAuth），选择要导入的滴答清单及其落点（日历日程 / 待办），一键把公历循环事项单向导入；可重复执行，已导入的条目不会重复创建。
2. **M2**：日历日程新增“农历每年”重复规则，日历能正确展开农历日期；导入时把 `LUNAR:` 规则转换为该规则，导入农历生日。
3. 导入结果给出统计：新建、已存在跳过、无法转换跳过（按原因计数：农历 / 定时任务 / 复杂规则 / 提醒丢失）。

## 非目标（Non-goals）

- 不做双向同步，不向滴答写入任何数据（只发 GET，以及 OAuth 换 token 的 POST）。
- 不做后台定时同步；只在用户点击“导入”时执行。
- 不同步滴答侧的后续修改和删除（M1/M2 只“补齐缺失”，已导入条目不更新）。滴答 `etag` 会记录下来，留给以后。
- 不迁移提醒（reiPanel 没有提醒模型），只在结果里计数。
- 不导入非重复任务、已完成任务、子任务和滴答的“倒数日/纪念日”独立功能（Open API 不提供）。
- 待办不支持农历重复（M2 只给日历日程加农历规则）。
- 不支持滴答国际版 TickTick（只配置 dida365 端点；端点集中在一处，以后可扩展）。
- 不做数据库迁移；凭据和映射存 `userData` 下的文件，不用系统钥匙串。
- 不新增依赖，不新增测试框架；不为导入新增 e2e / desktop smoke。

## 关键设计决定

1. **授权**：用户在 developer.dida365.com 自建应用，回调地址填 `http://127.0.0.1:8522/callback`（与本机滴答 MCP 的 8521 错开）。reiPanel 设置里填 client_id / client_secret；主进程用 `shell.openExternal` 打开授权页，并在 127.0.0.1:8522 临时起回调服务（只接收一次、5 分钟超时、校验 `state`），拿到 code 后 POST `https://dida365.com/oauth/token` 换 token。
   - 实测 token 有效期约 180 天、没有 refresh token；过期后提示重新授权。
2. **凭据存储**：`userData/dida-import.json`，权限 0600（复用 `core/private-storage.ts` 的权限保护思路）。存 client_id、client_secret、access_token、expires_at、映射表。client_secret 和 token 只在主进程使用，渲染端只拿到“已连接 / 过期时间 / 掩码 client_id”。日志、错误、事件里都不带凭据。
3. **去重**：映射表 `didaTaskId → { target: 'calendar' | 'task', reiPanelId, etag, importedAt }`。导入时跳过已在映射表中的条目；即使用户在 reiPanel 里删掉了导入的条目，也不再重建（与发售待办“删除后不重生”一致）。reiPanel 的 ID 必须是 UUID v4，所以不用滴答 ID 推算，而是新生成并记进映射。
4. **写入路径**：导入在主进程编排，经 `TaskCore.request(operation, input)` 调用已有的核心操作（`calendarEvents.create`、`tasks.create`、`tasks.setRecurrence`），不新增存储层写入口，校验规则与渲染端完全一致。
5. **纯转换规则独立成文件**：`src/core/dida-import-rules.ts`，无 Node 依赖，输入滴答任务 JSON，输出“创建日程 / 创建待办 / 跳过(原因)”决策，便于单测。
6. **日期换算**：滴答 `startDate` 是 UTC 时刻，必须先用任务的 `timeZone`（缺省 `Asia/Shanghai`）换算成当地日期再作为锚点。例：`2027-10-18T16:00:00.000+0000` → `2027-10-19`。农历条目里有 `T00:00Z` 和 `T16:00Z` 两种写法，换算后都正确。
7. **锚点**：滴答 `startDate` 是下一次待发生日期，导入后以它为起点，不回填过去的实例。

## 影响范围（Files / Modules / 接口）

| 层 | 文件 | M1 | M2 |
|---|---|---|---|
| 需求 | `docs/modules/calendar.md`、`docs/modules/todo.md`（新增 TODO-R66 起的导入与农历条目） | ✓ | ✓ |
| 契约 | 新增 `src/contracts/dida-import.ts`、`dida-import-wire.ts`；新增 `src/client/dida-import-client.ts`；`src/preload/index.ts` 组装 | ✓ | |
| 契约 | `src/contracts/calendar-event-recurrence.ts`：`schedule` 新增 `{ unit: 'lunar-year', interval, month, day }` | | ✓ |
| 核心规则 | 新增 `src/core/dida-import-rules.ts` | ✓ | ✓（LUNAR 分支） |
| 核心规则 | `src/core/calendar-event-recurrence-dates.ts`、`calendar-event-recurrence.ts`：农历展开 | | ✓ |
| 主进程 | 新增 `src/main/dida-import-host.ts`（OAuth、回调服务、GET、编排导入、凭据文件）；`src/main/app.ts` 注册 IPC | ✓ | |
| 渲染端 | 设置区新增“滴答清单导入”卡片（连接、选清单与落点、导入、结果统计） | ✓ | |
| 渲染端 | 日历重复规则的显示（“每年农历八月廿九”），编辑器遇到农历规则时只读展示 | | ✓ |
| Mock | `src/mocks/` 下新增导入的共享 Mock 与夹具（脱敏数据），农历重复夹具 | ✓ | ✓ |
| 测试 | `test:contracts`、`test:core` 中新增对应用例 | ✓ | ✓ |

## 实施步骤（Implementation Steps）

### M1：滴答 API 单向导入公历循环（已完成）

1. **核对代码事实**：确认 `TaskCore.request` 对 `calendarEvents.create`、`tasks.create`、`tasks.setRecurrence` 的操作名与入参；确认设置页现有结构，选定放导入卡片的位置。结果写入 NOTES。
   - 验证：NOTES 中列出操作名与入参示例。
2. **补需求条目**：在 `docs/modules/todo.md`（导入属于待办 / 日历共同入口，放 todo）新增 TODO-R66～：连接与授权、清单落点、去重与不重建、跳过与统计、凭据不出主进程。
   - 验证：条目编号唯一，代码注释可引用。
3. **纯转换规则** `dida-import-rules.ts`：
   - `startDate` + `timeZone` → 当地日期；只处理 `isAllDay: true` 且有 `repeatFlag` 的任务，定时任务跳过（原因 `timed`）。
   - 解析 `RRULE:`：支持 `FREQ=DAILY|WEEKLY|MONTHLY|YEARLY`、`INTERVAL`、`COUNT`、`UNTIL`；`WEEKLY` 的 `BYDAY`；`BYMONTH`/`BYMONTHDAY` 仅当与锚点日期一致时接受（日程月重复可用 `month-days`）；其余组合跳过（原因 `unsupported-rule`）。
   - `LUNAR:` 跳过（原因 `lunar`，M2 实现）。
   - 落点为日程 → `createCalendarEvent`（全天，`startDate = endDate = 锚点`，`recurrenceRule`，`markdown` 取 `content`/`desc`）；落点为待办 → `createTask`（`due` 为锚点日期）+ `setRecurrence`（`mode: 'fixed'`，`anchor: 'due'`）。
   - 有 `reminders` 时统计 `remindersDropped`。
   - 验证：`npm run test:core` 新增用例覆盖真实数据的脱敏样本（年重复带/不带 BYMONTHDAY、每 3 月 1 号、每月、LUNAR 跳过、时区换算跨日）。
4. **契约与 Mock**：`dida-import.ts` 定义 `getStatus`、`setCredentials`、`connect`、`disconnect`、`listRemoteLists`、`setListTargets`、`runImport`（返回统计）。回包不得包含 client_secret / token（参照 releases 拒绝回显地址的写法）。共享 Mock 用脱敏夹具。
   - 验证：`npm run typecheck`、`npm run test:contracts`。
5. **主进程 host**：凭据文件读写（0600）、OAuth（回调服务 + state 校验 + 超时）、`GET /open/v1/project`、`GET /open/v1/project/{id}/data`，按落点调用转换规则并经 `TaskCore.request` 写入，逐条更新映射。单条失败不中断，计入失败数。
   - 验证：用假的 `fetch`/假凭据跑核心或 host 单测（不访问真实滴答）；`npm run test:core`。
6. **设置页 UI**：连接状态与过期时间、client_id/secret 输入、授权按钮、清单列表与落点选择（日程 / 待办 / 不导入）、“导入”按钮与结果统计。
   - 验证：`npm run typecheck`；用户在开发版手动连接并导入（见 Validation 的自测清单）。
7. **收尾**：更新 `ai-wiki/external-apis.md`（滴答 Open API 要点）、`project-capabilities.md`；在 WALKTHROUGH 写影响范围、回归点、自测清单。

#### M1 实施结果

**已完成**

- 需求：`docs/modules/todo.md` 新增 TODO-R66～R70。
- 契约：`src/contracts/dida-import.ts`、`dida-import-wire.ts`，`result.ts` 新增错误码 `DIDA_UNAVAILABLE`（带 `reason`），`desktop.ts` 桥接类型新增 `didaImport`。
- 规则：`src/core/dida-import-rules.ts`（纯函数，无 Node 依赖）。
- 主进程：`src/main/dida-import-host.ts`（凭据文件、OAuth 回调、GET、导入编排），`src/main/app.ts` 注册 IPC。
- 客户端与 preload：`src/client/dida-import-client.ts`、`src/preload/index.ts`。
- 界面：`src/renderer/pages/dida-import.tsx`，设置对话框新增“滴答清单导入”。
- 测试：`tests/dida-import-rules.test.ts`（6 项，test:contracts）、`tests/dida-import-host.test.ts`（2 项，test:core）；脚本 `scripts/test-contracts.mjs`、`scripts/test-core.mjs` 已登记。

**影响范围（Impact analysis）**

- 新增 IPC 通道 `dida-import:*`（7 个），只在主进程处理；渲染端桥接多了 `didaImport`。
- 错误联合类型多了 `DIDA_UNAVAILABLE`；按 `code` 穷举分支的代码不受影响（`errorText` 走默认 message）。
- 导入经 `TaskCore.request` 写入，与界面手动创建走同一校验和变更广播。
- 新文件 `userData/dida-import.json`（0600）；没有数据库变更，没有新增依赖。

**可能回归点（Regression risks）**

- 设置对话框：新增一个字段和一个替换式对话框（与作品发售管理相同模式）。
- 授权回调固定监听 `127.0.0.1:8522`，只在点击授权时启动，结束或 5 分钟超时后关闭。
- 滴答若拒绝 `tasks:read` 单独作为 scope（未实测），授权会失败，需要改为 `tasks:read tasks:write`。失败提示会带上滴答返回的 OAuth 错误码（如 `invalid_scope`），便于判断。
- 每次导入先重新读取清单；已在滴答删除的清单即使仍在落点设置里也直接忽略，不会让整次导入失败。
- **提交依赖**：`dida-import-host.ts` 引用 `src/main/json-file.ts`，该文件来自同一工作区里另一项尚未提交的改动（dock / env 相关）。M1 不能脱离它单独提交。

**验证**

| 命令 | 结果 |
|---|---|
| `npm run typecheck` | 通过 |
| `npm run test:contracts` | 368 项全部通过（含浏览器打包检查） |
| `npm run test:core` | 373 项中 372 通过；失败的 1 项是 `subtasks.test.ts` 的 schema 2 升级用例，期望项目行没有 `directory` 字段，属于 schema 16（提交 67c5b9d）遗留，与本次改动无关，未处理 |

未执行：`npm run build`、`test:desktop`（需授权）。真实滴答授权与导入：用户已于 2026-10-23 按自测清单自测，验收通过。

**自测清单（Test checklist，建议用户执行）**

1. 在 developer.dida365.com 创建应用，Redirect URI 填 `http://127.0.0.1:8522/callback`。
2. `npm start` 启动开发版 → 设置 → 滴答清单导入 → 填 client_id / client_secret → 保存。
3. 点“去浏览器授权”，在浏览器同意后回到 reiPanel，应显示“已连接，授权到 ……”。
4. 点“读取清单”，把“🎂生日提醒”设为“日历日程”、“💰定期支出”设为“待办”，点“导入”。预期：新建日程 7、待办 2；跳过农历 5；提醒未导入若干。
5. 日历中核对一条公历生日落在正确日期（例如滴答显示 10 月 19 日的那条）。
6. 待办中核对“交房租”：截止 2027-01-01，每 3 个月重复。
7. 再点一次“导入”：新建 0、已导入过 9。
8. 点“断开”：状态变为“还没有接入”；`userData/dida-import.json` 中 `clientSecret` 和 `token` 为 null。

### M2：农历每年重复（已完成）

1. **核对代码事实**：读 `calendar-event-recurrence-dates.ts` 的 `calendarSlots` / `searchDate` 与渲染端重复规则编辑器，确认新增 unit 后哪些分支需要处理（含 `switch` 穷举、Mock 夹具、编辑器）。在 Electron 开发版控制台验证 `Temporal.PlainDate.from({ calendar: 'chinese', year, monthCode: 'M08', day: 29 })` 可用。结果写入 NOTES。
2. **补需求条目**：`docs/modules/calendar.md` 新增农历每年重复的行为（闰月、小月三十的处理、显示文案）。
3. **契约**：`calendarRecurrenceRuleSchema.schedule` 新增 `{ unit: 'lunar-year', interval, month: 1–12, day: 1–30 }`；`month` 指平月（不含闰月）。规则以 JSON 存储，不需要迁移。
   - 验证：`npm run test:contracts`。
4. **展开逻辑**：按农历年逐年生成 `monthCode = M{month}`、`day`，`overflow: 'constrain'`（小月没有三十时取廿九），转回 ISO 日期；闰月同号月份不额外生成。与例外（单次修改 / 取消）、`until` / `count` 结束条件、`missingYears` 覆盖统计配合。
   - 验证：`npm run test:core` 新增用例：农历八月廿九跨多年（2027-09-29、2028-10-17）、六月初二、腊月初九跨公历年、闰月年份、三十落在小月。
5. **导入接上 LUNAR**：`dida-import-rules.ts` 把 `LUNAR:FREQ=YEARLY;INTERVAL=n;BYMONTH=m;BYMONTHDAY=d` 转为 `lunar-year`，只允许落点为日程；落点为待办时跳过（原因 `lunar-task`）。
   - 验证：`npm run test:core`。
6. **渲染端**：日历详情显示“每年农历 X 月 X 日”；编辑器对农历规则只读展示并允许改为其他规则或删除，不提供新建农历规则入口（如需要再单开）。
   - 验证：`npm run typecheck`；用户在开发版查看导入的农历生日。
7. **收尾**：更新 ai-wiki 与 WALKTHROUGH。

#### M2 实施结果

**已完成**

- 需求：`docs/modules/calendar.md` 新增 CALENDAR-R29～R31；`todo.md` 的 TODO-R69 改为农历可导入为日程。
- 契约：`calendarRecurrenceRuleSchema.schedule` 新增 `{ unit: 'lunar-year', interval, month: 1–12, day: 1–30 }`。规则以 JSON 存储，无数据库变更。
- 展开：`src/core/calendar-event-recurrence-dates.ts` 新增农历分支（`lunarParts` / `lunarDate`，带缓存）。所有日程展开都经过 `calendarSlots`，其他代码无需改动。
- 导入：`dida-import-rules.ts` 把 `LUNAR:FREQ=YEARLY;INTERVAL;BYMONTH;BYMONTHDAY` 转为 `lunar-year`；落点为待办时仍跳过（原因 `lunar`）。
- 显示：`renderer/lib/time.ts` 的 `eventRecurrenceLabel` 显示“每年农历八月廿九”；导入界面文案同步更新。
- 测试：新增 `tests/calendar-lunar.test.ts`（4 项），同时登记在 test:contracts（Node ICU）和 test:core（Electron ICU）；`dida-import-rules.test.ts` 新增 LUNAR 用例，`dida-import-host.test.ts` 改为农历条目也会创建。

**影响范围（Impact analysis）**

- 日程重复规则多了一种 unit；`calendarSlots` 之前把“其余情况”都当作工作日处理，现在农历分支排在它前面。
- 已有日程数据不受影响（旧规则里没有 `lunar-year`）。
- 用户在 M1 导入时被跳过的 5 条农历生日没有记入映射表，再次点“导入”会新建这 5 条。

**可能回归点（Regression risks）**

- 农历换算依赖运行环境的 ICU。已在 Node 24（ICU 随 Node）和 Electron 44（ICU 78.2）下验证结果一致；渲染进程（Chromium）只显示文案，不做换算。
- `@js-temporal/polyfill` 0.5.1 的中国历在 Electron 44 下会抛错（`Unexpected leap month suffix: Mo12`），所以没有用它，改用 `Intl.DateTimeFormat('en-u-ca-chinese')`。以后若改用 Temporal 的 chinese 日历，需要先在 Electron 中验证。
- **已知限制**：ICU 把 2027 年农历正月初一算在 2 月 7 日，滴答和通行万年历是 2 月 6 日（当月朔日在北京时间午夜前后的边界情况），所以 2027 年正月里的农历日期都会晚一天。实测只影响 2027 年正月这一个月；导入的那条正月十九生日在 2027 年会显示在 2 月 25 日。本阶段不做修正。
- 单个农历日期最多格式化约 85 次再命中，结果有缓存；展开范围通常是一个月到一年，开销可忽略。

**验证**

| 命令 | 结果 |
|---|---|
| `npm run typecheck` | 通过 |
| `npm run test:contracts` | 373 项全部通过 |
| `npm run test:core` | 377 项中 376 通过；失败的仍是 HEAD 上已有的 `subtasks.test.ts` schema 2 升级用例，与本次无关 |
| 农历测试单独在 Node 与 Electron 下运行 | 各 4 项通过 |
| 用真实滴答数据核对 5 条农历生日（Node 与 Electron 结果相同） | 4 条与滴答完全一致；正月十九那条在 2027 年差一天（滴答 02-24，本应用 02-25），2028、2029 年一致 |

未执行：`npm run build`、`test:desktop`（需授权）。真实导入农历生日：用户已于 2026-10-23 自测，验收通过。

**自测清单（Test checklist，建议用户执行）**

1. `npm start` 启动开发版 → 设置 → 滴答清单导入 → 点“导入”。预期：新建日程 5（农历生日），已导入过 9。
2. 打开一条农历生日（如滴答显示农历八月廿九的那条），详情应显示“重复日程 · 每年农历八月廿九”。
3. 在日历中翻到 2027 年 9 月和 2028 年 10 月，核对它分别落在 9 月 29 日、10 月 17 日（与滴答一致）。
4. 再检查一条腊月的农历生日：它应落在次年 1 月或 2 月。正月十九那条在 2027 年会显示在 2 月 25 日（比滴答晚一天，见已知限制），2028 年起与滴答一致。
5. 再点一次“导入”：新建 0、已导入过 14。

## Progress Checklist

- [x] M1-1 核对 TaskCore 操作与设置页结构
- [x] M1-2 补 TODO-R66～ 需求条目
- [x] M1-3 `dida-import-rules.ts` 公历转换 + 单测
- [x] M1-4 契约、client、preload（不做共享 Mock，见 Decision Log）
- [x] M1-5 主进程 host（凭据、OAuth、GET、编排写入）
- [x] M1-6 设置页导入卡片
- [x] M1-7 ai-wiki 与 WALKTHROUGH
- [x] M2-1 核对重复展开与编辑器分支、Electron 农历可用性
- [x] M2-2 补 calendar.md 农历条目
- [x] M2-3 契约新增 `lunar-year`
- [x] M2-4 农历展开 + 单测
- [x] M2-5 导入接上 LUNAR
- [x] M2-6 渲染端显示（界面没有重复规则编辑器，只需改文案）
- [x] M2-7 ai-wiki 与 WALKTHROUGH

## Validation

可直接运行：

- `npm run typecheck`
- `npm run test:contracts`
- `npm run test:core`

需用户授权或用户操作：

- `npm run build`、`npm run test:desktop`（全量构建 / 桌面 smoke，需授权）。
- 真实导入：用户在开发版设置里填入自建应用的 client_id / secret、完成授权、选择“🎂生日提醒 → 日程”“💰定期支出 → 待办”，点击导入。核对：
  - 统计：M1 应为新建 9、跳过农历 5；M2 后再导入应为新建 5、已存在 9。
  - 日历里公历生日落在正确日期（检查一条 `T16:00Z` 的样本，日期应为次日）。
  - 交房租为每 3 个月 1 号；再次导入不产生重复条目。
  - M2：农历生日在 2027、2028 年的公历日期与滴答一致。

## 风险 & 回滚（Risks & Rollback）

- **凭据泄露**：client_secret 与 token 明文存在本机文件。缓解：0600 权限、只在主进程使用、回包和日志不含凭据、文件不进仓库。回滚：在设置里断开连接即删除文件中的凭据。
- **回调端口占用**：8522 被占用时授权失败。缓解：明确报错提示；端口写成常量，用户改自建应用的回调地址后可同步修改。
- **规则转换偏差**：RRULE 只支持白名单组合，其余跳过，不做“近似”转换，避免日期出错。
- **农历计算依赖 ICU**：Temporal polyfill 的中国历依赖 `Intl`。Node 已验证可用，Electron 需在 M2-1 验证；不可用时 M2 停下重议。
- **重复规则契约变更（M2）**：新增 unit 后，未处理该 unit 的代码可能报错。M2-1 先列出全部分支。
- **导入写入用户数据**：导入会在 reiPanel 中创建日程和待办。回滚：映射表记录了全部导入条目 ID，可按映射逐条删除（M1 不做“一键撤销导入”，需要时再加）。
- **滴答接口变化**：Open API 返回字段多于文档（本机 MCP 就因此报错）。解析时只读需要的字段，忽略多余字段。

## Decision Log

- 2026-10-23：创建计划。数据源选 Open API 而非 iCal（iCal 无法表达农历）；凭据与映射存 `userData/dida-import.json`，不迁移数据库、不用钥匙串；导入只补缺不更新、删除后不重建；农历只支持日历日程。原因：见背景与关键设计决定。
- 2026-10-23：M1 实施调整。①待办落点改用截止日期（`due`，`anchor: 'due'`），因为滴答全天任务的开始与截止相同，定期支出语义上是截止日。②不做共享 Mock：与 dock 一样是主进程专属模块，渲染端只在 tasks 模式使用，Mock 不增加验收价值。③OAuth scope 只申请 `tasks:read`（最小权限）。④用户确认待确认问题全部采用推荐：自建 OAuth、农历三十小月取廿九、定期支出导入为待办、M1 不做一键撤销、滴答侧改动以后另开 workstream。
- 2026-10-23：用户自测后确认 M1 验收通过，M1 标记为已完成，M2 进入开发中。
- 2026-10-23：M2 实施调整。①农历换算改用 `Intl.DateTimeFormat('en-u-ca-chinese')`，不用 Temporal polyfill 的 chinese 日历：后者在 Electron 44（ICU 78.2）下抛 `Unexpected leap month suffix`，Intl 在 Node 与 Electron 结果一致。②落点为待办的农历条目沿用跳过原因 `lunar`，不新增 `lunar-task`，界面文案注明“待办不支持”。③界面没有日程重复规则编辑器，M2-6 只需改显示文案。
- 2026-10-23：用户接受 2027 年农历正月晚一天的已知限制，自测后确认 M2 验收通过，M2 标记为已完成；workstream 全部阶段完成，待归档。
