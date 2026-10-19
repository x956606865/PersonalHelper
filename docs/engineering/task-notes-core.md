# 父任务备注与附件核心交付

更新日期：2026-10-19  
状态：核心已交付，独立审查修复及开发版／打包版验证已完成。应用 **0.0.6**、Tasks **0.5.0**、TaskNotes **0.1.0**、Organization **0.1.0**、数据库 **schema 5**。正式编辑器、附件区与预览界面由 UI 开发者接入。

## 1. 已确认规则与本轮范围

| 需求 | 核心行为 |
| --- | --- |
| TODO-R15、R16、R60 | 当前 Markdown 正文，保留文字、链接和附件图片标记；不提供历史版本 |
| TODO-R61 | 只关联父任务；子任务备注与附件继续暂缓 |
| TODO-R62 | 普通文件每个最多 100 MiB，每条备注最多 50 个；支持零字节文件 |
| TODO-R63 | PNG／JPEG／GIF／WebP 通过受限图片协议读取；其他文件 Finder 定位／另存副本 |
| TODO-R64、PLATFORM-R13 | 复制到内部目录；移除关联清理内部副本，不改原文件；删正文嵌入不删附件 |
| TODO-R65 | 重复推进保留备注和附件；实际编辑备注沿用任务规则，使最近推进撤销失效 |

支持已完成任务、重复任务以及归档项目内任务的备注读取和编辑。项目说明、项目文档、日程内容及子任务未接入；共享文件存储的存在不代表这些功能已经交付。

## 2. UI 入口与交接

完整字段、方法、事件、错误、交互状态、Mock 及验收步骤见 [F-T04 对接文档](features/todo-notes.md)。入口为 `window.reiPanel.taskNotes`，先检查 `window.reiPanel.mode === 'tasks'`；Mock 入口为 `createMockWorkspaceClient().taskNotes`。

- `get`／`save`：单独读取和保存正文、附件关系；普通 Task／TaskPage 不附带大字段。
- `chooseFiles`／`importAttachment`：本机选择器提供当前窗口有效的 selectionId，逐个复制并以返回 revision 继续下一次导入。
- `getPreview`：返回受限图片 URL；保存到 Markdown 的是 `attachment:<id>`，不保存临时 URL。
- `revealAttachment`／`exportAttachment`：Finder 显示内部副本，或另存到用户选择的位置。
- `openLink`：仅处理已校验的 http、https 和 mailto 链接。

升级 Tasks 0.5.0 时处理新的 `notes` 事件原因与附件错误；已有任务字段和方法不变。任何任务编辑都可能使备注 revision 失效。失去响应按 taskId 和 attachmentId 重读，不能自动改用最新 revision 重试覆盖。保存成功但 cleanupPending 为 true 表示关联已移除、内部文件清理待重试，不能当作正文保存失败。

Markdown 源文的保存不等于 HTML 渲染。正式 UI 需关闭原始 HTML、处理附件标记及缺失占位，避免把脚本／本机文件链接作为可执行内容。现有诊断壳仅验证真实接口与图片读取，不包含正式编辑器。

## 3. 存储、文件和事务

[0005-task-notes.sql](../../src/core/schema/0005-task-notes.sql) 增加 task_notes、assets、task_attachments。STRICT、外键、附件状态和数量触发器保护记录；已有关联的资产不能改成非 ready 状态。schema 4 升级保留任务及其组织、子任务、重复状态，迁移失败整次回滚。

[TaskNotesStore](../../src/core/task-notes-store.ts) 复用 TaskStore 的数据库连接、读取事务、写事务和事件队列。正文修改、附件移除、父任务 revision 与 updatedAt 在同一事务提交，成功后发一次任务变更。拒绝、失败和无变化不增加版本、不发事件。

[TaskAttachments](../../src/core/task-attachments.ts) 在 Worker 内串行处理文件操作。导入先校验版本与数量，再复制 staging 文件、校验实际字节及来源指纹、同步文件、记录 staging、发布目录，最后以相同 expectedRevision 提交 ready 和任务关联。复制期间其他任务编辑会在发布时触发冲突，不覆盖较新的任务。

[AttachmentFiles](../../src/core/attachment-files.ts) 以 UUID 生成受管理路径；展示名不拼进内部路径。文件句柄拒绝源符号链接、目录和超限文件，流式复制时检查大小、计算 SHA-256，并按字节签名识别四类图片。复制完成后再核对来源是否变化。发布与另存同步文件和目录，错误不冒充成功。

移除先提交正文／关联和 deleting 状态，再清理内部文件。清理失败保留待删除记录。启动恢复全局未关联记录和遗留 staging；日常清理只查询带索引的 deleting 记录，失败导入只检查其资产，避免每次保存扫描全部附件。清理始终保留有任务关联的副本。

## 4. 桌面边界

[TaskNotesHost](../../src/main/task-notes-host.ts) 保管本机选择器返回的路径与指纹，renderer 只接收 selectionId、原文件名和字节数。选择凭据绑定窗口、30 分钟到期，新批次取代旧的未使用选择；窗口关闭会释放凭据。公开 IPC 不接受本机文件路径，也不安装 Worker 内部文件方法。

预览使用 `reipanel-asset://image/...`，只返回四类 raster 图片。URL 的 UUID、窗口令牌和当前任务关联逐次校验；仅允许 GET，移除后失效，窗口关闭后令牌失效。图片损坏仍可能解码失败，UI 需提供缺失／失败状态。协议不承诺每次读取全文件重算哈希；另存会重算并与导入元数据比对。

另存通过系统位置选择器，拒绝应用管理目录，先写临时文件并检查目标在复制期间有无变化，再发布。数据库内不记录另存路径。Finder 显示的是内部 UUID 目录下的 content 文件；UI 应以 originalName 展示名称。复杂文档不在当前 renderer 中打开。

正常退出先停止接受新的附件请求，等待已经开始的另存完成发布或失败清理，再关闭核心和进程。仍停留在原生选择器的请求不阻塞退出，迟到的选择结果不再启动复制。导入由核心的关闭队列等待。

## 5. Mock 与示例

共享 Mock 与真实端使用相同 TaskNotesClient 接口、输入输出 schema、任务版本和事件。可用 [示例夹具](../../src/mocks/task-notes-fixtures.ts) 提供 Markdown、图片和普通文件，模拟文件缺失、清理待重试和存储错误。Mock 的 Finder／另存／外部链接操作仅返回模拟结果，不执行系统动作。

Mock 写入回滚仅深复制业务元数据，附件字节和选择对象作为不可变值使用浅 Map 快照，避免普通任务编辑复制所有大附件。测试保护失败后任务、正文、附件和事件的一致性。

运行 `npm run example:notes` 执行选文件、导入、嵌入、读取和移除的客户端示例。UI 开发者可先用 Mock，再切换到真实 desktop client；不得以 Mock 成功替代文件复制／系统操作验证。

## 6. 验证记录

当前已通过：

- `npm run typecheck`。
- `npm run test:core`：113 项，含备注 CAS／事件／重复保留、文件复制、原文件删除后读取、50 个限制、来源变化、符号链接、失败回滚、启动恢复、schema 4 升级、窗口授权、协议权限和另存。新增故障回归覆盖另存期间退出、选择器期间退出、文件发布后的版本冲突及物理删除失败后的清理重试。
- `npm run test:contracts`：15 项，含共享 Mock、严格输入输出及备注／附件契约。
- `npm run test:task-schema`：7 组既有 SQLite 集成断言；schema 5 的专门迁移与约束另由 core 测试覆盖。
- 开发版真实 Electron：两窗口、两次完整进程启动；真实 renderer 解码图片、跨窗口事件、重启读取及另存字节验证。两次启动之间删除来源图片，第二次仍使用内部副本。
- `npm run package` 与 `npm run test:desktop:packaged` 已通过，应用 0.0.6；开发版与打包版均为两个窗口、两次进程启动，driver 48／38 项、observer 19／20 项断言。
- 开发版证据：`.cache/desktop-tests/development-4WZSFE`；打包版证据：`.cache/desktop-tests/packaged-oQPwjl`，各含两次启动 JSON 及日志。测试仅使用隔离数据根；以上结果均来自退出修复后的最终版本。

`ce-code-review` 完成完整范围审查，回执 `status: complete`，run ID 为 `20261019-132709-76844ebd`。修复前快照的唯一有效问题为 #1／P2：应用退出未等待主进程中的附件另存。已在本轮修复，并补齐退出的两项回归和审查指出的最终版本检查、删除失败重试两项测试；无未解决问题。修改由本轮主线程完成，未另行分派修复批次。

原始回执与应用记录分别保存在 `.cache/notes-code-review/review.json`、`.cache/notes-code-review/resolution.json`。原始回执保留修复前结论，最终验证以上表为准。两个外部跨模型工具均未能启动，也未发送代码；已完成本地独立评审、对抗场景检查与独立复核，不将外部审查记为通过。

项目未配置 lint 命令。签名分发、其他 CPU 架构及正式 UI 不属于当前验证结果。

## 7. 后续边界

下一组推进项目说明、独立文档、里程碑与统计，需确认其领域规则后接入。子任务备注、复杂文档预览、附件共享／去重、回收站和历史版本不随本轮增加。完整范围继续保留在[功能索引](feature-index.md)与[需求总表](../requirements.md)。
