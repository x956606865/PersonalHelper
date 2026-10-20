# F-E03 env 单套／多套应用与冲突选择

更新日期：2026-10-21。

## 1. 交付状态与入口

| 项目 | 内容 |
| --- | --- |
| 文档／核心状态 | 核心可联调；合并、准备、文件发布、持久收据、Mock 和 IPC 已实现 |
| UI 状态 | 正式选择排序、冲突选择、覆盖确认和应用反馈未实现 |
| 契约／版本 | [Env 0.1.0](../../../src/contracts/env.ts)，应用 0.0.14，schema 12 |
| 对应需求 | [ENV-R1、R5、R6、R7、R8、R9、R10、R11、R12](../../modules/env.md) |
| 核心代码 | [合并](../../../src/core/env-merge.ts)、[协调器](../../../src/core/env-coordinator.ts)、[文件发布](../../../src/core/env-files.ts)、[持久收据](../../../src/core/env-store.ts) |
| 公共类型／入口 | `EnvClient/EnvPreparation/EnvOperation/EnvChoice/EnvPreferences`；tasks 模式 `window.reiPanel.env` |
| Mock／示例 | [共享工作区](../../../src/mocks/workspace.ts)、[Env Mock](../../../src/mocks/env.ts)、[客户端完整流程](../../../src/examples/env-client.ts)，`npm run example:env` |
| 分工／最近验证 | Codex 交付核心与示例，正式 UI 后续实施；2026-10-21 核心及双窗口／重启验证通过，见[报告](../env-core.md)与[证据](../evidence/env-2026-10-21.json) |

## 2. 功能目的与范围

用户选择同一目标的一套或多套配置，按显式顺序生成完整目标文件。未包含的旧变量不会保留；首次备份不改变。单套使用完整原文，多套按解析后的赋值来源解决重名，保留其余源片段。选择顺序由本次请求 `configs` 数组决定，配置列表的 ID 排序不代表合并顺序。

完整流程：订阅并读取目标、配置、全局偏好 → 选择和排序 → `prepareApply` → 处理冲突／外部覆盖确认 → 重新准备 → 仅在 `ready:true` 时生成一次 operationId 并 `commit` → 展示结果、读回 → 未知结果用 `getOperation` 查询。取消准备或离开页面不会写目标；已经发出的 commit 无取消接口。

默认同名变量要求来源选择，即使两个值相同。全局 `laterWins` 默认为 false；启用后按数组靠后的配置取值，同一配置重复 key 按最后 occurrence 生效。没有命名组合、自动应用、后台重试或服务重启。

## 3. 数据对象与字段

输入严格校验未知字段；ID 均为小写 UUID v4，revision 为正安全整数，无隐式默认或 null。可省略字段只限 `overwriteObservationRevision`。数组 configs 至少一项、ID 唯一，choices 必须显式提供，可为 `[]`。

| 对象／字段 | 类型与默认／可空 | 含义 |
| --- | --- | --- |
| 配置引用 | `{id:string,revision:number}` | 当前已保存配置；必须同目标，顺序即合并顺序 |
| `EnvPreferences` | `{laterWins:boolean,revision:number}`；初始 false／1 | 工作区全局偏好，所有项目共享 |
| `EnvChoice` | `{key:string,configId:string,revision:number,occurrenceId:string}` | 选中本次冲突返回的来源；不能提交值字符串或手工拼 occurrence |
| `EnvConflict` | `{key:string,sources:Array<{configId,revision,occurrenceId}>}` | 至少两个来源；每个配置只贡献该 key 的最后赋值 |
| `EnvPreparation` 身份 | `{id,targetId,kind:'apply'|'restore'}` | 临时准备 ID，非持久收据；本功能 kind apply |
| `text` | string 或 null | 完整预览；未解决冲突时 null，空字符串仍是可写内容 |
| `conflicts/diagnostics` | 数组，可为空 | 冲突来源及[语法诊断](env-editing.md)；解决后 conflicts 仍可列出，不以数组空作为 ready 判断 |
| `ready/requiresOverwrite` | boolean | ready 保证 text 非 null 且无需覆盖确认；requiresOverwrite 表示此次外部状态尚未明确确认 |
| `observationRevision/snapshot` | 正安全整数／EnvSnapshot | 准备时实际读取的目标基准；快照字段见[目标](env-targets.md) |
| `metadataNotice` | 固定 `'Replaces inode; preserves rwx only, not ACLs or extended attributes.'` | UI 说明替换 inode，仅保留 rwx，不保留 ACL／扩展属性 |
| `EnvOperation` 身份 | `{id,targetId,preparationId,kind}` | id 就是调用前保存的 operationId，跨重启查询 |
| `outcome` | `'pending'|'committed'|'not_committed'|'unknown'` | 历史操作结果；`ok:true` 本身不代表 committed |
| `changed` | committed 时 boolean；其余必须 null | false 表示确认内容已相同而没有替换文件；不是失败 |
| `current` | `'matchesIntended'|'matchesBefore'|'different'|'missing'|'unavailable'` | 查询时当前文件与意图／前态的关系，独立于历史 outcome |

没有日期、时区、分页或命名组合字段。原文和文件均无公开大小限制参数；不要将正文、冲突值或 preparation.text 写入日志。

## 4. 查询能力

```ts
getTarget(input: { targetId: string }): Promise<Result<EnvTarget>>
listConfigs(input: { targetId: string }): Promise<Result<EnvConfig[]>>
getPreferences(): Promise<Result<EnvPreferences>>
getOperation(input: { operationId: string }): Promise<Result<EnvOperation>>
```

目标和配置查询见[目标](env-targets.md)／[编辑](env-editing.md)。配置数组完整无分页，可为空；无可选配置时禁止准备。偏好总有一个全局对象，不是项目设置。项目归档不改变这些查询的身份或顺序。

`getOperation` 必须使用保留的原 ID；不存在返回 `ENV_NOT_FOUND`，不代表自动允许重发。它读取持久收据，重读当前目标，并可能清理有归属校验的操作临时文件、更新观察元数据；它不会写目标或重做 commit。current 每次查询可变化，outcome 不因字节恰好相同被升级为 committed。

```ts
const preferences = await env.getPreferences();
const receipt = await env.getOperation({ operationId });
if (receipt.ok && receipt.value.outcome === 'unknown') {
  // 显示历史结果未知及 current；继续提供查询，不自动重新应用。
}
```

## 5. 操作能力

```ts
setPreferences(input: { expectedRevision: number; laterWins: boolean }): Promise<Result<EnvPreferences>>
prepareApply(input: {
  targetId: string;
  configs: Array<{ id: string; revision: number }>;
  preferenceRevision: number;
  choices: Array<{ key: string; configId: string; revision: number; occurrenceId: string }>;
  overwriteObservationRevision?: number;
}): Promise<Result<EnvPreparation>>
commit(input: { operationId: string; preparationId: string }): Promise<Result<EnvOperation>>
```

| 操作／阶段 | 行为 |
| --- | --- |
| 保存偏好 | expectedRevision 匹配后全局保存并增修订；相同值成功 no-op，不发事件；旧版本仍冲突。保存后重新查询／准备 |
| 准备前置 | 目标 ready、当前可读取或 missing；配置和偏好 revision 匹配。准备会实际观察文件，更新元数据，但不替换文件 |
| 单套 | 完整使用原文，choices 必须空；可携带 error 语法诊断仍 ready，因为单套不解析重写 |
| 多套 | 任一 error 诊断拒绝。默认每个跨配置同名 key 选择一个准确来源；选择重复／无关／过期来源拒绝；缺选择成功返回 text null |
| 后者覆盖 | laterWins true 时 choices 必须空；依显式配置顺序取最后来源 |
| 合并格式 | 移除未获选赋值完整片段；保留独立注释和空行。后续配置开头 BOM 去除；连接需要换行时使用第一配置换行样式 |
| 外部覆盖 | requiresOverwrite true 时由用户确认本次观察版本，再传 overwriteObservationRevision 重新准备；旧确认返回 ENV_OBSERVATION_STALE |
| 准备有效性 | 同目标每次准备替换先前准备；无固定秒数 TTL。重启、配置／目标／偏好修订变化或文件快照变化使其无效；不能跨目标复用 |
| 提交 | 开始前再读目标、比对目标及偏好修订和完整快照；持久记录意图后写同目录临时文件、同步、再次核对、rename、同步、写后核验及完成收据 |
| 文件结果 | 完整替换，不保留旧变量；已有目标仅保留 rwx，新建为 0600。字节已相同则核对快照后 committed/changed false；也生成收据并发 applied 事件 |
| 重复调用 | 同 operationId＋同 preparationId 返回已有收据并刷新 current，不再发布文件；相同 operationId 绑定另一准备返回 ENV_OPERATION_MISMATCH；同准备换新 ID 在消费后过期 |
| 取消／失败 | 准备可丢弃；commit 发出后不可取消。发布前已知失败 not_committed；发布开始后无法确认则 unknown，不能自动重试 |

所有 Env 操作串行进入协调队列；文件 I/O 不占用长 SQLite 事务。双窗口必须各自核对准备，另一窗口修改会使旧准备失效。非协作外部进程仍可能在最后核对到 rename 之间写入；不能把快照校验描述为跨进程锁。

## 6. 状态与 UI 对应行为

| 当前状态／核心结果 | UI 状态与动作 |
| --- | --- |
| 加载／配置为空 | 先取得完整快照；空列表提供创建配置 |
| 选择及排序草稿 | 可本地预览；变动选择清空旧冲突选择并重新准备 |
| `ok:true, ready:false, text:null` | 显示冲突来源选择，不当作存储错误 |
| requiresOverwrite | 显示当前文件状态、确认本次覆盖；不自动代填确认版本 |
| ready | 显示完整预览和元数据保留限制；仅本次有效准备可提交 |
| submitting | 在发出前保存 operationId/preparationId/targetId；禁用双击，离开页面不回滚 |
| committed | 显示成功；changed false 可显示“内容已一致”；随后刷新，刷新失败单独显示 |
| not_committed | 显示未提交；重新查询并准备后才开始新动作 |
| unknown／pending | 保留未知／处理中事实；按原 operationId 查询，不能仅比较正文推断成功 |
| 事件或刷新发现基准变化 | 准备失效；保留展示用于解释，禁止提交旧预览 |

示例 `createEnvExample` 对相关目标事件和全局 preferences 保守失效；其 phase ready 只说明准备请求返回，仍必须检查 `preparation.value.ready`。收到 applied 事件可能早于 commit 回复；示例保持 submitting／已知 saved／unknown，不让刷新覆盖操作事实。换目标时以独立 receipt 保存原动作，旧回复不覆盖新页面。dispose 只清理 UI 订阅，正式 UI 应在需要跨页面／重启恢复时保留收据 ID。

提交后 A → B → A 返回原目标时，迟到回复按 targetId＋operationId 更新仍显示该动作的页面。`queryOperation()` 可核对正在提交或未知的动作；成功查询得到的 committed／not_committed 随收据保存，之后切换目标或查询失败不会使已确认结果退回 unknown。原写回复与最新查询回复仍分别保留。

## 7. 事件与流

`env.subscribe(listener)` 返回取消函数，载荷为 `EnvChanged`。`applied` 在完成收据事务后发出，含目标 ID 和目标 revision；无正文、变量、日志或 operationId。`preferences` 的 targetId 为 null、revision 为全局偏好修订。`config/imported/ignored/observation/registered/restored` 同样可能使当前准备失效。

先订阅再读快照。没有回放、全局序号或“事件一定晚于回复”的保证；不能用一次 applied 事件代替自己的操作收据。合并重复刷新，用代次忽略迟到结果；前台、重新进入和漏事件后主动查询。unsubscribe 不取消 commit 或核心观察。

## 8. 错误与恢复

| code／结果 | 条件与副作用 | 恢复 |
| --- | --- | --- |
| VALIDATION_ERROR | 数组、来源选择、未知字段或多套语法不合法；issues | 修正并重新准备；单套不允许传 choices |
| ENV_CONFLICT | 配置／偏好版本或目标归属不匹配 | 重读配置与全局偏好，再选择 |
| ENV_PREPARATION_STALE | 准备不 ready、被替换／消费、重启丢失或基准已变 | 重读并重新准备，不复用旧确认 |
| ENV_OBSERVATION_STALE | 覆盖确认观察版本已过期 | observe 展示新状态，再由用户决定 |
| ENV_NOT_FOUND | 配置、目标或收据不存在 | 重查关联对象；缺收据不自动重发 |
| ENV_OPERATION_MISMATCH | operationId 已绑定别的准备 | 保留原收据，查清 ID 归属 |
| FILE_CHANGED／ENV_PATH_CHANGED | 文件／父目录在核对时变化，已知发布前拒绝 | 刷新目标，重新准备 |
| FILE_UNAVAILABLE／ENV_PATH_UNSUPPORTED／ENV_ENCODING | 权限、文件类型、编码等不支持 | 修复后重新观察 |
| FILE_OPERATION_FAILED／STORAGE_UNAVAILABLE | 发布前故障通常 not_committed；具体以 writeOutcome 为准 | 查询原收据和目标，不猜测副作用 |
| OUTCOME_UNKNOWN | 带 operationId，writeOutcome unknown；发布可能发生或回复不可信 | getOperation，保留 unknown，不自动 commit |
| `ok:true,outcome:'unknown'` | 收据明确记为未知 | current 仅说明现在，不将 matchesIntended 当历史成功 |

客户端验证返回 ID、准备 ID 和严格结构，不可信写回复按未知处理。错误按 code／writeOutcome，不按 message。恢复启动把发布前 pending 判为 not_committed、发布阶段 pending 判为 unknown；从不重新发布目标，已持久化 unknown 不因当前不同而改为未提交。

## 9. 调用示例与 Mock 场景

以下函数是可运行 TypeScript，env 和 targetId 由[目标示例](env-targets.md#9-调用示例与-mock-场景)提供。示例选择第一冲突来源仅用于合成演示；正式 UI 应从用户选择构造 choices，并在返回 confirmation 分支时展示覆盖确认。

```ts
import type { EnvClient } from '../../../src/contracts/env';
import { newTaskId } from '../../../src/contracts/result';

export async function applyExample(env: EnvClient, targetId: string, overwriteObservationRevision?: number) {
  const configs = await env.listConfigs({ targetId });
  if (!configs.ok || configs.value.length === 0) return { configs };
  const preferences = await env.getPreferences();
  if (!preferences.ok) return { preferences };
  const input = {
    targetId, configs: configs.value.map(({ id, revision }) => ({ id, revision })),
    preferenceRevision: preferences.value.revision,
    ...(overwriteObservationRevision === undefined ? {} : { overwriteObservationRevision }),
  };
  let preparation = await env.prepareApply({ ...input, choices: [] });
  if (!preparation.ok) return { preparation };
  if (!preferences.value.laterWins && preparation.value.conflicts.length) {
    const choices = preparation.value.conflicts.map(conflict => ({ key: conflict.key, ...conflict.sources[0]! }));
    preparation = await env.prepareApply({ ...input, choices });
  }
  if (!preparation.ok || !preparation.value.ready) return { preparation };
  const operationId = newTaskId(); // 在请求前交给页面的收据存储。
  const write = await env.commit({ operationId, preparationId: preparation.value.id });
  const query = await env.getOperation({ operationId }); // 只查询，绝不重发 commit。
  return { operationId, write, query };
}
```

完整选择、取消、订阅、双击复用、收据恢复、外部导入和恢复流程见[客户端示例](../../../src/examples/env-client.ts)，`npm run example:env`。共享 Mock 使用 `createMockWorkspaceClient({env:{files,selections}})`；独立 Mock 使用 `createMockEnvWorkspace({getProject,files,selections})` 后 `.createClient()`，可用 `setFile` 模拟外部状态。

| 场景 | 夹具／切换 | 期望 |
| --- | --- | --- |
| 同名含相同值 | 两配置同 key，laterWins false | sources 冲突，必须按身份选来源 |
| 全局后者覆盖 | setPreferences({expectedRevision,laterWins:true}) | 所有项目生效，choices 空，排序后者获选 |
| 缺文件／完整替换 | Mock missing；旧文件含未选变量 | 创建 0600；旧变量消失，首次备份不变 |
| 无变化应用 | 意图字节与当前相同 | committed、changed false，持久收据仍存在 |
| 外部改变／忽略后覆盖 | setFile → observe → ignoreObserved | 仍 requiresOverwrite，旧确认失效 |
| 写后丢回复／崩溃 | [集成](../../../tests/env-integration.test.ts)、[恢复](../../../tests/env-recovery.test.ts)、[客户端流程](../../../tests/env-client-flow.test.ts) | 查询原 ID，不重放；unknown 可长期保留 |

Mock 不模拟真实磁盘崩溃和系统权限；全局 workspace latencyMs/failure 不注入 Env。合成正文不进入日志，页面卸载调用示例 dispose 或订阅取消函数。

## 10. 跨模块影响

应用更新目标已接受快照、观察版本和目标修订，通知其他窗口重查；不改所选配置、原始备份、Projects 或任务。外部应用进程是否重新读取 `.env` 由其自身决定，Env 不启动或重启服务。[恢复](env-restore.md)共用写入和收据协议，[外部变化](env-external-changes.md)定义导入／忽略和覆盖确认。

## 11. 验证与验收

| 用例 | 需求 | 实际验证 |
| --- | --- | --- |
| 单套原文、完整替换及空内容 | ENV-R1、R5、R12 | [应用测试](../../../tests/env-apply.test.ts)通过 |
| 多套、同值冲突、来源选择及排序 | ENV-R6、R7、R10 | [合并测试](../../../tests/env-merge.test.ts)、[parity](../../../tests/env-parity.test.ts)通过 |
| 全局偏好与旧准备过期 | ENV-R8、R9 | 存储／Mock／IPC 验证通过 |
| 不提供命名组合 | ENV-R11 | 公共契约与客户端无组合保存接口；文档静态核对 |
| unknown、崩溃、不重放、重复 ID | 跨项安全约定 | 集成／恢复测试和桌面持久 unknown/different 证据通过 |
| 双窗口与应用后重启 | ENV-R1、R12 | 开发和打包各双窗口两次启动；精确记录见报告 |

整体 typecheck、contracts、core 与 schema runner 的实际结果见[报告](../env-core.md)。本次文档只做结构／链接／签名检查；正式 UI 排序、确认、键盘及动效未验收。

## 12. 已知限制与变更记录

替换 inode 仅保留普通 rwx，不保留 ACL／扩展属性；没有跨进程文件锁，最后核对与 rename 间仍存在外部写入竞态。准备不持久化，无固定 TTL；收据可持久查询。没有自动重试、历史回滚、组合保存或批量跨目标应用。

| 日期／版本 | 变化 | UI 影响／迁移 |
| --- | --- | --- |
| 2026-10-21／Env 0.1.0 | 新增显式合并来源、全局偏好、准备／提交／持久收据 | 保存 operationId，按 outcome 与 current 分别展示；schema 12 自动迁移 |
