# 作品发售接入交付记录

更新日期：2026-10-21。应用 0.0.16；Releases 0.1.0；Tasks 0.7.0；Schedule 0.5.0；SQLite schema 14。实施依据见[计划](../plans/2026-10-21-1459-feat-release-calendar-plan.md)，需求见 [RSS-R2—R32](../modules/rss.md)。

## 已交付

用户填入 Bell Alert 所在 Google 日历的 iCal 私密地址后，应用在启动、每 6 小时和手动时读取日历；按规则排除单话与纸质版、按卷合并跨平台事件、按日本日期取最早有效日期；在发售当天生成唯一的待办（放入“作品发售”清单）；改期、明确取消、来源移除与恢复都会反映到卷和待办。日历新增“作品发售”条目，今日快照新增“作品发售”分区，发售待办不再混入普通任务分组。通用 RSS（F-R01）按 RSS-R21 暂缓。

| 功能 | 前端对接 |
| --- | --- |
| F-R02 来源接入、识别与合并 | [release-ingestion.md](features/release-ingestion.md) |
| F-R03 待办生成与日历、今日展示 | [release-tasks.md](features/release-tasks.md) |
| F-R04 改期、取消、移除与恢复 | [release-updates.md](features/release-updates.md) |

真实入口为 `window.reiPanel.releases`（tasks 模式）；共享 Mock 为 `createMockWorkspaceClient({ releases: { feed, today } }).releases`；`npm run example:releases` 运行完整客户端示例。

## 实现与数据边界

| 层 | 代码与责任 |
| --- | --- |
| 契约 | [releases.ts](../../src/contracts/releases.ts)、[releases-wire.ts](../../src/contracts/releases-wire.ts)、[客户端](../../src/client/releases-client.ts)：地址校验与掩码，拒绝回显地址的回包 |
| 纯规则 | [ICS 解析](../../src/core/release-ics.ts)、[识别、合并与待办决策](../../src/core/release-rules.ts)：无 Node 依赖，Mock 共用 |
| 存储 | [schema 14](../../src/core/schema/0014-releases.sql)、[ReleaseStore](../../src/core/release-store.ts)、TaskStore 的发售待办写入端口：快照归并与待办在同一事务 |
| 刷新 | [ReleaseRefresh](../../src/core/release-refresh.ts)：Worker 内下载、定时与跨天检查 |
| 聚合 | [日程投影](../../src/core/schedule-projection.ts)、[日程存储](../../src/core/schedule-store.ts)：发售条目、今日分区、排除发售待办 |
| 宿主 | [app.ts](../../src/main/app.ts)：IPC 转发、唤醒时检查日期；[preload](../../src/preload/index.ts) |

私密地址与 env 一样明文保存在本机数据库（RSS-R19），只在 `setSource` 时由渲染端传入核心；对外只返回掩码；日志、事件、错误和证据都不含地址。

## 影响范围（Impact analysis）

- **数据库**：schema 14 给 `tasks` 增加可空列 `source_json`，新增 3 张发售表；旧库自动升级，既有任务值不变。
- **Tasks 0.6.0 → 0.7.0**：所有任务多了只读字段 `source`；共享 Mock、夹具和测试中的任务字面量已补 `source: null`。
- **Schedule 0.4.0 → 0.5.0**：新增条目类型 `release`（且在默认类型中）、今日快照新增 `releases`；发售待办从日历任务条目和今日三个任务分组中移出。
- **渲染端**：`calendar.tsx` 为新类型加了最小显示；今日页没有改动。
- **Worker**：启动后运行发售刷新（未设置地址时不联网）与每分钟日期检查；关闭时一并停止。
- **主进程**：新增发售 IPC 通道、唤醒时的日期检查；日程订阅新增发售变更通道。
- **版本**：应用 0.0.15 → 0.0.16；新增脚本 `example:releases`；没有新增依赖。

## 可能回归点（Regression risks）

- **今日页**：发售待办不再出现在今日待办／未完成旧任务／今日已完成；在 UI 实现“作品发售”分区前，今日页看不到它们。
- **按条目类型分支的 UI**：新增 `release` 类型后，未处理该类型的代码可能显示异常（日历页已处理）。
- **迁移**：旧库升级到 14 后不能再被旧版应用打开。
- **Worker 启动**：新增的定时器若出错只记录日志，不影响其他功能；有地址时启动即联网读取 Google。
- **测试改动**：多处旧测试的快照、默认类型和 schema 版本断言已同步更新，见计划决策记录。

## 验证

### 已执行

| 命令／检查 | 结果 |
| --- | --- |
| `npm run typecheck` | 通过 |
| `npm run test:contracts` | 344 项全部通过（含浏览器打包检查） |
| `npm run test:core` | 356 项全部通过，U2—U5 期间每次改动后运行，U3—U5 连续两次 |
| `npm run test:task-schema` | 7 项全部通过（含 schema 13→14 升级与回滚） |
| `npm run example:releases` | 通过，只有合成数据 |
| `npm run test:desktop` | 共运行 9 次：8 次通过（双窗口、两次完整启动，检查数 observer／driver 为 77／95 与 69／82，迁移到 schema 14）；第 1 次在运行 1 中故意丢弃 env 提交回包之后等到 25 秒总时限而失败，随后 8 次（含 2 次完整构建后运行）均未复现，原因未查明，见下方说明。最终证据目录 `.cache/desktop-tests/development-mTDTsm` |
| `npm run package` | 通过：`out/reiPanel-darwin-arm64/reiPanel.app`，版本 0.0.16 |
| `npm run test:desktop:packaged` | 2 次均通过，检查数同上，证据目录 `.cache/desktop-tests/packaged-z55uFu`；结束后无残留应用进程 |

**桌面偶发超时：** 失败日志只有 smoke 故意制造的“env 提交回包丢失”和“Task smoke test timed out.”两行，没有其他错误；运行 1 的报告已写出。之后连续 8 次通过，无法复现，也不能确定与本次改动有关或是已有的偶发问题。现有 smoke 不包含发售流程，桌面验证只证明原有链路没有回归、发售模块随 Worker 正常启动与关闭。

覆盖：ICS 解析与日本日期；单话、纸质、电子与卷键；改期、取消、3 次＋48 小时移除与恢复；首次接入日、补生成、只生成一次、删除后不重生、清单只建一次；6 种下载失败保留结果且日志不含地址；共享下载与换地址；定时与跨天；日历与今日投影；Mock 与真实核心一致。

### 未执行（需要授权或用户操作）

| 项目 | 原因 |
| --- | --- |
| 用户真实 Google 日历的一次读取与分类统计 | 需要用户在应用内填写私密地址（地址不经过对话） |
| 长期同步行为（改期、移除的实际时效） | 需要接入后观察 |
| 正式设置页、今日“作品发售”分区 | UI 未实现 |

## 自测清单（Test checklist）

1. 开发版启动后，在 Google 日历网页打开 Bell Alert 日历的“设置和共享” → “集成日历”，复制“iCal 格式的私密地址”。
2. 由于设置页尚未实现，可在开发者工具控制台执行：`await window.reiPanel.releases.setSource({ url: '<粘贴地址>', expectedRevision: 1 })`，确认返回的 `maskedUrl` 是掩码。
3. 片刻后执行 `await window.reiPanel.releases.getSource()`，`lastRefresh.outcome` 应为 `ok`，`firstAccessDate` 为今天。
4. 执行 `await window.reiPanel.releases.listVolumes({ startDate: '2026-10-01', endDate: '2027-03-31' })`，核对：单话没有出现、同一卷只有一条、日期为日本日期、“版本未确认”的数量是否合理（若大量纸质版被纳入或电子版被排除，请反馈样本标题）。
5. 日历月视图应出现“作品发售”条目；当天有发售时，待办列表的“作品发售”清单出现对应待办。
6. 在日历当天面板点“完成”，待办列表同步为已完成。
7. 断网后执行 `await window.reiPanel.releases.refresh()`，`outcome` 为 `network`，日历条目仍在。
8. 若在 Google 日历中对该地址点“Reset”，再刷新应得到 `invalid-data`，重新设置新地址后恢复。

## 限制与接入注意

- 下载经主进程的 Electron `net.fetch` 发出，遵循系统代理，见[联网代理修复](network-proxy-fix.md)。
- 版本判断是启发式的；“版本已确认”随当前事件重新计算。
- Google 私密 ICS 有更新延迟；改期与移除的时效取决于 Google。
- 来源只删除事件时只能得到“来源已移除”，不会标为取消。
- 作品名改变会形成新卷。
- 时区变化没有即时通知，依赖 Worker 每分钟的日期检查。
- 当前任务契约没有删除操作，“删除后不重生”由数据层保证。
- 共享 Mock 不经过下载与 ICS 解析，不能证明真实来源行为。
