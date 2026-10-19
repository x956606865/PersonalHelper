# 一层子任务核心交付

更新日期：2026-10-19  
历史报告：以下保留子任务阶段的实现与验证。当前版本为应用 0.0.5／Tasks 0.4.0／schema 4，见[重复任务核心交付](task-recurrence-core.md)。本报告当时版本为应用 **0.0.4**、Tasks **0.3.0**、Organization **0.1.0**、数据库 **schema 3**。正式产品 UI 继续由 UI 开发者接入。

## 1. 本轮交付与确认规则

在已有普通任务、项目、清单和 Inbox 上，增加一层子任务的创建、改名、完成／恢复、删除与手动排序，以及父子状态原子联动。完整字段、方法、事件、错误和页面状态见 [F-T03 对接说明](features/todo-subtasks.md)与更新后的 [F-T06 完成／恢复](features/todo-completion.md)。

用户本轮确认五项选择，已记录为 [TODO-R44 至 TODO-R48](../modules/todo.md)：

| 需求 | 已实现行为 |
| --- | --- |
| R44 | 手动完成父任务时同时完成全部剩余步骤；先前已完成步骤保留原完成时间 |
| R45 | 撤销已完成父任务时全部步骤一起恢复未完成；对本来 open 的父任务请求 false 是无变化，不抹去部分进度 |
| R46 | 子任务有标题、完成状态及父任务内排序；项目和清单跟随父任务，备注附件留后续 |
| R47 | 删除后仍有步骤且全部完成，自动完成父任务；删除最后一步保留父任务原状态 |
| R48 | 跨父任务移动及转换留后续，当前不暴露这些操作 |

此前 R10／R11 的最后一步自动完成、新增或撤销步骤自动恢复一并实现；手动完成的普通父任务后来出现未完成步骤也会恢复未完成。重复任务及发售事项未接入，RSS-R5 的手动规则不因此改变。

## 2. UI 入口和升级步骤

仍调用 `window.reiPanel.tasks`，不新增全局子任务客户端。Tasks 0.3.0 增加五个具名方法，所有写入返回完整 Task：

```ts
createSubtask({ id, expectedRevision, subtaskId, title });
updateSubtask({ id, expectedRevision, subtaskId, title });
setSubtaskCompleted({ id, expectedRevision, subtaskId, completed });
deleteSubtask({ id, expectedRevision, subtaskId });
reorderSubtasks({ id, expectedRevision, subtaskIds });
```

id 是父任务 ID。新 ID 用 tasks.ts 导出的 `newSubtaskId()`，每个草稿生成一次并保留。Task 新增必有的 `subtasks` 数组，get 和 list 都按保存顺序返回完整步骤；无步骤为 []。父任务 revision 保护所有步骤、标题、日期和组织变更，不另设子任务版本。

从 0.2.0 接入时：

1. 同步 TasksClient、Task、错误及事件类型，更新 Mock 与自定义夹具，为旧普通任务夹具增加 subtasks: []。
2. 清空内存中的旧 Task 快照并重新读取；旧分页筛选语义没有变化，但不能把旧 DTO 拼接成新完整对象。
3. 处理 task.changed 的新 reason='subtasks'，任何父子变化都重新读取相关任务／查询；手动 setCompleted 仍发 completed／reopened。
4. 完成／撤销父任务后的 UI 以返回的整个 Task 为准，展示全部步骤的最终状态；并发写同一父任务可能返回 CONFLICT。
5. 处理 SUBTASK_NOT_FOUND、SUBTASK_ALREADY_EXISTS；未知写结果按原父任务和子任务 ID 重读，禁止自动重发。

浏览器可用 `createMockTasksClient()` 或 `createMockWorkspaceClient().tasks`，纯业务规则与真实 SQLite 共用。运行 `npm run example:subtasks` 查看完整内存流程，`sampleSubtaskTasks()` 提供空、部分完成和全部完成场景。真实客户端与 Mock 不应在同一页面分别维护一份业务状态。

## 3. 数据、事务和迁移

新增 [0003-subtasks.sql](../../src/core/schema/0003-subtasks.sql)，保留 0001 和 0002 的原始摘要。新 subtasks 表含 id、task_id、title、position、创建／更新时间和当前完成时间；STRICT、FK、UUID／文本／时刻／非负安全整数 CHECK、(task_id, position) 唯一约束与父任务不可修改触发器共同保证结构。

父引用只指向顶层 tasks；子任务没有自己的日期和归属字段，不进入顶层任务分页。数据库结构不支持第二层。普通父任务完成状态由业务事务与运行时 DTO 校验维护；不能绕过服务手工改库。

一次命令在 BEGIN IMMEDIATE 内校验父任务版本、保存父子状态／顺序、递增父任务版本并读取结果，提交成功后才发一次 task.changed。排序先把旧位置移出目标区间再写入新位置，避免交换时撞唯一索引；保留子任务 ID、内容和时间。子任务记录不因排序被删掉重建。删除仅删除指定步骤，不删除父任务。事务失败回滚父任务、全部步骤、顺序和事件。

get／list 将父任务、清单关系及步骤放在同一读取事务中获取一致快照；相关查询使用按父任务批量读取，避免逐父任务读取每组步骤。没有新增依赖、ORM、HTTP 服务或额外 Worker。

schema 2 升级只创建新表和触发器：原任务、项目、清单、归属和修订号全部保留，旧任务返回 subtasks: []。迁移执行器在同一事务记录 DDL、摘要及版本；失败不留半张表、不改旧数据。未来版本、摘要不符和外来数据库继续拒绝初始化。本轮只升级了隔离测试库，正常用户数据库会在下次正常启动新应用时自动迁移。

## 4. 实现位置与故障处理

| 位置 | 内容 |
| --- | --- |
| [tasks.ts](../../src/contracts/tasks.ts)、[result.ts](../../src/contracts/result.ts) | Task／Subtask、五个方法、输入输出校验、事件和错误 |
| [task-subtasks.ts](../../src/core/task-subtasks.ts) | 共享纯父子状态规则 |
| [task-store.ts](../../src/core/task-store.ts)、[迁移执行器](../../src/core/task-migrations.ts) | SQLite 读取快照、父版本保护、顺序与状态事务 |
| [task-wire.ts](../../src/contracts/task-wire.ts)、[tasks-client.ts](../../src/client/tasks-client.ts)、[Worker](../../src/core/tasks-worker.ts) | 固定 IPC 方法及双向校验；沿用可信窗口检查 |
| [workspace.ts](../../src/mocks/workspace.ts)、[夹具](../../src/mocks/subtask-fixtures.ts)、[示例](../../src/examples/subtasks-client.ts) | 浏览器 Mock、可重复 UI 状态和调用流程 |
| [子任务测试](../../tests/subtasks.test.ts)、[桌面流程](../../src/examples/subtasks-desktop-smoke.ts) | 并发、回滚、迁移、故障、真实 preload 与重启 |

写请求超时、Worker 崩溃或坏响应返回 OUTCOME_UNKNOWN，即使数据库已经提交；不得自动重放。故障测试先真实提交子任务创建再丢失响应，随后按原父任务 ID 找回原子任务 ID。确定回滚返回 STORAGE_UNAVAILABLE，业务拒绝无部分修改。父任务或步骤的无变化操作不发事件；订阅者抛错不改变已经提交的结果。

开发库仍为 .local-data/development/data/reipanel.sqlite，正常打包库仍为 ~/Library/Application Support/reiPanel/data/reipanel.sqlite。桌面测试只写 .cache/desktop-tests 内独立目录，不向正常应用库插入测试记录；也没有重启用户先前打开的应用窗口。

## 5. 实际验证

本机 macOS arm64；Electron 44.9.0、内嵌 Node 24.22.0、better-sqlite3 13.0.3、SQLite 3.53.4。依赖版本没有变更。

```sh
npm run typecheck
npm run test:contracts
npm run test:task-schema
npm run test:core
npm run example:subtasks
npm run test:desktop
npm run package
npm run test:desktop:packaged
```

| 范围 | 实际结果 |
| --- | --- |
| TypeScript／浏览器打包 | 通过，包含新契约、客户端、共享规则、Mock、夹具与示例 |
| 核心 | 55 项通过：原有 35 项及新增子任务 20 项；包含 Mock／SQLite、父子联动、排序、删除、并发、迁移、约束、失败回滚、溢出、真实 Worker 重启及丢失响应 |
| 原任务契约 | 12 项通过，日期、完成、冲突、分页、事件和 DST 无回归 |
| 初始 SQL | 原 7 组检查通过；schema 3 约束与升级另在子任务核心测试验证 |
| 示例 | example:subtasks 完整执行成功，仅内存 |
| 开发版 | 两个窗口 × 两次完整进程；第一轮 driver 37／observer 11，第二轮 driver 26／observer 11，全部通过 |
| 打包版 | 同样四个窗口运行与检查数全部通过，ASAR Worker 和原生 SQLite 模块正常 |
| 证据 | [摘要、迁移摘要和四份实际报告](evidence/task-subtasks-2026-10-19.json) |

产物：out/reiPanel-darwin-arm64/reiPanel.app，版本 0.0.4。打包复用已缓存的固定版本 Electron ZIP；本轮没有下载或升级依赖。Finder 手动观察仅保留此前 0.0.2 的历史记录，不作为 0.0.4 的证据。

## 6. 后续范围

F-T03 普通子任务及 F-T06 父子联动核心已可供 UI 接入，正式业务界面尚未实现。重复规则、备注附件、今日／日历和项目统计继续按[功能索引](feature-index.md)细化；子任务移动与转换明确暂留后续。没有进行大清单性能、其他 CPU 架构或签名／公证验收。
