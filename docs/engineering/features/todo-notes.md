# F-T04 任务备注与附件

更新日期：2026-10-19

## 1. 交付状态与入口

| 项目 | 内容 |
| --- | --- |
| 文档状态 | 核心已交付；开发版与打包版验证通过，可接入正式 UI |
| 核心实现 | 父任务 Markdown、附件复制／移除、图片读取、Finder 定位和另存桥接已实现 |
| UI 状态 | 正式编辑器、附件区、图片预览界面由 UI 开发者实现；现有页面为诊断壳 |
| 契约 | TaskNotes 0.1.0；Tasks 0.6.0；Organization 0.2.0；应用 0.0.7；schema 6 |
| 需求 | [TODO-R15、R16、R60–R65](../../modules/todo.md)，[PLATFORM-R13](../../modules/platform.md) |
| 类型／客户端 | [task-notes.ts](../../../src/contracts/task-notes.ts)、[task-notes-client.ts](../../../src/client/task-notes-client.ts) |
| 实现 | [备注事务](../../../src/core/task-notes-store.ts)、[导入协调](../../../src/core/task-attachments.ts)、[文件存储](../../../src/core/attachment-files.ts)、[桌面桥接](../../../src/main/task-notes-host.ts) |
| Mock／示例 | [共享 Mock](../../../src/mocks/workspace.ts)、[夹具](../../../src/mocks/task-notes-fixtures.ts)、[可执行示例](../../../src/examples/task-notes-client.ts) |
| 负责人 | Codex：核心；UI 开发者：页面、交互、动效及 Markdown 渲染 |
| 验证 | 见[交付报告](../task-notes-core.md)及其证据；不能将 Mock 成功当作真实文件操作成功 |

桌面入口为 `window.reiPanel.taskNotes`，先确认 `window.reiPanel.mode === 'tasks'`。共享 Mock 使用同名 `workspace.taskNotes`。正文和附件单独读取，普通 `Task` / `TaskPage` 不增加大字段。

## 2. 功能目的与范围

父任务可保存当前 Markdown 正文、链接及图片／文件附件。已完成任务、重复任务、归档项目内任务同样可读取和编辑。子任务备注与附件继续暂缓；不增加笔记历史、回收站、附件跨内容共享或内容去重。

常用流程：订阅任务事件 → `get` → 编辑本地草稿 → `save`。添加文件时调用 `chooseFiles`，逐个调用 `importAttachment`，每次使用上一次返回的 revision；需要嵌入正文时用 `attachmentMarkdown` 生成引用，再 `save`。选择器取消不产生附件；离开页面只释放订阅和 UI 草稿，不取消已发出的文件复制或数据库写入。

核心保存 Markdown 源文，不生成可执行 HTML。UI 应使用关闭原始 HTML 的 Markdown 渲染器，处理代码块与转义；禁止执行 Markdown 内的脚本、事件属性、`javascript:` / `file:` 链接。外部图片不自动作为受信内容加载；本轮图片入口是已导入的附件。

## 3. 数据对象与字段

所有 ID 为小写 UUID v4。输入／输出均有运行时校验，未知字段被拒绝。

| TaskNote 字段 | 类型与含义 |
| --- | --- |
| taskId | 父任务 ID；不接受 subtaskId |
| revision | 父任务当前修订号，安全正整数；任何任务编辑都可能使它失效 |
| markdown | 原样保存的字符串，空串表示清空；不 trim，不接受 null 或 NUL；最多 1,000,000 个 UTF-16 code units（工程输入限制） |
| attachments | 当前可见附件，最多 50 个；按 createdAt、id 升序；无附件时为空数组 |

| Attachment 字段 | 类型与含义 |
| --- | --- |
| id | 稳定附件 ID，由 UI 为本次新增分配并保留用于确认结果 |
| originalName | 展示和另存默认文件名；1–1024 UTF-16 code units，无 NUL 或 `/`；不是内部文件路径 |
| byteLength | 实际字节数，0–104857600，包含零字节文件 |
| mediaType | `image/png` / `image/jpeg` / `image/gif` / `image/webp` / `application/octet-stream`；按文件签名识别，不信任扩展名 |
| sha256 | 已复制字节的 SHA-256，64 位小写十六进制 |
| createdAt | 核心记录的 UTC 瞬间；元数据只读 |

支持普通文件；目录、应用包目录和符号链接不作为附件导入。SVG、HTML、PDF、Office 等文件可保存为普通附件，不能通过本轮图片协议作为文档页面打开。图片损坏时 UI 仍需处理解码失败，签名识别不是完整图片解码验证。

`NoteWrite = { note: TaskNote; cleanupPending: boolean }`。note 表示正文／附件关系已提交；cleanupPending 为 true 表示仍有未清理副本，逻辑移除已经生效，不能把它当作保存失败。

## 4. 查询能力

```ts
get({ taskId }): Promise<Result<TaskNote>>;
getPreview({ taskId, attachmentId }): Promise<Result<{ url: string; mediaType: Attachment['mediaType'] }>>;
```

`get` 不写入正文，已有任务未写备注时返回空串及空附件数组。查询不受完成或项目归档过滤；不存在的父任务返回 NOT_FOUND。父修订号、正文及附件元数据来自同一数据库读取事务。查询不对每个文件做后台完整性扫描；文件丢失在读取、定位或另存时报告。

`getPreview` 验证附件属于当前任务且内部副本可读取；仅四类图片返回 URL。实际桌面为窗口存活期间有效的 `reipanel-asset://image/...` 地址，不持久化到正文或数据库。图片组件使用该 URL；正文中保存的是 `attachment:<id>`。协议只允许 GET，按真实任务关联检查权限，只返回图片字节；移除后返回 404，窗口关闭后令牌失效。

Mock 返回 `data:image/...` 地址。独立 Mock 开发页如有 CSP，需要允许图片 data URL；生产诊断壳只添加受限 `reipanel-asset:` 图片源。浏览器加载失败时提供重读和缺失占位，不把旧 URL 当作文件仍存在的证据。

## 5. 操作能力

```ts
save({ taskId, expectedRevision, markdown, removeAttachmentIds?: string[] }): Promise<Result<NoteWrite>>;
chooseFiles(): Promise<Result<{ canceled: boolean; files: { selectionId: string; originalName: string; byteLength: number }[] }>>;
importAttachment({ taskId, expectedRevision, attachmentId, selectionId }): Promise<Result<NoteWrite>>;
revealAttachment({ taskId, attachmentId }): Promise<Result<{ done: true }>>;
exportAttachment({ taskId, attachmentId }): Promise<Result<{ canceled: boolean }>>;
openLink({ url }): Promise<Result<{ done: true }>>;
```

| 操作 | 成功、校验及副作用 |
| --- | --- |
| save | 同一事务保存完整正文并解除 removeAttachmentIds 中的关联；省略列表等于不移除。每个 ID 必须属于此任务、不能重复。正文相同且无移除时是无变化，revision／事件／撤销均不变；过期无变化请求仍报 CONFLICT。实际变更更新父任务 revision 和 updatedAt，并清除旧的重复完成撤销 |
| chooseFiles | 打开原生多选文件框，一次最多 50 个；取消返回 canceled:true、files:[]。每个选择凭证只属当前窗口、存活 30 分钟，选择新一批会替换旧的未消费凭证，重新启动不可沿用。返回中不包含原文件路径。选择时拒绝超限、目录或符号链接；整批检查成功才返回 |
| importAttachment | 先复制并校验源文件未改变，再发布完整内部副本，最后提交关联并更新父 revision。异步复制前后检查 revision 和数量。相同 ID 已存在时返回 ATTACHMENT_ALREADY_EXISTS；不要因迟到响应分配新 ID 重发。成功或结果未知后消费选择凭证；明确冲突时可重读任务后使用仍有效的凭证重试 |
| revealAttachment | 检查归属和副本，再请求 Finder 定位内部副本；done 代表请求已发给系统，不代表用户已打开。内部文件使用生成路径，原名保存在元数据及另存默认名中 |
| exportAttachment | 原生另存框选择目的地，取消返回 canceled:true；把内部副本复制到目标同目录临时文件，核对摘要及已有目标未变化后原子替换。成功表示副本已写入并完成同步。不能写入 reiPanel 的数据根内部；失败保持原目标，结果未知时检查目标再决定是否重试 |
| openLink | 只允许 HTTP、HTTPS、mailto，由系统打开；不接收本机路径或任意协议。只在明确点击链接时调用 |

批量导入是 UI 依次调用多个单文件操作：前面成功的附件会保留，后续失败不回滚前面结果。每次 import 用最新 revision；UI 应保留未提交正文草稿，避免导入返回的数据库正文覆盖本地编辑。

移除附件不会擅自重写 Markdown。UI 在同一次 save 提交去掉相关嵌入后的正文和 removeAttachmentIds；如果正文仍保留旧引用，后续访问该 ID 返回 ATTACHMENT_NOT_FOUND，应显示缺失占位。只删除正文中的图片标记而不传移除 ID，附件区及内部副本保持不变。

原文件选择后或复制期间改变时返回 FILE_CHANGED，需要重新选择。文件操作开始后不提供撤销或取消通道；取消 UI 等待不代表停止。正常退出等待已开始的另存完成发布或清理，再关闭核心；尚未确认的原生选择器不阻塞退出，迟到选择不会启动复制。导入由核心关闭队列等待，若核心超时终止，遗留 staging 在下次启动恢复；不自动重放未知结果的写请求。

## 6. 状态与 UI 对应行为

| 状态 | UI 行为 |
| --- | --- |
| 首次／空备注 | get 完成后显示空编辑器和附件区；不存在任务单独处理 |
| 编辑未保存 | UI 保持自己的 Markdown 草稿和基准 revision，核心不会保存焦点或草稿 |
| 选择文件／取消 | 等待原生选择器；取消保持原备注和附件 |
| 导入中 | 单文件等待完整终态；本轮没有字节进度事件，不显示假进度 |
| 已保存 | 使用返回 note 更新基准版本；只在用户相应操作成功后更新附件区 |
| 冲突 | 保留草稿，重新 get，呈现差异由用户决定合并；不能直接用新 revision 覆盖 |
| 结果未知 | 按原 taskId 重读，使用原 attachmentId 检查是否已经导入；另存检查目标文件 |
| 文件缺失／图片损坏 | 备注仍可读；显示不可用，允许移除关联后重新添加 |
| 清理待重试 | 逻辑移除已经成功；可说明空间清理稍后重试，不恢复旧关联 |

保存正文可按 UI 方案做乐观显示，但必须处理冲突和回滚。导入、移除和另存以真实结果为准；界面动画完成不能代表文件已持久保存。

## 7. 事件与流

继续订阅 `workspace.tasks.subscribe`，不另建附件事件总线：

```ts
{ type: 'task.changed', taskId, revision, reason: 'notes' }
```

实际正文／附件关系提交后发送一次；导入暂存和物理垃圾清理不发此事件。任务其他编辑也改变同一个 revision，因此备注编辑器应关注该任务的所有 task.changed 事件并重新核对版本。

订阅不回放、不保证断线补发；重新进入页面执行 get。先订阅再读取，用请求序号丢弃过时的 UI 查询结果，按 revision 合并通知。组件销毁调用返回的取消函数。取消订阅不停止导入。

## 8. 错误与恢复

所有错误沿用 `Result<T>`；正文／任务已提交与否由 `writeOutcome` 表示。常见错误如下；不按 message 文本判断分支。

| code | 结构／含义 | 恢复 |
| --- | --- | --- |
| VALIDATION_ERROR | issues: [{field,message}]；输入非法或未知字段；not_committed | 修正输入 |
| NOT_FOUND | taskId；父任务不存在 | 退出该编辑对象或重新读取 |
| CONFLICT | taskId、expectedRevision、currentRevision；本次正文／关系未提交 | 保留草稿并重读合并 |
| ATTACHMENT_NOT_FOUND | taskId、attachmentId；该任务无此附件 | 重读，清理 UI 旧引用 |
| ATTACHMENT_ALREADY_EXISTS | taskId、attachmentId；ID 已占用 | 先重读确认导入结果，新的添加动作再分配新 ID |
| ATTACHMENT_LIMIT | taskId；已有 50 个附件 | 移除不需要的附件后重试 |
| FILE_TOO_LARGE | 文件超过 100 MiB；not_committed | 选择较小文件 |
| FILE_CHANGED | 选择后／复制中源变更，或另存摘要／目标变化；not_committed | 重选源或目标，不覆盖已有文件 |
| FILE_UNAVAILABLE | 副本缺失、文件／目录类型不合法或无法读取；not_committed | 检查来源，必要时移除后重新导入 |
| FILE_OPERATION_FAILED | 文件复制／选择／定位／另存失败；not_committed | 检查权限和可用空间后重试 |
| SELECTION_EXPIRED | 选择凭证过期、已消费、使用中或不属于当前窗口 | 在当前窗口重新选择 |
| ATTACHMENT_PREVIEW_UNAVAILABLE | 非四类可预览图片 | 使用 Finder 或另存 |
| STORAGE_UNAVAILABLE | 明确数据库失败／回滚；not_committed | 重读后决定重试 |
| CORE_UNAVAILABLE | 无法执行查询或核心不可用；not_committed | 重新打开并读取 |
| OUTCOME_UNKNOWN | writeOutcome:unknown；写响应丢失、提交终态不明或另存写入后的同步失败 | 检查实际结果，不自动重复执行 |

`cleanupPending:true` 不是错误，不把已保存正文和已解除的附件关系当作失败重试。

## 9. 调用示例与 Mock 场景

运行 `npm run example:notes`，默认只操作内存；完整示例见[task-notes-client.ts](../../../src/examples/task-notes-client.ts)。显式传入真实 bridge 时会创建真实任务并打开文件选择器。

```ts
const workspace = createMockWorkspaceClient(sampleNotesWorkspace());
const page = await workspace.tasks.list();
if (!page.ok) throw new Error(page.error.message);
const firstTask = page.value.items[0];
if (firstTask) {
  const note = await workspace.taskNotes.get({ taskId: firstTask.id });
  if (note.ok) console.log(note.value.markdown, note.value.attachments);
}
```

上面展示初始化与读取；完整的编辑／导入／预览／移除／冲突及取消订阅流程见可运行示例。

| Mock 场景 | 配置或入口 |
| --- | --- |
| 空备注 | 新建普通任务后 taskNotes.get |
| 已有正文与可预览图片 | createMockWorkspaceClient(sampleNotesWorkspace()) |
| 选择／导入两种文件 | attachmentFiles:sampleNoteFiles() |
| 用户取消选择 | attachmentFiles 省略或 [] |
| 文件缺失 | missingAttachmentIds:[附件 ID] |
| 清理待重试 | cleanupPending:true，然后保存移除 |
| 延迟、数据库失败、核心不可用 | latencyMs / failure，沿用共享 Mock |
| 版本冲突 | 两次使用同一个 expectedRevision 保存 |

Mock 与 tasks 共用任务状态和事件；SHA-256 由 Web Crypto 计算，媒体签名使用共享浏览器可用函数。Mock 的 Finder／另存／外链成功只模拟终态，不会调用系统、不写磁盘；不可据此声称真实文件已保存。

## 10. 跨模块影响

实际备注或附件变更增加父任务 revision、更新 updatedAt，并使已有重复完成撤销失效；无变化或失败不清除撤销。完成、重新打开、重复推进以及归属／清单变化保留备注与附件。项目归档不删除资料。

项目说明和文档已通过独立的 projectContent 客户端接入同一附件文件队列，见 [F-P04](project-notes.md)和 [F-P05](project-documents.md)。taskNotes 仍只接受父任务；日历内容尚未接入。

## 11. 验证与 UI 验收

核心与真实文件验证见[测试](../../../tests/task-notes.test.ts)、[桥接及 Worker 测试](../../../tests/task-notes-host.test.ts)、[契约测试](../../../tests/task-contract.test.ts)及[桌面示例](../../../src/examples/task-notes-desktop-smoke.ts)。覆盖迁移回滚、精确保留正文、冲突、复制完整性、原文件删除、文件类型／容量、取消／窗口凭证、图片只读协议、独立另存、删除清理和中断恢复。

UI 接入时验收：Markdown 转义和链接处理、草稿在导入及冲突期间保留、正确更新 revision、图片加载失败、逐文件导入失败后的部分结果、移除嵌入与移除附件区的区别、取消选择、清理 pending、事件取消订阅、窗口重开后的重新查询。正式编辑器和视觉交互尚未验证。

## 12. 版本与变更记录

| 日期 | 版本 | 变更 |
| --- | --- | --- |
| 2026-10-19 | TaskNotes 0.1.0 / Tasks 0.5.0 / app 0.0.6 / schema 5 | 新增父任务备注与受管理附件；Task 字段保持原形，task.changed 增加 notes 原因；新增显式 taskNotes bridge |

升级时同步 contracts、client、Mock；自定义事件校验器加入 notes，使用备注编辑器的 workspace 增加 taskNotes。无需给 Task 夹具补正文大字段。0001–0004 保持原摘要，0005 新建备注／资产／关系表，不改写旧任务或既有修订号。正常用户库在下次启动新版应用时自动迁移，测试未修改正常用户库。
