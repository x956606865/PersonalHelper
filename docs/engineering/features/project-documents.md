# F-P05 独立项目文档

## 1. 交付状态与入口

| 项目 | 内容 |
| --- | --- |
| 文档／核心／UI 状态 | 核心可联调；SQLite、Worker、IPC、客户端与 Mock 已实现；正式列表、搜索与 Markdown 编辑器未实现 |
| 契约版本 | ProjectContent 0.1.0、Organization 0.2.0、Tasks 0.6.0；应用 0.0.7；schema 6 |
| 对应需求 | [PROJECT-R17–21、R24–27](../../modules/projects.md) |
| 核心 | [内容存储](../../../src/core/project-content-store.ts)、[附件适配](../../../src/core/project-content-attachments.ts)、[共享文件队列](../../../src/core/attachment-coordinator.ts)、[桌面文件宿主](../../../src/main/task-notes-host.ts) |
| 公共类型／客户端 | [project-content.ts](../../../src/contracts/project-content.ts) 的 ProjectContentClient、ProjectDocument、ProjectDocumentSummary、ProjectDocumentPage、ContentWrite、DeletedProjectDocument、DocumentChangedEvent；[客户端](../../../src/client/project-content-client.ts) |
| 实际入口 | 判别 `window.reiPanel.mode === 'tasks'` 后使用 `window.reiPanel.projectContent` |
| Mock／示例 | [共享 Mock](../../../src/mocks/workspace.ts)、[资源夹具](../../../src/mocks/project-resource-fixtures.ts)、[可执行示例](../../../src/examples/project-resources-client.ts)，`npm run example:projects` 默认内存运行 |
| 核心／UI 负责人 | 核心维护者／后续 UI 接入开发者 |
| 最近验证 | 2026-10-19：类型检查、152 项核心、19 项契约、7 组 SQL schema 检查及示例通过；开发／打包版均完成双窗口、两次进程启动验证，见[项目资源实现报告](../project-resources-core.md)；正式 UI 未验收 |

## 2. 功能目的与范围

项目内直接新建和编辑 Markdown 文档，使用扁平列表和标题搜索。标题必填且允许同名；正文可以为空，附件可独立存在。项目归档后仍允许新建、修改和删除文档。列表按最近修改排序，不提供目录、手动排序、正文搜索、外部文件绑定、历史版本或回收站。

完整流程：进入项目 → 订阅文档事件并读取第一页元数据 → 新文档草稿只分配一次 ID → createDocument 成功后进入详情 → getDocument 取得正文／附件 → 导入文件并保存正文 → 返回列表刷新第一页。删除是直接删除正文、文档记录和附件关系，后台清理内部副本；不会删除项目或任务。未提交草稿可取消；已经创建文档后退出编辑器不会删除它。

## 3. 数据对象与字段

| 返回字段 | 类型／默认／可空 | 可编辑性与约束 |
| --- | --- | --- |
| id | 小写 UUID v4，必填 | UI 用 `newProjectDocumentId()` 为新草稿分配一次；创建后稳定，不复用已删 ID |
| projectId | 小写 UUID v4，必填 | 创建时指定已有项目；之后不可通过 updateDocument 移到另一项目 |
| title | string，必填 | 首尾 trim 后非空，最多 200 Unicode 码点，禁止 NUL；允许同名，create／update 可写 |
| revision | 安全整数 1–9007199254740991，初始 1 | 文档独立版本；标题、正文或附件实际改变才递增，项目元数据修改不改变此版本 |
| createdAt／updatedAt | `YYYY-MM-DDTHH:mm:ss.sssZ` | 只读 UTC 毫秒瞬间，年份 0001–9999；实际修改更新 updatedAt；展示可转换时区，排序使用原瞬间 |
| kind | `'document'`，详情必填 | 只读；列表摘要没有该字段 |
| markdown | string，create 省略默认 `''` | 仅详情返回；最多 1,000,000 UTF-16 code units，不含 NUL，原样保留文本 |
| attachments | `Attachment[]`，新文档 `[]` | 仅详情返回；最多 50 个，createdAt／id 升序；字段见下段 |

`ProjectDocumentSummary` 只有 id、projectId、title、revision、createdAt、updatedAt。`ProjectDocument` 额外含 kind、markdown、attachments。不要因为列表未返回正文而用空串保存。`Attachment` 为 `{id, originalName, byteLength, mediaType, sha256, createdAt}`：每个文件最多 100 MiB，四类图片 PNG/JPEG/GIF/WebP 可预览，其他类型为 application/octet-stream；完整字段、内部复制和 URL 规则见 [F-P04 第 3–5 节](project-notes.md)。

更新输入 changes 至少包含一个非 undefined 字段。省略 title／markdown 保持原值，`markdown:''` 清空正文；title 不能清空。`removeAttachmentIds` 省略或 `[]` 不移除，非空列表显式解除关系；这些字段都不接受 null。输入严格拒绝未知字段、重复 ID 和超限移除列表。附件 owner 必须是 `{kind:'document', id:documentId}`。

写结果为 `ContentWrite = {content: ProjectNote | ProjectDocument, cleanupPending:boolean}`，先用 `content.kind === 'document'` 收窄再使用 id、title 等文档字段。删除结果为 `{id:string, projectId:string, cleanupPending:boolean}`，不包含已删正文。cleanupPending 表示共享队列仍有待清理副本，可涉及其他内容；逻辑写入／删除已经成功。

分页结果 `ProjectDocumentPage = {items:ProjectDocumentSummary[], nextCursor:z.infer<typeof documentCursorSchema>|null}`；游标字段 `{projectId, query, updatedAt, id}`，query 为规范化后的标题查询。契约导出 documentCursorSchema，没有独立导出的 DocumentCursor 类型。事件载荷另见第 7 节。

## 4. 查询能力

```ts
projectContent.getDocument(input: { id: string }): Promise<Result<ProjectDocument>>;
projectContent.listDocuments(input: {
  projectId: string; query?: string; // 默认 ''，NFKC 后 toLowerCase
  limit?: number; // 默认 50，整数 1–200
  cursor?: { projectId: string; query: string; updatedAt: string; id: string } | null;
}): Promise<Result<ProjectDocumentPage>>;
projectContent.getPreview(input: {
  owner: ContentOwner; attachmentId: string;
}): Promise<Result<{ url: string; mediaType: Attachment['mediaType'] }>>;
```

`getDocument({id})` 获取完整内容；不存在返回 DOCUMENT_NOT_FOUND。`listDocuments({projectId})` 返回元数据，已有项目无文档或无匹配返回 `items:[]、nextCursor:null`；不存在项目返回 PROJECT_NOT_FOUND。归档项目可直接读详情和列表，不需要 includeArchived 参数。查询不写入内容，不扫描全部文件完整性。

query 对标题做 NFKC 规范化、转小写后字面包含匹配：例如全角 `ＲＥＬＥＡＳＥ` 与 `release` 等价；不 trim 查询、不做分词、模糊匹配、全文或正文搜索，`%`／`_` 没有通配含义。空串匹配所有标题。创建和改名时存储同样规范化的搜索值，显示仍用原 title。

排序固定为 updatedAt DESC、id DESC。nextCursor 原样传回；项目或规范化后的 query 改变时清空游标，否则 VALIDATION_ERROR；limit 可以改变。分页不是跨请求快照，编辑或导入附件会更新 updatedAt，期间对象可能跨页移动；事件后从第一页刷新，UI 按 ID 去重，不能将旧游标页直接接到新搜索结果。

预览最小调用：`await workspace.projectContent.getPreview({owner:{kind:'document', id}, attachmentId})`。仅四种图片返回当前窗口有效的 URL；归属移除或文档删除后 URL 失效。getPreview 本身不改文档版本，内部副本缺失返回 FILE_UNAVAILABLE。完整协议、非图片回退和图片解码失败处理见 [F-P04](project-notes.md)。初始化与最小列表／详情调用见第 9 节。

## 5. 操作能力

```ts
projectContent.createDocument(input: {
  id: string; projectId: string; title: string; markdown?: string; // 默认 ''
}): Promise<Result<ProjectDocument>>;
projectContent.updateDocument(input: {
  id: string; expectedRevision: number;
  changes: { title?: string; markdown?: string; removeAttachmentIds?: string[] };
}): Promise<Result<ContentWrite>>;
projectContent.deleteDocument(input: {
  id: string; expectedRevision: number;
}): Promise<Result<DeletedProjectDocument>>;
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

| 操作 | 前置条件、成功及副作用 | 重复、并发、失败与取消 |
| --- | --- | --- |
| createDocument | 未使用文档 ID、已有项目、合法标题／正文；事务创建 revision=1、空附件并发 created 事件；归档允许；不增加项目 revision | 同名允许，同 ID 返回 DOCUMENT_ALREADY_EXISTS；未知结果按原 ID 重读，不能另分配 ID 重建。提交前取消草稿无副作用，已发请求无取消句柄 |
| updateDocument | 文档存在且 expectedRevision 匹配；保存提供字段与附件移除在同一事务完成，实际变化增加文档 revision／updatedAt，发 updated 事件 | CAS 先于 no-op；当前值相同且不移除则无事件／无增版；旧版本 no-op 仍 DOCUMENT_CONFLICT。任何移除 ID 不属于本文档则整次拒绝；无部分字段保存。没有取消 API |
| deleteDocument | 文档存在、版本匹配；事务删除正文和记录、解除附件关系并标记清理；发 deleted 事件，事件 revision 为删除前版本+1；保留项目、任务、其他文档和它们的附件 | 直接删除，没有撤销／回收站／历史恢复。重复删除返回 DOCUMENT_NOT_FOUND；未知结果重读原 ID，缺失可认定目标已不存在（前提是 ID 未被重新使用）；若仍存在，比较当前版本后重新决定，不能盲删。没有取消 API |
| chooseFiles | 原生多选普通文件，一次最多 50 个、每个最多 100 MiB；成功只产生选择凭证，尚未关联文档 | 正常取消为 canceled:true／files:[]；凭证限当前窗口 30 分钟，任务和项目内容共用选择池，新批次替换旧的未使用中凭证；不可长期保存 |
| importAttachment | owner 为本文档、最新 revision、可用选择凭证和新 attachmentId；复制后再次校验版本和上限，成功提交附件并增版，发 attachment 事件；不自动改 Markdown | 同 ID 已占用为 CONTENT_ATTACHMENT_ALREADY_EXISTS；冲突保留正文草稿并重读。成功或未知结果消费凭证；批量逐个提交，先成功的不会因后续失败回滚；没有中途取消或字节进度 |
| revealAttachment | 验证文档、归属和副本后请求 Finder 定位，done:true 代表系统请求已发出 | 可重复调用；不改 revision。文件缺失报错；无取消句柄 |
| exportAttachment | 选择另存位置后复制校验、原子替换并同步；canceled:false 表示完成，内部副本不变；禁止写入应用管理目录 | 选择可取消，已开始复制不可取消。发布前失败保留原目标；发布后状态未知需检查目标；重试不能无条件覆盖 |
| openLink | 明确点击时打开 HTTP／HTTPS／mailto，长度最多 8192 字符；不接受本机路径或其他协议 | 不改文档，重复调用可重复打开窗口；无取消句柄 |

解除附件关系成功即从文档消失；物理清理在共享队列尝试，失败返回成功及 cleanupPending:true，下次写操作或启动再试。文档删除后任何旧预览请求失效，不应保留可操作的附件按钮。只删除正文标记保留附件；明确移除但保留旧标记则显示缺失占位，核心不重写正文。

所有修改都可在归档项目进行。导入返回的正文是已存值，不能覆盖本地未保存草稿；以返回 revision 更新后仍需由用户提交草稿。文件流程的源变更、窗口凭证、关闭等待和 staging 恢复详见 [F-P04 第 5 节](project-notes.md)。退出页面或取消等待不代表请求被撤销；未知结果按原文档和附件 ID 重读，另存检查目标。

## 6. 状态与 UI 对应行为

| 当前状态 | 触发／结果 | 新状态与 UI 行为 |
| --- | --- | --- |
| 首次列表加载 | 成功空页／有数据 | 空页显示新建入口；搜索空结果保留查询词，不能伪装无项目 |
| 列表显示 | 修改搜索或项目 | 清空游标、加载第一页；丢弃旧搜索晚到结果 |
| 文档摘要 | 打开详情 | getDocument 加载全文；摘要不能作为空正文草稿 |
| 新建草稿 | create 成功／取消前未提交 | 成功进入稳定 ID；取消仅丢弃尚未提交草稿 |
| 详情编辑 | update／导入开始 | 提交中保留本地正文与标题，按文件显示部分成功 |
| 提交中 | 成功 | 收窄 content.kind，更新基准 revision；刷新元数据排序 |
| 任意编辑 | DOCUMENT_CONFLICT／外部更新 | 保留草稿，重读并比较；用户重新确认再用新版本提交 |
| 删除中 | 成功含 pending | 立即关闭详情并移出列表；pending 只提示物理清理延后，不恢复文档 |
| 当前文档 | deleted 事件／DOCUMENT_NOT_FOUND | 清除已存对象入口，若有本地草稿保留供用户复制；不能自动重建已删 ID |
| 文件选择 | canceled:true | 返回原编辑态，不显示错误 |
| 写入等待 | OUTCOME_UNKNOWN | 显示待确认，按原 ID 重读；删除缺失即达到预期，不继续重删 |
| 项目归档 | projects 事件 | 显示归档状态，继续允许文档操作 |

正文可乐观预览，但保存状态、附件发布及删除终态以核心结果为准；若乐观移除列表行必须能在明确失败时恢复。离开详情前由 UI 处理脏草稿；卸载取消订阅并作废旧查询回调，不能把写入默认为取消。重新进入重新 list／get；无跨页面自动草稿保存或外部自动同步。

## 7. 事件与流

```ts
projectContent.subscribe(listener: (event: DocumentChangedEvent) => void): () => void;
// { type:'project-document.changed', documentId:string, projectId:string,
//   revision:number, reason:'created'|'updated'|'attachment'|'deleted' }
```

只在文档实际提交后发送；标题／正文／显式移除发 updated，导入发 attachment，删除使用旧版本+1。无变化、明确失败及单纯物理清理不发事件。按 projectId 让列表失效，按 documentId 刷新当前详情，deleted 应移出列表。事件没有文档正文、标题或历史快照；项目说明的 notes 事件从 `projects.subscribe` 接收，不在本流。

先订阅再 list／get；读取期间通知到来则重查，按 revision 和请求序号丢弃旧结果，不依赖事件与写 Promise 的到达先后。没有初始快照、持久回放或断线补发保证；重订阅、恢复连接和重新进入时从第一页重查。慢消费者可合并同项目刷新，不能把事件自身当完整数据。卸载调用取消函数，不会取消已发写入。归档状态展示还应订阅 projects；没有文件进度流。

## 8. 错误与恢复

所有返回遵循 [Result](../../../src/contracts/result.ts)。除 OUTCOME_UNKNOWN 外为 writeOutcome:not_committed；物理临时文件可能等待清理，但明确拒绝不会提交新的文档字段或关系。之前批次成功的附件不受本次错误回滚。

| code | 结构化信息与触发 | 恢复／可重试条件 |
| --- | --- | --- |
| VALIDATION_ERROR | issues:{field,message}[]；空标题、非法正文、未知字段、空 changes、重复移除 ID、游标不匹配 | 修正字段；搜索／项目变化从第一页重新查 |
| PROJECT_NOT_FOUND | projectId；创建或列表的项目不存在 | 刷新项目并退出无效入口，不当成空列表 |
| DOCUMENT_NOT_FOUND | documentId；详情、更新、删除或附件 owner 已不存在 | 返回列表；删除未知结果的重读若缺失，说明期望的不存在状态已达到（ID 不复用） |
| DOCUMENT_ALREADY_EXISTS | documentId | 读取原 ID 核对先前创建结果；真正新文档才生成新 ID |
| DOCUMENT_CONFLICT | documentId、expectedRevision、currentRevision | 保留草稿，重读／比较后重新决定；删除也必须核对当前内容 |
| CONTENT_ATTACHMENT_NOT_FOUND | owner、attachmentId | 重新 getDocument，清理旧 UI 引用 |
| CONTENT_ATTACHMENT_ALREADY_EXISTS | owner、attachmentId | 用原 ID 查明是否已导入，不因响应丢失新增第二份 |
| CONTENT_ATTACHMENT_LIMIT | owner；50 个上限 | 明确移除附件后再添加 |
| FILE_TOO_LARGE／FILE_CHANGED | 超过 100 MiB／选定源、摘要或另存目标变化 | 改选较小文件或重新选择来源／目标 |
| FILE_UNAVAILABLE／FILE_OPERATION_FAILED | 副本缺失、非法文件类型、权限／复制／定位／另存失败；批次超过 50 个 | 检查文件与权限空间；无专用权限错误码；保留正文并恢复可用操作 |
| SELECTION_EXPIRED | 当前窗口凭证失效、已消费或使用中 | 重新选择，不把凭证当长期引用 |
| ATTACHMENT_PREVIEW_UNAVAILABLE | 非四类图片 | 提供 Finder／另存，不按图片显示 |
| STORAGE_UNAVAILABLE | 明确数据库失败／回滚或修订上限 | 重读，排除原因后重试；修订上限需维护处理 |
| CORE_UNAVAILABLE | 核心不可用或查询响应不可验证 | 保持当前草稿，恢复后重读 |
| OUTCOME_UNKNOWN | writeOutcome:unknown；写响应／终态不明或另存发布后同步失败 | 原文档 ID 读取；导入查原附件 ID，删除查对象是否消失；另存检查目标，不自动重放 |

message 不参与业务分支。正常选择／另存取消是成功结果，cleanupPending 也是已提交成功的附加状态。

## 9. 调用示例与 Mock 场景

运行 `npm run example:projects`；[runProjectResourcesExample(workspace?)](../../../src/examples/project-resources-client.ts) 默认共享内存 Mock，覆盖创建、搜索、正文、附件、冲突与事件清理。传入真实 bridge 会实际写数据并打开文件选择器。下面是仓库 TypeScript 环境中的最小列表／写入与冲突恢复：

```ts
import { createMockWorkspaceClient } from './src/mocks/workspace';
import { sampleProjectResourcesWorkspace } from './src/mocks/project-resource-fixtures';
import { newProjectDocumentId } from './src/contracts/project-content';

const workspace = createMockWorkspaceClient(sampleProjectResourcesWorkspace());
const projects = await workspace.projects.list({ status: 'all' });
if (!projects.ok) throw new Error(projects.error.message);
const project = projects.value.items[0];
if (project) {
  const off = workspace.projectContent.subscribe((event) => {
    if (event.projectId === project.id) void workspace.projectContent.listDocuments({ projectId: project.id }).then(console.log);
  });
  try {
    const page = await workspace.projectContent.listDocuments({ projectId: project.id, query: '', limit: 50 });
    if (page.ok) console.log(page.value.items.length ? page.value.items : '暂无文档');
    const created = await workspace.projectContent.createDocument({ id: newProjectDocumentId(), projectId: project.id, title: '发布记录' });
    if (created.ok) {
      const saved = await workspace.projectContent.updateDocument({ id: created.value.id,
        expectedRevision: created.value.revision, changes: { markdown: '# 当前版本\n' } });
      if (saved.ok && saved.value.content.kind === 'document') console.log(saved.value.content.title);
      else if (!saved.ok && (saved.error.code === 'DOCUMENT_CONFLICT' || saved.error.code === 'OUTCOME_UNKNOWN')) {
        console.log('保留草稿供比较', await workspace.projectContent.getDocument({ id: created.value.id }));
      }
    } else console.error(created.error);
  } finally { off(); }
} else console.log('先创建项目');
```

真实入口先检查 `window.reiPanel.mode === 'tasks'`，再使用 `window.reiPanel.projectContent`。详情删除传入最近读取的 id／revision；成功后刷新第一页，未知结果按第 8 节处理，不尝试撤销已经成功的删除。以下可调用函数展示直接删除与未知结果重读，不自动重删或复用 ID：

```ts
import type { ProjectContentClient, ProjectDocument } from './src/contracts/project-content';

async function deleteKnownDocument(client: ProjectContentClient, document: ProjectDocument) {
  const removed = await client.deleteDocument({ id: document.id, expectedRevision: document.revision });
  if (removed.ok) return { state: 'deleted' as const, cleanupPending: removed.value.cleanupPending };
  if (removed.error.code === 'DOCUMENT_NOT_FOUND') return { state: 'deleted' as const };
  if (removed.error.code === 'OUTCOME_UNKNOWN') {
    const current = await client.getDocument({ id: document.id });
    if (!current.ok && current.error.code === 'DOCUMENT_NOT_FOUND') return { state: 'deleted' as const };
    return { state: 'recheck' as const, current }; // 保留当前结果供 UI 决定，不自动重试
  }
  return { state: 'failed' as const, error: removed.error }; // 包括冲突，重读后重新确认
}
```

| 场景 | 夹具／操作 | 期望核心与 UI |
| --- | --- | --- |
| 同名列表／排序 | `sampleProjectResourcesWorkspace()` 的同名、不同 updatedAt 文档 | 两篇都保留，最近修改排前；选择依靠 ID |
| 空列表／搜索空结果 | 新项目 list；已有项目查询不匹配标题 | items:[]，nextCursor:null；分别显示创建入口／无匹配 |
| NFKC 与分页 | 输入全角大小写标题词；limit:1 后传原 nextCursor | 规范化包含匹配；游标绑定查询，切词重置 |
| 归档编辑 | 归档项目 create／update／deleteDocument | 允许，不显示“只读”拒绝 |
| 冲突／no-op | 两次用同一旧版本更新；最新版本提交相同值 | 前者冲突，后者无增版／无事件 |
| 直接删除／清理延迟 | 删除含附件文档；设置 cleanupPending:true | 记录不可再读，其他 owner 不受影响；pending 仍显示删除完成 |
| 缺失、取消、等待与失败 | missingAttachmentIds；attachmentFiles:[]；latencyMs；failure | 缺失占位；取消保留草稿；等待与可恢复错误 |

Mock 实例内各页面共用状态；重建实例即清理。Finder、另存和外链仅模拟终态，文件真实发布及系统权限须桌面验证；不能以 Mock 成功声称文件已写磁盘。

## 10. 跨模块影响

文档有独立 revision；编辑或删除不增项目 revision、不改变任务及里程碑，不影响 [F-P03 概览](project-overview.md)的计数。归档状态来自 [F-P01](project-lifecycle.md)，不限制资源操作。项目说明与文档都是 Markdown，但 [F-P04](project-notes.md)每项目单篇、共用项目版本，不能替代独立文档 ID。

附件共享任务／项目说明／文档的物理队列与清理机制，逻辑归属独立；文档删除只清理自己的副本。列表需监听文档事件，不能只等项目事件刷新。正式编辑器、列表、导航、Markdown 安全渲染与搜索交互尚待 UI 接入；本轮没有今日／日历文档投影。

## 11. 验证与验收

| 用例／需求 | 输入与期望 | 验证依据与实际状态 |
| --- | --- | --- |
| 新建、空正文、同名标题（R17–19、R25） | 两个不同 ID、相同标题；独立保存 | [存储测试](../../../tests/project-content-store.test.ts)、[契约测试](../../../tests/project-resource-contract.test.ts)基线通过 |
| 搜索与分页（R25） | NFKC 小写包含、metadata-only、updatedAt／id 倒序、绑定游标 | 存储测试与 [Mock／SQLite 一致性测试](../../../tests/project-resource-parity.test.ts)通过 |
| CAS／no-op／归档编辑（R27） | 旧版本拒绝，最新同值无增版，归档仍 CRUD | 存储／一致性测试通过 |
| 直接删除与副本清理（R24、R26） | 删除含附件文档、模拟物理删除失败 | [附件测试](../../../tests/project-content-attachments.test.ts)通过；逻辑删除已提交且返回 pending，其他归属仍可访问 |
| 响应边界 | 错误写响应为 unknown；读取无效为不可用 | 契约与 [文件宿主测试](../../../tests/task-notes-host.test.ts)通过 |
| 真实桌面 | 双窗口文档 CAS、真实图片导入／预览／另存、删除与重启 | 开发版与打包版均通过，见[实测报告](../project-resources-core.md) |
| 正式 UI | 搜索晚到、页间移动、脏草稿冲突、删除导航与焦点 | 正式 UI 未实现，未验收 |

UI 验收还应检查输入焦点、重复标题可区分、取消选择、附件部分成功、Markdown 残留引用占位和卸载取消订阅。

## 12. 已知限制与变更记录

当前不提供文档移动、文件夹、手动排序、正文搜索、历史版本、回收站、自动保存或远程同步；删除不可恢复。分页不保证跨请求快照，不承诺未经实测的大数据性能。文档 ID 不能复用，否则按 ID 恢复未知删除结果会失去身份前提。

| 日期／版本 | 变化 | 对 UI 的影响／迁移 |
| --- | --- | --- |
| 2026-10-19 / ProjectContent 0.1.0、app 0.0.7 | 新增独立文档 CRUD、标题搜索、元数据分页与文档事件 | 使用 projectContent；列表按需 getDocument；联合写结果先收窄 kind |
| 2026-10-19 / schema 6 | 新增文档及附件关系，复用内部 assets 清理 | 启动自动迁移；现有任务和项目记录不改写；同步客户端与 Mock 类型 |
