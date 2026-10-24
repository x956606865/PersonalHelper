# F-S01 服务配置、自定义操作与运行目录

更新日期：2026-10-21。

## 1. 交付状态与入口

| 项目 | 内容 |
| --- | --- |
| 文档／核心状态 | 核心可联调：契约、SQLite schema 13、Worker、主进程 IPC、共享 Mock 已实现 |
| UI 状态 | 正式服务配置页面未实现；当前项目页只有占位说明 |
| 契约／版本 | [Services 0.1.0](../../../src/contracts/services.ts)，应用 0.0.15，schema 13 |
| 对应需求 | [SERVICE-R1、R2、R6、R7、R15—R17、R19—R21](../../modules/services.md) |
| 核心代码 | [ServiceStore](../../../src/core/service-store.ts)、[0013-services.sql](../../../src/core/schema/0013-services.sql)、[ServicesHost](../../../src/main/services-host.ts)、[wire](../../../src/contracts/services-wire.ts) |
| 公共类型／入口 | `ServicesClient`、`ServiceDefinition`、`ServiceAction`；tasks 模式 `window.reiPanel.services` |
| Mock／示例 | [共享工作区](../../../src/mocks/workspace.ts) 的 `services`、[服务 Mock](../../../src/mocks/services.ts)、[客户端流程](../../../src/examples/services-client.ts)，`npm run example:services` |
| 分工／最近验证 | Codex 交付核心与示例，正式 UI 后续实施；2026-10-21 验证见[交付报告](../services-core.md) |

## 2. 功能目的与范围

用户在项目内登记本机服务：名称、启动命令、可选停止命令、运行目录、要检查的端口和若干自定义操作按钮。服务只属于一个项目（SERVICE-R15），没有全局服务，也不能跨项目共用。配置保存后才能启动；运行中修改配置在下次启动时生效（SERVICE-R20）。

完整流程：`list({projectId})` → 用户点“选择目录” → `chooseDirectory()` 打开原生对话框，返回一次性 `selectionId` 与展示用路径 → `create({..., directorySelectionId})` → 订阅 `services.changed` 更新列表。修改目录时同样先选择，再在 `update.changes.directorySelectionId` 中提交。取消对话框返回 `canceled:true`，不产生令牌，不影响已有配置。

不包含：命令模板、env 注入（SERVICE-R19，命令自己读取 env 模块写入的文件）、按钮图标或分组、跨项目复制。界面不能提交运行目录路径或临时命令字符串（SERVICE-R21）。

## 3. 数据对象与字段

所有输入是严格对象，未知字段报 `VALIDATION_ERROR`。ID 为小写 UUID v4，由 UI 在创建草稿时生成一次并在重试中保留。

**`ServiceDefinition`（查询与写操作返回）**

| 字段 | 类型 | 可空 | 含义与约束 |
| --- | --- | --- | --- |
| `id` | string | 否 | 服务 ID |
| `projectId` | string | 否 | 所属项目，创建后不可修改 |
| `name` | string | 否 | 去除两端空白后 1—80 字符；同项目不要求唯一 |
| `startCommand` | string | 否 | 1—8000 字符，不能全为空白，不能含 NUL；原样交给 shell，不做模板展开 |
| `stopCommand` | string \| null | 是 | 同上；null 表示只用信号停止 |
| `directory` | string | 否 | 本机绝对路径，只读展示；来自目录选择令牌 |
| `ports` | number[] | 否，可为 `[]` | 1—65535 整数，最多 16 个，不重复；顺序保留 |
| `actions` | `ServiceAction[]` | 否，可为 `[]` | 最多 32 个，顺序即按钮顺序 |
| `position` | number | 否 | 项目内排序，0 起 |
| `revision` | number | 否 | 正整数；每次实际修改或排序加一 |

**`ServiceAction`**：`{ id, name, command }`，名称与命令约束同上。操作 ID 全局唯一，不能复用其他服务的操作 ID。

**创建输入** `create`：`{ id, projectId, name, startCommand, stopCommand, directorySelectionId, ports, actions }`，全部必填（`stopCommand` 可为 null）。

**修改输入** `update`：`{ id, expectedRevision, changes }`。`changes` 至少一项；省略字段表示不变，`stopCommand: null` 表示清除停止命令。`actions` 是完整替换：保留的 ID 视为同一操作（改名、改命令、调整顺序），缺少的 ID 视为删除。目录用 `directorySelectionId` 修改。

**删除** `delete({ id, expectedRevision })`；**排序** `reorder({ projectId, services: [{ id, expectedRevision }] })`，必须列出项目内全部服务。

## 4. 查询能力

- `list({ projectId })` → `Result<ServiceDefinition[]>`，按 `position` 再按 ID 排序；没有服务返回 `[]`；项目不存在返回 `PROJECT_NOT_FOUND`。归档项目照常返回其服务（SERVICE-R16）。只读，无副作用。
- `getRuntime({ projectId })` 返回同一顺序的运行态，见 [F-S02](service-execution.md)。
- 新鲜度：每次调用读取数据库；另一窗口的修改通过 `services.changed` 通知后重新 `list`。

## 5. 操作能力

| 项目 | `chooseDirectory` | `create` | `update` | `delete` | `reorder` |
| --- | --- | --- | --- | --- | --- |
| 前置条件 | 窗口存活 | 项目存在；令牌属于本窗口 | 服务存在、revision 一致 | 同左；无运行实例和遗留记录 | 列出全部服务及当前 revision |
| 校验 | 非绝对路径视为取消 | 字段约束、ID 未被占用、操作 ID 不属于其他服务 | 同创建；删除仍有运行记录的操作会被拒绝 | — | 成员或 revision 不符整体拒绝 |
| 成功含义 | 得到一次性令牌，未写库 | 事务已保存，revision 1 | 事务已保存；无变化时原样返回、revision 不变 | 定义与其操作已删除 | 全部服务 position 更新，各 revision 加一 |
| 副作用 | 同窗口旧令牌作废 | 令牌被消耗；广播 `created` | 令牌被消耗；广播 `updated` | 广播 `deleted` | 广播 `reordered`（`serviceId:null`） |
| 重复调用 | 每次新令牌 | 同 ID 再建返回 `SERVICE_ALREADY_EXISTS`，按 ID `list` 核对 | 旧 revision 返回 `SERVICE_CONFLICT` | 第二次 `SERVICE_NOT_FOUND` | 第二次因 revision 变化返回冲突 |
| 并发／过期 | 窗口关闭令牌失效 | — | 以 revision 保护 | 同左 | 同左 |
| 失败 | `FILE_UNAVAILABLE` | `SELECTION_EXPIRED` 时重新选择 | 冲突时重读并合并草稿 | `SERVICE_BUSY` 时先停止 | 冲突时重读后重排 |
| 取消 | 对话框可取消 | 无 | 无 | 无 | 无 |

`OUTCOME_UNKNOWN` 只在 IPC 中断时出现：按原服务 ID 重新 `list` 核对，不要重发创建。

## 6. 状态与 UI 对应行为

| 当前状态 | 触发／核心结果 | 新状态 | UI 行为 |
| --- | --- | --- | --- |
| 空列表 | `list` 返回 `[]` | 空 | 显示新建入口 |
| 编辑草稿 | 选择目录 | 草稿持有令牌 | 显示返回的 `displayPath`；令牌只在本窗口、一次有效 |
| 提交中 | `create`／`update` | 已保存 | 等待真实结果，不做乐观更新 |
| 已保存 | 另一窗口修改 | 过期草稿 | 收到 `services.changed` 后提示并重读 |
| 运行中 | 修改配置 | 已保存，下次启动生效 | 提示“重启后生效” |
| 运行中／有遗留 | 删除服务或删掉正在运行的操作 | `SERVICE_BUSY` | 提示先停止，见 [F-S02](service-execution.md) |
| 项目已归档 | 查看配置 | 可编辑，不能启动 | 隐藏或禁用启动按钮 |

## 7. 事件与流

| 事件 | 触发时机 | 载荷 | 订阅与取消 |
| --- | --- | --- | --- |
| `services.changed` | 定义事务提交后 | `{ type, projectId, serviceId \| null, reason: created/updated/deleted/reordered }`，不含命令内容 | `services.subscribe(listener)` 返回取消函数；与 `services.runtime` 共用同一订阅 |

事件只是失效提示，收到后重新 `list`。漏事件时在页面重新进入、窗口重新聚焦时 `list` 一次即可恢复。

## 8. 错误与恢复

| 错误码 | 触发条件 | 结构化信息 | 副作用 | UI 处理 |
| --- | --- | --- | --- | --- |
| `VALIDATION_ERROR` | 字段越界、未知字段、操作 ID 属于其他服务 | `issues[].field/message` | 无 | 标出字段 |
| `PROJECT_NOT_FOUND` | 项目不存在 | `projectId` | 无 | 返回项目列表 |
| `SELECTION_EXPIRED` | 令牌不存在、已用过或属于其他窗口 | — | 无 | 重新选择目录 |
| `FILE_UNAVAILABLE` | 对话框无法打开 | — | 无 | 稍后重试 |
| `SERVICE_ALREADY_EXISTS` | 创建 ID 已存在 | `serviceId` | 无 | 读取现有服务 |
| `SERVICE_NOT_FOUND` | 服务已删除 | `serviceId` | 无 | 重读列表 |
| `SERVICE_CONFLICT` | revision 过期 | `serviceId/expectedRevision/currentRevision` | 无 | 重读后合并草稿 |
| `SERVICE_ORDER_CONFLICT` | 排序成员或 revision 不符 | `projectId` | 无 | 重读后重排 |
| `SERVICE_BUSY` | 删除仍运行的服务（`running`）或删掉运行中的操作（`action_running`） | `serviceId/reason` | 无 | 先停止 |
| `STORAGE_UNAVAILABLE` | 数据库不可用 | — | 无 | 稍后重试 |
| `OUTCOME_UNKNOWN`／`CORE_UNAVAILABLE` | IPC 中断（写／读） | — | 写操作可能已提交 | 重读核对，不自动重发 |

## 9. 调用示例与 Mock 场景

可运行示例见 [services-client.ts](../../../src/examples/services-client.ts) 的 `runServicesExample`，`npm run example:services` 使用共享 Mock 执行：

```ts
const selection = await client.chooseDirectory();
if (!selection.ok || selection.value.canceled) return;
const created = await client.create({ id: draftId, projectId, name: 'API', startCommand: 'npm run dev',
  stopCommand: null, directorySelectionId: selection.value.selectionId!, ports: [3000],
  actions: [{ id: actionDraftId, name: '构建', command: 'npm run build' }] });
if (!created.ok && created.error.code === 'SELECTION_EXPIRED') { /* 重新选择目录 */ }
```

| 场景 | 夹具／切换方式 | 结果 |
| --- | --- | --- |
| 选择目录 | `createMockWorkspaceClient({ services: { directories: ['/synthetic/project'] } })` | 依次返回队列中的路径，空队列或 null 表示取消 |
| 预置服务 | `services.initialServices` | 无需走创建流程 |
| 归档项目 | 通过 `projects.setArchived` 归档 | 启动返回 `SERVICE_PROJECT_ARCHIVED` |

Mock 的目录只是字符串，不访问文件系统。

## 10. 跨模块影响

服务依附项目，项目归档不删除服务（SERVICE-R16）。运行态、端口和日志分别见 [F-S02](service-execution.md)、[F-S03](service-status.md)、[F-S04](service-logs.md)。env 模块只负责写目标文件，服务启动时不读取 env 配置（SERVICE-R19）。

## 11. 验证与验收

| 用例 | 需求 | 结果 |
| --- | --- | --- |
| 字段上限、UI 不能传路径或命令 | SERVICE-R17、R21 | 通过：`tests/services-contracts.test.ts` |
| CRUD、revision 冲突、无变化不升版本、操作 ID 归属、排序冲突、事件 | SERVICE-R15、R20 | 通过：`tests/service-store.test.ts` |
| schema 12→13 升级与回滚、SQL 约束 | — | 通过：`tests/service-schema.test.ts` |
| 目录令牌绑定窗口、单次有效、拒绝相对路径 | SERVICE-R17 | 通过：`tests/services-host.test.ts` |
| Mock 与真实 host 同一场景结果一致 | — | 通过：`tests/services-host.test.ts` |

## 12. 已知限制与变更记录

- 运行目录在启动时检查是否存在，配置时不检查；目录被移走后启动返回 `start_failed`。
- 没有“复制服务”或批量导入。

| 日期／版本 | 变化 | 对 UI 的影响 |
| --- | --- | --- |
| 2026-10-21 / Services 0.1.0 | 首次交付 | 新接口 |
| 2026-10-24 / Services 0.2.0、schema 17 | 定义新增 `kind`、`statusCommand`、`environment`（创建时有默认值）；`create` 的 `directorySelectionId: null` 表示项目目录；新增 `checkStatus`；运行时新增 `background`；命令改为非交互执行，环境来自登录 shell。见 [服务页优化](../../../ai-wiki/mini-plans/MINI-2026-10-24-service-background-env.md) | 后台服务、环境变量和项目目录默认值已接入服务页 |
