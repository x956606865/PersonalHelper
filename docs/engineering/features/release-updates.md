# F-R04 发售改期、取消、来源移除与恢复

更新日期：2026-10-21。

## 1. 交付状态与入口

| 项目 | 内容 |
| --- | --- |
| 文档／核心状态 | 核心可联调：按事件 UID 跟踪改期、明确取消、连续缺失移除、恢复，以及对已生成待办的调整 |
| UI 状态 | 日历页最小显示“已取消”“来源已移除”；正式样式未实现 |
| 契约／版本 | Releases 0.1.0、Tasks 0.7.0，schema 14 |
| 对应需求 | [RSS-R11、R15、R16、R26、R27](../../modules/rss.md) |
| 核心代码 | [reconcileEvents／deriveVolumes／decideTasks](../../../src/core/release-rules.ts)、[ReleaseStore](../../../src/core/release-store.ts) |
| 公共类型／入口 | `ReleaseVolume.state`、`Task.source.canceled` |
| Mock／示例 | 共享工作区、[客户端示例](../../../src/examples/releases-client.ts) 第 4 步 |
| 分工／最近验证 | Codex 交付核心；2026-10-21 验证见[交付报告](../releases-core.md) |

## 2. 功能目的与范围

每次成功刷新把新快照与已保存的事件按 UID 比较（RSS-R26）：

- **改期**：同一 UID 的日期变化即改期；卷的有效日期重新取所有有效事件中的最早日期（RSS-R11、R15）。
- **取消**：只有事件明确标记取消（标题含「発売中止」「販売中止」，或日历事件 `STATUS:CANCELLED`）才算；仅一个平台取消时用其他平台日期；全部有效事件都取消时卷为 `canceled`（RSS-R16）。
- **移除**：事件不出现不等于取消。连续 3 次成功刷新都没有、且距最后一次出现超过 48 小时，事件才标为已移除；卷的全部事件都移除时卷为 `removed`，条目保留。
- **恢复**：事件重新出现且带日期时恢复正常，卷 ID 不变（A8）。

刷新失败不计入缺失次数。

## 3. 数据对象与字段

`ReleaseVolume.state`：`scheduled`／`canceled`／`removed`；`releaseDate` 在非 `scheduled` 时为最后已知日期。

已生成待办的调整（RSS-R27、A8）：

| 卷的变化 | 待办未完成 | 待办已完成 |
| --- | --- | --- |
| 有效日期变化 | 计划日期改为新日期 | 不修改 |
| 变为 `canceled` | `source.canceled = true`，不视为完成 | 同样加标记 |
| 取消恢复 | 清除标记 | 清除标记 |
| 变为 `removed` | 不改动（不是取消） | 不改动 |
| 用户排除 | 不改动（A4） | 不改动 |

尚未生成待办时：`canceled`、`removed` 的卷不会再生成；改期后按新日期生成（RSS-R15）。

## 4. 查询能力

通过 `listVolumes`、`schedule.calendar`、`schedule.today` 读取状态，见 [F-R02](release-ingestion.md)、[F-R03](release-tasks.md)。

## 5. 操作能力

没有用户触发的写操作；全部由刷新驱动。

## 6. 状态与 UI 对应行为

| 状态 | UI |
| --- | --- |
| `scheduled` | 正常显示 |
| `canceled` | 显示“已取消”，保留条目与待办 |
| `removed` | 显示“来源已移除”，说明来源不再列出该卷 |

## 7. 事件与流

刷新完成后发出 `releases.changed`（`refreshed`）；待办被改期或加／去取消标记时发出 `task.changed`（`updated`）。

## 8. 错误与恢复

不新增错误码。

## 9. 调用示例与 Mock 场景

Mock 的 `releases.feed` 可在调用之间返回不同事件，模拟改期、取消与消失；`releases.today` 固定日期。示例见 [releases-client.ts](../../../src/examples/releases-client.ts) 第 4 步。

## 10. 跨模块影响

改期会修改发售待办的计划日期，影响待办列表；日历与今日只通过发售条目显示该待办。

## 11. 验证与验收

| 用例 | 需求 | 结果 |
| --- | --- | --- |
| 跨平台取最早、平台延期后改用其他平台、单平台取消、全部取消、3 次＋48 小时移除、恢复 | RSS-R11、R15、R16、R26 | 通过：`tests/release-rules.test.ts` |
| 未完成待办随改期、已完成不改、取消标记加上与清除 | RSS-R27、A8 | 通过：`tests/release-rules.test.ts`、`tests/release-store.test.ts` |
| Mock 与真实核心在取消、改期场景下一致 | — | 通过：`tests/releases-parity.test.ts` |
| 真实 Google 日历的改期、移除时效 | RSS-R26 | 未验证：需接入后长期观察 |

## 12. 已知限制与变更记录

- 取消识别依赖来源在标题或事件状态中明确标注；来源只删除事件时只能得到“来源已移除”。
- 作品名改变会被视为新卷。

| 日期／版本 | 变化 | 对 UI 的影响 |
| --- | --- | --- |
| 2026-10-21 / Releases 0.1.0 | 首次交付 | 新状态需要展示 |
