# 滴答清单单向导入 · 完成说明

- Workstream：`FTR-2026-10-23-dida-import`
- 完成日期：2026-10-23（M1、M2 均已由用户自测验收）
- 计划与逐阶段实施结果：[IMPLEMENTATION_PLAN.md](IMPLEMENTATION_PLAN.md)；实测事实：[NOTES.md](NOTES.md)

## 交付内容

在设置 → “滴答清单导入”中，用户填入自建滴答开放平台应用的 client_id／client_secret，经浏览器 OAuth 授权（只申请 `tasks:read`）后，按清单选择导入位置（日历日程／待办／不导入），一键把滴答里未完成、全天、带重复规则的事项单向导入 reiPanel。

- **M1**：公历重复（按天、周含星期几、月、年，间隔、次数、截止日期）。日程带滴答正文；待办以截止日期为基准、按固定日期重复，放入 Inbox。
- **M2**：日程新增“农历每年”重复（CALENDAR-R29～R31），滴答的 `LUNAR:` 规则导入为日程；待办不支持农历。
- 导入可反复执行：导入过的滴答条目一律跳过，删除后也不重建；滴答侧的修改和删除不同步。结果按新建、已存在、跳过原因、提醒未导入、失败分别计数。

需求：`docs/modules/todo.md` TODO-R66～R70，`docs/modules/calendar.md` CALENDAR-R29～R31。

## 影响范围（Impact analysis）

| 层 | 文件 |
|---|---|
| 契约 | 新增 `src/contracts/dida-import.ts`、`dida-import-wire.ts`；`result.ts` 新增错误码 `DIDA_UNAVAILABLE`；`desktop.ts` 桥接新增 `didaImport`；`calendar-event-recurrence.ts` 新增 `lunar-year` |
| 核心 | 新增 `src/core/dida-import-rules.ts`；`calendar-event-recurrence-dates.ts` 新增农历展开 |
| 主进程 | 新增 `src/main/dida-import-host.ts`；`app.ts` 注册 7 个 `dida-import:*` IPC 通道 |
| 客户端 | 新增 `src/client/dida-import-client.ts`；`src/preload/index.ts` |
| 渲染端 | 新增 `src/renderer/pages/dida-import.tsx`；`app.tsx` 设置对话框；`lib/time.ts` 农历文案 |
| 测试 | 新增 `tests/dida-import-rules.test.ts`、`dida-import-host.test.ts`、`calendar-lunar.test.ts`；`scripts/test-contracts.mjs`、`test-core.mjs` 登记 |

- 没有数据库变更，没有新增依赖。新增本机文件 `userData/dida-import.json`（0600），保存 client_id、client_secret、token、清单落点和导入映射；密钥只在主进程使用，回包、日志和错误中不出现。
- **提交依赖**：`dida-import-host.ts` 引用 `src/main/json-file.ts`，该文件来自工作区里另一项尚未提交的改动，需一起提交。

## 可能回归点（Regression risks）

- 设置对话框新增一个字段和一个替换式对话框（与作品发售管理相同模式）。
- 日程重复规则多了 `lunar-year`；`calendarSlots` 原本把其余情况都视为工作日，农历分支排在它前面。
- 授权回调只在点击授权时监听 `127.0.0.1:8522`，结束或 5 分钟后关闭；端口被占用会报错。
- 农历换算依赖运行环境的 ICU（`Intl` 中国历）。不要改用 `@js-temporal/polyfill` 0.5.1 的 chinese 日历，它在 Electron 44 下会抛错。

## 已知限制

- ICU 把 2027 年农历正月初一算在 2 月 7 日（滴答与通行万年历为 2 月 6 日），2027 年正月内的农历日期会晚一天；用户的数据中只有正月十九那条受影响（2027-02-25，滴答为 02-24）。用户已接受。
- 提醒不导入；农历待办不支持；界面不能新建农历规则（只能导入）。
- 农历规则 `interval > 1` 且起点晚于当年日期时，第一次发生在“起点农历年 + interval”。
- 滴答 token 约 180 天、无 refresh token，过期后需重新授权。

## 验证

| 命令／检查 | 结果 |
|---|---|
| `npm run typecheck` | 通过 |
| `npm run test:contracts` | 373 项全部通过 |
| `npm run test:core` | 377 项中 376 通过；失败的是 HEAD 上已有的 `subtasks.test.ts` schema 2 升级用例（schema 16 新增 `directory` 列后未更新），与本 workstream 无关 |
| 农历测试分别在 Node 与 Electron 下运行 | 各 4 项通过 |
| 真实数据核对 5 条农历生日 | 4 条一致，1 条仅 2027 年差一天 |
| 用户真实授权与导入（M1、M2 自测清单） | 用户 2026-10-23 自测，验收通过 |

未执行：`npm run build`、`npm run test:desktop`（需授权）。

## 回归自测清单（Test checklist）

1. 设置 → 滴答清单导入：状态显示“已连接，授权到 ……；已导入 N 条”。
2. 点“读取清单”，各清单的导入位置与上次设置一致。
3. 点“导入”：新建 0，已导入过数量等于之前导入的总数。
4. 日历中公历生日日期与滴答一致；农历生日详情显示“每年农历 X 月 X 日”。
5. 待办“交房租”截止 2027-01-01，每 3 个月重复。
6. 点“断开”后状态变为“还没有接入”，`userData/dida-import.json` 中 `clientSecret`、`token` 为 null，导入映射保留。
