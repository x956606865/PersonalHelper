# F-P01 项目创建、分类与归档

## 1. 交付状态与入口

| 项目 | 内容 |
| --- | --- |
| 状态 | ProjectsClient、Mock、SQLite 与真实 IPC 已实现；开发壳联调通过，正式 UI 未实现 |
| 版本 | Organization 0.2.0；应用 0.0.7；数据库 schema 6 |
| 需求 | [PROJECT-R1 至 R9、R22、R23](../../modules/projects.md) |
| 公共契约 | [organization.ts](../../../src/contracts/organization.ts)，ProjectsClient、Project、ProjectPage、ProjectChangedEvent |
| 实际入口 | window.reiPanel.projects；[preload](../../../src/preload/index.ts)、[客户端适配](../../../src/client/organization-client.ts) |
| 核心 | [TaskStore](../../../src/core/task-store.ts)、[Worker](../../../src/core/tasks-worker.ts)、[0002 迁移](../../../src/core/schema/0002-organization.sql) |
| Mock／示例 | [workspace.ts](../../../src/mocks/workspace.ts)、[组织夹具](../../../src/mocks/organization-fixtures.ts)、[示例](../../../src/examples/organization-client.ts) |
| 负责人／验证 | 核心 Codex，UI 其他开发者；2026-10-19，见[验证报告](../task-organization-core.md) |

## 2. 功能目的与范围

项目表示软件开发、学习、旅行或其他个人计划。用户建立项目、修改名称和单选分类，手动归档或恢复。任务完成不决定项目状态，项目也没有“已完成”“暂停”等额外状态。

流程：订阅并查询项目 → 草稿生成一次项目 ID → create → 用结果进入项目 → 修改时传当前 revision → 归档后刷新项目列表及日常任务查询。归档项目仍可进入查看，任务仍能编辑、完成和整理。提交前可取消 UI 草稿；提交后不以关闭详情页撤销保存。

项目说明、文档、里程碑和概览已分别交付，见 [F-P04](project-notes.md)、[F-P05](project-documents.md)、[F-P02](project-milestones.md)、[F-P03](project-overview.md)。项目删除、嵌套项目、项目排序、env 和服务仍未实现。

## 3. 数据对象与字段

| 返回 Project 字段 | 类型／默认 | 约束与可编辑性 |
| --- | --- | --- |
| id | 小写 UUID v4 | 新草稿用 newProjectId()，创建后不变且不能复用 |
| name | string，必填 | 首尾空白修整后非空，最多 200 Unicode 码点，不含 NUL；同名允许 |
| category | software／study／travel／other，默认 other | 单选；分别显示软件开发／学习／旅行／其他；create／update 可改 |
| status | active／archived，初始 active | 核心根据 archivedAt 推导，通过 setArchived 切换 |
| archivedAt | UTC 毫秒字符串或 null | active 必须 null，archived 必须有效时刻；只读 |
| createdAt／updatedAt | UTC 毫秒字符串 | 核心时钟生成，实际修改更新 updatedAt；只读 |
| revision | 1 至 9007199254740991，初始 1 | 实际修改递增，写操作必须携带当前值 |

时间格式与任务共用：YYYY-MM-DDTHH:mm:ss.sssZ，年份 0001–9999。category 省略时默认 other；null、任意字符串和数组均无效。update 省略／undefined 的字段保留原值，不接受 null 或空 changes。输入严格拒绝未知字段，不接收 UI 指定的状态、时间或版本。

ProjectPage={ items: Project[], nextCursor: ProjectCursor | null }。ProjectCursor={ status, category: 固定分类或null, createdAt, id }，category=null 表示不按分类筛选。事件载荷见第 7 节。

## 4. 查询能力

~~~ts
projects.get(input: { id: string }): Promise<Result<Project>>;
projects.list(input?: {
  status?: 'active' | 'archived' | 'all'; // 默认 active
  category?: 'software' | 'study' | 'travel' | 'other' | null; // 默认 null
  limit?: number; // 默认 50，范围 1–200
  cursor?: ProjectCursor | null;
}): Promise<Result<ProjectPage>>;
~~~

get 可以读取已归档项目；不存在返回 PROJECT_NOT_FOUND。list 允许筛选状态与分类，空结果返回空 items 和 null 游标。按 createdAt 倒序、ID 字符序倒序，名称修改不重新排序。查询没有写入副作用。

原样传 nextCursor；切换 status 或 category 清空游标，limit 可改变。分页不是历史快照；归档、恢复和分类变更后从第一页刷新。项目列表查看归档使用 status=archived；项目任务需调用 tasks.list({ view: { kind: 'project', projectId }, includeArchived: true })。项目内清单查询使用 taskLists.list({ projectId })，不会因为归档而拒绝读取。

最小调用：await projects.list()、await projects.list({ status: 'archived' })、await projects.get({ id })。初始化入口见第 9 节。

## 5. 操作能力

~~~ts
projects.create(input: {
  id: string; name: string; category?: 'software' | 'study' | 'travel' | 'other';
}): Promise<Result<Project>>;
projects.update(input: {
  id: string; expectedRevision: number;
  changes: { name?: string; category?: 'software' | 'study' | 'travel' | 'other' };
}): Promise<Result<Project>>;
projects.setArchived(input: {
  id: string; expectedRevision: number; archived: boolean;
}): Promise<Result<Project>>;
~~~

| 操作 | 校验、成功与副作用 |
| --- | --- |
| create | 合法且未使用的 ID、有效名称与分类；创建 active 项目，时间相同、revision=1；不自动创建 Inbox 行或默认清单 |
| update | 项目存在、版本相符；保存名称／分类，保持归档状态；归档项目也可修改 |
| setArchived(true) | 项目存在、版本相符；写入 archivedAt、updatedAt 同一时刻并递增 revision |
| setArchived(false) | 清空 archivedAt，更新 updatedAt 并递增 revision；任务按原有日期和归属重新参与日常查询 |

无变化操作不增加版本或时间、不发通知；重复归档保留原归档时间。先验证版本，旧版本的重复操作仍返回 PROJECT_CONFLICT。重复 create 同 ID 返回 PROJECT_ALREADY_EXISTS，不覆盖或假装成功。修订号达到上限而需要修改时拒绝，返回 STORAGE_UNAVAILABLE。

每次写入在一个事务中提交后才返回成功和通知；归档不修改任务的日期、完成状态、归属或 revision，不停止服务或删除其他资料。项目没有由任务完成自动触发的归档路径。

没有取消句柄；用户离开页面不会取消已发请求。失败不改变已存数据；响应丢失可能已提交，按原 ID 重读，不盲目创建第二个项目或重发写入。当前 Mock 只在内存保存，真实客户端持久化到 SQLite。

## 6. 状态与 UI 对应行为

| 状态／事件 | 核心结果 | UI 行为 |
| --- | --- | --- |
| 首次加载／无项目 | 成功空列表 | 提供创建入口，不显示错误 |
| 新建／修改草稿 | 尚未保存 | 保留草稿 ID 和基于哪个 revision 编辑，取消可丢弃 |
| 提交中 | 等待 | 防重复提交，以返回值确认保存 |
| active → archived | 新 Project | 从 active 查询移出，刷新任务查询，允许进入归档详情 |
| archived → active | 新 Project | 恢复 active 列表及符合原规则的任务，不调整日期 |
| 归档详情 | get 成功、status=archived | 明确显示归档状态，任务仍可操作；任务查询显式包含归档 |
| PROJECT_CONFLICT | 未提交 | 保留本地草稿、重读当前对象后让用户重新决定 |
| CORE_UNAVAILABLE／存储失败 | 未提交 | 展示可恢复错误，避免将本地预览当成成功 |
| OUTCOME_UNKNOWN | 结果未确认 | 保留原 ID／意图，恢复后查询状态与版本 |

卸载时取消订阅并忽略旧查询结果。UI 可预览归档后的列表变化，但必须能够失败回滚；本接口不规定对话框、动效或导航布局。

## 7. 事件与流

projects.subscribe(listener) 返回取消函数，载荷为 { type: 'project.changed', projectId, revision, reason: 'created' | 'updated' | 'archived' | 'restored' }。只在实际提交变更后发送；归档不会逐条发送任务变更事件。

UI 的项目、全局清单、Inbox 和日常任务视图需要订阅此事件并重新查询。事件是失效提示，不是项目快照或持久化历史。订阅没有初始数据／回放，先订阅再查询，重新进入或恢复连接时重查。活跃连接按提交顺序传递，不依赖事件与 await 的先后。监听函数抛错不改变已提交结果，取消订阅后停止该订阅的通知。

## 8. 错误与恢复

| code | 结构化信息 | 恢复 |
| --- | --- | --- |
| VALIDATION_ERROR | issues: { field, message }[] | 修正草稿中的字段或空 changes |
| PROJECT_NOT_FOUND | projectId | 刷新项目列表；不自动创建同 ID 替代 |
| PROJECT_ALREADY_EXISTS | projectId | 读取原 ID，确认是否为先前创建结果 |
| PROJECT_CONFLICT | projectId、expectedRevision、currentRevision | 保留意图，重读后重新决定 |
| STORAGE_UNAVAILABLE | 锁、确认回滚、修订上限 | 未写入；排除原因后再试，上限不能靠重试解决 |
| CORE_UNAVAILABLE | 核心尚未接收写操作或只读调用失败 | 恢复后重查 |
| OUTCOME_UNKNOWN | writeOutcome=unknown | 写入可能已提交；按原 ID 和版本重查，不盲目重放 |

其余错误的 writeOutcome 均为 not_committed。message 供展示，不能作为业务分支条件。不返回“项目已完成”或“已归档不可编辑”等错误，因为没有这类限制。

## 9. 调用示例与 Mock 场景

~~~ts
import { createMockWorkspaceClient } from './src/mocks/workspace';
import { newProjectId } from './src/contracts/organization';
const { projects } = createMockWorkspaceClient();
const off = projects.subscribe(() => { void projects.list().then(console.log); });
const created = await projects.create({ id: newProjectId(), name: '下一段学习计划' });
if (created.ok) {
  const archived = await projects.setArchived({ id: created.value.id, expectedRevision: created.value.revision, archived: true });
  if (archived.ok) await projects.setArchived({ id: archived.value.id, expectedRevision: archived.value.revision, archived: false });
}
off();
~~~

Electron 用 window.reiPanel.projects 替换 Mock。完整跨项目／清单示例运行 npm run example:organization；实际桌面脚本运行 npm run test:desktop。示例只使用内存，桌面自动测试使用隔离目录。

| 场景 | 夹具或操作 |
| --- | --- |
| 空项目 | createMockWorkspaceClient() |
| 未归档学习项目、已归档旅行项目 | sampleOrganization() |
| 默认分类 | create 省略 category，返回 other |
| 加载或提交中 | latencyMs=800 |
| 存储／核心不可用 | failure=STORAGE_UNAVAILABLE 或 CORE_UNAVAILABLE |
| 冲突 | update 后继续使用旧 revision 归档 |
| 归档任务可编辑 | 归档后通过同一 Mock 的 tasks 读取、修改、完成、整理 |

Mock 的所有页面应共享同一个实例；不要为项目页和任务页分别初始化独立存储。重新构造即清理内存，不会修改真实数据库或项目文件。

## 10. 跨模块影响

[F-T02](todo-organization.md)使用项目 ID 维护归属，归档过滤读取本接口的项目状态。项目分类改变不会移动任务或清单。归档只改变查询可见性，不冻结任务或把它们改成已完成。

今日全部隐藏、日历默认隐藏并可切换的需求已经确认，但这两个聚合模块尚未实现；本轮仅完成普通任务查询的默认排除和显式包含。项目统计、里程碑及资料已通过各自客户端交付；归档项目仍可编辑、增删资料和里程碑。env 和服务仍未交付。

## 11. 验证与验收

| 用例／需求 | 实际结果 |
| --- | --- |
| 广义项目、固定单选分类及默认其他（R1 至 R4、R23） | 校验、默认值、筛选及修改测试通过 |
| 手动归档／恢复（R5 至 R9） | 无自动归档；任务原值不变；查询隐藏／恢复、归档时间幂等通过 |
| 归档后任务可操作（R22） | 编辑、完成、恢复、移入移出清单通过 |
| 输入与并发 | 旧 revision、重复 ID、空名称／changes、非法分类及未知字段拒绝通过 |
| 事件与持久化 | 真实 Worker、开发／打包双窗口双进程通过；取消订阅有效 |
| 响应丢失 | 项目提交后超时／崩溃／损坏响应均为 OUTCOME_UNKNOWN，原 ID 可恢复 |
| 正式 UI／性能 | 未验收，不由上述核心结果推断已完成 |

类型检查、95 项核心测试、13 项任务契约回归及本机 arm64 桌面验证证据见[最新报告](../task-recurrence-core.md)。

## 12. 已知限制与变更记录

项目 ID 稳定且不可复用。本轮无项目删除／批量操作、项目层级或成员权限体系；归档不代表外部文件、服务等已实现生命周期管理。未验证其他架构、签名分发和大数据性能。

| 日期／版本 | 变化 | UI／迁移影响 |
| --- | --- | --- |
| 2026-10-19 / Organization 0.1.0、应用 0.0.3 | 项目创建、查询、基本信息、分类、归档与恢复 | 新 projects 客户端及事件；所有任务视图接入项目变更刷新；schema 2 新增 projects |

子任务在 Tasks 0.3.0 中已接入，归档详情内仍可编辑／完成／排序，子任务可见性和项目归属跟随父任务，见 [F-T03](todo-subtasks.md)。项目本身的 0.1.0 契约未变。
| 2026-10-19 / 应用 0.0.5、Tasks 0.4.0 | 归档重复任务保持规则与撤销快照，仍可编辑与完成；推进后可见性仍由项目决定 | 项目自身契约保持 0.1.0；重复行为见 [F-T05](todo-recurrence.md) |
