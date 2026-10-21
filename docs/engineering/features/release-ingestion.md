# F-R02 作品发售来源接入、识别与合并

更新日期：2026-10-21。

## 1. 交付状态与入口

| 项目 | 内容 |
| --- | --- |
| 文档／核心状态 | 核心可联调：契约、ICS 解析、分类与合并规则、schema 14、Worker 下载与定时刷新、IPC、共享 Mock |
| UI 状态 | 发售设置页（地址输入、刷新状态、排除列表）未实现 |
| 契约／版本 | [Releases 0.1.0](../../../src/contracts/releases.ts)，应用 0.0.16，schema 14 |
| 对应需求 | [RSS-R8—R11、R18—R26](../../modules/rss.md) |
| 核心代码 | [ICS 解析](../../../src/core/release-ics.ts)、[规则](../../../src/core/release-rules.ts)、[ReleaseStore](../../../src/core/release-store.ts)、[ReleaseRefresh](../../../src/core/release-refresh.ts) |
| 公共类型／入口 | `ReleasesClient`、`ReleaseSource`、`ReleaseVolume`；tasks 模式 `window.reiPanel.releases` |
| Mock／示例 | 共享工作区 `createMockWorkspaceClient({ releases: { feed, today } }).releases`、[客户端示例](../../../src/examples/releases-client.ts)，`npm run example:releases` |
| 分工／最近验证 | Codex 交付核心与示例；2026-10-21 验证见[交付报告](../releases-core.md) |

## 2. 功能目的与范围

用户把 Bell Alert 同步到的 Google 日历的“iCal 格式私密地址”填进 reiPanel（RSS-R18）。之后应用在启动时、每 6 小时以及手动点击时下载该日历，把事件归并为“卷”：排除单话与可明确判断的纸质版，按“作品名＋卷号”合并跨平台事件，取最早的有效日本日期。

流程：设置页 `getSource()` → 用户粘贴地址 → `setSource({ url, expectedRevision })`（写入后核心立即刷新一次）→ 订阅 `releases.changed` → `listVolumes` 展示卷与标记 → 需要时 `setExcluded` 排除某卷。清除地址用 `clearSource`，已有数据和待办保留（A7）。

不包含：通用 RSS（RSS-R21）、OAuth、修改 Google 日历、邮件或乐天来源、手动合并／拆分卷。

## 3. 数据对象与字段

**`ReleaseSource`**

| 字段 | 类型 | 含义 |
| --- | --- | --- |
| `configured` | boolean | 是否设置了地址 |
| `maskedUrl` | string \| null | 只显示 `…/ical/…/private-••••/basic.ics`；完整地址永不返回 |
| `firstAccessDate` | 日期 \| null | 第一次成功刷新时的 Mac 本地日期（RSS-R31），设置后不再改变 |
| `lastRefresh` | `{ at, outcome, eventCount }` \| null | `outcome`：`ok`／`network`／`http`／`invalid-data`；失败时 `eventCount` 为 null |
| `revision` | number | 设置或清除地址时加一 |

**`ReleaseVolume`**

| 字段 | 类型 | 含义 |
| --- | --- | --- |
| `id` | string | 卷 ID，按卷键稳定 |
| `title`／`volume` | string／string \| null | 去掉版本标注后的作品名与卷号；认不出卷号时为 null，且不与其他事件合并 |
| `releaseDate` | 日期 | 日本时间日期（RSS-R25）；有效时为最早有效日期，否则为最后已知日期 |
| `state` | `scheduled`／`canceled`／`removed` | 见 [F-R04](release-updates.md) |
| `editionConfirmed` | boolean | 当前有任一事件被判断为电子版时为 true；否则显示“版本未确认”（RSS-R23） |
| `excluded` | boolean | 用户手动排除 |
| `taskId`／`taskGenerated` | 见 [F-R03](release-tasks.md) | |
| `revision` | number | 卷信息、排除状态或待办关联变化时加一 |

**识别规则**（[release-rules.ts](../../../src/core/release-rules.ts)）

- 单话：标题含「話売り」「単話」「分冊版」「連載版」或 `#数字`，排除（RSS-R22）。
- 电子版：标题含「Kindle版」「電子版」「デジタル版」「電子書籍」，或 Amazon 链接为 `B0` 开头的 ASIN。
- 纸质版：Amazon 链接为 10 位 ISBN 形式且没有电子标注，排除（A3）。
- 卷键：全角半角统一、去掉版本与「発売中止」等标注后的作品名（忽略空白、大小写）＋卷号；「14」「第14巻」「（14）」「14巻」「１４」「014」视为同一卷，特装版与普通版同一卷（RSS-R24）。

## 4. 查询能力

- `getSource()`：只读。
- `listVolumes({ startDate, endDate })`：按发售日筛选，范围不超过 400 天，包含已排除的卷以便恢复；按日期排序。
- 日历与今日的展示见 [F-R03](release-tasks.md)。

## 5. 操作能力

| 项目 | `setSource` | `clearSource` | `refresh` | `setExcluded` |
| --- | --- | --- | --- | --- |
| 校验 | 只接受 `https://calendar.google.com/calendar/ical/<id>/private-<token>/basic.ics`（A1） | revision | 需要已设置地址，否则 `RELEASE_SOURCE_MISSING` | revision |
| 成功含义 | 地址已保存；随后自动刷新一次（不等待） | 停止刷新，数据与待办保留 | 下载并应用快照，或记录失败；返回本次状态与新建待办数 | 排除或恢复该卷 |
| 重复调用 | 同一地址不加 revision | 已清除时原样返回 | 进行中的刷新被共享，不重复下载 | 状态相同时原样返回 |
| 并发 | `RELEASE_SOURCE_CONFLICT` | 同左 | 下载中更换地址：旧结果作废、不记失败 | `RELEASE_VOLUME_CONFLICT` |
| 失败 | — | — | 超时 15 秒、超过 10 MB、非 UTF-8、不是日历（例如登录页）、HTTP 错误、网络错误；均保留上次结果 | — |

刷新回包丢失时返回 `OUTCOME_UNKNOWN`：重新 `getSource()` 查看 `lastRefresh`，不要再次刷新（示例 `refreshAndConfirm`）。

## 6. 状态与 UI 对应行为

| 情况 | UI |
| --- | --- |
| `configured: false` | 显示地址输入与获取地址的说明（Google 日历 → 该日历的“设置和共享” → “集成日历”） |
| `lastRefresh.outcome` 非 `ok` | 显示失败原因并说明保留了上次结果；`invalid-data` 往往表示地址已重置失效 |
| `editionConfirmed: false` | 标“版本未确认”，提供“排除”入口 |
| 已排除 | 在设置页列表中显示，可恢复；日历和今日不显示 |

## 7. 事件与流

| 事件 | 触发 | 载荷 |
| --- | --- | --- |
| `releases.changed` | 地址变化（`source`）、刷新完成或失败（`refreshed`）、排除变化（`volume`）、跨天生成或更新待办（`tasks`） | `{ type, reason }`，不含地址或标题 |

日程订阅同时会收到该事件以刷新日历和今日。

## 8. 错误与恢复

| 错误码 | 触发 | UI 处理 |
| --- | --- | --- |
| `VALIDATION_ERROR` | 地址格式不符、日期范围过大 | 提示粘贴“私密地址” |
| `RELEASE_SOURCE_MISSING` | 未设置地址就刷新 | 引导设置 |
| `RELEASE_SOURCE_CONFLICT` | 来源 revision 过期 | 重新读取 |
| `RELEASE_VOLUME_NOT_FOUND`／`RELEASE_VOLUME_CONFLICT` | 卷不存在或 revision 过期 | 重新读取列表 |
| `OUTCOME_UNKNOWN`／`CORE_UNAVAILABLE` | IPC 中断 | 读取核对，不自动重发 |

下载失败不是错误码，而是 `lastRefresh.outcome`。

## 9. 调用示例与 Mock 场景

见 [releases-client.ts](../../../src/examples/releases-client.ts)：`refreshAndConfirm`、`describeRefresh`、`describeVolume` 与完整流程 `runReleasesExample`。

| 场景 | Mock 设置 | 结果 |
| --- | --- | --- |
| 正常 | `releases.feed: () => [事件…]` | 刷新得到卷与待办 |
| 失败 | `releases.feed: () => 'network'` 等 | 记录失败，保留上次结果 |
| 固定日期 | `releases.today: () => '2026-11-01'` | 首次接入日与生成时间可重复 |

Mock 的事件已是解析结果（`IcsEvent`），不经过下载与 ICS 解析。

## 10. 跨模块影响

生成待办见 [F-R03](release-tasks.md)，改期与取消见 [F-R04](release-updates.md)。Tasks 升为 0.7.0（任务新增只读 `source`），Schedule 升为 0.5.0（新增 `release` 类型）。

## 11. 验证与验收

| 用例 | 需求 | 结果 |
| --- | --- | --- |
| ICS 折叠、转义、全天／UTC／TZID／浮动时间均按日本日期，跳过无 UID／无日期／重复事件 | RSS-R25 | 通过：`tests/release-ics.test.ts` |
| 单话、纸质、电子、未确认、取消标注；卷键等价写法 | RSS-R22—R24 | 通过：`tests/release-rules.test.ts` |
| 地址校验与掩码、回包不得回显地址 | RSS-R19 | 通过：`tests/releases-contracts.test.ts`、`tests/releases-mock.test.ts` |
| 6 种下载失败保留结果且日志不含地址、共享下载、换地址作废旧下载、定时与关闭 | RSS-R20 | 通过：`tests/release-refresh.test.ts` |
| Mock 与真实核心一致 | — | 通过：`tests/releases-parity.test.ts` |
| 用户真实 Google 日历 | RSS-R18 | 未验证：需用户在应用内填写地址后观察，见交付报告 |

## 12. 已知限制与变更记录

- 版本判断依赖标题与 Amazon 链接；“版本已确认”按当前事件重新计算，来源去掉链接后会变回未确认。
- Google 私密 ICS 本身有更新延迟，改期与移除的时效取决于 Google。
- 作品名在来源中改变会形成新卷，旧卷转为“来源已移除”。

| 日期／版本 | 变化 | 对 UI 的影响 |
| --- | --- | --- |
| 2026-10-21 / Releases 0.1.0 | 首次交付 | 新接口 |
