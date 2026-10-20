# F-E05 env 首次原始内容恢复

更新日期：2026-10-21。

## 1. 交付状态与入口

| 项目 | 内容 |
| --- | --- |
| 文档／核心状态 | 核心可联调；原始备份验证、恢复准备、发布、收据、Mock 和 IPC 已实现 |
| UI 状态 | 正式恢复入口、覆盖确认和恢复结果展示尚未实现 |
| 契约／版本 | [Env 0.1.0](../../../src/contracts/env.ts)，应用 0.0.14，schema 12 |
| 对应需求 | [ENV-R18](../../modules/env.md)，关联 ENV-R3、R19 |
| 核心代码 | [恢复协调器](../../../src/core/env-coordinator.ts)、[原始文件校验](../../../src/core/env-files.ts)、[收据存储](../../../src/core/env-store.ts) |
| 公共类型／入口 | `EnvClient/EnvPreparation/EnvOperation/EnvTarget`；tasks 模式 `window.reiPanel.env` |
| Mock／示例 | [Env Mock](../../../src/mocks/env.ts)、[完整客户端示例](../../../src/examples/env-client.ts)，`npm run example:env` |
| 分工／最近验证 | Codex 交付核心与示例，正式 UI 后续实施；2026-10-21 开发／打包场景均核对首次 BOM／CRLF 字节恢复，见[报告](../env-core.md)及[证据](../evidence/env-2026-10-21.json) |

## 2. 功能目的与范围

将选定目标完整恢复为首次接管时已备份的字节。恢复来源是不可变原始备份，不是当前“初始配置”、最新导入配置或上次应用结果。即使删光配置或编辑“初始配置”，首次备份仍独立存在。恢复不删除配置，不更换原始备份，也不提供多版本历史。

流程为订阅 → `getTarget` 检查 ready 与 original present → `prepareRestore` → 展示预览及元数据限制 → 如有外部变化，确认当前 observationRevision 后重新准备 → 保存一次 operationId 并 commit → 刷新／查询收据。取消预览不写文件；commit 发出后离开页面不会撤销。

首次登记缺文件的目标永久为 absent-at-registration，不能恢复成“无文件”，也不会后来补拍原始内容。当前文件后来删除且备份仍有效时，可以在确认当前观察状态后重新写出备份内容。当前不可用或父路径改变必须先处理，不能跳过检查覆盖。

## 3. 数据对象与字段

所有输入严格拒绝未知字段。ID 为小写 UUID v4，revision 为正安全整数。没有默认目标或配置选择；唯一可省略字段是 overwriteObservationRevision，省略表示没有授权覆盖任何外部变化，不接受 null。

| 对象／字段 | 类型／可空／默认 | 含义 |
| --- | --- | --- |
| `EnvTarget.original` | `{state:'present',digest:string,bytes:number}`／`{state:'absent-at-registration'}`／`{state:'pending'}` | digest 为 64 位小写 SHA-256；bytes 为字节数。只有 present 可准备恢复 |
| `initialization` | pending／ready／fault | 必须 ready；原始元数据 present 也不保证物理备份当前仍完好 |
| 准备输入 | `{targetId:string,overwriteObservationRevision?:number}` | 无 configIds、名称、正文或 preferenceRevision 输入 |
| `EnvPreparation` | `{id,targetId,kind:'restore',text:string|null,conflicts,diagnostics,ready,observationRevision,snapshot,requiresOverwrite,metadataNotice}` | 正常恢复 text 为原始文本，conflicts／diagnostics 为空；字段完整定义见[应用](env-apply.md#3-数据对象与字段) |
| `ready` | boolean | text 非 null 且本次不再需要覆盖确认；不能只看 kind 或预览正文 |
| `metadataNotice` | 固定英文字符串 | `Replaces inode; preserves rwx only, not ACLs or extended attributes.` |
| 提交输入 | `{operationId:string,preparationId:string}` | 操作 ID 发出前固定，与准备 ID 分开 |
| `EnvOperation` | `{id,targetId,preparationId,kind:'restore',outcome,changed,current}` | outcome 为 pending/committed/not_committed/unknown；committed 时 changed boolean，其余 null |
| `current` | matchesIntended／matchesBefore／different／missing／unavailable | 现在文件的状态关系，不改变历史 outcome |
| 事件 | `EnvChanged`，reason restored | targetId 和目标 revision，无正文、operationId 或备份路径 |

没有日期、时区、范围端点或附件字段。恢复按备份字节保留 BOM／CRLF 和末尾换行；没有文件大小参数或按变量部分恢复。

## 4. 查询能力

```ts
getTarget(input: { targetId: string }): Promise<Result<EnvTarget>>
getOperation(input: { operationId: string }): Promise<Result<EnvOperation>>
observe(input: { targetId: string }): Promise<Result<EnvObserved>>
```

`getTarget` 实际刷新当前文件并返回首次备份元数据；目标不存在是 ENV_NOT_FOUND，不是无备份。项目归档不删除目标或备份。恢复前无需 listConfigs，也不受配置列表为空影响。

没有公开读取原始备份路径或下载备份 API；`prepareRestore` 是获取恢复预览并验证备份的入口。`observe` 如需展示当前文件正文则显式调用，text null 与空文件分开。`getOperation` 是持久收据查询，会重新观察当前目标及清理受归属校验的临时文件，不重新恢复；完整语义见[应用](env-apply.md#4-查询能力)。

```ts
const target = await env.getTarget({ targetId });
const canPrepare = target.ok
  && target.value.initialization === 'ready'
  && target.value.original.state === 'present';
// canPrepare 只是入口条件；prepareRestore 仍需检查真实备份及当前目标。
```

## 5. 操作能力

```ts
prepareRestore(input: { targetId: string; overwriteObservationRevision?: number }): Promise<Result<EnvPreparation>>
commit(input: { operationId: string; preparationId: string }): Promise<Result<EnvOperation>>
```

| 项目 | 行为 |
| --- | --- |
| 准备前置 | ready 目标、原始记录 present、物理备份有效；当前目标可读或 missing |
| 备份校验 | 读取首次备份并核对字节数／摘要；缺失、损坏或非首次有效记录返回 ENV_ORIGINAL_UNAVAILABLE，不改写备份 |
| 覆盖确认 | 与应用相同：externalChange 且没有匹配本次观察版本时 requiresOverwrite true；忽略提示不算确认 |
| 准备失效 | 同目标后续准备替换旧准备；目标修订、全局偏好修订、文件快照变化或重启使旧准备失效。虽然恢复输入无偏好字段，核心仍捕获偏好基准 |
| 提交校验 | 重新观察、核对准备基准并再次验证原始备份；无自动降级到当前配置内容 |
| 成功 | 共用持久意图与同目录临时文件发布，完成收据为 committed；文件内容为首次字节，目标 accepted 更新，发 restored |
| 权限／元数据 | 已有目标保留恢复时当前 rwx，缺目标新建为 0600；不恢复首次文件 inode、ACL、xattr 或首次权限 |
| no-op | 当前字节已等于首次备份时核对后 committed、changed false；仍保存收据并发 restored |
| 重复 | 同 operationId／preparationId 返回已有结果和最新 current；换准备复用 ID 拒绝；不再次发布 |
| 取消与并发 | 预览可丢弃；发出的 commit 不可取消。所有 Env 操作串行，文件 I/O 不包在长数据库事务内；双窗口旧准备需重做 |
| 部分失败 | 发布前已知失败为 not_committed；发布阶段无法确认则 unknown。历史未知不能从当前字节相同推断成功 |

启动恢复只处理初始化记录、操作结果分类和安全临时文件清理；不自动重写目标。持久 unknown 保持未知，current 可以是 different。最后文件核对与 rename 间仍存在非协作外部写入竞态。

## 6. 状态与 UI 对应行为

| 状态／触发 | UI 行为 |
| --- | --- |
| 加载 | 先查询目标，不直接调用 commit |
| absent-at-registration／pending／fault | 恢复入口说明原因；不得把“恢复”实现为删除当前文件或重拍备份 |
| 备份不可用 | 显示首次备份不可用，保留现有文件；无替代来源自动恢复 |
| ready false／requiresOverwrite | 显示当前观察状态并请求本次覆盖确认，再准备 |
| ready true | 展示原始预览、完整替换和权限限制；可确认恢复或取消 |
| submitting | 保留操作收据，禁重复提交；关闭页面不表示取消 |
| committed | 显示恢复成功或内容已一致；读回失败单独显示 |
| not_committed | 显示未提交，重新查询／准备后才开始新动作 |
| unknown／pending | 查询原 operationId；展示历史 outcome 和当前 current，禁止自动再恢复 |
| 外部事件／切目标 | 旧准备失效；迟到结果只属于原动作，不能覆盖新目标页面 |

恢复结果不得乐观更新。示例 controller 保留每目标最近收据并用 generation 隔离迟到回复；`cancel()` 不取消提交，`dispose()` 只停止 UI 回调。正式 UI 若需要跨卸载／重启定位操作，须保留已分配的 operationId；服务不会靠事件回放找回它。

## 7. 事件与流

`env.subscribe` 返回取消函数。restored 仅说明某次恢复完成收据已提交，载荷 `{type:'env.changed',targetId,revision,reason:'restored'}`；不能代替自己的 operation 收据。目标的 observation/config/imported/ignored/applied/registered 和全局 preferences 都可能让准备失效。

先订阅后查询，不保证事件与回复相对顺序，无回放、全局序号或正文流。将重复通知合并为查询，漏事件后入口／前台主动重查。恢复原始字节后也不假设目标从此不会再被外部修改。卸载取消订阅不停止核心观察或已发出的恢复。

## 8. 错误与恢复

| code／结果 | 条件与已发生副作用 | UI 恢复 |
| --- | --- | --- |
| VALIDATION_ERROR | ID／版本／未知字段非法；issues | 修正请求 |
| ENV_ORIGINAL_UNAVAILABLE | 无首次备份、初始化未完成、备份缺失或摘要不符 | 停止恢复，不新拍备份、不拿配置替代 |
| ENV_OBSERVATION_STALE | 覆盖确认已过期 | 重新 observe 展示，再确认 |
| ENV_PREPARATION_STALE | 准备失效、已消费或不 ready | 重新读取并准备 |
| ENV_OPERATION_MISMATCH | 同 operationId 换 preparationId | 查询原收据，不覆盖 ID 绑定 |
| ENV_NOT_FOUND | 目标或收据不存在 | 查询列表／保留请求身份，不自动重发 |
| FILE_CHANGED／ENV_PATH_CHANGED | 目标或父目录变化，发布前被发现 | 核对位置后重新准备 |
| FILE_UNAVAILABLE／ENV_PATH_UNSUPPORTED／ENV_ENCODING | 当前目标不可读取或类型／编码不支持 | 处理目标状态；不强制覆盖 |
| FILE_OPERATION_FAILED／STORAGE_UNAVAILABLE | 文件／元数据阶段失败 | 以 writeOutcome 判断，查询原收据 |
| OUTCOME_UNKNOWN | operationId 指定的恢复可能已发布 | 只 getOperation；unknown 不表示失败 |
| `ok:true,outcome:'unknown'` | 历史收据持久未知 | 即使 matchesIntended 也保留未知；different 表示现在不同 |

CORE_UNAVAILABLE 等读取失败不抹去已经确认的 committed 或 unknown。自然语言 message 不参与 UI 分支。临时清理失败可能让 getOperation 返回文件错误，保留原收据身份，修复后再次查询；不能用查询失败推断恢复未发生。

## 9. 调用示例与 Mock 场景

以下函数可接真实 EnvClient 或[目标文档](env-targets.md#9-调用示例与-mock-场景)初始化的 Mock。只有用户明确确认当前外部观察后才传入第二个版本参数；函数不会自动确认覆盖。

```ts
import type { EnvClient } from '../../../src/contracts/env';
import { newTaskId } from '../../../src/contracts/result';

export async function restoreExample(env: EnvClient, targetId: string, overwriteObservationRevision?: number) {
  const target = await env.getTarget({ targetId });
  if (!target.ok || target.value.original.state !== 'present') return { target };
  const preparation = await env.prepareRestore({
    targetId,
    ...(overwriteObservationRevision === undefined ? {} : { overwriteObservationRevision }),
  });
  if (!preparation.ok || !preparation.value.ready) return { preparation };
  const operationId = newTaskId(); // 请求前保留在调用方收据记录中。
  const write = await env.commit({ operationId, preparationId: preparation.value.id });
  const query = await env.getOperation({ operationId });
  return { operationId, write, query };
}
```

[完整客户端示例](../../../src/examples/env-client.ts)包含准备、取消、重新准备、commit、queryOperation、目标切换和 dispose，`npm run example:env` 可运行合成完整流程。演示流程显式演示覆盖参数；产品 UI 必须先展示确认。

| 场景 | Mock／真实入口 | 期望 |
| --- | --- | --- |
| 首次 BOM／CRLF 内容 | sampleEnvFiles → 应用别的配置 → 恢复 | 原始字节恢复，配置和备份不变 |
| 已编辑／已删初始配置 | updateConfig／deleteConfig 后恢复 | 仍使用独立首次备份 |
| 首次缺文件 | `.env.local` missing 登记 | ENV_ORIGINAL_UNAVAILABLE，不能恢复成缺文件 |
| 当前缺文件 | 初始 present，之后 setFile missing | 显示覆盖确认，确认后创建原始字节 |
| 已相同 | 两次独立有效恢复准备 | 第二次 committed／changed false |
| 备份损坏／阶段崩溃 | [恢复测试](../../../tests/env-recovery.test.ts)、[初始化测试](../../../tests/env-initialization.test.ts) | 拒绝伪造原始来源；启动不重放文件操作 |
| 结果未知后文件再次变化 | [集成测试](../../../tests/env-integration.test.ts)、桌面证据 | unknown 与 current different 同时保留 |

共享工作区选项键是 `env`；独立 Mock 需 getProject，`readOriginal(targetId)` 仅供夹具读取备份副本，不是生产 EnvClient 接口。Mock 不证明真实系统权限或崩溃恢复。所有样例值为合成数据，不输出正文；订阅用返回函数清理，controller 用 dispose。

## 10. 跨模块影响

恢复只修改目标文件、其观察／accepted 和操作收据；不改变配置、全局偏好或首次备份。其他窗口重查目标，[外部变化](env-external-changes.md)提示随当前状态更新。与[应用](env-apply.md)共享队列、覆盖确认及结果恢复协议。没有任务、日历或服务启停副作用。

## 11. 验证与验收

| 用例 | 需求 | 实际验证 |
| --- | --- | --- |
| 精确首次字节、BOM／CRLF、配置删除后仍可恢复 | ENV-R18、R3 | 应用／恢复／存储测试通过；开发和打包恢复均核对字节 |
| 首次缺文件永不补拍、备份损坏拒绝 | ENV-R3、R18 | 初始化与文件测试通过 |
| 明文私有备份、当前 rwx 与新文件 0600 | ENV-R19 | 权限／文件测试通过 |
| no-op 收据、unknown 持久、启动不重放 | ENV-R18 交付协议 | 恢复／集成测试及桌面 unknown/different 证据通过 |
| 双窗口／两次启动 | ENV-R18 | 开发与打包均执行；详见报告和原始证据 |

typecheck、contracts、core 与 schema runner 均通过；数量、实际命令和范围以[交付报告](../env-core.md)为准。U7 文档阶段只核对结构、链接和签名；正式恢复确认 UI 与焦点／键盘体验未验收。

## 12. 已知限制与变更记录

恢复的是内容，不恢复首次权限、inode、ACL 或扩展属性。缺首次备份没有恢复方案；没有备份重新制作、历史版本选择、部分变量恢复或自动恢复。跨进程最后检查与 rename 间竞态仍存在；未知结果只核对，不自动重放。

| 日期／版本 | 变化 | UI 影响／迁移 |
| --- | --- | --- |
| 2026-10-21／Env 0.1.0 | 首次备份恢复进入共享 prepare／commit／getOperation 协议 | 入口检查 original，准备时确认外部版本，保存操作 ID；schema 12 自动迁移 |
