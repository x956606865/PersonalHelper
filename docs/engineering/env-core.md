# 项目 env 核心交付记录

更新日期：2026-10-21。应用 0.0.14；Env 0.1.0；SQLite schema 12。Tasks 0.6.0、CalendarEvents 0.2.1、Schedule 0.4.0、TodayOrdering 0.1.0 保持原语义。实施依据见[计划](../plans/2026-10-20-2228-feat-project-env-management-plan.md)。

## 已交付

一个项目可登记多个本机目标，各自拥有配置、观察状态和首次原始身份。同一规范位置全局去重；选择返回已有归属时不会再拍备份。已有文件保存严格 UTF-8 原文及不可覆盖的原始字节；不存在的目标初始化为空配置，不创建文件，永久保留首次无原始备份的状态。

原文是配置唯一持久内容。表格按文档 occurrence 修改源片段，保留未编辑注释、空白、BOM 和换行；值使用原始 dotenv 写法，不执行命令或变量展开。单配置按原文应用，多配置按显式顺序合并；同名键默认选择来源，全局后者覆盖偏好可跳过选择。完整替换不会继承旧目标独有变量。

外部变更导入绑定最新观察版本，只新建配置。忽略不授权覆盖，之后的新变化仍可提示。应用与原始恢复共用准备、持久意图、同目录替换和操作收据；未知结果只能查询，不自动重放。归档保留 env 数据并允许显式操作。

| 功能 | 前端对接 |
| --- | --- |
| F-E01 目标与首次原始 | [env-targets.md](features/env-targets.md) |
| F-E02 文本／表格编辑 | [env-editing.md](features/env-editing.md) |
| F-E03 单套与组合应用 | [env-apply.md](features/env-apply.md) |
| F-E04 外部变化与导入 | [env-external-changes.md](features/env-external-changes.md) |
| F-E05 原始恢复 | [env-restore.md](features/env-restore.md) |

正式 UI 尚未实现。可运行[客户端 controller](../../src/examples/env-client.ts)演示草稿、选择、冲突、预览、取消、提交、导入及收据查询；真实桥接入口为 `window.reiPanel.env`，mode 为 tasks。

## 实现与数据边界

| 层 | 代码与责任 |
| --- | --- |
| 契约 | [EnvClient](../../src/contracts/env.ts)、[严格 wire](../../src/contracts/env-wire.ts)、[客户端](../../src/client/env-client.ts)：输入、结果与请求身份关联 |
| 纯模型 | [源片段编辑](../../src/core/env-text.ts)、[组合生成](../../src/core/env-merge.ts)：无 Node／Electron 依赖 |
| 存储 | [schema 12](../../src/core/schema/0012-environments.sql)、[EnvStore](../../src/core/env-store.ts)：短事务、修订、导入身份及操作记录 |
| 文件协调 | [EnvCoordinator](../../src/core/env-coordinator.ts)、[EnvFiles](../../src/core/env-files.ts)：所有 env 入口串行、文件 I/O、原始保护、观察与恢复 |
| 宿主 | [EnvHost](../../src/main/env-host.ts)、Main／preload／Worker：一次性窗口选择能力、固定命令与独立事件通道 |
| Mock | [共享工作区](../../src/mocks/workspace.ts)、[env 模型](../../src/mocks/env.ts)、[合成夹具](../../src/mocks/env-fixtures.ts) |

SQLite 配置与原始备份均为明文。应用拥有的数据目录、`env-originals` 及目标子目录为 0700，数据库／WAL／SHM／备份为 0600；已有安装也执行权限检查。原始文件路径为 `env-originals/<targetId>/original`，不进入附件回收。原始表由触发器禁止更新和删除；删空配置也不重新初始化。

首次初始化先保存预约与快照摘要，再发布不可覆盖的原始文件，最后登记配置；发布后数据库失败可续接原记录。应用先持久化意图，再创建临时文件、写入并 sync、检查目标、记录发布阶段、rename、sync 目录、读回和完成收据。没有跨 await 的 SQLite 事务。

`EnvOperation.outcome` 表示历史已知结果，`current` 表示当前文件比较，两者独立。进程中断后的 unknown 不会因为当前恰好匹配 intended 而变成 committed。重启只检查和整理记录，不重新应用配置；只清理父目录、名称和文件身份均匹配的本次临时文件。

## 验证

| 单元 | 实现与证据 |
| --- | --- |
| U1 | 契约、原文解析／源片段编辑及合并；BOM／CRLF、重复键、原始值、冲突来源与浏览器依赖边界 |
| U2 | schema 12、不可变原始身份、全局偏好、操作／导入收据；旧库升级、失败回滚、权限收紧与修订保护 |
| U3 | 原生目标能力、初始化、配置 CRUD、Mock／IPC／事件；真实文件身份与备份发布前后中断恢复 |
| U4 | 应用和恢复、no-op、操作查询；八个文件故障点、DB finalize 故障及真实子进程终止 |
| U5 | 自动观察、外部导入／忽略；原地写、原子替换、删除、过期观察、重复导入与删后身份保留 |
| U6 | 客户端状态与真实桌面流程；迟到读取、目标切换、重复点击、读写结果分离、两窗口／两次启动 |
| U7 | 五份十二节交接、需求回填、索引、存储和架构说明；实际证据见下方 |

实际命令与完整桌面检查记录见[证据 JSON](evidence/env-2026-10-21.json)：

- `npm run typecheck` 通过；仓库没有配置 lint。
- `npm run test:contracts`：314 项通过，包含浏览器 bundle 和 44 项客户端流程。
- `npm run test:core`：328 项通过，包含 SQLite、真实文件、Worker、故障注入与后端一致性。
- `npm run test:task-schema`：两项 env 迁移测试及旧任务 schema 检查入口通过；后者包含原七组约束检查。
- `npm run example:env`、`npm run package` 通过。
- 开发与打包桌面各两个窗口、两次完整启动通过。打包运行额外使用 `node scripts/desktop-smoke.mjs --packaged --native-env-selection`，实际通过 macOS 原生对话框选择合成文件，随后完成全流程。

最终桌面验证还直接实例化 createEnvExample，核对恢复准备、no-op 提交和收据查询。桌面验证跨窗口修订拒绝、全局覆盖偏好、完整替换、外部导入、丢失已成功提交的响应后查询收据、原始恢复及重启 no-op。主脚本独立核对原始文件和目标的 BOM／CRLF 完整字节，未知收据对应的第三种目标内容保持不变。所有 env 内容均为测试生成，不读取真实项目 env。

文件故障测试先观察现有占位行为失败，再实现协议；后续回归先复现临时文件被改和删除导入 ID 被复用的问题，再加针对性保护。真实终止测试覆盖当前目标等于 before、intended、第三种内容、缺失和不可读五种状态；每种均保留正确历史未知。记录见证据 JSON 的 redEvidence。

环境为本机 macOS arm64，CLI Node 22.20.0；Electron 44.9.0／内置 Node 24.22.0／SQLite 3.53.4。沙箱内 GUI 启动被 macOS 中止后，实际桌面验证在授权的桌面执行环境完成，仍使用隔离数据目录。

## 实施中修正

macOS 原生 `fs.watch` 在独立探针中没有发出事件，Electron 的关闭过程还可能等待数秒。进程采样定位到 `uv__fsevents_close → uv_sem_wait`；因此本机使用每父目录一个一秒定时提示，队列合并后重读，并返回 `observationDegraded:true`。启动、入口、焦点、手动与写前核对继续生效，不把监听通知当成文件事实。真实替换、删除及自身写入后紧随外部写入的回归通过。

桌面恢复夹具创建在独立归档项目，避免改变原有活动项目初始查询；原测试断言的文字同步明确为“活动项目与清单为空”，原条件不放宽。已有任务、项目、日程、节假日与排序桌面检查继续执行。

## 审查

完成两轮代码简化及十个角色的完整代码审查，随后对修复做定向复核。原四项 P2 均已处理：A → B → A 后提交回执停滞、查询确认结果在导航后丢失、导入默认 ID 未保留导致重复配置，以及观察测试误走 no-op。复核另发现已有配置 ID 的查询可覆盖明确导入拒绝，已修复两种响应顺序并补充回归。最终没有未解决发现。

客户端测试先证明原有 23 项通过、13 项新回归失败，再修复并扩展到 44 项通过；已有 ID 的两项回归也先失败再通过。观察测试先用 changed:true 暴露原测试未真实发布，再改为确实写入。初始化补充稳定读取后原子替换，以及读取后／原始临时文件写完但未封存时的真实进程退出验证。完整审查和聚焦复核回执路径、处理结果写入证据 JSON。

## 限制与接入注意

替换更换 inode，仅保留普通 rwx，不保留 ACL 或扩展属性；新文件为 0600。目标必须由当前用户拥有，最终符号链接、多硬链接、应用数据目录内文件及不存在的父目录不支持。

检查后 rename 不是跨应用原子比较交换，另一个不配合的写入者仍可能抢在检查之后写入。当前证明覆盖进程中断和可观察冲突，不承诺断电、恶意同用户进程、签名分发或其他 CPU 架构下的完整保证。

没有目标解绑／路径迁移、跨目标共享、配置历史、命名组合、自动覆盖、自动恢复或服务自动重启。正式编辑器、键盘、焦点、可访问性和视觉交互等待 UI 阶段验收。后续工作按既定顺序推进本地服务，再处理 RSS／发售。
