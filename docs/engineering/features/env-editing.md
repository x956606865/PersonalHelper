# F-E02 env 配置与原文／表格编辑

更新日期：2026-10-21。

## 1. 交付状态与入口

| 项目 | 内容 |
| --- | --- |
| 文档／核心状态 | 核心可联调；配置存储、解析、编辑变换、Mock 与 IPC 已实现 |
| UI 状态 | 正式命名管理、原文编辑器、表格、模式切换尚未实现 |
| 契约／版本 | [Env 0.1.0](../../../src/contracts/env.ts)，应用 0.0.14，schema 12 |
| 对应需求 | [ENV-R4、R15、R19](../../modules/env.md)；不提供组合见 ENV-R11 |
| 核心代码 | [配置存储](../../../src/core/env-store.ts)、[原文解析与编辑](../../../src/core/env-text.ts) |
| 公共类型／入口 | `EnvClient/EnvConfig`；tasks 模式 `window.reiPanel.env`；纯函数从 `src/core/env-text` 导入 |
| Mock／示例 | [Mock](../../../src/mocks/env.ts)、[工作区](../../../src/mocks/workspace.ts)、[可运行客户端流程](../../../src/examples/env-client.ts) |
| 分工／最近验证 | Codex 提供核心与示例，UI 后续实施；2026-10-21 核心验证通过，见[报告](../env-core.md)及[证据](../evidence/env-2026-10-21.json) |

## 2. 功能目的与范围

用户为一个 ready 目标维护多套命名配置；原文是唯一持久正文，表格是同一份原文的解析视图。进入目标 → `listConfigs` → 新建或载入草稿 → 原文／表格修改 → 保存一次 → 重查。保存只改变工作区配置，不写项目文件；要生效须另走[应用](env-apply.md)。

取消未保存草稿只丢弃 UI 草稿。原文与表格无编辑切换不重排、重新序列化或保存文本，BOM、换行、空行、注释和末尾换行保持原样。没有命名组合、配置历史、跨目标共享、变量展开、命令执行或 dotenv 环境求值。

## 3. 数据对象与字段

| 对象／字段 | 类型／必填／默认 | 编辑与约束 |
| --- | --- | --- |
| `EnvConfig` | `{id:string,targetId:string,name:string,text:string,revision:number}`，全必有，无 null | 小写 UUID v4 为稳定身份，targetId 创建后不变，revision 正安全整数，初始 1 |
| `name` | string，去首尾空白后非空，无默认 | 同目标唯一、区分大小写；没有契约长度上限 |
| `text` | string，无默认；`''` 合法 | 有效 Unicode、无 NUL；不支持的 dotenv 语法仍允许保存原文；不是 JSON 值字典 |
| update `changes` | `{name?:string,text?:string}` | 至少一项；省略保留原值，`text:''` 清空正文；null 和空对象拒绝 |
| `EnvDocument` | `{text,bom:boolean,newline:'\n'|'\r\n',assignments:EnvAssignment[],diagnostics:EnvDiagnostic[]}` | 纯函数派生；newline 取首个换行，无换行默认 LF；空文本 assignments 为 [] |
| `EnvAssignment` | `{id,key,rawValue,start,end,keyStart,keyEnd,valueStart,valueEnd,line}` | 文本位置是 UTF-16 偏移，start 包含、end 不包含；line 从 1 开始；id 绑定全文指纹与 occurrence，非永久变量 ID |
| `key` | `/^[A-Za-z_][A-Za-z0-9_]*$/` | 表格修改变量名时校验 |
| `rawValue` | string | 原始值写法，保留引号／转义字符；如 `"demo"` 必须连引号传入，不是解析后的字符串值 |
| `EnvDiagnostic` | `{severity:'error'|'warning',line,start,end,message}` | error 阻止表格修改；重复变量为 warning，不阻止存储原文 |
| 事件 | `EnvChanged`，reason config | 无正文或变量值；字段见[目标](env-targets.md#7-事件与流) |

支持空值、普通赋值、可选 `export`、单／双引号、多行引号值、注释和空行。反引号、引号未闭合等超出当前解析范围时给诊断；不要声称支持完整 shell 或所有 dotenv 方言。未加引号的 `#` 开始注释；不展开 `${NAME}`，也不执行 `$(...)`。同配置重复变量保留在原文中，合并时取本配置最后一次赋值。

## 4. 查询能力

```ts
listConfigs(input: { targetId: string }): Promise<Result<EnvConfig[]>>
parseEnvText(text: string): EnvDocument
```

`listConfigs` 只读工作区配置，按 ID 升序返回完整数组，无过滤和分页；目标存在但零配置为 `[]`，目标不存在为 `ENV_NOT_FOUND`。不会因为空列表而初始化。项目归档不删除这些配置。公共 API 没有 `getConfig`，按 ID 从完整列表选择。

`parseEnvText` 是浏览器可用同步纯函数，不读取磁盘、不写数据库，始终返回文档及诊断。原文每次改变后重新解析；旧 occurrenceId 即使偏移相同也不能用于新全文。

```ts
const configs = await env.listConfigs({ targetId });
if (configs.ok) {
  const document = parseEnvText(configs.value[0]?.text ?? '');
  // 空列表展示创建入口；document 仅供当前草稿渲染。
}
```

## 5. 操作能力

```ts
createConfig(input: { id: string; targetId: string; name: string; text: string }): Promise<Result<EnvConfig>>
updateConfig(input: { id: string; expectedRevision: number; changes: { name?: string; text?: string } }): Promise<Result<EnvConfig>>
deleteConfig(input: { id: string; expectedRevision: number }): Promise<Result<{ id: string; targetId: string }>>
editEnvText(text: string, edit: EnvTextEdit): Result<string>
type EnvTextEdit =
  | { kind: 'append'; key: string; rawValue: string }
  | { kind: 'update'; occurrenceId: string; key: string; rawValue: string }
  | { kind: 'delete'; occurrenceId: string };
```

| 操作 | 成功、副作用、重复与并发 |
| --- | --- |
| createConfig | 目标 ready；保存 revision 1 并增加目标修订。相同 ID、同目标、同名称、同正文且仍为 revision 1 可返回原记录；ID 已改变或同名拒绝。已保留的导入收据 ID 不能复用 |
| updateConfig | 必须匹配 expectedRevision；真实改变加配置及目标修订、发事件。同内容在版本匹配后成功 no-op，不增修订；旧版本即使内容相同仍冲突 |
| deleteConfig | 版本匹配后删除配置并发事件。可以删最后一套或初始配置；不删备份、不改外部文件。重复删除返回不存在，不是成功 no-op |
| editEnvText update | 基于本次全文 occurrence 修改 key／rawValue，其余源片段保留；所有表格操作遇到 error 诊断均拒绝 |
| editEnvText append | 追加赋值及文档换行；若末尾未换行，先补分隔；默认 LF。允许重复 key，后续解析提示 warning |
| editEnvText delete | 删除该赋值完整源片段，包括其同行注释和结束换行；前后独立注释／空行保留 |

持久操作统一排队，SQLite 短事务保存；原文纯函数仅修改内存草稿。没有 prepare／commit 或 operation 收据；未知保存通过 `listConfigs` 按原 ID／revision 核对，不自动重发。配置改变使同目标已有应用／恢复准备过期。发出的保存或删除无撤回接口；取消等待不撤销保存。

## 6. 状态与 UI 对应行为

| 状态／结果 | UI 行为 |
| --- | --- |
| 加载／空配置 | 查询成功后显示列表或创建入口；不要补建“初始配置” |
| 草稿未保存 | 原文与表格共享 text；切换模式不发保存；可取消 |
| 语法 error | 保留原文和诊断位置，禁用表格改写；单套原文仍可保存和应用 |
| warning | 显示重复变量信息，允许按 occurrence 编辑 |
| 保存／删除中 | 禁止重复写入；保留原配置 ID 与 expectedRevision |
| 保存成功 | 采用返回 revision，再刷新；读回失败不抹去已知保存成功 |
| 冲突／对象已删除 | 保留用户草稿供比较；读取最新列表，不把旧草稿自动覆盖到新版本 |
| 未知结果 | 保留原 ID，重查并展示核对结果；不得单凭相同正文宣称该请求成功 |

本地输入可立即渲染；持久状态等真实回复。示例 `createEnvExample` 用查询代次和目标代次隔离迟到结果，`saveDraft()` 双击复用在途请求。`cancel()` 丢弃本地草稿，写入在途时返回 false；`dispose()` 取消订阅，不取消核心保存。

## 7. 事件与流

`env.subscribe` 的 `config` 和 `imported` 通知触发当前目标列表刷新。事件载荷只有 type、targetId、revision、reason；revision 是目标修订，不能拿来当 `expectedRevision`。同目标其他事件可能使准备失效，全局 `preferences` 影响应用。

先订阅再查询，无历史回放或全局顺序保证。收到事件时可以保留未保存草稿，但不能替换草稿的捕获 revision；保存冲突由核心判定。重复事件合并查询，漏事件通过重新进入／前台刷新恢复。卸载取消函数；没有变量流或值日志。

## 8. 错误与恢复

| code | 条件／副作用 | 恢复 |
| --- | --- | --- |
| VALIDATION_ERROR | 非法名称、文本、空 changes、错误 key/rawValue/occurrence；`issues[{field,message}]` | 保留草稿，修正指定字段；文本改变后重新解析表格 |
| ENV_ALREADY_EXISTS | 同目标同名或 ID 已占用／保留 | 改名称或核对原 ID；不要复用导入 ID |
| ENV_CONFLICT | expectedRevision 过期；无修改 | 重查当前配置并让用户重新决定保存内容 |
| ENV_NOT_FOUND | 配置或目标不存在 | 刷新列表，退出失效对象编辑 |
| ENV_ORIGINAL_UNAVAILABLE | 创建配置的目标尚未 ready | 回到目标初始化状态 |
| STORAGE_UNAVAILABLE／CORE_UNAVAILABLE | 已知拒绝或读取失败 | 恢复后重查，再开始保存 |
| OUTCOME_UNKNOWN | 写入已发出但结果无法验证，writeOutcome unknown | 按原 ID 核对列表，不自动重发或自动新建副本 |

自然语言错误不作为 UI 分支；数据库失败通常回滚，但传输未知不能按回滚处理。返回错误不会包含变量正文。

## 9. 调用示例与 Mock 场景

下列函数可接真实桥接或 Mock 的 `EnvClient`，targetId 来自[登记示例](env-targets.md#9-调用示例与-mock-场景)。使用合成值，返回结果给界面而不打印正文。

```ts
import type { EnvClient } from '../../../src/contracts/env';
import { newTaskId } from '../../../src/contracts/result';
import { parseEnvText, editEnvText } from '../../../src/core/env-text';

export async function editExample(env: EnvClient, targetId: string) {
  const before = await env.listConfigs({ targetId });
  if (!before.ok) return before;
  const id = newTaskId();
  const created = await env.createConfig({ id, targetId, name: 'demo', text: 'MODE=demo\n' });
  if (!created.ok) {
    if (created.error.writeOutcome === 'unknown') return env.listConfigs({ targetId });
    return created;
  }
  const doc = parseEnvText(created.value.text);
  const edited = editEnvText(doc.text, {
    kind: 'update', occurrenceId: doc.assignments[0]!.id, key: 'MODE', rawValue: '"preview"',
  });
  if (!edited.ok) return edited;
  const saved = await env.updateConfig({
    id, expectedRevision: created.value.revision, changes: { text: edited.value },
  });
  if (!saved.ok && (saved.error.code === 'ENV_CONFLICT' || saved.error.writeOutcome === 'unknown'))
    return env.listConfigs({ targetId });
  return saved;
}
```

完整订阅、草稿、保存、删除、换目标、取消、未知恢复均在[客户端示例](../../../src/examples/env-client.ts)；运行 `npm run example:env`。共享初始化用 `createMockWorkspaceClient({env:{files:sampleEnvFiles(),selections:[...]}})`，不是 envOptions；独立 `createMockEnvWorkspace` 需要 getProject。

| 场景 | 真实夹具／入口 | 期望 |
| --- | --- | --- |
| 无编辑切换 | sampleEnvFiles 的 BOM／CRLF | parse 不改 text，存储字节往返一致 |
| 重复变量／多行值 | [文本测试](../../../tests/env-text.test.ts) | occurrence 独立，重复 warning，多行片段保留 |
| 超范围语法 | 原文含不支持语法 | 可保存；表格编辑拒绝，多套应用拒绝 |
| 两客户端改同配置 | 同一个 Mock workspace 的 createClient | 旧 expectedRevision 冲突 |
| 双击、切目标、读取失败 | [流程测试](../../../tests/env-client-flow.test.ts) | 单次写入，迟到回复隔离，草稿与收据不误覆盖 |

共享 workspace 的 `latencyMs/failure` 不是 Env 故障注入开关；需要延迟／丢回复时按流程测试包装 EnvClient，不能声称 Mock 模拟了真实文件权限。

## 10. 跨模块影响

保存／删除配置改变目标修订，令旧[应用准备](env-apply.md)和[恢复准备](env-restore.md)过期。原始备份独立于配置条数；删除“初始配置”仍可恢复原始文件。[外部导入](env-external-changes.md)产生新的普通配置，不覆盖已有草稿。任务、日历、项目归档和服务进程不因此改变。

## 11. 验证与验收

| 用例 | 需求 | 实际验证 |
| --- | --- | --- |
| 多套、命名唯一、版本冲突与删除最后配置 | ENV-R4 | [存储](../../../tests/env-store.test.ts)、[Mock 操作](../../../tests/env-mock-operations.test.ts)、[parity](../../../tests/env-parity.test.ts)，核心验证通过 |
| 原文往返、表格定位、BOM／CRLF／注释／重复 | ENV-R15 | [文本测试](../../../tests/env-text.test.ts)通过 |
| 不支持语法保存／单套应用、多套拒绝 | ENV-R15、R5、R6 | [合并](../../../tests/env-merge.test.ts)、[应用](../../../tests/env-apply.test.ts)覆盖 |
| 明文权限 | ENV-R19 | [权限测试](../../../tests/env-permissions.test.ts)通过 |

精确命令与完整结果见[交付报告](../env-core.md)。U7 仅修改文档并检查签名、链接和十二节结构；正式编辑器的输入法、键盘、选区、焦点和可访问性未验收。

## 12. 已知限制与变更记录

表格使用 rawValue，不提供“解码后值”编辑层。语法解析只覆盖已实现子集；不支持的文本不会被自动修复。没有自动草稿持久化、合并冲突解决器或配置历史接口。

| 日期／版本 | 变化 | UI 影响／迁移 |
| --- | --- | --- |
| 2026-10-21／Env 0.1.0 | 新增命名配置、原文保存和 occurrence 表格变换 | 原文作为唯一来源，所有更新带配置 revision；schema 12 自动迁移 |
