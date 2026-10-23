# FTR-2026-10-23-dida-import 笔记

已核对的事实（2026-10-23）。个人数据已脱敏，不在 ai-wiki 中记录真实姓名和生日。

## 滴答 Open API（国内版）

- 官方文档入口 https://developer.dida365.com/docs#/openapi 是单页应用，WebFetch 读不到（404/403），Context7 无收录。以下要点来自真实接口返回和本机滴答 MCP 源码（`~/self-work/ai/Dida365MCP/src/config.ts`、`oauth.ts`）。
- 授权：`https://dida365.com/oauth/authorize`（`client_id`、`redirect_uri`、`response_type=code`、`scope`、`state`）；换 token：POST `https://dida365.com/oauth/token`（`grant_type=authorization_code`）。scope 为 `tasks:read tasks:write`（MCP 固定申请，本功能只需读）。
- token 有效期约 180 天（实测 expires_at 为授权后约 180 天），返回中没有 refresh token。
- 接口：`GET https://api.dida365.com/open/v1/project`；`GET /open/v1/project/{id}/data` 返回 `{ project, tasks[], columns[] }`，只含未完成任务。
- 任务字段（实测）：`id, projectId, title, content, desc, kind, isAllDay, isFloating, startDate, dueDate, timeZone, repeatFlag, repeatFrom, reminders, priority, status, sortOrder, etag, etimestamp, createdTime, modifiedTime, completedTime, columnId, progress`。字段多于 MCP 的输出 schema，所以 MCP 的读任务接口全部报校验错误。
- 日期：`startDate` 为 UTC 时刻，如 `2027-10-18T16:00:00.000+0000`，按 `timeZone: Asia/Shanghai` 换算为 2027-10-19。农历条目有 `T00:00Z` 与 `T16:00Z` 两种写法。`startDate` 是下一次待发生日期。
- `repeatFlag` 样本：
  - `RRULE:FREQ=YEARLY;INTERVAL=1`
  - `RRULE:FREQ=YEARLY;INTERVAL=1;BYMONTH=7;BYMONTHDAY=17`（与锚点一致）
  - `RRULE:FREQ=MONTHLY;INTERVAL=3;BYMONTHDAY=1`
  - `RRULE:FREQ=MONTHLY;INTERVAL=1`
  - `LUNAR:FREQ=YEARLY;INTERVAL=1;BYMONTH=8;BYMONTHDAY=29`（滴答私有格式，月日为农历）
- `repeatFrom` 取值 `"0"` 和 `"2"`，与规则类型无明显对应，含义未查到；导入不依赖它。
- `reminders` 形如 `TRIGGER:-P6DT15H0M0S`、`TRIGGER:P0DT9H0M0S`，reiPanel 无对应模型。

## 用户数据概况

- “🎂生日提醒”：12 条，7 条公历（RRULE YEARLY）、5 条农历（LUNAR），全部全天。
- “💰定期支出”：2 条，全天，按月 / 每 3 月。

## reiPanel 代码事实

- ID 必须是小写 UUID v4（`contracts/result.ts` 的 `taskIdSchema`），创建接口由调用方传入 ID。
- 日程重复规则 `calendarRecurrenceRuleSchema`：day / week(weekdays) / month(month-days | nth-weekday) / year / workday，结束条件 never / until / count。无农历。
- 待办重复规则 `recurrenceRuleSchema`：`mode: fixed | after_completion`、`anchor: planned | due`，单位 day / week / month / year，无 `on:` 选项（月内日期由锚点决定）。
- 待办重复状态存 `task_recurrences.state_json`（JSON），日程系列状态也是 JSON，新增 unit 不需要 DDL。
- 待办已有 `source` 字段，但目前只有发售来源，扩展它需要改契约；本计划改用 userData 映射表去重。
- 主进程可通过 `TaskCore.request(operation, input)` 调用核心操作（`src/main/task-core.ts`）。
- 农历：`@js-temporal/polyfill` 0.5.1 在 Node 中验证通过：`Temporal.PlainDate.from('2027-09-29').withCalendar('chinese')` → `M08` / 29；农历 2028 年八月廿九 → 2028-10-17；六月初二 → 2028-07-23。Electron 中验证失败，见下节。
- 凭据不能用系统钥匙串（全局规则），参考 releases 私密地址“只回掩码”的做法。

## M1 实施中确认的事实

- 核心写入操作名：日程 `calendarEvents.create`；待办 `create`、`setRecurrence`（任务操作在 `TaskCore.request` 中不带前缀）。`setRecurrence` 需要 `expectedRevision`，新建任务的 revision 为 1。
- 待办创建不接收备注，导入的待办不带滴答正文；日程的 `markdown` 取滴答 `content`，为空时取 `desc`。
- `Temporal.Instant.from` 能直接解析滴答的 `+0000` 偏移写法。
- 错误码是封闭联合（`result.ts` 的 `TaskError` 与 `taskErrorSchema` 要同时改）。
- `test:core` 中 `subtasks.test.ts` 的 schema 2 升级用例在本次改动前就失败（期望项目行无 `directory`，schema 16 新增了该列）。

## M2 实施中确认的事实

- Electron 44.9.0：`process.versions.icu` 为 78.2，V8 15.2 自带全局 `Temporal`。`@js-temporal/polyfill` 0.5.1 的 chinese 日历在其中读取 `year` 时抛 `RangeError: Unexpected leap month suffix: Mo12`；Node 24 下正常。
- `Intl.DateTimeFormat('en-u-ca-chinese', { timeZone: 'UTC', year/month/day: 'numeric' }).formatToParts` 在 Node 与 Electron 下输出一致：`relatedYear`（农历年对应的公历年）、`month`（闰月为 `5bis`）、`day`。
- 日程所有展开（单日查找、范围展开、工作日年份）都经过 `calendarSlots`；`calendarRecurrenceHolidayYears` 与节假日上下文只关心 `workday`，农历不需要节假日数据。
- 渲染端没有日程重复规则编辑器，重复规则只在 `forms.tsx` 以 `eventRecurrenceLabel` 显示。
- 参考日期（ICU）：农历八月廿九 2027→09-29、2028→10-17、2029→10-06；八月三十在 2027、2028 年没有，取廿九；2029-10-07 有三十。2028 年有闰五月。
- ICU 与滴答的差异：ICU 中国历把 2027 年正月初一算在 2027-02-07，滴答（及通行万年历）为 2027-02-06。真实数据 5 条农历生日中，正月十九那条 2027 年差一天（滴答 02-24，ICU 02-25），其余 4 条及 2028、2029 年全部一致。Node 与 Electron 结果相同。
- `interval > 1` 时，如果起点在该农历年的日期之后，第一次发生在 `起点农历年 + interval`，而不是下一年。真实数据都是每年一次，界面也不能新建农历规则，暂不处理。
