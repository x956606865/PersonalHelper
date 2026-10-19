# F-C01 手动日程基础核心对接

更新日期：2026-10-20。

## 1. 交付状态与入口

| 项目 | 内容 |
| --- | --- |
| 文档／核心状态 | 基础核心已实现；联调结果见[交付报告](../calendar-events-core.md) |
| UI 状态 | 开发诊断壳已接入，正式编辑器与日历／今日页面未实现 |
| 版本 | CalendarEvents 0.2.0；当前应用 0.0.11／schema 10；首次交付为 0.0.8／schema 7 |
| 对应需求 | [CALENDAR-R1、R2、R4、R13–15、R22、R24–27](../../modules/calendar.md)；R5 的今日呈现已由 [F-D01](today-query.md) 查询承接 |
| 公开契约 | [calendar-events.ts](../../../src/contracts/calendar-events.ts)、[客户端](../../../src/client/calendar-events-client.ts)；真实入口 `window.reiPanel.calendarEvents`（先确认 `mode === 'tasks'`） |
| 实际核心 | [日程存储](../../../src/core/calendar-event-store.ts)、[图片协调](../../../src/core/calendar-event-images.ts)、[宿主](../../../src/main/task-notes-host.ts)、[迁移 7](../../../src/core/schema/0007-calendar-events.sql) |
| Mock／示例 | [共享 Workspace](../../../src/mocks/workspace.ts)、[日程夹具](../../../src/mocks/calendar-event-fixtures.ts)、[可运行示例](../../../src/examples/calendar-events-client.ts) |
| 分工 | Codex 提供核心、契约及验证；UI 开发者实现表单、Markdown 渲染、交互与动效 |

## 2. 功能目的与范围

创建独立或关联一个项目的手动日程，保存标题、全天／定时区间和 Markdown，并管理内部图片副本。日程没有完成状态和提前提醒。归档项目内仍允许创建、编辑、删除日程。

本接口提供基础资源列表。日期范围投影和今日分组使用已交付的 [ScheduleClient](calendar-query.md)，无需在前端拼接 list 分页。重复系列／例外和范围操作见 [F-C02](calendar-recurrence.md)；拖动改期、外部日历、回收站或历史版本仍未实现。

完整流程：为新草稿分配 `newCalendarEventId()` → 输入标题和时间 → `create` → 按需 `chooseImages`、逐张 `importImage` → 将 `attachmentMarkdown(image)` 加入正文并 `update` → 使用返回的完整日程刷新。新建前退出只丢弃 UI 草稿；已经创建或导入的内容不会因关闭编辑器自动删除。文件选择取消返回 `canceled:true`，不改变日程。

## 3. 数据对象与字段

所有调用返回 `Promise<Result<T>>`：成功为 `{ok:true,value:T}`，失败为 `{ok:false,error:TaskError}`。ID 使用小写 UUID v4；新日程、图片 ID 各生成一次，处理响应未知时保留原 ID。

| CalendarEvent 字段 | 类型／默认值 | 编辑与约束 |
| --- | --- | --- |
| `id` | string，创建必填 | 创建后不可修改；不同日程可以同名 |
| `title` | string，必填 | trim 后 1–200 个 UTF-16 code units；拒绝 NUL |
| `projectId` | string 或 null；创建默认 null | 最多一个存在的项目；null 表示独立；归档不阻止编辑 |
| `time` | 下述联合类型，必填 | 修改时整体替换；不允许只更新一个端点 |
| `markdown` | string；创建默认 `''` | 最多 1,000,000 个 UTF-16 code units，保留空白和换行，拒绝 NUL；空字符串清空 |
| `images` | CalendarImage[]，初始 `[]` | 只读元数据；通过导入和显式移除修改，最多 50 张 |
| `recurrence` | null 或规则／实例／覆盖元数据 | 只读；创建/更新使用 recurrenceRule，详见 [F-C02](calendar-recurrence.md) |
| `revision` | 1 至 Number.MAX_SAFE_INTEGER 的整数 | 创建为 1；自身实际修改、图片发布及移除递增；项目修订独立 |
| `createdAt`、`updatedAt` | UTC ISO 字符串，毫秒精度 | 由核心写入；no-op 不改变时间或版本 |

`CalendarEventSummary` 包含上述元数据但没有 `markdown`、`images`。`CalendarEventPage` 为 `{items:CalendarEventSummary[],nextCursor:CalendarEventCursor|null}`。详情和正文用 `get` 按需读取。

时间结构如下，日期与时刻不能混用：

```ts
type CalendarEventTime =
  | { kind: 'all-day'; startDate: string; endDate: string }
  | { kind: 'timed'; startInstant: string; endInstant: string; timeZone: string };
```

- 全天端点为真实 `YYYY-MM-DD` 民用日期，范围 0001–9999 年，**开始和结束日都包含当天**。相等表示单日；结束不得早于开始。跨时区显示不改变这些日期。
- 定时端点为实际 UTC 时刻，格式如 `2026-10-19T15:00:00.000Z`，结束严格晚于开始。`timeZone` 是有效 IANA 名称（如 Asia/Taipei、UTC），记录输入上下文；不接受 `+08:00` 数字偏移作为时区名称。
- 显示调用 `calendarEventTimeForDisplay({time,timeZone:当前Mac时区})`，返回 `{start:{date,time,offset},end:{date,time,offset}}`；全天 time/offset 均为 null。Mac 时区变化后重新获取显示时区和计算结果，不重写已保存的实际时刻。
- 当地输入先对两个端点调用 `resolveLocalTaskTime`：`resolved` 可取 instant；`nonexistent` 要求重选；`ambiguous` 必须呈现两个带偏移的候选，让用户明确选择。两个端点解析后仍须满足正区间。跨午夜无需另设开关。
- 今日／日历相交规则见 [Schedule 契约](calendar-query.md)：定时起点包含、终点排除，全天包含末日。

CalendarImage 字段为 `id, originalName, byteLength, mediaType, sha256, createdAt`。仅 `image/png`、`image/jpeg`、`image/gif`、`image/webp`；媒体类型按实际复制字节识别。每张最多 104,857,600 bytes（100 MiB）；原文件名 1–1024 code units，拒绝 NUL 和 `/`，仅供展示。sha256 为 64 位小写十六进制，不向 UI 提供内部路径。

正文图片采用 `![名称](attachment:<imageId>)`，建议复用 `attachmentMarkdown(image)` 转义名称。renderer 解析后使用当前 eventId 调用 `getPreview`，不要把 `attachment:` 当网络地址。移除正文标记不会移除 `images`；只有 `removeImageIds` 或删除日程会解除关联。普通链接作为 Markdown 文本保存，打开时走 `openLink`。

## 4. 查询能力

| 方法 | 输入及返回 | 行为 |
| --- | --- | --- |
| `get(input:{id:string,occurrence?:CalendarOccurrenceRef})` | `Result<CalendarEvent>` | 返回完整当前快照；归档项目也可直接读取；不存在为 CALENDAR_EVENT_NOT_FOUND |
| `list(input?)` | 下述筛选；`Result<CalendarEventPage>` | 仅元数据，无副作用；空查询为 items:[]、nextCursor:null |
| `getPreview({eventId,imageId})` | `Result<{url:string,mediaType:图片类型}>` | 验证归属和内部文件可用性；真实 URL 只在当前窗口有效，不能保存或跨窗口复用；Mock 返回 data URL |

`list` 输入：

```ts
{
  project?: {kind:'all'} | {kind:'unassigned'} | {kind:'project',projectId:string};
  includeArchived?: boolean;
  limit?: number;
  cursor?: CalendarEventCursor | null;
}
```

默认 project 为 all、includeArchived 为 false、limit 为 50；limit 范围 1–200。指定不存在的项目返回 PROJECT_NOT_FOUND；指定已归档项目默认返回空列表，显式 includeArchived:true 才包含。无项目日程始终不受项目归档过滤影响。排序为 updatedAt、id 倒序，下一页以二元键排在游标之后。游标绑定 project 与 includeArchived，切换条件必须清空游标；limit 可以改变。分页之间有并发修改时应重新从第一页读取，不承诺冻结整个列表。

```ts
const first = await calendarEvents.list({ project: {kind:'unassigned'}, limit: 20 });
if (first.ok && first.value.nextCursor) {
  const next = await calendarEvents.list({ project: {kind:'unassigned'}, limit: 20, cursor: first.value.nextCursor });
  // 按当前查询代次接收 next，忽略已切换条件的迟到结果。
}
```

## 5. 操作能力

以下均为 CalendarEventsClient 方法；完整输入类型可通过 `z.input<typeof 对应Schema>` 导入，不要求 UI 复制内部 wire 定义。

| 方法及输入 | 成功结果 | 规则与副作用 |
| --- | --- | --- |
| `create({id,title,time,projectId?,markdown?})` | CalendarEvent | 原子创建 revision 1；同 ID 重发为 ALREADY_EXISTS 类错误，应读取原对象；不修改项目版本 |
| `update({id,expectedRevision,changes})` | `{event,cleanupPending}` | changes 可含 title、time、projectId、markdown、removeImageIds；至少一个非 undefined 字段。省略保留，projectId:null 解除关联，markdown:'' 清空；标题／时间不能清空。字段修改与图片移除原子提交 |
| `delete({id,expectedRevision})` | `{id,projectId,cleanupPending}` | 直接删除当前日程并解除全部图片引用；不删除所属项目或其他资源，无撤销／回收站；再次调用为 NOT_FOUND 类错误 |
| `chooseImages()` | `{canceled,files:[{selectionId,originalName,byteLength}]}` | 打开原生文件选择；一次最多 50 个。只检查来源和大小，实际格式在 importImage 中识别；选择本身不写日程 |
| `importImage({eventId,expectedRevision,imageId,selectionId})` | `{event,cleanupPending}` | 复制至内部，识别四类图片，重新核对 revision 后发布；每成功一张递增一次版本。按顺序导入，下一张使用上次返回的 revision |
| `revealImage({eventId,imageId})` | `{done:true}` | 在 Finder 定位内部图片；不导出、不改变日程 |
| `exportImage({eventId,imageId})` | `{canceled:boolean}` | 用户选择目标后复制原始字节到管理目录之外；取消不写目标；成功不改变日程 revision |
| `openLink({url})` | `{done:true}` | 仅 HTTP、HTTPS、mailto（最长 8192 code units），交系统处理；不自动打开正文链接 |

selectionId 绑定当前窗口，有效期 30 分钟；重新选择会撤销该窗口尚未导入的旧选择，窗口关闭或应用退出时失效。任务、项目和日程共用这个选择池。导入成功或结果未知时消耗凭证；明确拒绝可能保留，但再次使用仍须通过时效、来源指纹及版本检查。

编辑／删除／导入先核对 expectedRevision。过期 no-op 仍冲突；当前版本 no-op 不增版本或发事件。图片 ID 在四类内容中独占，不能复用任务或项目附件 ID。项目移动只改日程及其事件，原项目／目标项目 revision 均不变。

`cleanupPending:true` 表示业务保存已提交，但有待重试的内部文件清理；它不是正文保存失败，也不应让 UI 重发删除。文件队列在后续操作／启动恢复时继续处理。取消页面等待、卸载或关闭编辑器不会撤销已提交动作；API 没有取消进行中数据库写入或图片复制的能力。正常退出会等待已进入队列的文件操作及正在发布的另存，关闭期间的选择对话框结果不会继续发布。

## 6. 状态与 UI 对应行为

| 状态／触发 | UI 行为 |
| --- | --- |
| 首次进入／空结果 | 先订阅再查询；显示加载或空列表，不把空列表当作存储失败 |
| 正常显示／选择详情 | 列表使用 summary，详情 get；图片单独请求预览，缺失图片显示占位并保留可读文字 |
| 草稿／提交中 | 草稿归 UI；保存与导入期间避免重复提交；等真实成功再替换持久快照 |
| 文件选择取消 | 保留原草稿和日程；不显示失败状态 |
| 版本冲突／外部变化 | 保留未保存草稿，读取最新对象，由用户决定合并；不要自动用新 revision 覆盖 |
| 明确校验／文件拒绝 | 显示结构化错误并保留草稿；修正字段或重新选择后再发请求 |
| OUTCOME_UNKNOWN | 按原日程 ID 重读，导入再核对 imageId，另存检查目标；禁止直接重放 |
| 保存成功且 cleanupPending | 展示已保存内容及待清理提示，不回滚已提交正文 |
| 项目归档／恢复 | 刷新日程列表；正在打开的详情仍可编辑。不要把隐藏误作删除 |
| 日程被另一窗口删除 | 停止提交旧草稿并刷新；若需要另建，由用户明确创建新的 ID |
| 离开／重新进入 | 取消事件订阅；丢弃旧查询的迟到结果；重新进入订阅并读当前数据 |

删除、图片导入与移除以返回结果为准，不建议仅做乐观删除。文字输入可即时更新本地草稿，但保存失败必须保留草稿及当前持久版本。

## 7. 事件与刷新

`subscribe(listener:(event:CalendarEventChangedEvent)=>void):()=>void` 返回取消订阅函数。事件载荷为：

```ts
{ type:'calendar-event.changed'; eventId:string; projectId:string|null;
  revision:number; reason:'created'|'updated'|'image'|'deleted' }
```

事务提交后才通知所有应用窗口；创建 reason=created，字段修改或显式图片移除为 updated，图片导入为 image。删除通知携带删除前 revision+1（对象已不存在）。失败和 no-op 不发事件。

事件不回放，不包含正文和图片，不是持久日志。先订阅后读取快照，按查询代次处理迟到结果；收到事件后重新读取。项目移动事件只携带新 projectId，因此应刷新当前所有日程列表及对应详情，包括原项目列表，不可只按事件的新项目定向刷新。项目归档改变可见性但不改日程 revision，也不会伪造日程事件：同时订阅 `projects.subscribe` 刷新筛选结果。漏事件、重连、窗口重新显示后通过查询恢复。

## 8. 错误与恢复

| 错误码 | 结构化信息／处理 |
| --- | --- |
| VALIDATION_ERROR | `issues:[{field,message}]`；修正非法日期、空标题、范围、图片类型、未知字段或不匹配游标；未提交 |
| CALENDAR_EVENT_NOT_FOUND / CALENDAR_EVENT_ALREADY_EXISTS | eventId；前者刷新并退出旧对象，后者读取该 ID 确认先前创建 |
| CALENDAR_EVENT_CONFLICT | eventId、expectedRevision、currentRevision；保留草稿并重新读取 |
| PROJECT_NOT_FOUND | projectId；选择存在的项目或清空关联 |
| CALENDAR_IMAGE_NOT_FOUND / CALENDAR_IMAGE_ALREADY_EXISTS | eventId、imageId；核对归属／已有导入；不要复用其他内容的资产 ID |
| CALENDAR_IMAGE_LIMIT | eventId；每个日程最多 50 张，显式移除后再导入 |
| SELECTION_EXPIRED | 当前窗口重新选择文件；不提交日程 |
| FILE_UNAVAILABLE / FILE_CHANGED / FILE_TOO_LARGE | 来源、内部副本或另存目标不可用／已改变／超过 100 MiB；保留正文，重新选择或检查目标 |
| FILE_OPERATION_FAILED / ATTACHMENT_PREVIEW_UNAVAILABLE | 文件动作未完成或无法预览；保留已保存内容并提供可理解的错误状态 |
| STORAGE_UNAVAILABLE / CORE_UNAVAILABLE | 本次明确未提交；核心恢复后先读当前状态，再由用户决定重试 |
| OUTCOME_UNKNOWN | `writeOutcome:'unknown'`；请求可能已经提交或文件已经写入，按原 ID／目标核对，不自动重试 |

除 OUTCOME_UNKNOWN 外错误均带 `writeOutcome:'not_committed'`。清理临时副本的失败可能留待启动恢复，但不会成为可见日程图片。业务错误消息仅供展示，不作为分支条件。

## 9. 可运行示例与 Mock 场景

`npm run example:calendar` 运行[完整内存示例](../../../src/examples/calendar-events-client.ts)，展示时间解析、跨时区显示、项目迁移、冲突、图片保留／移除、分页、归档及直接删除。默认不修改实际应用库；显式传入真实 bridge 会创建示例对象并打开文件选择器。

```ts
import { createMockWorkspaceClient } from '../../../src/mocks/workspace';
import { sampleCalendarEventsWorkspace } from '../../../src/mocks/calendar-event-fixtures';
const workspace = createMockWorkspaceClient(sampleCalendarEventsWorkspace());
const { calendarEvents, projects } = workspace;
// 使用同一 workspace 的所有客户端，项目变更会立即影响日程列表。
```

| 场景 | 配置／预期 |
| --- | --- |
| 空列表 | `createMockWorkspaceClient()` |
| 单日、跨天、跨午夜、独立／项目／归档 | `sampleCalendarEventsWorkspace()` 的五个日程 |
| 图片副本缺失 | 夹具中“缺失图片状态”正文和元数据可读，预览返回 FILE_UNAVAILABLE |
| 慢响应／不可用 | options.latencyMs 或 failure:'CORE_UNAVAILABLE'/'STORAGE_UNAVAILABLE' |
| 冲突 | 两个编辑草稿保留同一 revision，第二次实际保存返回 CONFLICT 类错误 |
| 待清理 | options.cleanupPending:true，显式图片移除／日程删除返回待清理结果 |
| 图片选择 | options.attachmentFiles 提供内存 bytes；Mock 模拟选择和 Finder／另存成功，不执行原生动作 |

Mock 的结果与输入均隔离复制，失败恢复状态；正常事件订阅可取消。真实选择过期、窗口权限、文件指纹和退出等待由宿主专项与桌面验证覆盖，不用 Mock 成功替代这些验证。

## 10. 跨模块影响

项目是可选关联，归档影响列表可见性；日程不会改变项目概览中的任务／里程碑计数。任务、项目说明、文档与日程共用一条附件文件队列及恢复过程，但每个资产只能归属一种内容；日程删除只清理自身图片。

今日 F-D01、日历 F-C03 已通过 [Schedule 0.1.0](calendar-query.md) 消费已保存日程，提供共享 Mock 和真实接口。重复 F-C02 和拖动 F-C04 仍未交付，不应扩展当前 changes 输入添加未约定字段。

## 11. 验证与验收

| 用例／需求 | 证据 |
| --- | --- |
| 全天含末日、无效日期、定时正区间、跨区与 DST（R2、R13、R24、R25） | calendar-event-contract / schema / store 专项 |
| 独立／项目、归档编辑及列表过滤（R15、R27） | Store、Mock、共享 Mock／真实 Worker 行为测试 |
| 仅文字／链接／四类图片、大小／数量、正文标记保留（R14、R26） | 图片字节识别、四归属冲突、失败复制清理与 Mock 测试 |
| 直接删除、保留其他内容（R27） | SQLite、文件队列、Worker 重启及桌面图片验证 |
| 无完成／提醒／重复字段（R4、R22） | 严格输入契约拒绝未知字段 |
| CAS、提交后事件、响应未知 | 共享行为测试、真实 Worker timeout/crash/malformed 恢复测试 |
| 完整桌面链路 | 开发版与打包版双窗口／两次启动结果见[交付报告](../calendar-events-core.md)及[证据](../evidence/calendar-events-2026-10-19.json) |

正式 UI 的键盘、焦点、输入、编辑器安全渲染、布局与动效尚未验收。Markdown 渲染不得执行原始 HTML 或将附件作为页面导航；图片使用具名预览能力。性能未作大数据量承诺。

## 12. 限制与变更记录

当前为手动日程基础核心；日期聚合另见 [Schedule](calendar-query.md)；未实现重复、今日页面、正式 UI、回收站与历史、额外文件格式、外部日历同步。macOS arm64 为本次实际验证环境，其他架构及签名分发未测。

| 日期／版本 | 变化 | 对 UI／迁移的影响 |
| --- | --- | --- |
| 2026-10-19 / CalendarEvents 0.1.0 / 应用 0.0.8 | 首次新增手动日程及图片能力 | 升级自动执行 schema 7，保留 0001–0006 校验和及旧内容；UI 接入新增 calendarEvents，其他客户端版本不变 |

当前系列调用的补充约束：get 不带 occurrence 返回根；带 occurrence 返回单次详情。update/delete/importImage 必须显式 target，update/importImage 返回根而非选中实例；取消重复仍可能保留单次例外。图片 50 张上限针对根池。完整规则、错误与状态见 [F-C02](calendar-recurrence.md)，当前验证见[报告](../calendar-event-recurrence-core.md)。
