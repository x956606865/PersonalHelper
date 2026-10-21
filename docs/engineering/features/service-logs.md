# F-S04 服务与自定义操作的实时日志

更新日期：2026-10-21。

## 1. 交付状态与入口

| 项目 | 内容 |
| --- | --- |
| 文档／核心状态 | 核心可联调：行切分、环形缓冲、订阅与批量推送、客户端去重、Mock 已实现 |
| UI 状态 | 正式日志视图（ANSI 渲染、过滤）未实现 |
| 契约／版本 | [Services 0.1.0](../../../src/contracts/services.ts)，应用 0.0.15 |
| 对应需求 | [SERVICE-R5、R8、R9、R13、R33、R34](../../modules/services.md) |
| 核心代码 | [日志缓冲](../../../src/core/service-log-buffer.ts)、[ServiceRunner](../../../src/main/service-runner.ts)、[ServicesHost](../../../src/main/services-host.ts)、[客户端](../../../src/client/services-client.ts) |
| 公共类型／入口 | `ServicesClient.openLog`、`ServiceLogEntry`、`ServiceLogSnapshot`、`ServiceLogBatch` |
| Mock／示例 | [服务 Mock](../../../src/mocks/services.ts)、示例中的 `ServiceLogView` |
| 分工／最近验证 | Codex 交付核心；2026-10-21 验证见[交付报告](../services-core.md) |

## 2. 功能目的与范围

每项服务和每个自定义操作各有一份当次输出（SERVICE-R13、R34）：stdout 与 stderr 按到达顺序合并，每条标注来源。日志只在主进程内存中，不写磁盘；服务重新启动或重启后从空开始（SERVICE-R9）；自定义操作只保留最近一次执行的输出；应用退出后全部丢弃。不读取日志文件，不提供历史回看。

流程：打开日志面板 → `openLog({serviceId, actionId: null}, listener)` 得到快照 → 之后的批次交给 listener → 关闭面板 `close()`。关闭订阅不会停止进程。

## 3. 数据对象与字段

| 对象 | 字段 | 含义 |
| --- | --- | --- |
| `ServiceLogTarget` | `{ serviceId, actionId: string \| null }` | null 表示服务主日志 |
| `ServiceLogEntry` | `seq` | 本次运行内从 1 递增，淘汰旧条目后不重排 |
| | `stream` | `stdout`／`stderr` |
| | `text` | 一行，不含换行符；CRLF 中的 CR 已去掉，其他控制字符（含 ANSI 颜色码）原样保留 |
| | `lineTruncated` | 单行超过 64 KB 时只保留开头并为 true |
| `ServiceLogSnapshot` | `{ runId, entries, truncated }` | `truncated` 表示更早的条目已被淘汰 |
| `ServiceLogBatch` | `{ type:'services.log', subscriptionId, runId, reset, entries }` | `reset:true` 表示新运行开始，丢弃旧 runId 的全部条目 |

缓冲上限：每个运行实例最近 5000 行或 2 MB（UTF-8 字节），超出时丢弃最旧条目。没有换行的输出（提示符、进度点）在 100 ms 内无新数据时作为一条发出，后续文本成为新条目。

## 4. 查询能力

`openLog(target, listener)` → `{ snapshot: ServiceLogSnapshot | null, close() }`。`snapshot` 为 null 表示该目标在本次会话还没运行过。没有单独的查询接口，也没有检索接口：检索由界面在已收到的条目中完成。

## 5. 操作能力

| 项目 | `openLog` | `close()` |
| --- | --- | --- |
| 成功含义 | 已注册订阅并取得同一时刻的快照 | 订阅已注销 |
| 重复调用 | 每次独立订阅，各自收到全部批次 | 重复关闭无影响 |
| 并发 | 多个窗口可同时订阅同一目标 | — |

主进程每 50 ms 合并推送一次。批次可能早于 `openLog` 的回包到达，客户端会先暂存，再按订阅 ID、runId 与 `seq` 去重补发，保证不丢不重。窗口关闭时其订阅自动释放。

## 6. 状态与 UI 对应行为

| 情况 | UI |
| --- | --- |
| `snapshot: null` | 显示“尚无输出” |
| 收到 `reset:true` | 清空视图，切到新 runId |
| `snapshot.truncated` | 顶部提示“较早的输出已丢弃” |
| `lineTruncated` | 行尾标记已截断 |
| 服务 exited／stopped | 日志保留，直到下次启动 |

建议界面自己也限制显示行数。

## 7. 事件与流

| 流 | 触发 | 顺序 | 结束 |
| --- | --- | --- | --- |
| `services.log` 批次 | 有新输出或新运行开始 | 同一订阅内按 `seq` 递增；不同 runId 以 `reset` 分隔 | `close()` 或窗口关闭 |

重新订阅不回放已推送的批次，而是用新快照衔接。停止命令的输出进入当次服务日志；自定义操作中止不执行停止命令。

## 8. 错误与恢复

`openLog` 只可能返回 `VALIDATION_ERROR` 或 `CORE_UNAVAILABLE`；不存在的服务也会得到 `snapshot: null`。怀疑漏数据时关闭后重新 `openLog`。

## 9. 调用示例与 Mock 场景

```ts
const view = new ServiceLogView(); // src/examples/services-client.ts
const opened = await client.openLog({ serviceId, actionId: null }, batch => view.apply(batch));
if (opened.ok && opened.value.snapshot)
  view.apply({ type: 'services.log', subscriptionId: '', runId: opened.value.snapshot.runId, reset: true, entries: opened.value.snapshot.entries });
// 面板关闭
if (opened.ok) await opened.value.close();
```

Mock：启动写入 `[mock] $ <命令>`，停止写入停止命令和 `[mock] stopped`，操作结束写入 `[mock] done`；全部同步推送。

## 10. 跨模块影响

运行实例与 runId 见 [F-S02](service-execution.md)。日志从不经过 SQLite，也不出现在事件、错误或证据中。

## 11. 验证与验收

| 用例 | 需求 | 结果 |
| --- | --- | --- |
| 跨块行拼接、CR 处理、ANSI 保留、长行截断、行数和字节淘汰、`seq` 连续 | SERVICE-R33 | 通过：`tests/service-log-buffer.test.ts` |
| stdout／stderr 来源、旧实例输出隔离、停止命令输出进入日志、操作日志分开 | SERVICE-R8、R9、R34 | 通过：`tests/service-runner.test.ts` |
| 重启后订阅收到 reset、晚加入的窗口得到当前快照、关闭后不再推送 | SERVICE-R13 | 通过：`tests/services-host.test.ts` |
| 批次早于回包、其他订阅、旧 runId、重复 seq 的过滤 | — | 通过：`tests/services-client.test.ts` |

## 12. 已知限制与变更记录

- 不使用伪终端：部分工具在非终端下关闭颜色或改变输出格式。
- 非 UTF-8 输出按 UTF-8 解码，无效字节变成替换字符。

| 日期／版本 | 变化 | 对 UI 的影响 |
| --- | --- | --- |
| 2026-10-21 / Services 0.1.0 | 首次交付 | 新接口 |
