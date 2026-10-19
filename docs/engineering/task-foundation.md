# 普通任务基础契约与表结构

更新日期：2026-10-19  
状态：当前任务契约 `0.6.0`、Mock、SQL、真实 SQLite 与 IPC 已交付，应用 `0.0.8` 可供 UI 联调。本文保留普通任务基础规则，组织扩展见[组织核心接入](task-organization-core.md)，子任务及重复扩展见[重复核心](task-recurrence-core.md)，备注附件见[备注核心](task-notes-core.md)，schema 7 与最新回归证据见[手动日程核心](calendar-events-core.md)。

## 1. 本次范围与入口

首批独立任务已扩展为支持可选项目与多个清单的普通和重复手工任务，支持标题、双日期、读取、修改、完成和撤销；项目／清单／Inbox 见 [F-T02](features/todo-organization.md)及 [F-P01](features/project-lifecycle.md)。一层子任务及父子联动已在 [F-T03](features/todo-subtasks.md)交付；重复规则与推进已在 [F-T05](features/todo-recurrence.md)交付；备注附件已由 [F-T04](features/todo-notes.md)交付，来源及今日／日历聚合继续按原需求推进。

| 入口 | 内容 |
| --- | --- |
| [基础功能对接](features/todo-basics.md) | F-T01 的当前子集，字段、方法、日期输入、刷新和错误处理 |
| [完成与恢复对接](features/todo-completion.md) | F-T06 的当前子集，完成记录、幂等与并发 |
| [任务契约](../../src/contracts/tasks.ts) | `TasksClient`、Task DTO、输入 schema、事件及分页类型 |
| [通用结果](../../src/contracts/result.ts) | `Result<T>`、错误、字段校验结果和 `newTaskId()` |
| [日期工具](../../src/contracts/task-dates.ts) | `TaskDate`、当地时间消歧、按展示时区转换 |
| [Mock](../../src/mocks/tasks.ts)／[夹具](../../src/mocks/task-fixtures.ts) | 可在浏览器导入；不依赖 Node、Electron、SQLite 或文件系统 |
| [可运行示例](../../src/examples/task-client.ts) | 查询、创建、修改、冲突、完成、恢复、失败和取消订阅 |
| [初始 SQL](../../src/core/schema/0001-tasks.sql) | 第一批任务的实际 DDL；由已实现的版本化迁移执行器应用 |

导入路径相对于调用文件调整；当前未发布 npm SDK。UI 通过依赖注入获得 `TasksClient`：独立浏览器使用 Mock，默认 Electron 窗口使用 `window.reiPanel.tasks`，见[接入示例](task-core.md#1-ui-接入入口)。契约模块不导入主进程、Worker 或数据库类型。

## 2. 已确认需求与实现选择

用户本轮确认了 [TODO-R36 至 TODO-R38](../modules/todo.md)：具体时刻跨时区保持同一瞬间，允许计划晚于截止，夏令时不存在时刻要求重选、重复时刻要求从两个候选中选择。这些规则当前落实到普通任务，自动重复按 TODO-R49 至 R59 及 F-T05 的独立规则处理，手动日程按 CALENDAR-R24／R25 沿用实际时刻和 DST 输入，并明确全天含末日；聚合与重复日程边界继续细化。

以下是本次工程选择：小写 UUID v4 标识、整数修订号、UTC 毫秒文本、500 Unicode 码点标题上限、严格拒绝未知字段、按创建时间倒序分页。这些约束已进入 `0.1.0` 契约；后续调整需同步文档、Mock、校验和核心实现。

任务 ID 由调用方对每个新建草稿生成一次并保留。创建以这个 ID 唯一插入，重复 ID 返回 `ALREADY_EXISTS`，不会覆盖，也不伪装成重复成功。这样在响应丢失时可以按原 ID 找回结果，避免为一次重试创建第二个任务。

`revision` 从 1 开始，每次实际保存变化增加 1。修改、完成切换及子任务操作必须传父任务 `expectedRevision`，过期输入一律冲突，即使内容恰好与现状相同。当前版本下真正无变化的操作不增加修订号、不更新时间、不发事件；重复完成会推进当前一期，重新设置规则可能重新计次，不能视为相同内容重试，见 F-T05。时钟回拨不改变这一顺序规则，不能用 `updatedAt` 代替版本号。

## 3. 日期和存储映射

```ts
type TaskDate =
  | { kind: 'date'; date: string } // YYYY-MM-DD，真实日期，0001–9999 年
  | { kind: 'datetime'; instant: string; timeZone: string };
// instant: YYYY-MM-DDTHH:mm:ss.sssZ；timeZone: 有效命名 IANA 时区，包括 UTC。
// 未设置日期使用 null，不使用空字符串，也不把仅日期转换为 UTC 午夜。
```

| 契约字段 | SQLite 字段 | 规则 |
| --- | --- | --- |
| `id`、`title`、`revision` | `id`、`title`、`revision` | 主键、标题约束、1 至 JS 最大安全整数；到上限拒绝继续变更 |
| `recurrence`／`canUndoRecurrence` | schema 4 的 task_recurrences 表 | 类型化规则及一个内部撤销快照；公开 DTO 不暴露快照，见 F-T05 |
| `subtasks` | schema 3 的 subtasks 表 | 按 position 组成有序数组；共用父任务 revision，字段及联动见 F-T03 |
| `planned: null` | `planned_kind = 'none'`，其他计划列 NULL | 明确没有计划日期 |
| `planned: { kind: 'date', date }` | `planned_kind = 'date'`、`planned_date` | instant／time_zone 必须 NULL |
| `planned: { kind: 'datetime', instant, timeZone }` | `planned_kind = 'datetime'`、`planned_instant`、`planned_time_zone` | date 必须 NULL；不存另一份本地时间供相互矛盾 |
| `due` | 对应 `due_*` 四列 | 与计划字段独立，采用相同联合约束 |
| `status`、`completedAt` | `completed_at` | NULL 推导为 open，非 NULL 推导为 completed；不重复保存 status |
| `createdAt`、`updatedAt` | `created_at`、`updated_at` | 由核心时钟写入，调用方不可指定 |

SQL 使用 STRICT 表、CHECK 和三个查询索引：全量、未完成、已完成的 `(created_at DESC, id DESC)`。联合字段 CHECK 显式用 `coalesce(..., 0)` 拒绝缺值，避免 SQLite 将 NULL 检查结果当成通过。SQLite 检查日期有效性与 UTC 格式；命名时区有效性、Unicode 首尾空白修整由运行时 schema 负责。SQL 不是完整业务规则的替代品。

初始 0001 未预埋未来字段。当前 0002 已新增 tasks.project_id 外键及清单关联表：projectId 为可空项目关系，listIds 从 task_list_items 查询并按 ID 升序返回。Inbox 是明确的 view 查询，无独立数据副本。0003 新增一层 subtasks 表，子任务不重复保存日期或归属；父子状态、排序与版本在同一事务保存，get／list 也在同一读取事务取完整快照。0004 增加 task_recurrences，父任务实际更新触发清除旧撤销，推进在同一事务写入新快照；旧数据和 0001–0003 摘要保留。原 7 组初始 SQL 检查仍只针对 0001；组织外键、关系触发器及迁移由[组织测试](../../tests/organization.test.ts)验证。

## 4. 迁移与真实核心的接入边界

`0001-tasks.sql` 已由[迁移执行器](../../src/core/task-migrations.ts)用于正式 `reipanel.sqlite`，不能手动反复执行或修改已执行的文件内容。任务库与 Storage Spike 的 `spike.sqlite` 分开，原诊断表和数据继续保留。

执行器在一个事务中执行待应用 DDL 并记录版本／SHA-256 摘要；已执行版本校验摘要后跳过，发现未来版本、摘要不符、历史不一致或外来库时拒绝初始化。失败回滚，不删除数据库重建，不将诊断库升级为正式库。真实迁移回滚及拒绝路径已由[核心测试](../../tests/core.test.ts)验证。

真实实现使用 Worker 独占的 better-sqlite3 连接，启用 foreign_keys、WAL、FULL 和 2000 ms busy_timeout。操作内完成校验、读取与版本检查、写入、重新读取 DTO，再在提交后发事件；短事务中不等待异步 I/O。SQLite 错误与 Worker 中断的结果分类见[故障恢复](task-core.md#3-提交迁移与故障恢复)。

本次没有引入 ORM。SQL 与公开 DTO 分开：UI 不接触 snake_case 数据行，数据库层也不以 UI 表单对象直接拼接 SQL。

## 5. 并发、失败与刷新约定

所有调用返回 `Promise<Result<T>>`。成功意味着当前实现已接受并保存到自己的存储；Mock 的存储仅在内存，重建客户端即重置。真实实现只在事务提交后报告成功。未收到响应不能当作未写入。

确定拒绝的错误带 `writeOutcome: 'not_committed'`；只有 `OUTCOME_UNKNOWN` 使用 `'unknown'`。后者已用于实际 IPC／Worker 断连或超时等路径，并有先提交再丢失响应的故障注入测试；Mock 不模拟该故障。UI 应保留草稿和原 ID，重新连接后读取实际记录再决定；不能无条件重发或分配新 ID。普通更新和完成还应保留原 `expectedRevision`，由重新查询与用户选择解决新状态。

`task.changed` 是失效通知，不是完整对象、事件日志或持久化历史。订阅后立即查询初始数据，任何变化重新查询相关视图；组件重挂载也重新查询。查询响应晚到时由 UI 的请求序号／失效标记避免覆盖更新数据。事件可能先于操作 Promise 的 continuation 到达，不应依赖先返回再通知的顺序。Mock 单客户端内按实际变更顺序排队通知，真实 IPC 在存活连接内按核心提交顺序广播；双窗口更新及 Worker 断连后的按 ID 恢复已验证，事件本身没有回放。子任务操作用同一 task.changed，reason=subtasks，包括普通自动完成／恢复父任务；触发重复推进或结束则只发 recurrence。组织能力还提供 project.changed 和 task-list.changed；任务视图需同时订阅，尤其项目归档不会改变任务 revision。父任务备注／附件关系用 notes 原因；里程碑视图还应订阅 milestone.changed，关联变化或删除里程碑本身不会改变任务 revision。

## 6. 本轮验证与复现

先按 [setup 说明](storage-spike.md)安装，再运行：

```sh
npm run typecheck
npm run test:contracts
npm run test:task-schema
npm run example:tasks
```

| 范围 | 实际结果（2026-10-19） | 依据 |
| --- | --- | --- |
| TypeScript | 通过，包含 src 和 tests | `npm run typecheck` |
| 任务契约／Mock | 13 项通过，覆盖重复 UI 夹具及双日期、冲突、完成恢复、分页、对象隔离、事件顺序和 DST | [测试代码](../../tests/task-contract.test.ts) |
| 浏览器兼容依赖 | ESM 浏览器打包通过；没有 Node／Electron 导入 | `test:contracts` 中的 browser build；不是视觉 UI 验收 |
| SQLite 初始表 | 7 组通过，覆盖联合约束、非法日期、标题／主键／修订、回滚、条件更新和分页 | [测试代码](../../tests/task-schema.ts) |
| SQLite 测试环境 | Electron 44.9.0 / Node 24.22.0 / better-sqlite3 13.0.3 / SQLite 3.53.4，真实 Worker、内存库 | `test:task-schema` 用 Electron 的 Node 模式运行；不是业务 IPC 验证 |
| 示例 | 完整执行并输出预期状态 | [运行器](../../scripts/task-example.mjs) |

运行时 schema 使用固定版本 Zod 4.6.7，日期计算显式引入 `@js-temporal/polyfill` 0.5.1，不假设每个 UI 运行环境都已内置 Temporal。当地时间的两个候选分别由 `earlier`／`later` 计算，并用当地日期时间回比识别跳过区间；依据 [Temporal 时区说明](https://tc39.es/proposal-temporal/docs/timezone.html)及[日期时间 API](https://tc39.es/proposal-temporal/docs/zoneddatetime.html)。

真实任务落盘、正式迁移、Worker 故障、跨窗口 IPC 及整个 Electron 进程重启已在[后续核心交付](task-core.md#5-命令与实际验证)验证，当前合计 95 项核心测试，并通过扩展后的开发／打包双窗口流程，见[最新重复任务报告](task-recurrence-core.md)。产品 UI、今日／日历查询和性能仍未验收。

当前新增子任务的 20 项核心测试、共享 Mock／夹具／示例及开发／打包双窗口重启证据见[子任务核心交付](task-subtasks-core.md#5-实际验证)。原 7 组初始 SQL 验证继续只针对 0001，schema 3 的约束和迁移在 subtasks.test.ts 中验证。

重复阶段新增 40 项核心测试与一次夹具契约测试；Mock、SQLite、真实 Worker、开发及打包双窗口重启均通过，详见 [F-T05](features/todo-recurrence.md)和[当前报告](task-recurrence-core.md)。
