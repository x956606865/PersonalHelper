# F-H01 中国大陆节假日与调休

更新日期：2026-10-20。

## 1. 交付状态与入口

| 项目 | 内容 |
| --- | --- |
| 文档／核心状态 | 核心可联调；契约、SQLite 缓存、后台刷新、Worker／IPC、聚合接线及 Mock 已实现 |
| UI 状态 | 正式今日／日历标记、来源详情和刷新交互未实现；开发壳仅用于验证 |
| 契约版本 | Holidays 0.1.0；Schedule 0.3.0；应用 0.0.11；SQLite schema 10 |
| 对应需求 | [HOLIDAY-R1–R8](../../modules/holidays.md)、[TODAY-R2](../../modules/today.md)、[CALENDAR-R12、R19](../../modules/calendar.md) |
| 核心代码 | [投影](../../../src/core/holiday-projection.ts)、[缓存](../../../src/core/holiday-store.ts)、[刷新服务](../../../src/core/holiday-refresh.ts)、[来源解析](../../../src/core/holiday-data.ts) |
| 公共类型与客户端 | [holidays.ts](../../../src/contracts/holidays.ts)、[客户端](../../../src/client/holidays-client.ts)；`window.reiPanel.holidays`，先确认 `mode === 'tasks'` |
| Mock／夹具／示例 | [独立 Mock](../../../src/mocks/holidays.ts)、[场景](../../../src/mocks/holiday-fixtures.ts)、[共享工作区](../../../src/mocks/workspace.ts)、[可执行示例](../../../src/examples/holidays-client.ts) |
| 负责人 | Codex 交付核心、Mock、验证和对接文档；UI 开发者负责页面、交互与动效 |
| 最近验证 | 2026-10-20：typecheck、契约与核心测试通过；具体数量、开发／打包桌面、重启与最终证据统一见[本轮交付报告](../holidays-core.md)，不以旧版报告代替本轮验证 |

## 2. 功能目的与范围

今日页读取当天放假／补班标记，日历读取整个窗口的日期分类；来源详情展示公告、内容版本及最近检查结果。未来仅工作日重复可消费同一套 `isWorkday` 和完整性信息，本阶段没有重复日程引擎。也不提供地区／企业自定义假期、农历推算、节假日编辑、任务自动改期或 RSS。

依据是国务院办公厅的年度放假和调休公告，获取服务是 [NateScarlet/holiday-cn](https://github.com/NateScarlet/holiday-cn) 的年度 JSON；这两者不是同一来源角色。固定请求 `https://raw.githubusercontent.com/NateScarlet/holiday-cn/master/<year>.json`，调用方只能选年份，不能传 URL。保存的 `papers` 指向官方公告；后续远程内容经过结构和范围校验，不等同逐次人工核对公告。

内置已核对的 2025、2026 年数据，首次查询无需等待网络。核对时间、原公告和第三方 MIT 许可见[来源清单](../../../src/core/holiday-seeds/README.md)与[许可文件](../../../src/core/holiday-seeds/LICENSE)。启动种子只填补缺少内容的年度，不覆盖已下载修订。缓存可离线读取不代表应用完整离线能力已经交付。

完整流程：进入页面 → 先订阅 → 查询本地快照 → 显示日期与年度状态 → 用户手动刷新所需年份 → 逐年解释报告 → 重查快照。离开页面取消订阅并忽略迟到结果；已发出的刷新仍可能提交，取消等待不会回滚缓存。

## 3. 数据对象与字段

返回统一为 `Promise<Result<T>>`，结构为 `{ok:true,value:T}` 或 `{ok:false,error:TaskError}`，见 [Result](../../../src/contracts/result.ts)。以下输出字段全部必有、只读、无调用方默认值；可空字段明确使用 null，不通过省略表示空值。没有 UUID、用户 revision 或附件路径；日期身份是 `date`，年度身份是公告标题年份 `year`。

| HolidayDay 字段 | 类型／可空 | 含义与约束 |
| --- | --- | --- |
| `date` | string，非空 | 0001–9999 年的真实 `YYYY-MM-DD`，仅日期，不做时区换算 |
| `kind` | `holiday` / `makeup-workday` / `weekday` / `weekend` / `unknown` | 依次为明确放假、明确补班、覆盖充分的普通周一至周五、覆盖充分的普通周末、资料不足 |
| `name` | string 或 null | 放假／补班名称去首尾空白后 1–100 字符；普通日期和 unknown 为 null |
| `isWorkday` | boolean 或 null | weekday／makeup-workday 为 true；holiday／weekend 为 false；unknown 必须为 null，不能转换为 true 或默认为工作日 |
| `sourceYears` | number[] | 实际参与判断的可用公告年份，互不重复、最多 3 个；显式记录只含最终获胜年度，普通日期含全部所需年度，unknown 可为空 |
| `missingYears` | number[] | 缺少的所需公告年份，互不重复、最多 3 个；仅 unknown 为非空，其余均 `[]` |

普通日期需要本年度公告；12 月需要本年和次年公告，9999 年 12 月只需要 9999 年。明确放假／补班记录优先，即使其他所需年度缺失，也可以确认该日期；同一天有多份公告记录时采用较新的公告年度。只有没有明确记录且所需年度全部可用，才按星期规则判断。一个日期已确认不代表整年完整，仍应展示 `years` 中缺失的年度。

| HolidayYearStatus 字段 | 类型／可空 | 含义与约束 |
| --- | --- | --- |
| `year` | number | 公告标题年份，整数 1–9999；不是每条记录日期的年份，公告可含上一年 12 月 |
| `availability` | `available` / `missing` | 有无有效年度内容；上次更新失败不自动变为 missing |
| `origin` | `bundled` / `remote` / null | 当前内容来自内置或下载；missing 时为 null，相同远程内容不会把 bundled 改成 remote |
| `version` | string 或 null | 标准化业务数据的 SHA-256，64 位小写十六进制；missing 时为 null，不是递增修订号 |
| `papers` | string[] | 最多 20 个公告链接；available 至少一个，missing 为 `[]`。每个至多 2048 字符，只允许 HTTPS `gov.cn`／`www.gov.cn`，不含认证或端口 |
| `updatedAt` | UTC ISO 毫秒时刻或 null | 当前内容的取得／内置核对时刻；不表示公告发布日期。missing 为 null；内容未变或失败时保持不变 |
| `lastCheckedAt` | UTC ISO 毫秒时刻或 null | 最近一次远程检查完成时刻，成功和失败都更新；从未检查为 null |
| `lastError` | `network` / `not-found` / `invalid-data` / null | 最近一次远程检查错误；有错误必有 lastCheckedAt，成功检查清为 null。null 也可能表示尚未检查，结合 lastCheckedAt 判断 |

| 查询／操作对象及字段 | 必填／范围 | 返回语义 |
| --- | --- | --- |
| `HolidayQuery.startDate`、`endDate` | 两字段必填，真实 YYYY-MM-DD，0001–9999 年 | 首尾均包含，共 1–366 个民用日期，结束不早于开始；无 timeZone、类型、项目或分页参数 |
| `HolidayRefreshInput.years` | 必填 number[]，1–3 个互不重复的 1–9999 整数 | 无默认值，空数组和重复年份拒绝，不接受 URL |
| `HolidaySnapshot.startDate`、`endDate` | string，必有 | 精确回显查询端点 |
| `HolidaySnapshot.days` | HolidayDay[]，必有 | 1–366 项，日期升序逐日完整覆盖，每日恰好一次；缺资料仍返回 unknown，绝不以空数组代表缺失 |
| `HolidaySnapshot.years` | HolidayYearStatus[]，必有 | 1–3 项，所需公告年度去重后升序排列，包括缺失年度；366 天窗口加 12 月规则最多涉及三年 |
| `HolidayRefreshReport.years` | HolidayYearStatus[]，必有 | 1–3 项，与请求年份一一对应，当前实现按请求顺序返回；UI 按 year 匹配。整体 ok 不代表每年成功更新，逐项检查 lastError |

所有公开输入均 strict，未知字段拒绝，不做字符串转数字或隐式日期补齐；没有修改／清空字段接口。输出快照及事件也严格校验，并拒绝与原查询范围或刷新年份不匹配的回复。

## 4. 查询能力

签名 `query(input: HolidayQuery): Promise<Result<HolidaySnapshot>>`，类型从 `src/contracts/holidays` 导入。最小运行示例：

```ts
import { createMockHolidays } from '../../../src/mocks/holidays';
const { client } = createMockHolidays();
const result = await client.query({ startDate: '2026-10-01', endDate: '2026-10-12' });
if (result.ok) {
  for (const day of result.value.days) console.log(day.date, day.kind, day.isWorkday);
} else console.error(result.error.code);
```

查询只读本地缓存，不联网、不触发刷新、不修改检查时间，也不产生事件。返回当前已保存内容和检查状态；没有年度数据是正常成功快照中的 missing／unknown，不是 NOT_FOUND 或空结果。超过 366 天分窗读取，跨请求不保证同一个数据库快照。历史日期按当前缓存计算，不提供历史版本回放。

所有日期使用公历民用日期，节假日不随查询时区移到前后一天。Schedule 仍用 timeZone 归日任务和定时日程；节假日按它给出的 startDate／endDate 或 date 原样查询。项目归档、任务完成、日程删除均不影响节假日。

## 5. 操作能力

| 项目 | `refresh(input: HolidayRefreshInput): Promise<Result<HolidayRefreshReport>>` |
| --- | --- |
| 前置／校验 | 客户端可用；years 必填且满足第 3 节范围；年份无现存缓存也可刷新 |
| 成功含义 | 每年检查结果已保存，返回完整年度状态；来源失败也作为成功报告中的 lastError 返回，不表示所有下载都成功 |
| 原子性 | 每年完整校验后原子替换，不跨年总事务；一个年度失败不清空旧内容，也不撤销其他年度更新 |
| 副作用 | 更新缓存与检查元数据并发送失效事件；新年度修订可移除旧显式记录，不能将下载结果简单追加到旧数组；用户任务／日程日期不变 |
| 相同内容 | 只更新 lastCheckedAt、清除 lastError，保持 origin、version、updatedAt，事件 reason 为 checked |
| 并发／重复 | 同年度在途刷新合并；手动刷新绕过 24 小时自动检查限制。完成后再次调用会再次检查，没有 expectedRevision 或用户内容冲突流程 |
| 网络边界 | 固定 HTTPS 来源，拒绝重定向；单年度含正文读取总超时 5 秒，响应最多 1 MiB；格式、年份、重复日期、公告链接及日期范围须有效 |
| 失败 | 来源网络／404／数据错误分别记录到每年状态；存储／传输错误使用 Result，可能为 OUTCOME_UNKNOWN，按第 8 节恢复 |
| 取消 | 无 AbortSignal／取消接口。导航离开不取消刷新；正常应用退出中止并等待在途网络结束，再关闭数据库 |

真实 Worker 就绪后后台检查本机当前年份及前后一年，限制在 1–9999。某年从未检查、距上次检查至少 24 小时或系统时钟倒退时才检查；失败检查也参与这个间隔。它是启动检查，不承诺应用持续打开时每 24 小时轮询。查询无需等待此过程完成。

## 6. 状态与 UI 对应行为

| 当前状态／触发 | 新状态与 UI 行为 |
| --- | --- |
| 首次加载 | 先订阅再查询；加载期间保留日期上下文 |
| 有内置／远程缓存 | 展示分类及来源状态，区分内容更新时间和最近检查时间 |
| missing／unknown | 显示“该年节假日安排尚未获取”；列出 missingYears，提供刷新；不按星期猜测工作日 |
| available 且 lastError 非空 | 保留可用标记，同时显示上次检查失败和重试入口；不能表示“没有安排” |
| 手动刷新中 | 保留原缓存，显示刷新状态；避免重复点击，不乐观更改日期分类 |
| 报告部分年度失败 | 按年展示结果，再查询当前窗口；可只重试失败年度 |
| updated／checked 事件 | 使当前快照失效并重查；checked 也可能改变失败提示 |
| 存储／传输失败 | 保留上次快照并标记陈旧；OUTCOME_UNKNOWN 先读取实际缓存再决定重试 |
| 离开／重进、日期范围变化 | 取消监听或增加请求代次；忽略旧响应，重进重新订阅和查询 |

本功能无可编辑草稿、版本冲突、完成、归档或删除操作。若未来重复编辑遇到 unknown，必须保留未确认状态；具体等待／阻止保存交互由重复日程阶段确定。

## 7. 事件与流

签名 `subscribe(listener: (event: HolidayChangedEvent) => void): () => void`。返回值为取消函数。

| 完整载荷字段 | 类型与意义 |
| --- | --- |
| `type` | 固定 `holidays.changed` |
| `year` | 本次保存检查结果的公告年度，整数 1–9999 |
| `reason` | `updated`：内容版本变化；`checked`：内容相同或检查失败，仅检查状态变化 |

事件在年度事务提交后发出，广播到窗口；没有 revision、全局序号、快照或差量记录。多个年份可并行完成，没有跨年总顺序；不能假定操作回复早于事件。重新订阅不回放，漏事件、恢复前台后重新查询恢复。

先订阅再查询；每次失效启动新查询代次，仅接收最新结果。可以合并重复失效，但不能因查询正在进行而丢掉后来的事件。取消监听不终止在途读取或刷新。`schedule.subscribe` 同样包含该事件：切勿对所有事件无条件读取 revision，也不能按项目过滤全局节假日通知。

## 8. 错误与恢复

| 错误码／分类 | 结构化信息与副作用 | UI 恢复／重试 |
| --- | --- | --- |
| VALIDATION_ERROR | Result.error；issues 含 field/message，writeOutcome:not_committed | 修正范围、年份或未知字段；不要按自然语言 message 分支 |
| network | 成功报告里某年的 lastError；超时、连接、非 404 HTTP 或重定向等失败；lastCheckedAt 更新，旧内容保留 | 展示检查失败，网络恢复后按年手动重试 |
| not-found | 成功报告里的 lastError；HTTP 404；既有缓存仍保留，无缓存仍 missing | 仅表示获取地址不存在，不能据此声称官方尚未公布；稍后刷新 |
| invalid-data | 成功报告里的 lastError；JSON／编码／大小／字段／年份／日期等校验失败；旧内容保留 | 显示来源数据不可用，修复上游后刷新 |
| STORAGE_UNAVAILABLE | Result.error，writeOutcome:not_committed；缓存读取或确定未提交的保存失败 | 保留页面状态，存储恢复后重查；不能冒充逐年网络失败 |
| CORE_UNAVAILABLE | Result.error，writeOutcome:not_committed；查询传输中断、畸形或不匹配回复，或服务明确不可用 | 重新读取；查询没有写入副作用，不返回 OUTCOME_UNKNOWN |
| OUTCOME_UNKNOWN | Result.error，writeOutcome:unknown；刷新传输中断／畸形回复、年度提交不能确认，或部分年已保存而其他年遇到存储失败 | 先查询相关日期范围核对 years 状态，再决定刷新；不能声称整批未提交或清空缓存 |

逐年来源错误与整次调用错误必须分开。`ok:true` 时遍历报告的 lastError；`ok:false` 时没有可用的部分报告，重读缓存。查询任一年度的普通日期即可读取其状态，例如 YYYY-01-01；查询 12 月还会带回次年状态。

## 9. 调用示例与 Mock 场景

仓库依赖安装后运行 `npm run example:holidays`；该脚本运行[完整示例](../../../src/examples/holidays-client.ts)，覆盖订阅、有效缓存、未来缺失、逐年刷新结果、失败后重读和 finally 取消订阅，不需要 Electron 或公网。桌面可以将 tasks 模式下的 `window.reiPanel.holidays` 传入 `runHolidaysExample`。

```ts
import { runHolidaysExample } from '../../../src/examples/holidays-client';
import { createMockWorkspaceClient } from '../../../src/mocks/workspace';
import { sampleHolidays } from '../../../src/mocks/holiday-fixtures';
const holidayOptions = sampleHolidays('failed-cached');
const workspace = createMockWorkspaceClient({ holidays: holidayOptions });
await runHolidaysExample(workspace.holidays);
holidayOptions.loadYear = sampleHolidays('correction').loadYear;
await workspace.holidays.refresh({ years: [2026] });
const today = await workspace.schedule.today({ date: '2026-10-10', timeZone: 'Asia/Taipei' });
if (today.ok) console.log(today.value.holidays.days[0]);
```

| 场景 | 真实入口 | 核心结果／UI 检查 |
| --- | --- | --- |
| 正常 | `sampleHolidays('normal')` 或 `createMockHolidays()` | 默认内置 2025／2026；放假、补班和普通日期正确；Mock 不联网 |
| 缺失 | `sampleHolidays('missing')` | initialYears 为空、刷新 not-found；成功快照仍逐日 unknown，明确缺失提示 |
| 有缓存但失败 | `sampleHolidays('failed-cached')` | network，保留旧版本及内容，更新检查时间／错误 |
| 模拟修订 | `sampleHolidays('correction')` | 将 2026-10-10 改为模拟放假，updated 事件及聚合重查；这是合成测试数据，不是真实公告修订 |
| 多年混合 | `sampleHolidays('mixed')`，刷新 `[2025,2026,2027]` | 2025 成功、2026 network、2027 not-found，整体正常报告 |
| 延迟 | `sampleHolidays('slow')` 或 `latencyMs` | slow 为 30ms；可设 0–60000ms，检查加载、过期回复与取消订阅 |
| 存储／核心失败后恢复 | options.failure 设 STORAGE_UNAVAILABLE／CORE_UNAVAILABLE，再 delete options.failure | 动态生效；保留当前上下文后重新读取 |
| 动态来源恢复 | 替换 options.loadYear；可返回数据、失败或 Promise | 同一实例重试后清 lastError，修订替换缓存；无需重建工作区 |
| 共享聚合 | `createMockWorkspaceClient({holidays: options})` | holidays 与 schedule 使用同一缓存；刷新后 Today／Calendar 一致并收到失效 |

独立 Mock 返回 `{client, repository}`，UI 使用 client。`initialYears`、now、latencyMs 在创建时配置；failure 与 loadYear 支持上述动态切换，共享工作区也转发这两个动态选项。默认空工作区的来源事项为空，但仍含内置节假日。无需确认／预览／提交两阶段；本功能没有此类操作。

## 10. 跨模块影响

[Calendar](calendar-query.md) 的类型筛选新增 holiday，默认四类全开；`CalendarEntry.kind` 仍只有 event/task/milestone，节假日放在独立 `CalendarSnapshot.holidays`，选中 holiday 时为整个范围的 HolidaySnapshot，否则 null。项目筛选和归档开关不隐藏全局日期元数据；指定不存在项目仍按日历原契约拒绝。

[Today](today-query.md) 保留五组事项并固定提供当天 `holidays`，无节假日关闭筛选，也不能为 null。[直接编辑](today-actions.md)继续复用来源写接口；节假日不支持勾选完成、编辑或拖动。

刷新只改节假日缓存，不修改任务、里程碑或已保存日程日期。F-C02 工作日重复已使用相同完整性判断；缓存修订会重算未编辑虚拟排期而不改变根 revision，详见[重复日程](calendar-recurrence.md)。

## 11. 验证与验收

| 用例 | 需求 | 输入／期望 | 实际依据 |
| --- | --- | --- | --- |
| 放假覆盖工作日、补班覆盖周末 | HOLIDAY-R2、R6 | 内置 2026 放假／补班与公告一致 | [投影测试](../../../tests/holiday-projection.test.ts)；本轮 core 通过 |
| 缺年、12 月相邻年、9999 边界、较新公告优先 | HOLIDAY-R6、R7 | unknown 不产生 true；明确记录可确认；逐日完整覆盖 | [契约](../../../tests/holiday-contract.test.ts)与投影测试通过 |
| 迁移、种子幂等、修订移除、重开持久化 | HOLIDAY-R4、R8 | 用户数据保留；整年替换且种子不覆盖下载 | [缓存测试](../../../tests/holiday-store.test.ts)通过 |
| 24 小时限制、同年合并、查询不等网络、关闭排空 | HOLIDAY-R5 | 启动当前±1，手动绕过间隔，无退出后写库 | [刷新测试](../../../tests/holiday-refresh.test.ts)通过 |
| 逐年失败与未知结果区分 | HOLIDAY-R8 | 源失败保留缓存；部分存储保存不声称未提交 | 刷新、[客户端](../../../tests/holiday-client.test.ts)、[Worker](../../../tests/holiday-integration.test.ts)测试通过 |
| Today／Calendar 一致、全局项目筛选、无用户改期 | HOLIDAY-R3 | 同缓存、独立元数据、事件重查 | [聚合接线测试](../../../tests/holiday-schedule.test.ts)通过 |
| Mock 恢复与示例清理 | 对接约定 | 动态切换 failure/loadYear，取消监听 | [Mock 测试](../../../tests/holiday-mock.test.ts)通过 |
| 开发／打包双窗口与两次启动 | 对接约定 | 真实桥接、广播、持久化及版本 | 实际结果统一见[本轮交付报告](../holidays-core.md) |

本轮 typecheck、契约与核心测试已通过；具体数量、最终命令、桌面、构建、打包与来源证据由交付报告记录。正式页面的显示位置、来源跳转、键盘、焦点、加载反馈和动效尚未验收。

## 12. 已知限制与变更记录

只覆盖国务院办公厅年度安排，不表示所有纪念日、企业工作日或地区假期。年度标题文件可能更新；自动校验不能证明第三方整理事实完全正确。当前内置 2025／2026，未获取的未来年度明确 missing，不自动外推公告。12 月普通日期可能因次年数据缺失而 unknown，即使本年缓存可用。

正式 UI 和用户保存日期自动调整未交付；仅工作日重复已由 F-C02 接入；启动检查不是持续定时同步。没有实测的性能上限不作承诺。

| 日期／版本 | 变化 | 对 UI 的影响与迁移 |
| --- | --- | --- |
| 2026-10-20／Holidays 0.1.0 | 新增查询、刷新、状态与失效事件，schema 9 年度缓存 | 新增 holidays 客户端；以 kind／isWorkday／missingYears 显示完整性，按年处理刷新结果；数据库自动迁移 |
| 2026-10-20／Schedule 0.2.0 | Calendar 默认 types 增加 holiday，两个快照增加 holidays，事件联合加入 holidays.changed | 升级严格 schema／夹具；Calendar 读取独立元数据并处理 null，Today 必有；事件先按 type 收窄，不再假定均有 revision；保留旧三类显式 types 会主动隐藏节假日 |
