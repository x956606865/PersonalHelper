# 重复任务核心交付

更新日期：2026-10-19  
状态：本轮核心已实现并验证。应用 **0.0.5**、Tasks **0.4.0**、Organization **0.1.0**、数据库 **schema 4**。正式产品 UI 由 UI 开发者继续接入。

## 1. 本轮交付与确认规则

在任务、项目组织和一层子任务核心上，增加固定日程／完成后间隔两种重复方式、双日期推进、子任务重置、结束条件及最近一次完成撤销。完成后只有当前任务一个对象，没有逐期任务副本或历史列表。完整字段、调用、状态、错误和 UI 行为见 [F-T05 对接说明](features/todo-recurrence.md)。

两组共 11 项选择已记录为 [TODO-R49 至 TODO-R59](../modules/todo.md)：

| 需求 | 已实现行为 |
| --- | --- |
| R49 | 每 N 天／周／月／年，固定周可多选星期几；复杂月规则、节假日留后续 |
| R50 | 选择计划或截止为重复基准；另一日期保留相隔民用天数及当地时刻 |
| R51 | 完成本期立即显示下一期 open；任务／步骤 ID 不变 |
| R52 | 最后步骤完成或删除后剩余非空步骤全完成，原子完成本期并推进 |
| R53 | 一个持久撤销快照；恢复动作前日期、次数和部分步骤；后续实际编辑使其失效 |
| R54 | 永不结束、截至日期（包含当日）、实际完成次数；末期保持 completed |
| R55 | 固定月末／闰日夹到当月末，以原始锚点恢复后续月日 |
| R56 | 自动 DST 跳时向前移动缺口、重叠取早；手动输入继续重选／消歧 |
| R57 | 完成间隔以实际完成当地日及时刻计算；仅日期只计算民用日 |
| R58 | 日期修改显式选择 current 或 series；后者重设日期模板并保留计次 |
| R59 | 重新设置规则保留当前进度、使用当前日期为基准并重新计次；取消保留任务 |

此前 R17–R22 的不积压、逾期跳过、步骤重置及不保留独立历史一并落实。具体时刻仍保持已存瞬间，未来生成使用当前 Mac 时区。日历重复和 RSS 来源待办未接入，不扩用本轮规则。

## 2. UI 入口与升级步骤

继续使用 `window.reiPanel.tasks`，新增两个具名方法：

```ts
setRecurrence({ id, expectedRevision, rule }); // RecurrenceRule 或 null
undoRecurrenceCompletion({ id, expectedRevision });
```

Task 新增必有的 recurrence 和 canUndoRecurrence；普通任务为 null／false。update 增加可选 recurrenceScope，重复任务实际改日期时必须选择 current／series。setCompleted 和子任务方法在完成本期时接入同一推进逻辑，成功返回可能仍为 open，但日期、计数和步骤已更新。末期返回 completed。

接入 0.4.0 时：

1. 同步共享类型、客户端、Mock 和自定义夹具，清空旧 Task 快照重新读取；普通夹具补 recurrence:null、canUndoRecurrence:false。
2. 处理 recurrence 事件原因、RECURRENCE_DATE_RANGE 和 RECURRENCE_UNDO_UNAVAILABLE；其余事件／错误保留。
3. 完成和撤销以整个返回 Task 为准。推进撤销调用新方法，setCompleted(false) 对已 open 的下一期是无变化。
4. 编辑重复日期提供作用范围；重新保存规则可能重新计次，不能在表单加载时自动保存。
5. 保存中锁定重复完成动作；失去响应后按原 ID 重读，不能以最新 revision 自动再次完成。

浏览器可用 `createMockWorkspaceClient(sampleRecurrenceWorkspace())`：活跃月末、结束系列、完成间隔及可撤销夹具齐备。运行 `npm run example:recurrence` 查看内存流程；真实客户端和 Mock 接口相同。正式 UI、交互与动效尚未实现。

## 3. 日期算法、事务与迁移

共享纯规则位于 [task-recurrence.ts](../../src/core/task-recurrence.ts)，显式接受核心时钟和当前时区。固定模式直接跳到完成日期附近的周期，再检查少量候选，不从原始日期逐日遍历。每次从原始锚点计算月／年，避免 1 月 31 日经过 2 月后永久变成 28 日；固定周从原始周一开始计算 N 周周期。

固定模式必须越过当前 scheduledDate，并严格晚于实际完成：仅日期选完成当天之后，定时任务允许当天尚未来到的下一时刻。完成间隔从实际完成的当地日期／钟点加周期。另一日期用相隔民用天数与自己的当地时刻生成；跨 DST 时 UTC 小时差可以改变。生成日期或瞬间超出 0001–9999，整次完成返回类型化错误，不留下部分状态。

新增 [0004-recurrence.sql](../../src/core/schema/0004-recurrence.sql)：task_recurrences 每任务一行，含类型化 state_json 与可空 undo_json。SQLite 用 STRICT、外键、JSON 基本形状／计数／快照身份 CHECK 保护结构；完整规则和跨字段语义由运行时 schema 及事务校验。JSON 仅用于这个有固定 schema 的领域对象，不提供任意 JSON 写接口。

父任务实际更新触发清除旧 undo。重复完成在同一事务内保存父任务日期、子任务状态、计数和新的前态快照；原子保存后只发一次事件。undo 检查父版本和子任务 ID 冲突，再恢复原动作前状态，父 revision 继续增加。步骤删除触发推进时，快照能够恢复刚删的步骤；不提供通用删除撤销或多级历史。

get／list 在同一读取事务批量读取父任务、组织关系、子任务和重复状态。其他实际任务编辑（包括归属和删除所在清单）使快照失效；项目自身重命名／归档保留快照。失败或无变化保留。Mock 共用同一业务函数，并以保存前快照回滚 Map 和事件。

迁移 0001–0003 保持原内容及摘要。schema 3 升级只增加新表／触发器，原任务、子任务、项目、清单、成员、修订号与既有迁移历史全部保留；旧 Task 返回 recurrence=null、canUndoRecurrence=false。失败迁移不留下半成品。正常用户库本轮未打开，下次正常启动新应用时自动迁移；测试只使用临时目录及 .cache/desktop-tests 隔离库。

## 4. 实现与故障处理

| 位置 | 内容 |
| --- | --- |
| [重复契约](../../src/contracts/task-recurrence.ts)、[Task](../../src/contracts/tasks.ts)、[Result](../../src/contracts/result.ts) | 固定输入／输出、状态校验、方法、日期范围与撤销错误 |
| [共享规则](../../src/core/task-recurrence.ts) | 日期模板、作用范围、固定／完成间隔计算、结束和一次恢复前态 |
| [TaskStore](../../src/core/task-store.ts)、[迁移执行器](../../src/core/task-migrations.ts) | 版本检查、事务、父子保存、快照持久化和升级 |
| [wire](../../src/contracts/task-wire.ts)、[客户端](../../src/client/tasks-client.ts)、[Worker](../../src/core/tasks-worker.ts) | 两个固定操作加入现有安全 IPC；输入输出双向校验 |
| [Mock](../../src/mocks/workspace.ts)、[夹具](../../src/mocks/recurrence-fixtures.ts)、[示例](../../src/examples/recurrence-client.ts) | 相同契约、纯浏览器运行、可撤销 UI 场景和执行示例 |
| [核心测试](../../tests/recurrence.test.ts)、[桌面测试](../../src/examples/recurrence-desktop-smoke.ts) | 日期边界、失败、并发、迁移、真实 IPC、双窗口与重启 |

推进后仍使用原任务 ID；revision 阻止旧请求再次推进。写入失去响应返回 OUTCOME_UNKNOWN，实际提交结果按原 ID 重读；推进超时、线程崩溃和坏响应均已测试。撤销超时也验证了实际恢复结果可读，不能自动再次撤销。确定回滚无事件、无部分步骤／日期／次数修改。

无新依赖、ORM、HTTP 服务或后台生成进程。普通任务原有完成、组织关系和子任务行为继续回归。开发数据目录和打包正式数据目录保持不变，见 [README](../../README.md)。

## 5. 实际验证

本机 macOS arm64；Electron 44.9.0、内嵌 Node 24.22.0、better-sqlite3 13.0.3、SQLite 3.53.4、Temporal polyfill 0.5.1。依赖和锁文件依赖内容未变，仅应用版本更新。

```sh
npm run typecheck
npm run test:core
npm run test:contracts
npm run test:task-schema
npm run example:recurrence
npm run test:desktop
npm run package
npm run test:desktop:packaged
```

| 范围 | 实际结果 |
| --- | --- |
| TypeScript／浏览器 bundle | 通过；公共契约、共享业务规则、Mock、夹具和示例没有 Node／Electron 依赖 |
| 核心 | 95 项通过，原 55 项加重复阶段 40 项；覆盖日期、结束、scope、撤销、组织失效、SQL、迁移、事务故障、并发及真实 Worker |
| 契约 | 13 项通过，原 12 项及新可撤销 UI 夹具；手工 DST 输入无回归 |
| 初始 SQL | 7 组通过；0004 结构、升级和失败回滚另在重复核心测试覆盖 |
| 可运行示例 | example:recurrence 通过，纯内存完成启用、推进、撤销、仅本期编辑及取消 |
| 开发版 | 两个窗口 × 两次完整进程；第一轮 driver 43／observer 15，第二轮 driver 33／observer 15，全部通过 |
| 打包版 | 相同四次窗口运行及检查数全部通过，真实 ASAR Worker 与原生 SQLite 正常 |
| 证据 | [四份实际报告、版本、检查和迁移摘要](evidence/task-recurrence-2026-10-19.json) |

双窗口重复阶段实际执行最后一步触发推进、另一窗口撤销、再次完成、整个应用重启后撤销持久快照，以及最后一期完成／撤销。普通任务、项目组织和子任务流程在同次启动中先行回归。

产物：out/reiPanel-darwin-arm64/reiPanel.app，版本 0.0.5；打包使用缓存的固定 Electron ZIP，没有安装或升级依赖。没有把此前 0.0.2 的 Finder 人工观察记作本版证据。

## 6. 后续范围与限制

F-T05 本轮核心已可供 UI 接入；正式产品 UI、备注附件、今日／日历聚合、项目统计和来源能力继续按[功能索引](feature-index.md)推进。复杂重复规则、历史、未来预览和后台任务不在本轮范围。

时区变化以注入的当前时区回调验证，没有人工修改 macOS 系统时区；未验收大清单性能、其他 CPU 架构、签名和公证。日期规则技术细节及已确认选择见[重复设计](task-recurrence-design.md)。
