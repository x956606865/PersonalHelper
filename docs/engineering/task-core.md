# 普通任务真实核心与桌面联调

更新日期：2026-10-19（Asia/Taipei）  
历史阶段报告：应用 `0.0.2` 当时已实现 `TasksClient 0.1.0` 的 SQLite 服务与桌面桥接，并通过开发版、打包版双窗口及重启验证。当前仅有开发诊断页面，正式产品 UI 未实现。

当前版本为应用 0.0.5、任务契约 0.4.0，已增加项目／清单／Inbox、一层子任务、重复推进与单次撤销；最新接口、迁移和证据见[重复任务核心报告](task-recurrence-core.md)。下文保留普通任务首次接入的实测记录，末节描述的是该阶段边界。

## 1. UI 接入入口

在默认 Electron 窗口中，`window.reiPanel.mode === 'tasks'` 时可直接使用 `window.reiPanel.tasks`。它实现与 Mock 相同的 `TasksClient`，包含 create、get、list、update、setCompleted 和 subscribe；字段、错误、分页、日期规则分别见 [F-T01](features/todo-basics.md)与 [F-T06](features/todo-completion.md)。

```ts
import type { TasksClient } from '../../src/contracts/tasks';
import { newTaskId } from '../../src/contracts/result';

if (window.reiPanel.mode !== 'tasks') throw new Error('请启动普通任务模式。');
const client: TasksClient = window.reiPanel.tasks;
const unsubscribe = client.subscribe(() => { void client.list().then(console.log); });
const result = await client.create({ id: newTaskId(), title: '准备资料',
  planned: { kind: 'date', date: '2026-10-20' } });
console.log(result);
unsubscribe();
```

上面是简短接入示例；真实 UI 应按 F-T01 的要求处理错误、查询失效及晚到响应。任务方法自行等待核心启动，无需 UI 先调用诊断方法。`window.reiPanel.core.info()` 返回 `Promise<Result<TaskCoreInfo>>`，包含 databasePath、schemaVersion、sqliteVersion、threadId 和 journalMode，供开发诊断使用，不是任务表单字段。

纯浏览器或独立 UI 工程继续注入 `createMockTasksClient()`；不要在 React 组件中导入 TaskStore、Electron 或 SQLite。全局桥接类型在 [desktop.ts](../../src/contracts/desktop.ts)，实际 preload 在 [index.ts](../../src/preload/index.ts)。没有开放任意 IPC channel、SQL 或文件操作。

## 2. 实现与数据目录

| 层 | 实际入口 | 职责 |
| --- | --- | --- |
| Renderer | [开发诊断页](../../src/renderer/index.tsx) | 显示就绪状态、数据库位置及前 200 条任务的读取数量；默认不自动创建任务 |
| Preload | [客户端适配](../../src/client/tasks-client.ts)、[preload](../../src/preload/index.ts) | 具名方法、输入／返回校验、过滤事件并提供取消订阅 |
| Main | [宿主](../../src/main/app.ts)、[Worker 通道](../../src/main/task-core.ts) | 校验已登记窗口、主 frame、精确页面 URL 和参数个数；请求关联、超时、事件广播及退出 |
| Worker | [任务线程](../../src/core/tasks-worker.ts) | 受限请求协议、唯一业务连接、顺序执行任务操作 |
| SQLite 服务 | [TaskStore](../../src/core/task-store.ts) | 校验、参数绑定查询、版本冲突、事务和提交后的变化事件 |
| 迁移 | [执行器](../../src/core/task-migrations.ts)、[初始定义](../../src/core/schema/0001-tasks.sql) | SQL、版本、SHA-256 摘要一并提交；异常时保留数据 |

Renderer 启用 sandbox、contextIsolation、webSecurity，禁用 nodeIntegration；preload 不向 UI 透传 Electron event 对象。实现采用 Electron 官方的[具名 IPC](https://www.electronjs.org/docs/latest/tutorial/ipc)及[上下文隔离](https://www.electronjs.org/docs/latest/tutorial/context-isolation)方式。

| 模式 | 数据位置 |
| --- | --- |
| `npm start` 开发模式 | 仓库 `.local-data/development/data/reipanel.sqlite` |
| 打包应用／Finder 正常启动 | `~/Library/Application Support/reiPanel/data/reipanel.sqlite` |
| 真实桌面自动测试 | `.cache/desktop-tests/development-*` 或 `packaged-*`，每次独立目录 |
| 原存储诊断模式 | 沿用 `.spike-data`／`reiPanel Storage Spike`，只使用 `spike.sqlite` |

业务连接只在任务 Worker 内打开，启用 `foreign_keys=ON`、`journal_mode=WAL`、`synchronous=FULL`、`busy_timeout=2000` 毫秒。测试与诊断不会将旧 spike 表升级为正式任务，也不导入之前的 Mock 数据。Finder 普通启动已验证创建正式空库并显示“任务核心已就绪”；自动测试的任务保留在隔离目录中。

## 3. 提交、迁移与故障恢复

写操作在 `BEGIN IMMEDIATE` 后读取并检查当前修订号，再执行绑定参数的 SQL。实际变化才增加 revision；完成与恢复沿用原日期。提交成功后才发布 task.changed、返回成功。监听器失败不能把已提交操作改报为未提交。

迁移维护 `schema_migrations(version, checksum)` 与 `PRAGMA user_version`，使用同一事务。重启校验已经执行的迁移摘要；发现未来版本、内容摘要不符、历史记录不一致或未受管理的既有数据库时拒绝初始化，不删库重建。已执行的 SQL 文件内容保持不变，后续结构调整新增迁移。初始 SQL 文件中的早期阶段注释不代表当前执行状态，以本报告及迁移记录为准。

| 场景 | 对外结果与恢复 |
| --- | --- |
| 输入错误／旧 revision | VALIDATION_ERROR／CONFLICT；未写入，保留草稿并修正或重读 |
| 尚未向 Worker 发出请求时核心不可用 | CORE_UNAVAILABLE，not_committed；排除启动问题后重新打开应用 |
| 写锁、约束错误且确认回滚 | STORAGE_UNAVAILABLE，not_committed；原记录不变 |
| 写请求发出后超时／Worker 崩溃／返回损坏 | OUTCOME_UNKNOWN，unknown；可能已提交，按原 ID 查询，不盲目重发 |
| 数据库错误无法确认回滚或提交结果 | OUTCOME_UNKNOWN；保留数据库并重新读取 |
| 只读请求中断 | CORE_UNAVAILABLE；查询没有写入副作用，可在核心恢复后重查 |

主进程对启动等待上限为 15 秒，请求发出后的等待上限为 10 秒。超时不等于取消 Worker 中的操作；晚到响应不重放，变化事件仍可能到达。Worker 崩溃后本轮不自动重建线程或重放写请求，需要重新打开应用；故障根因如版本过新仍须先解决。数据库初始错误的具体原因输出到宿主日志，UI 获得稳定的 CORE_UNAVAILABLE 分类。

所有正常退出入口先停止接收新请求，将 close 排在已发请求后，等待 Worker 关闭数据库；最多等待 4 秒，再结束未响应线程并以失败退出。本轮没有本地服务进程，服务退出确认仍属于后续功能。

## 4. 变化事件与跨窗口

Worker 在事务提交后发送 task.changed，Main 校验载荷后广播给当前已登记的可信窗口。两个窗口看到同一个任务 ID 和 revision；各自保存时仍必须提供 expectedRevision。当前生产宿主只打开一个窗口，自动测试启动两个窗口验证同一桥接，不新增产品的多窗口需求。

事件在连接存活期间按核心提交顺序传递，未实现持久化回放；它可能先于 await 返回。UI 先订阅再查询，用失效标记或请求序号避免旧查询覆盖新结果，组件卸载时取消订阅。重新进入页面、重新连接或重启后始终重新查询，不把事件当任务事实来源。双窗口写入／读取、修订顺序和取消订阅均已实测。

## 5. 命令与实际验证

安装仍使用 `npm run setup`，继续保留 better-sqlite3 13.0.3 的预编译方案；没有增加原生重编译、第二个驱动或 ORM。测试宿主为 macOS arm64，Electron 44.9.0 / Node 24.22.0 / SQLite 3.53.4，依赖版本见 [package.json](../../package.json)。

```sh
npm run typecheck
npm run test:contracts
npm run test:task-schema
npm run test:core
npm run test:desktop
npm run package
npm run test:desktop:packaged
```

| 范围 | 实际结果 |
| --- | --- |
| 类型／构建 | 通过；主进程、sandbox preload、任务 Worker、诊断页可构建 |
| 契约／Mock | 12 项通过，浏览器 ESM 打包检查通过 |
| SQLite DDL | 7 组通过，包含双日期、合法时间、约束、回滚及分页 |
| 真实核心 | [12 项测试](../../tests/core.test.ts)通过：Mock／SQLite 对照、正式迁移、旧版本和外来库拒绝、失败回滚、写锁、事件失败隔离、Worker 重启、超时／崩溃／坏响应恢复，以及退出时完成已发请求并拒绝新请求 |
| 开发版真实桌面 | 两次独立进程，每次两个 sandbox 窗口；第一轮 driver 11 + observer 3 检查，第二轮 8 + 3，通过 |
| 打包版真实桌面 | 相同双窗口／双进程流程通过；ASAR 内加载业务 Worker 与原生 SQLite 成功 |
| Finder 普通启动 | `out/reiPanel-darwin-arm64/reiPanel.app` 双击后显示核心就绪、schema 1、SQLite 3.53.4、正式库中 0 条任务 |
| 原诊断回归 | `test:smoke` 和 `test:packaged` 各两次启动，每次 8 项通过 |

自动化桌面流程走 React → contextBridge → ipcMain → Worker → SQLite；每个窗口在 React 渲染报告后才确认结束。跨窗口测试同时包含另一个窗口写回与原窗口重新读取。可追踪摘要见[验证证据](evidence/task-core-2026-10-19.json)，完整报告与日志保留在摘要对应的项目测试目录。

`npm start` 打开任务核心开发页，`npm run start:spike` 打开原诊断页。打包产物改为 `out/reiPanel-darwin-arm64/reiPanel.app`，旧 Storage Spike 产物及数据保留。当前未签名／公证，其他 CPU 架构、分发安装和性能没有在本轮验收。

## 6. 当前交付范围

F-T01 的独立普通任务标题／双日期／读取／编辑，以及 F-T06 的手动完成／恢复子集已可用真实客户端联调。正式 UI、任务组织、项目、子任务、重复、今日与日历等仍按功能索引推进；不把这次接通存储当作完整 Todo 交付。下一步可并行进行现有子集的 UI 开发，并细化项目／清单／Inbox 的归属与迁移规则后扩展核心。
