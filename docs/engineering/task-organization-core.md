# 项目、清单与 Inbox 核心交付

更新日期：2026-10-19（Asia/Taipei）  
历史报告：以下记录应用 0.0.3／schema 2 的组织功能交付与当时证据。当前版本已扩展到应用 0.0.5／Tasks 0.4.0／schema 4，子任务、重复推进与撤销见[最新交付](task-recurrence-core.md)。  
状态：应用 0.0.3 已交付普通任务组织、项目生命周期、清单与 Inbox 的真实核心；开发版与打包版双窗口、两次进程启动验证通过。正式产品 UI 尚未实现。

## 1. UI 接入

Electron 的 window.reiPanel.mode 为 tasks 时，使用同一桥接对象：

| 客户端 | 版本 | 实际能力／说明 |
| --- | --- | --- |
| window.reiPanel.tasks | TasksClient 0.2.0 | 原任务方法，加 setProject、setListMembership、组织查询和 Task.projectId／listIds；[F-T01](features/todo-basics.md)、[F-T06](features/todo-completion.md) |
| window.reiPanel.taskLists | Organization 0.1.0 | 清单创建、读取、分页、重命名、删除；[F-T02 完整对接](features/todo-organization.md) |
| window.reiPanel.projects | Organization 0.1.0 | 项目创建、读取、分页、修改分类／名称、归档和恢复；[F-P01 完整对接](features/project-lifecycle.md) |
| window.reiPanel.core.info() | 开发诊断 | schemaVersion=2，以及数据库路径、SQLite、Worker 和日志模式 |

纯浏览器使用 createMockWorkspaceClient()，让 tasks、projects、taskLists 共享同一份 Mock。导入[组织夹具](../../src/mocks/organization-fixtures.ts)可查看全局 Inbox、多清单、活跃与归档项目；完整示例执行 npm run example:organization。不在 React 中导入数据库或 Worker 类。

### 从任务 0.1.0 升级

- 同步共享类型、运行时校验、Mock 和 preload；Task 新增必有的 projectId 与 listIds。普通创建输入可以继续省略它们，默认无项目／无清单。
- 新查询 view 默认为 all、includeArchived 默认为 false；list() 仍默认为未完成任务。Inbox 使用明确的 view，查看归档项目任务显式 includeArchived=true。
- 游标绑定完成状态、view 与 includeArchived，UI 升级及筛选变化后丢弃旧游标。
- 任务视图同时订阅 tasks、projects、taskLists 的变化。项目归档只发项目事件，不改任务 revision；清单成员变化会改变清单 revision。
- 创建时可同时填写初始 listIds，省略项目可从项目清单推导。显式项目与清单冲突时返回字段校验错误；已有任务跨项目加入清单由 setListMembership 原子迁移。

客户端不维护两套历史版本；请整体升级 UI 依赖。原有独立任务的标题、日期、完成与恢复行为保持，契约回归已通过。

## 2. 已落实的规则

[TODO-R39 至 R43、PROJECT-R22／R23](task-organization-design.md)已记录用户选择：

1. 移出最后一个清单自动回对应 Inbox；设置或清空日期不改变收录。
2. 更换或取消项目只清理旧项目内清单，保留全局清单。
3. 加入其他项目的清单同步改变项目归属；整个动作一次提交。
4. 删除清单保留任务，其他清单和任务内容不变。
5. 已归档项目的任务仍可编辑、完成、恢复及整理；日常查询默认隐藏。
6. 项目分类单选，创建默认“其他”，可改为软件开发／学习／旅行。

## 3. 存储、并发与通知

新增 [0002-organization.sql](../../src/core/schema/0002-organization.sql)：projects、task_lists、task_list_items，tasks 增加可空 project_id。Inbox 通过项目与清单关系查询，不建立任务副本或单独收录状态。SQL 外键、唯一关系及触发器阻止跨项目关联和清单范围变更；业务层同时做对象和版本检查。

原 [0001-tasks.sql](../../src/core/schema/0001-tasks.sql)保持原摘要。v1 升级保留任务的全部原字段及修订号，新增 project_id=null，初始无清单。迁移失败回滚表、列、数据与版本／摘要记录，不删库重建。正式用户数据库在下次启动新应用时自动迁移；本轮验证在隔离测试库进行。

跨项目整理在同一事务内移除旧关系、修改项目、增加目标关系并递增相关版本；清单删除统一更新受影响任务版本、删除关系和清单，任一步失败全部回滚。清单 revision 包含成员变更，防止另一个窗口按旧成员信息删除清单。项目归档只修改项目记录，不改写任务内容和日期。

提交后通过 task.changed、task-list.changed、project.changed 通知。任务、项目和清单均采用显式方法与固定 IPC 通道，Main 继续验证可信窗口、frame、URL 与参数数目；没有开放任意数据库或文件入口。实现仍为 Worker 持有唯一 SQLite 连接，不新增 HTTP 服务、ORM 或依赖。

失去响应时沿用[基础核心](task-core.md#3-提交迁移与故障恢复)的 not_committed／unknown 区分。项目创建按原 ID 恢复；清单删除未知后重新 get，若 LIST_NOT_FOUND，清单已经不存在，同时重新查询任务归属，不自动重试或重建清单。新故障注入覆盖项目创建的超时／崩溃／坏响应及删除清单的响应丢失。

## 4. 代码和运行位置

| 位置 | 内容 |
| --- | --- |
| [contracts/organization.ts](../../src/contracts/organization.ts)、[tasks.ts](../../src/contracts/tasks.ts) | 公共对象、字段、查询、事件与接口 |
| [organization-wire.ts](../../src/contracts/organization-wire.ts)、[task-wire.ts](../../src/contracts/task-wire.ts) | 固定协议及双向校验 |
| [organization-client.ts](../../src/client/organization-client.ts)、[preload](../../src/preload/index.ts) | UI 可调用的具名客户端 |
| [TaskStore](../../src/core/task-store.ts)、[归属规则](../../src/core/task-organization.ts) | 短事务、版本保护、关系变更及查询 |
| [共享 Mock](../../src/mocks/workspace.ts)、[示例](../../src/examples/organization-client.ts) | 浏览器可运行的同一契约 |
| [组织测试](../../tests/organization.test.ts)、[桌面流程](../../src/examples/organization-desktop-smoke.ts) | 关系、升级、回滚、故障、跨窗口和重启 |

普通开发数据仍在仓库 .local-data/development/data/reipanel.sqlite；打包应用正常数据仍在 ~/Library/Application Support/reiPanel/data/reipanel.sqlite。桌面测试各自使用 .cache/desktop-tests 下的独立目录，测试任务不写入正式库。原 Storage Spike 模式及数据位置保持分开。

## 5. 实际验证

宿主 macOS arm64；Electron 44.9.0、内嵌 Node 24.22.0、better-sqlite3 13.0.3、SQLite 3.53.4。无需重新安装依赖；新环境继续执行 npm run setup。

~~~sh
npm run typecheck
npm run test:contracts
npm run test:task-schema
npm run test:core
npm run example:organization
npm run test:desktop
npm run package
npm run test:desktop:packaged
~~~

| 范围 | 结果 |
| --- | --- |
| 类型与构建 | 通过，包含新组织协议、Mock、主进程、sandbox preload、Worker 和诊断页 |
| 普通任务契约 | 12 项通过；组织客户端、Mock、夹具和示例的浏览器 ESM 构建通过 |
| 原任务 SQL | 7 组真实 Electron Worker 检查通过 |
| 核心 | 35 项通过：原 12 项与新增组织 23 项，包含两套实现、升级、外键／触发器、失败原子性、版本上限、实际 Worker 和丢失响应恢复 |
| 内存示例 | 完整跨项目／清单流程执行成功，不写入真实数据 |
| 开发版桌面 | 两次进程，每次两个 sandbox 窗口；第一轮 driver 26 + observer 7，第二轮 driver 16 + observer 7，全部通过 |
| 打包版桌面 | 同样两轮、两窗口及检查数量通过；ASAR 内 Worker 和 SQLite 原生模块正常 |
| 证据 | [摘要与四份实际报告](evidence/task-organization-2026-10-19.json)；完整 launch 日志见其中的测试目录 |

本轮打包首次遇到 GitHub 连接超时；安装阶段已下载固定版本 ZIP，但镜像 URL 与默认 URL 对应不同缓存键。打包脚本现优先使用本项目缓存中匹配版本／平台／架构的 ZIP，没有缓存才按原方式下载。再次打包及打包版测试通过，不更换 Electron 或 SQLite 版本。

产物为 out/reiPanel-darwin-arm64/reiPanel.app，应用版本 0.0.3。未对新版本重新执行 Finder 手动双击观察；此项历史观察属于 0.0.2，不能当成本轮证据。本轮实际运行的是开发／打包自动测试进程，不重启用户已经打开的诊断窗口。

## 6. 剩余范围

正式 UI 仍待开发者接入。F-T02 与 F-P01 的本轮核心能力已经实现；F-T01／F-T06 同步升级，父子联动、重复、今日／日历、资料、env 和服务仍按各自需求推进。项目统计、手动顺序、大批数据性能、其他 CPU 架构和签名／公证分发不在本轮验收范围。
