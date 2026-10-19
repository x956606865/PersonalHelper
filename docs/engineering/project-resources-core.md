# 项目资源核心交付

更新日期：2026-10-19。应用 0.0.7；Tasks 0.6.0、Organization 0.2.0、TaskNotes / ProjectContent / Milestones 0.1.0；数据库 schema 6。

本轮已实现项目单篇说明、独立 Markdown 文档、里程碑和当前概览的契约、Mock、SQLite、附件文件生命周期及真实 Electron 接口。正式编辑器与产品 UI 由 UI 开发者接入。计划见[实施计划](project-resources-plan.md)，基线为 `de7bbbb`。

## UI 接入入口

| 功能 | 客户端 | 完整对接说明 |
| --- | --- | --- |
| 项目说明与附件 | `window.reiPanel.projectContent.getNote / saveNote`，说明事件订阅 projects | [F-P04](features/project-notes.md) |
| 独立文档、标题搜索与附件 | `window.reiPanel.projectContent` | [F-P05](features/project-documents.md) |
| 里程碑、目标日期与父任务关联 | `window.reiPanel.milestones`，任务列表使用 milestone view | [F-P02](features/project-milestones.md) |
| 当前任务及里程碑统计 | `window.reiPanel.projects.getOverview` | [F-P03](features/project-overview.md) |

使用真实桥接前先检查 `window.reiPanel.mode === 'tasks'`。浏览器开发通过 [createMockWorkspaceClient](../../src/mocks/workspace.ts) 与 [sampleProjectResourcesWorkspace](../../src/mocks/project-resource-fixtures.ts) 创建一个共享实例。运行 `npm run example:projects` 可执行[完整调用示例](../../src/examples/project-resources-client.ts)。默认示例只操作内存；传入真实 workspace 会创建实际示例内容并打开文件选择器。

说明共享项目 revision；文档与里程碑各自维护 revision。归档后仍允许编辑。文档标题必填、允许同名，仅按标题搜索并按最近更新排序。里程碑仅关联同项目父任务且始终手动达成；任务迁出会自动解绑。概览只计父任务当前状态和当前里程碑，不累加重复历史、不重复计子任务、不合成进度百分比。

三类附件共用一个文件队列与启动恢复：100 MiB／文件、50 个／篇，PNG/JPEG/GIF/WebP 可预览。内部副本不依赖原文件；删除正文嵌入不会删除附件。文档直接删除并清理自己的副本；里程碑删除保留任务。没有历史、回收站或项目删除能力。


## U1 契约与迁移

已新增项目内容、里程碑、概览的数据契约和第 6 个迁移；项目附件有显式外键、独占归属与 ready 状态约束。既有任务附件清理已覆盖全部归属。旧的五个迁移未修改。

验证证据：

- 行为改变：是。先添加 `tests/project-resource-contract.test.ts`，观察到新增契约模块尚不存在的构建失败；实现后发现并修正 Zod 可选字段中的默认值使空文档 patch 被误接受的问题。
- 先添加 `tests/project-resource-schema.test.ts`，真实 Electron SQLite 中观察到 `5 !== 6`；迁移实现后通过。验证旧备注保留、日期、归属唯一、50 个附件上限、跨项目关联约束与全局清理保护。
- 已检查现有 core、organization、subtasks、recurrence、task-notes 测试。旧升级测试的最终版本断言改为迁移列表长度，失败迁移的历史版本断言保留。
- 类型检查通过；浏览器契约／Mock 打包通过，契约测试 17 项通过；完整核心测试 114 项通过。

## U2–U4 存储、附件与客户端接入

三个独立 worker 从 `cdaba8e` 开始，分别只修改项目内容存储、里程碑存储、附件流程的约定文件；宿主负责 TaskStore、Worker、主进程、preload、客户端及 Mock 接入。实际文件检查未发现越界修改。由于新存储的集成测试通过 TaskStore 驱动，存储与宿主接入作为一个完整提交交付，避免产生缺少接入代码的测试提交。

- U2：新增 8 个项目内容存储测试，先观察到模块缺失；完成后真实 SQLite 测试和定向类型检查通过。覆盖正文与元数据持久化、共享／独立修订、归档编辑、标题搜索分页、附件归属／上限及删除。
- U3：新增 10 个里程碑存储测试，先观察到模块缺失；完成后全部通过。覆盖手动达成、父任务关联、多里程碑、两种项目移动、回滚、修订上限、重复任务与子任务统计。
- U4 附件：改动前 17 个既有文件／宿主测试通过；改动后定向 28 项通过。三类附件共用文件队列与启动恢复，文档删除也通过该队列。新增真实文件与宿主验证，包括跨归属并发、清理重试、归属版本变化、窗口凭证与关闭时导出取消。新增回包边界测试先观察到写请求误报 CORE_UNAVAILABLE，修复后返回 OUTCOME_UNKNOWN。
- U4 接入：TaskStore 的里程碑视图／移动测试先观察到缺少 milestones；Mock 说明／里程碑测试先观察到缺少客户端。完整实现后，同一组 3 个行为测试在 Mock 和真实 Worker 各执行一次，均通过，覆盖项目内容、统计和三类附件独占归属。
- 宿主权威验证：`npm run typecheck`、`git diff --check` 通过；`npm run test:contracts` 浏览器打包及 18 项测试通过；`npm run test:core` 150 项通过，包含完整旧功能回归与真实 Worker 请求／事件验证。

## U5 示例、交接与桌面验证

已新增资源夹具、可运行示例、四份完整交接文档以及资源桌面 smoke。示例默认在 Mock 中运行，浏览器打包不引入 Node / Electron；真实示例可通过同一客户端调用。

- `npm run typecheck`、`npm run test:contracts`（19 项）、`npm run test:core`（152 项）、`npm run test:task-schema`（7 组）、`npm run example:projects` 已通过。没有配置独立 lint 命令，另检查 `git diff --check`。
- `npm run test:desktop` 与 `npm run test:desktop:packaged` 均通过；每个版本 2 个窗口、2 次完整进程启动。首次启动 driver / observer 分别 51 / 24 项，第二次 43 / 24 项。
- 实际验证新说明与文档导入、私有图片协议解码、双窗口版本冲突及事件、项目归档后编辑、迁出任务的里程碑解绑、手动达成持久化、重启后文档删除及说明附件移除、里程碑删除保留父子任务。
- 两次启动之间删除原始 PNG，说明与文档仍可读取内部副本；真实另存的 70 字节 PNG 与预期 SHA-256 一致，文档导出也与任务附件导出逐字节相同。
- 首次重启测试暴露既有 smoke 把全库父任务数写死为 4；新增资源测试父任务后为 5。更新三个相关计数断言，随后开发与打包两轮全部通过；产品行为未因此调整。
- `npm run test:smoke` 和 `npm run test:packaged` 的原有存储诊断均通过，每版两次启动、每次 8 项。沙箱启动 Electron 会 SIGABRT；以已授权的桌面进程权限运行后通过。
- 打包使用缓存的 Electron 44.9.0，产物为 `out/reiPanel-darwin-arm64/reiPanel.app`。Electron 内置 Node 24.22.0、SQLite 3.53.4；本机 arm64。原始报告目录和摘要见[验证证据](evidence/project-resources-2026-10-19.json)。

## 最终质量审查与修复

已完成简化步骤和实际 `ce-code-review mode:agent` 全量审查；[原始审查回执](evidence/project-resources-code-review-2026-10-19.json)的 status 为 complete，run_id 为 `20261019-155437-3c145d2e`。九个本地审查视角及一轮独立发现复核已完成。外部审查工具在启动阶段失败，未发送被审代码，按流程由本地对抗性审查补足覆盖。

唯一有效发现 #1 为 P2：组合音标标题经过多层输入校验后，查询键可能与存储键不一致。宿主直接修复共享规范化函数，在转小写后再次执行 NFKC；没有另行分派修复批次。先附加契约重复校验与 Mock／真实 Worker 搜索分页回归，观察到 1 个契约、2 个核心用例失败；修复后 19 项契约、152 项核心和类型检查全部通过，开发及打包桌面验证再次通过。原始回执中的 R25 部分完成项据此关闭，无拒绝或遗留审查项。

schema 6 与文档搜索键均由本轮首次引入；升级基线 schema 5 没有文档记录，隔离的开发验证库不作为发布版本升级目标，因此无需为未发布快照另加迁移或回填搜索键。0001–0005 迁移字节保持不变。执行计划 U1–U5 与 PROJECT-R10–21、R24–30 已逐项核对完成，修复结果与最终验证目录记录在[验证证据](evidence/project-resources-2026-10-19.json)。

正式 UI 的编辑器渲染、草稿交互、焦点和视觉验收尚未实施；其他 CPU 架构、签名分发和大数据性能未验证。
