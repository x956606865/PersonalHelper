# F-E01 本机 env 目标接管与首次备份

更新日期：2026-10-21。

## 1. 交付状态与入口

| 项目 | 内容 |
| --- | --- |
| 文档／核心状态 | 核心可联调；核心、Mock、真实 IPC 已实现 |
| UI 状态 | 正式选择位置、目标列表和初始化反馈尚未实现 |
| 契约／版本 | Env 0.1.0，应用 0.0.14，schema 12；以[公共契约](../../../src/contracts/env.ts)为准 |
| 对应需求 | [ENV-R1、R2、R3、R13、R14、R19](../../modules/env.md) |
| 核心代码 | [协调器](../../../src/core/env-coordinator.ts)、[存储](../../../src/core/env-store.ts)、[文件边界](../../../src/core/env-files.ts)、[窗口选择凭据](../../../src/main/env-host.ts) |
| 公共类型／客户端 | `EnvClient`、`EnvTarget`、`EnvSelection`；[客户端](../../../src/client/env-client.ts)，真实入口为 `window.reiPanel.mode === 'tasks'` 时的 `window.reiPanel.env` |
| Mock／示例 | [共享工作区](../../../src/mocks/workspace.ts)、[Env Mock](../../../src/mocks/env.ts)、[完整流程](../../../src/examples/env-client.ts)，`npm run example:env` |
| 负责人 | 核心与对接说明由 Codex 交付；正式 UI 由后续 UI 实施负责 |
| 最近验证 | 2026-10-21；开发版及打包版各双窗口、两次启动，打包版实际使用原生选择器；详见[报告](../env-core.md)及[证据](../evidence/env-2026-10-21.json) |

## 2. 功能目的与范围

从项目进入 env 页面，读取目标列表，通过本机原生选择器选择已有文件或已有父目录下的新文件位置，再登记目标。已有文件生成“初始配置”并保存不可替换的首次字节备份；缺文件位置生成空配置，登记期间不创建外部文件，永久记录首次无备份。以后删除全部配置也不会再次初始化或重新捕获原始内容。

目标按规范化父目录及文件名全局去重；同一位置不能由两个项目分别接管。登记重复位置可能返回其他项目已有目标，UI 应按返回的 `id`、`projectId` 导航和解释归属，不能假设返回 ID 等于请求 ID。一个项目可以拥有多个目标，各目标的配置及备份独立。

完整流程为订阅 → `listTargets` → `chooseTarget` → `registerTarget` → 按返回目标读取配置 → 进入[编辑](env-editing.md)或[应用](env-apply.md)。选择器取消不登记；已经发出的登记没有取消接口。此功能限本机，不包含远程管理、解绑、迁移路径或重新制作首次备份。

## 3. 数据对象与字段

输入对象严格拒绝未知字段；ID 为小写 UUID v4，revision 为正安全整数。以下字段均无调用方默认值，只有明确标注的字段可为 null。没有日期查询、分页、附件或文件大小上限参数；不能把“无契约上限”解释为无限规模性能保证。

| 对象／字段 | 类型、可空与默认 | 约束／含义 |
| --- | --- | --- |
| 选择输入 `mode` | 必填 `'existing' \| 'new'` | 打开或保存位置选择；没有路径字符串输入接口 |
| `EnvSelection` | `{canceled:boolean,selectionId:string|null,displayPath:string|null}` | 取消时后两项必须为 null；非取消均非 null。路径仅供展示 |
| 登记输入 | `{id:string,projectId:string,selectionId:string}`，全必填 | ID 在发请求前生成；凭据来自本窗口最新一次成功选择 |
| `EnvTarget.id/projectId/displayPath` | 只读 string | 稳定目标身份、实际归属项目、规范化展示路径；不要用路径代替 ID |
| `revision` | 只读正安全整数 | 目标任何已通知变化的修订，包括配置及观察；不是配置修订 |
| `initialization` | `'pending' \| 'ready' \| 'fault'` | 尚未完成、已完成、初始化故障；不能由配置条数推断 |
| `original` | `{state:'present',digest:string,bytes:number}` 或 `{state:'absent-at-registration'}` 或 `{state:'pending'}` | digest 为 SHA-256 小写 64 位十六进制，bytes 为字节数；原始备份元数据只读 |
| `observed` | `{state:'present',digest,bytes,identity:string,mode:number}` 或 `{state:'missing'}` 或 `{state:'unavailable',reason}` | reason 为 `permission/path_changed/unsupported/io/encoding`；mode 是普通 rwx 位整数，identity 是不透明文件身份 |
| `observationRevision` | 只读正安全整数 | 文件快照变化时增加；与目标 revision 分开 |
| `externalChange` | boolean | 当前观察与已接受快照不一致 |
| `ignoredObservationRevision` | 正安全整数或 null，初始 null | 仅记录忽略的观察版本；不代表接受或授权覆盖 |
| `observationDegraded` | boolean | 观察提示能力降级；macOS 当前返回 true，主动读取仍执行 |
| `EnvChanged` | `{type:'env.changed',targetId:string|null,revision:number,reason}` | 不含路径、变量、正文或摘要，事件详情见第 7 节 |

只有当前用户拥有的普通文件、单硬链接和已有父目录可用；最终文件符号链接、多硬链接、应用内部数据位置被拒绝。父目录真实路径和身份会记录并重新核对。原始备份位于应用数据目录下 `env-originals/<targetId>/original`；配置在 SQLite。二者都是明文，应用私有目录 0700、数据库及 WAL／SHM／备份 0600。

## 4. 查询能力

以下是 `EnvClient` 的完整调用形状；`Result` 来自[统一结果契约](../../../src/contracts/result.ts)。

```ts
listTargets(input: { projectId: string }): Promise<Result<EnvTarget[]>>
getTarget(input: { targetId: string }): Promise<Result<EnvTarget>>
listConfigs(input: { targetId: string }): Promise<Result<EnvConfig[]>>
```

`listTargets` 按目标 ID 升序返回该项目完整列表；已有项目无目标返回 `[]`，项目不存在返回项目查询错误。`getTarget` 不存在返回 `ENV_NOT_FOUND`。没有归档筛选，项目归档不删除目标。`listConfigs` 按配置 ID 升序，空列表合法；具体字段见[编辑](env-editing.md)。

`getTarget` 和 `listTargets` 会实际重读目标，更新观察元数据并可能发出 observation 事件，因此不是完全无副作用的数据库读。返回的是当前读取结果，不是持续监控保证。首次进入、恢复焦点、手动刷新时重查；`observe` 可显式读取正文，见[外部变化](env-external-changes.md)。

最小读取可直接在已获得 `env: EnvClient` 和 `projectId` 的 TypeScript 页面中运行：

```ts
const targets = await env.listTargets({ projectId });
if (targets.ok && targets.value.length === 0) {
  // 展示“选择 env 位置”；不要自动登记或创建文件。
}
```

## 5. 操作能力

```ts
chooseTarget(input: { mode: 'existing' | 'new' }): Promise<Result<EnvSelection>>
registerTarget(input: { id: string; projectId: string; selectionId: string }): Promise<Result<EnvTarget>>
```

| 项目 | 行为 |
| --- | --- |
| 前置条件 | 项目存在；由本窗口选择位置；目标满足本机文件规则 |
| 选择能力 | 每次成功选择替换本窗口旧凭据；登记消费一次；其他窗口不能使用，窗口关闭释放凭据 |
| 初始化成功 | `initialization:'ready'`，首次记录已落库，已有文件备份已发布，初始配置已保存；外部文件没有被登记操作替换 |
| 原始内容 | 初始配置 ID 等于目标 ID，名称“初始配置”，revision 1；已有文本严格 UTF-8 解码，保留 BOM／CRLF；缺文件为 `text:''` |
| 并发 | 所有 Env 观察、读写经同一协调队列；短 SQLite 事务与文件 I/O 分开；登记及备份有持久恢复记录 |
| 重复 | 相同位置返回已有归属；同 ID 用于另一位置或项目拒绝。凭据不能重放，恢复前先按 ID／项目查询 |
| 部分结果 | 初始化失败时可能已有 pending／fault 登记；不要据错误推断“目标未登记”或制作第二份原始备份 |
| 取消 | 选择器取消返回成功的 canceled 对象；关闭页面不撤销已发出的登记，也不删除已经发布的备份 |

初始化不使用 `prepareApply/commit`。应用和恢复才有 operation 收据。登记结果未知时通过原登记 ID 的 `getTarget`、`listTargets` 核对；如需继续初始化，重新选择同一位置并登记，核心只恢复已记录的初始化，不重新捕获已发布备份。

## 6. 状态与 UI 对应行为

| 当前状态 | 触发／核心结果 | UI 行为 |
| --- | --- | --- |
| 首次加载 | 查询中／`[]` | 加载或空态；提供选择入口 |
| 选择中 | canceled | 返回列表，保留其他目标，无失败提示 |
| 登记中 | 请求未结束 | 禁止重复提交同一凭据；保留登记 ID |
| ready | 返回目标 | 展示实际归属、路径、初始配置和备份状态 |
| pending／fault | 查询发现未完成 | 显示初始化状态，停止应用／创建配置，允许刷新及重新选择同一位置核对 |
| missing／unavailable | 观察结果 | 展示缺文件或不可用原因；不能显示为空正文 |
| unknown | 回复丢失 | 查询原登记身份；保留“结果待核对”，不要自动新建第二个目标 |

目标登记、备份成功不能乐观假定。导航离开和卸载只停止 UI 回调，不取消核心队列；重新进入重新订阅并查询。异步结果按项目／目标代次隔离，避免旧项目列表覆盖新项目。

## 7. 事件与流

`env.subscribe(listener: (event: EnvChanged) => void): () => void`。先订阅再查询，卸载调用返回的取消函数。事件无正文，不提供流、日志、历史回放或全局连续序号；不要假设回复先于事件。

| reason | 载荷范围／时机 | UI 动作 |
| --- | --- | --- |
| registered | 目标登记、初始化完成或故障提交后；`targetId` 为目标 ID | 重查项目目标列表及当前目标；一次登记可有多个通知 |
| observation | 文件观察或观察降级状态更新 | 重查目标；需要正文时显式 observe |
| config／imported／ignored／applied／restored | 对应目标元数据改变 | 刷新当前目标；按功能需要刷新配置 |
| preferences | `targetId:null`，revision 为全局偏好修订 | 所有目标的应用准备应失效 |

非 null 的 revision 属于该目标，不能与另一个目标比较。重复／漏事件通过合并刷新和查询代次处理；慢消费者不缓存秘密正文。退出页面不解除核心对目标的观察。

## 8. 错误与恢复

| code／分类 | 条件与副作用 | UI 恢复 |
| --- | --- | --- |
| VALIDATION_ERROR | `issues[{field,message}]`；无合法调用 | 修正 UUID、mode 或字段，按字段显示错误 |
| SELECTION_EXPIRED | 凭据已消费、被新选择替换或属于其他窗口 | 当前窗口重新选择 |
| ENV_ALREADY_EXISTS | ID 占用；重复位置本身通常返回既有目标 | 先查询原 ID，避免随意换 ID 重发 |
| ENV_PATH_UNSUPPORTED／ENV_PATH_CHANGED | 不支持的位置或父路径身份变化 | 展示位置问题，重新选择并核对 |
| ENV_ENCODING／FILE_UNAVAILABLE | 非严格 UTF-8、权限或读取失败 | 修复文件后刷新；不将失败当缺文件 |
| ENV_ORIGINAL_UNAVAILABLE | 初始化或首次备份无法继续 | 显示故障；不补拍当前文件冒充首次备份 |
| STORAGE_UNAVAILABLE／FILE_OPERATION_FAILED | 数据库或文件阶段失败；可能保留初始化记录 | 查询登记状态后恢复 |
| OUTCOME_UNKNOWN | `writeOutcome:'unknown'`；登记可能已保存 | 按原 ID／项目列表核对，不自动重发 |
| CORE_UNAVAILABLE | 核心／读取不可用，`writeOutcome:'not_committed'` | 恢复后查询 |

按 code 和 writeOutcome 分支，不解析 message。所有 Env 业务错误可含 `targetId`，但不是每个错误都带；不要依赖错误文本泄露路径或值。

## 9. 调用示例与 Mock 场景

以下函数可放入仓库 TypeScript 调用入口执行；共享 Mock 真实选项名是 `env`，不是 `envOptions`。仅使用合成值，不读取真实 `.env`。

```ts
import { createMockWorkspaceClient } from '../../../src/mocks/workspace';
import { sampleEnvFiles } from '../../../src/mocks/env-fixtures';
import { newTaskId } from '../../../src/contracts/result';

export async function targetExample() {
  const { projects, env } = createMockWorkspaceClient({
    env: { files: sampleEnvFiles(), selections: ['/mock/project/.env'] },
  });
  const project = await projects.create({ id: newTaskId(), name: 'Env demo' });
  if (!project.ok) return project;
  const unsubscribe = env.subscribe(event => {
    if (event.reason === 'registered') void env.listTargets({ projectId: project.value.id });
  });
  try {
    const empty = await env.listTargets({ projectId: project.value.id });
    if (!empty.ok) return empty;
    const selected = await env.chooseTarget({ mode: 'existing' });
    if (!selected.ok || selected.value.canceled) return selected;
    const id = newTaskId();
    const registered = await env.registerTarget({
      id, projectId: project.value.id, selectionId: selected.value.selectionId!,
    });
    if (!registered.ok && registered.error.writeOutcome === 'unknown')
      return env.getTarget({ targetId: id });
    return registered;
  } finally { unsubscribe(); }
}
```

| 场景 | 配置方式 | 期望 |
| --- | --- | --- |
| 已有 BOM／CRLF 文件 | `sampleEnvFiles()` 的 `.env` | 初始文本原样，original present |
| 缺文件 | selection 选择样例 `.env.local` | 空初始配置、absent-at-registration，不创建目标文件 |
| 取消 | `selections:[null]` 或队列为空 | canceled，字段 null |
| 位置别名 | 两个 MockEnvFile 设置相同 `locationKey` | 返回同一目标及原归属 |
| 多窗口 | `createMockEnvWorkspace({getProject,...}).createClient()` 创建多个客户端 | 共享数据、各自选择凭据；使用 subscribe 返回函数释放订阅；Mock 客户端没有 dispose 方法 |

独立 Mock 的 `getProject:(id:string)=>Result<unknown>` 必填；用 `setFile(file)` 模拟外部改变，`queueSelection(path|null)` 补充选择。真实权限、硬链接、崩溃和选择器不由 Mock 证明。[客户端完整示例](../../../src/examples/env-client.ts)由 `npm run example:env` 启动，并在 finally 取消订阅。

## 10. 跨模块影响

目标归属既有 Projects，但不更改项目名称、归档或任务。配置、应用、观察和恢复共享目标身份；参见[编辑](env-editing.md)、[应用](env-apply.md)、[外部变化](env-external-changes.md)、[恢复](env-restore.md)。本地服务管理独立，登记不会启动、重启或修改任何进程环境。

## 11. 验证与验收

| 用例 | 需求 | 验证依据与结果 |
| --- | --- | --- |
| 已有／缺文件初始化、删除全部配置不重新捕获 | ENV-R2、R3 | [初始化测试](../../../tests/env-initialization.test.ts)、[存储测试](../../../tests/env-store.test.ts)；核心验证通过，详见报告 |
| 全局位置去重、多目标及窗口凭据 | ENV-R1、R13、R14 | [Host 测试](../../../tests/env-host.test.ts)、[Mock parity](../../../tests/env-parity.test.ts)及双窗口桌面证据 |
| 明文及私有权限、拒绝危险位置 | ENV-R19 | [权限测试](../../../tests/env-permissions.test.ts)、[文件测试](../../../tests/env-files.test.ts) |
| 原生选择和重启保留 | ENV-R1、R3 | 开发／打包各两次启动，打包原生选择器实际选择合成文件；见证据 |

typecheck、contracts、core 与 schema runner 均通过；命令、数量和精确范围以[报告](../env-core.md)为准。本次 U7 文档修改只检查结构、链接及签名，没有重跑行为测试。正式 UI 选择流程、键盘、焦点和视觉状态未验收。

## 12. 已知限制与变更记录

原始文件和配置为明文；这不是加密存储。没有目标删除、改路径、重新拍摄备份、远程文件或命名组合接口。macOS 观察使用每父目录一秒轮询提示并显式降级；不是承诺一秒内完成通知。

| 日期／版本 | 变化 | UI 影响／迁移 |
| --- | --- | --- |
| 2026-10-21／Env 0.1.0、应用 0.0.14 | schema 12 增加 Env 元数据、备份、偏好及收据；公开本机选择凭据入口 | 使用严格输入及新结果联合；已有工作区自动追加迁移，不扫描或自动接管用户文件 |
