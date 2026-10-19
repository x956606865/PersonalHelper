# F-P04 项目说明与附件

## 1. 交付状态与入口

| 项目 | 内容 |
| --- | --- |
| 文档／核心／UI 状态 | 核心可联调；SQLite、Worker、IPC、客户端、Mock 已实现；正式 Markdown 编辑器与 UI 尚未实现 |
| 契约版本 | ProjectContent 0.1.0、Organization 0.2.0、Tasks 0.6.0；应用 0.0.7；schema 6 |
| 对应需求 | [PROJECT-R15、R16、R20、R21、R24、R27](../../modules/projects.md)，附件内部复制遵循 PLATFORM-R13 |
| 核心代码 | [内容存储](../../../src/core/project-content-store.ts)、[附件适配](../../../src/core/project-content-attachments.ts)、[共享文件队列](../../../src/core/attachment-coordinator.ts)、[桌面文件宿主](../../../src/main/task-notes-host.ts) |
| 公共类型／客户端 | [project-content.ts](../../../src/contracts/project-content.ts) 的 ProjectContentClient、ProjectNote、ContentOwner、ContentWrite；[适配器](../../../src/client/project-content-client.ts)；附件类型与辅助函数来自 [task-notes.ts](../../../src/contracts/task-notes.ts) |
| 实际入口 | `window.reiPanel.mode === 'tasks'` 后使用 `window.reiPanel.projectContent`；说明事件从 `window.reiPanel.projects.subscribe` 接收 |
| Mock／示例 | [共享 Mock](../../../src/mocks/workspace.ts)、[资源夹具](../../../src/mocks/project-resource-fixtures.ts)、[可运行示例](../../../src/examples/project-resources-client.ts)，运行 `npm run example:projects` |
| 核心／UI 负责人 | 核心维护者／后续 UI 接入开发者 |
| 最近验证 | 2026-10-19：类型检查、152 项核心、19 项契约、7 组 SQL schema 检查及示例通过；开发／打包版均完成双窗口、两次进程启动验证，见[项目资源实现报告](../project-resources-core.md)；正式 UI 未验收 |

## 2. 功能目的与范围

每个项目只有一篇持续编辑的 Markdown 说明，允许空正文和附件；归档后仍可编辑。附件复制到应用管理目录，原文件随后移动或删除不改变内部副本。不提供多条时间线笔记、历史版本、回收站、外部文件自动同步或项目删除。独立文档另见 [F-P05](project-documents.md)。

完整流程：进入项目 → 订阅项目事件并 `getNote` → UI 持有正文草稿与基准 revision → 选择附件并逐个导入 → 用导入返回的新 revision 保存正文和明确的附件移除列表 → 使用成功结果更新基准。只删除 Markdown 标记不会删除附件。选择器取消没有内容副作用；提交前取消编辑可丢弃草稿；离开页面不会撤销已经提交的正文或导入。

## 3. 数据对象与字段

| 查询返回 ProjectNote 字段 | 类型／必填／默认 | 可编辑性与约束 |
| --- | --- | --- |
| kind | `'project'`，必填 | 只读；ContentWrite.content 的联合类型判别字段 |
| projectId | 小写 UUID v4，必填 | 已有项目的稳定 ID，不另建说明 ID |
| revision | 安全整数 1–9007199254740991，必填 | 与 Project 共用；写入携带 expectedRevision；项目名称、分类、归档和说明变更均可能使其过期 |
| markdown | string，未写时 `''` | 保存完整文本；最多 1,000,000 UTF-16 code units，禁止 NUL；不 trim，不改写换行 |
| attachments | `Attachment[]`，未添加时 `[]` | 最多 50 个、ID 唯一，返回顺序为 createdAt、id 升序；不能直接提交整组元数据覆盖 |

| Attachment 字段 | 类型／约束／来源 |
| --- | --- |
| id | 小写 UUID v4；UI 每次新添加分配一次 `newAttachmentId()`，未知结果重查沿用原 ID；三类内容附件 ID 共用唯一空间 |
| originalName | string，1–1024 UTF-16 code units，不含 NUL 或 `/`；来自选择器，不是可访问路径 |
| byteLength | 非负整数字节数，最大 104857600（100 MiB），允许零字节文件 |
| mediaType | `image/png`、`image/jpeg`、`image/gif`、`image/webp` 或 `application/octet-stream`；按内容签名识别 |
| sha256 | 内部副本字节的 64 位小写十六进制摘要，只读 |
| createdAt | 核心生成的 UTC 毫秒瞬间，格式 `YYYY-MM-DDTHH:mm:ss.sssZ`，年份 0001–9999；展示可转换时区，不可按仅日期解释 |

输入 `ContentOwner = { kind: 'project' | 'document'; id: string }`。说明使用 `{ kind: 'project', id: projectId }`，文档使用文档 ID；不可传任务 ID 代替。`saveNote` 的 markdown 必填，`''` 明确清空正文；`removeAttachmentIds` 省略等于 `[]`，只保留关系，传入 ID 才解除关系。null 无效；未知字段、重复移除 ID 或超过 50 个均被校验拒绝。

写返回 `ContentWrite = { content: ProjectNote | ProjectDocument; cleanupPending: boolean }`。调用者先检查 `content.kind`，再访问 projectId 或文档 id。`cleanupPending` 表示共享附件队列仍有待清理副本，可能属于其他内容；它不表示本次保存失败，也不能推断本篇全部物理文件是否已清完。

选择返回 `AttachmentSelection = { canceled: boolean; files: { selectionId: string; originalName: string; byteLength: number }[] }`；取消时 files 必为空，否则 1–50 项。selectionId 是窗口限定的临时凭证，不是附件 ID 或路径。事件字段见第 7 节。

## 4. 查询能力

```ts
projectContent.getNote(input: { projectId: string }): Promise<Result<ProjectNote>>;
projectContent.getPreview(input: {
  owner: ContentOwner; attachmentId: string;
}): Promise<Result<{ url: string; mediaType: Attachment['mediaType'] }>>;
```

入口类型均来自第 1 节。最小调用为 `await workspace.projectContent.getNote({ projectId })`；图片查询为 `await workspace.projectContent.getPreview({ owner: { kind: 'project', id: projectId }, attachmentId })`。完整初始化见第 9 节。

`getNote` 无筛选、分页或写副作用；同一读取事务返回项目 revision、正文和附件元数据。已有项目未写说明返回 `markdown:''`、`attachments:[]`；不存在项目返回 `PROJECT_NOT_FOUND`，不能当成空说明。归档不影响读取。读取元数据不会扫描每个内部文件，文件缺失在预览、定位或另存时报告。

`getPreview` 验证归属和副本，仅四类图片返回 URL。真实桌面 URL 形如 `reipanel-asset://image/project/<projectId>/<attachmentId>?token=...`；文档 owner 使用 `document` 路径。URL 只在当前窗口存活期间有效，不能持久化进 Markdown、数据库或跨窗口复用。协议仅接受 GET 并再次验证归属；移除关系后读取失败，窗口关闭后令牌失效。正文使用 `attachment:<id>`，可由 `attachmentMarkdown(attachment)` 生成。

Mock 使用 data URL；独立浏览器 Mock 页的图片 CSP 需允许 data URL。图片签名校验不保证完整解码，UI 要处理加载失败。所有查询只代表读取时的当前状态；事件、重新进入或核心恢复后重读，不把旧预览 URL 当成附件仍存在的证据。

## 5. 操作能力

```ts
projectContent.saveNote(input: {
  projectId: string; expectedRevision: number; markdown: string;
  removeAttachmentIds?: string[]; // 默认 []
}): Promise<Result<ContentWrite>>;
projectContent.chooseFiles(): Promise<Result<AttachmentSelection>>;
projectContent.importAttachment(input: {
  owner: ContentOwner; expectedRevision: number; attachmentId: string; selectionId: string;
}): Promise<Result<ContentWrite>>;
projectContent.revealAttachment(input: {
  owner: ContentOwner; attachmentId: string;
}): Promise<Result<{ done: true }>>;
projectContent.exportAttachment(input: {
  owner: ContentOwner; attachmentId: string;
}): Promise<Result<{ canceled: boolean }>>;
projectContent.openLink(input: { url: string }): Promise<Result<{ done: true }>>;
```

| 操作 | 前置条件、成功含义及副作用 | 重复、并发与失败恢复 | 取消 |
| --- | --- | --- | --- |
| saveNote | 项目存在、revision 匹配；完整正文与移除关系在一个事务提交。每个移除 ID 必须属于本说明；实际变更更新 Project revision、updatedAt 并发 notes 事件 | 先 CAS 再比较；正文相同且无移除是 no-op，不增 revision／不发事件。过期 no-op 仍 PROJECT_CONFLICT。明确拒绝不改正文或关系；未知结果按项目 ID 重读 | 没有取消句柄；提交前可放弃草稿，发出后不能靠离开页面取消 |
| chooseFiles | 原生多选普通文件，每批最多 50 个，每个最多 100 MiB；目录、应用包目录、符号链接拒绝；整批检查成功才返回凭证，不保存附件 | 凭证限当前窗口 30 分钟；成功选择新批次会替换旧的未使用中凭证，任务备注与项目内容共享此选择池；重启失效。超过批次数返回 FILE_OPERATION_FAILED | 正常取消返回成功且 canceled:true、files:[]；不改变说明 |
| importAttachment | owner 存在、最新 revision、未占用 attachmentId、篇内未满 50；复制源字节、核对选择后未变化、发布完整副本，再提交归属并更新 revision。复制前后均检查版本与上限 | 同 ID 重发不会新增副本，返回 CONTENT_ATTACHMENT_ALREADY_EXISTS；成功或结果未知消费凭证。明确冲突可重读后用仍有效凭证重试；源变化须重选。一次只导入一个文件 | 无取消／字节进度 API；取消 UI 等待不停止已开始复制 |
| revealAttachment | 验证 owner 与副本，要求 Finder 定位；done:true 表示已发出系统请求，不等于用户已经打开 | 可重复调用；不改正文／revision；文件缺失按 FILE_UNAVAILABLE 恢复 | 无取消句柄 |
| exportAttachment | 验证 owner 与副本；用户选择目标，复制到目标同目录临时文件、核对摘要与目标未变化后原子替换。canceled:false 表示写入与同步完成；不允许另存到应用内部管理目录 | 原目标在发布前失败时保持；目标变化返回 FILE_CHANGED。发布后同步失败可能 OUTCOME_UNKNOWN，检查目标再决定重试；不改内容 revision | 选择器可取消，canceled:true；已经开始的复制没有取消 API |
| openLink | 用户明确点击时打开 HTTP、HTTPS 或 mailto；url 最多 8192 字符，其他协议／本机路径拒绝；done:true 表示系统请求完成 | 不改内容；重复调用可能重复打开系统窗口，不用自动重试实现导航 | 无取消句柄 |

批量导入由 UI 依次调用并逐次使用返回的新 revision；前面成功的文件保留，后面失败不回滚它们。保持未提交正文草稿，不能用导入响应中的已存正文覆盖编辑器草稿。导入不自动插入 Markdown；需要嵌入时生成标记后显式保存正文。

附件移除不改写 Markdown。UI 若同时删除嵌入和附件，应在一次 saveNote 提交新正文及 removeAttachmentIds；只删标记保留附件区与副本，只删关系而留下标记则显示缺失占位。每个 owner 的附件是自己的内部副本，不通过此接口共享同一个资产 ID。

正常退出等待已开始的另存发布／清理和核心附件队列；尚未确认的选择器不阻塞关闭，迟到选择不再启动复制。异常终止后的 staging 和待清理副本由下次启动恢复，不自动重放未知写请求。逻辑移除成功后物理清理可延后，不能把 cleanupPending 当成需要重做保存。

## 6. 状态与 UI 对应行为

| 当前状态 | 触发／核心结果 | 新状态与 UI 行为 |
| --- | --- | --- |
| 首次加载 | getNote 成功／空正文 | 可编辑；空说明是正常状态，显示添加正文与附件入口 |
| 读取失败 | PROJECT_NOT_FOUND／基础设施错误 | 缺失对象返回项目列表；其余保留页面并提供重读 |
| 已加载 | 本地编辑 | 未保存；UI 维护草稿、基准 revision 和脏标记，核心不维护焦点或草稿 |
| 未保存 | 保存／导入开始 | 提交中；防止重复点击，导入逐项显示等待，无虚构字节进度 |
| 选择中 | canceled:true | 回编辑态，保留原草稿与已存附件 |
| 提交中 | 成功／部分导入成功 | 更新基准与附件区；保留未提交草稿，失败项可单独恢复 |
| 未保存或提交中 | PROJECT_CONFLICT／外部项目事件 | 保留草稿、重读当前说明并提示差异；名称／分类／归档变化也可冲突，不自动覆盖 |
| 提交中 | OUTCOME_UNKNOWN | 按原 projectId、attachmentId 重读确认；显示待确认，禁止盲目追加新 ID |
| 有附件 | 文件丢失／图片解码失败 | 正文仍可读，显示不可用占位，可定位、另存或明确移除再重新添加 |
| 保存成功 | cleanupPending:true | 已保存，提示空间清理稍后重试；不要恢复已解除关系 |
| 项目归档 | projects 事件／重读 | 继续编辑并显示归档状态，更新基准 revision |

正文可以乐观预览，但失败时保持草稿与真实保存状态可区分；附件导入、移除和另存等待真实结果。导航离开前由 UI 处理未保存草稿意图，核心不会自动保存。卸载取消订阅并使未完成读取的 UI 回调失效；重新进入先读取当前数据，不能恢复旧窗口凭证或预览 URL。已发写请求仍可能完成，不因页面消失而标记为取消。

## 7. 事件与流

```ts
projects.subscribe(listener: (event: ProjectChangedEvent) => void): () => void;
// ProjectChangedEvent:
// { type:'project.changed', projectId:string, revision:number,
//   reason:'created'|'updated'|'archived'|'restored'|'notes' }
```

| 事件／来源 | 触发与作用范围 | 顺序、恢复与取消 |
| --- | --- | --- |
| project.changed，`projects.subscribe` | 说明正文或附件关系实际提交后 reason=notes；项目其他修改也改变共享 revision。按 projectId 刷新当前说明及项目元数据 | 事件是失效提示，不含正文；按 revision 丢弃旧通知，无变化／拒绝／单纯物理清理不发送 |
| project-document.changed，`projectContent.subscribe` | 只用于独立文档，不会收到项目说明变化 | 说明 UI 不能只订阅此流；文档细节见 F-P05 |

先订阅再 getNote，读取期间再收到事件就重新读取；用请求序号与卸载标记丢弃晚到响应，不能依赖事件先于或晚于写 Promise。订阅无初始快照、无回放及断线补发保证；重新订阅、回到页面、核心恢复时重查。慢消费者可合并刷新，但不能只应用一个事件中的 revision 当完整数据。调用返回函数取消订阅，不取消已发写入或文件操作。没有文件字节流、日志流或上传进度事件。

## 8. 错误与恢复

统一返回 [Result](../../../src/contracts/result.ts)。除 OUTCOME_UNKNOWN 的 `writeOutcome:'unknown'` 外，错误均为 `not_committed`；按 code 和结构化字段分支，message 仅展示。单文件失败不撤销先前成功的批次项；临时副本可能待清理，但拒绝不会发布为可用关系。

| code | 结构化信息／触发 | UI 恢复及重试条件 |
| --- | --- | --- |
| VALIDATION_ERROR | issues: {field,message}[]；正文、ID、未知字段、危险链接或重复移除 ID | 修正输入再提交；不是可自动重试错误 |
| PROJECT_NOT_FOUND | projectId；说明 owner 不存在 | 退出当前对象并刷新项目；不把它当空正文保存 |
| PROJECT_CONFLICT | projectId、expectedRevision、currentRevision | 保留草稿并重读／合并；用户确认当前意图后用新版本提交 |
| CONTENT_ATTACHMENT_NOT_FOUND | owner、attachmentId；归属不符或已经移除 | 重读附件区，移除旧 UI 引用；勿换 owner 尝试读取 |
| CONTENT_ATTACHMENT_ALREADY_EXISTS | owner、attachmentId；全局 ID 已占用 | 用原 owner／ID 确认未知结果；真正新添加才分配新 ID |
| CONTENT_ATTACHMENT_LIMIT | owner；已有 50 个 | 明确移除不需要的附件后重试 |
| FILE_TOO_LARGE | 超过 100 MiB | 选择较小文件 |
| FILE_CHANGED | 选定后源变化、复制期间变化或另存目标／摘要变化 | 重新选择源或目标；检查已有目标，不自动覆盖 |
| FILE_UNAVAILABLE | 文件缺失、非普通文件、符号链接或读取失败 | 检查文件；内部副本缺失可保留正文并移除后重新导入 |
| FILE_OPERATION_FAILED | 选择、复制、定位、另存失败；也包括单次选择超过 50 个 | 检查权限／空间或缩小选择批次，再试；没有独立权限错误码 |
| SELECTION_EXPIRED | 凭证过期、其他窗口、已消费或使用中 | 在当前窗口重新选择；不要缓存成长期路径 |
| ATTACHMENT_PREVIEW_UNAVAILABLE | 不是四类可预览图片 | 显示普通附件，提供 Finder 定位和另存 |
| STORAGE_UNAVAILABLE | 数据库明确失败／回滚或修订号上限 | 保留草稿并重读；原因解决后再试，上限不是重试可解决的问题 |
| CORE_UNAVAILABLE | 核心不可用或读取响应不可验证 | 恢复连接后重读；不把未加载数据清空 |
| OUTCOME_UNKNOWN | 写响应丢失、终态不可验证，或另存发布后同步失败 | 按原 owner／附件 ID 检查已存结果；另存检查目标；不能直接重发 |

`chooseFiles`／`exportAttachment` 的正常用户取消是成功结果，不走错误提示。复用文档 owner 时额外的 DOCUMENT_NOT_FOUND／DOCUMENT_CONFLICT 见 [F-P05](project-documents.md)。

## 9. 调用示例与 Mock 场景

仓库 TypeScript 环境使用以下入口；真实桌面先判别 mode。完整可执行流程运行 `npm run example:projects`，默认内存 Mock；[runProjectResourcesExample(workspace?)](../../../src/examples/project-resources-client.ts) 接受真实 workspace 时会实际创建／修改资源并打开文件选择器。

```ts
import { createMockWorkspaceClient } from './src/mocks/workspace';
import { sampleProjectResourcesWorkspace } from './src/mocks/project-resource-fixtures';

const workspace = createMockWorkspaceClient(sampleProjectResourcesWorkspace());
const projects = await workspace.projects.list({ status: 'all' });
if (!projects.ok) throw new Error(projects.error.message);
const project = projects.value.items[0];
if (project) {
  const off = workspace.projects.subscribe((event) => {
    if (event.projectId === project.id) void workspace.projectContent.getNote({ projectId: project.id }).then(console.log);
  });
  try {
    const loaded = await workspace.projectContent.getNote({ projectId: project.id });
    if (loaded.ok) {
      const saved = await workspace.projectContent.saveNote({ projectId: project.id,
        expectedRevision: loaded.value.revision, markdown: loaded.value.markdown + '\n新的项目说明' });
      if (saved.ok && saved.value.content.kind === 'project') console.log(saved.value.content.revision);
      else if (!saved.ok && (saved.error.code === 'PROJECT_CONFLICT' || saved.error.code === 'OUTCOME_UNKNOWN')) {
        console.log('保留本地草稿，重新读取供比较', await workspace.projectContent.getNote({ projectId: project.id }));
      }
    } else console.error(loaded.error);
  } finally { off(); }
} else console.log('尚无项目');
// Electron：if (window.reiPanel.mode === 'tasks')，再使用 window.reiPanel.projectContent。
```

| 场景 | 夹具／切换方式 | 核心结果与期望 UI |
| --- | --- | --- |
| 正文、图片、归档项目 | `sampleProjectResourcesWorkspace()` | 说明可读；归档仍可编辑，图片按附件 ID 解析 |
| 空说明 | 同一 Mock 创建新项目后 getNote | 成功空串与空数组，显示编辑入口 |
| 选择取消 | 夹具覆盖 `attachmentFiles: []` | canceled:true，不改草稿 |
| 导入及普通文件 | 夹具的 attachmentFiles，逐个 importAttachment | 独立 revision 递增；非图片使用定位／另存；实际文件细节按第 5 节 |
| 文件缺失 | `missingAttachmentIds: [已有附件 ID]` | FILE_UNAVAILABLE；正文仍可用 |
| 清理待重试 | `cleanupPending:true` 后明确移除已有附件 | 成功与 pending 并存；Mock 模拟本次移除，真实值代表共享队列 |
| 冲突／no-op | 保存后用旧 revision 再保存；用最新 revision 保存同正文 | 旧版本拒绝；最新 no-op 不增版本 |
| 等待／失败 | `latencyMs:800`；`failure:'STORAGE_UNAVAILABLE'` 或 `'CORE_UNAVAILABLE'` | 显示等待或可恢复错误，不伪装成功 |

所有页面共享一个 Mock 实例；重建实例清理内存。Mock 不调用 Finder、不写另存目标、不验证原生选择器的窗口生命周期，不能作为桌面文件验证证据；真实文件验证以宿主 smoke 为准。完整示例覆盖附件、冲突、空结果与事件取消；运行结束取消自己的订阅。

## 10. 跨模块影响

说明与 [F-P01 项目](project-lifecycle.md) 共用 revision；说明保存后项目摘要 updatedAt 改变，项目元数据编辑与归档也会使说明保存冲突。说明写入不修改任务、里程碑和文档版本，不改变 [F-P03 概览](project-overview.md)计数。

[F-T04 任务备注](todo-notes.md)与 [F-P05 文档](project-documents.md)共用文件队列、物理存储与清理规则，但归属、错误字段与事件不同；不能给 taskNotes 传项目 ID。其他 owner 的 pending 清理可在本次成功写操作期间重试；删除一篇内容不能清理仍属于其他内容的附件。

核心依赖已实现；正式编辑器、Markdown 安全渲染、焦点、导航和视觉状态由后续 UI 接入。今日与日历投影未实现，不由说明接口派生。

## 11. 验证与验收

| 用例／需求 | 输入与期望 | 验证依据与实际状态 |
| --- | --- | --- |
| 单篇正文与空内容（R15、R16、R21） | 首读为空；保存保留换行和空白；无历史恢复 | [内容存储测试](../../../tests/project-content-store.test.ts)已通过基线核心验证 |
| 共享 CAS／no-op | 修改项目后旧说明版本冲突；相同正文不发事件 | 同上；契约与 Mock／SQLite [一致性测试](../../../tests/project-resource-parity.test.ts)通过 |
| 归档仍可编辑（R27） | 归档后保存、导入及移除 | 存储／一致性测试通过；正式归档页未验收 |
| 附件上限、归属与清理（R20、R24） | 100 MiB、50 个；不同 owner 隔离；移除嵌入保留副本 | [附件测试](../../../tests/project-content-attachments.test.ts)、[文件宿主测试](../../../tests/task-notes-host.test.ts)与存储测试通过 |
| 升级保留现有内容 | schema 6 迁移不改旧内容；启动恢复保护各 owner | [迁移测试](../../../tests/project-resource-schema.test.ts)、附件测试通过 |
| 真实桌面 | 选择／预览／另存、双窗口冲突、重启持久化；删除原图后内部副本仍可用 | 开发版与打包版均通过，见[实测报告](../project-resources-core.md) |
| 正式编辑器 | 草稿／焦点、图片加载失败、导航和视觉交互 | UI 未实现，未验收 |

UI 验收须覆盖外部变更保留草稿、逐文件部分成功、联合类型收窄、取消与卸载后的晚到响应，以及 pending 清理不能触发重复保存。

## 12. 已知限制与变更记录

无历史版本、回收站、自动保存／外部草稿同步、文件上传进度、文件操作撤销或项目删除；没有对所有附件持续扫描完整性。没有实测的大数据性能承诺；正式 UI 未验收，桌面验证仅覆盖报告中的环境与用例。

| 日期／版本 | 变化 | 对 UI 的影响／迁移 |
| --- | --- | --- |
| 2026-10-19 / ProjectContent 0.1.0、Organization 0.2.0、app 0.0.7 | 新增单篇说明和 owner 定位附件；project.changed 新增 notes | 同步 contracts、client、Mock；事件校验器接受 notes；写结果按 kind 收窄 |
| 2026-10-19 / schema 6 | 新增项目说明、文档、里程碑及归属关系；共用 assets 生命周期 | 正常启动自动迁移；已有迁移与旧数据不改写；UI 不直接访问内部路径或 SQL |
