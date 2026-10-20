# F-E04 env 外部变化观察与导入

更新日期：2026-10-21。

## 1. 交付状态与入口

| 项目 | 内容 |
| --- | --- |
| 文档／核心状态 | 核心可联调；观察、导入收据、忽略、Mock 和 IPC 已实现 |
| UI 状态 | 正式外部变化提示、正文比较、导入确认和降级提示尚未实现 |
| 契约／版本 | [Env 0.1.0](../../../src/contracts/env.ts)，应用 0.0.14，schema 12 |
| 对应需求 | [ENV-R16、R17](../../modules/env.md)，明文保存遵循 ENV-R19 |
| 核心代码 | [观察协调器](../../../src/core/env-coordinator.ts)、[文件读取／观察](../../../src/core/env-files.ts)、[导入与忽略存储](../../../src/core/env-store.ts) |
| 公共类型／入口 | `EnvClient/EnvObserved/EnvTarget/EnvConfig`；tasks 模式 `window.reiPanel.env` |
| Mock／示例 | [独立 Env workspace](../../../src/mocks/env.ts) 的 setFile；[完整客户端流程](../../../src/examples/env-client.ts)，`npm run example:env` |
| 分工／最近验证 | Codex 交付核心与示例，正式 UI 后续实施；2026-10-21 观察、导入及真实双窗口验证通过，见[报告](../env-core.md)与[证据](../evidence/env-2026-10-21.json) |

## 2. 功能目的与范围

目标文件可能被其他工具修改、替换或删除。核心观察当前文件并通知 UI；只有用户确认导入才新建配置，不自动覆盖已有配置。进入／恢复焦点／手动刷新 → 查询目标或 `observe` → 展示当前状态及正文 → 选择导入、忽略本次提示或退出 → 重查。若用户改为应用工作区配置，必须进入[应用](env-apply.md)重新准备并确认本次外部状态。

导入只接受本次观察到的 present 且可解码文本；缺文件或不可用不是空配置。忽略仅记住某一个 observationRevision，既不接受文件为新基准，也不授权覆盖；以后发生另一观察版本仍应提示。导入接受当前快照并新建配置，不改目标文件或首次备份。

macOS 实测原生 fs.watch 曾漏通知并阻塞关闭，因此当前按父目录共享一秒轮询提示，返回 `observationDegraded:true`；提示合并后重新读目标。它不是事件必达或一秒完成保证。入口、焦点、显式刷新及写前核对仍读取真实文件，不依赖提示准确性。

## 3. 数据对象与字段

输入是严格对象，ID 为小写 UUID v4，版本是正安全整数，所有输入字段必填且不接受 null，无省略默认。

| 对象／字段 | 类型／可空／默认 | 含义 |
| --- | --- | --- |
| `EnvObserved` | `{target:EnvTarget,text:string|null}` | present 返回原文；missing／unavailable 返回 null。有效空文件 text 为 `''`，必须与 null 区分 |
| `target.observed` | present `{digest,bytes,identity,mode}`／missing／unavailable `{reason}` | SHA-256 摘要、字节数、不透明身份、rwx 位；reason 为 permission/path_changed/unsupported/io/encoding |
| `target.observationRevision` | 正安全整数 | 当前完整快照版本；文件内容、身份、权限等快照字段变化可增加，不只正文变化 |
| `target.revision` | 正安全整数 | 更广的目标元数据版本；忽略或降级变更也可能增加，不能作为 observationRevision |
| `target.externalChange` | boolean | observed 与已接受快照不同；不是“是否显示提示”的唯一条件 |
| `target.ignoredObservationRevision` | number 或 null，初始 null | 本次已忽略时 UI 可压下提示，但 externalChange 仍保持 |
| `target.observationDegraded` | boolean | 观察能力降级。降级状态自身变化不必增加 observationRevision |
| 导入输入 | `{targetId:string,observationRevision:number,configId:string}` | configId 在确认发出前固定；不是选已有配置 |
| 忽略输入 | `{targetId:string,observationRevision:number}` | 绑定确认时具体版本 |
| 导入输出 `EnvConfig` | `{id,targetId,name,text,revision}` | 新配置 revision 1；名称由核心生成“导入 <当前时刻>”，同名加 `(2)` 等后缀 |
| 事件 | `{type:'env.changed',targetId,revision,reason}` | observation／imported／ignored；不含文件正文或变量 |

导入名称中的时刻用于可读标签，不提供日期筛选或时间排序契约；不要解析名称当业务时间字段。测试可通过 Mock 的 `now:()=>string` 固定名称。配置列表仍按 ID 升序。正文没有公开长度上限参数；事件不能承载秘密正文。

## 4. 查询能力

```ts
observe(input: { targetId: string }): Promise<Result<EnvObserved>>
getTarget(input: { targetId: string }): Promise<Result<EnvTarget>>
listTargets(input: { projectId: string }): Promise<Result<EnvTarget[]>>
listConfigs(input: { targetId: string }): Promise<Result<EnvConfig[]>>
```

`observe/getTarget/listTargets` 均排队实际重读文件并保存观察变化，可能触发 observation 事件；observe 是公开读取目标正文的入口。查询不存在目标返回 ENV_NOT_FOUND，不是 `{text:null}`。文件不可用通常是成功返回的 unavailable 快照，让 UI 展示 reason；数据库或核心失败仍为 Result 错误。

`listTargets/listConfigs` 的完整排序、空数组和归档行为见[目标](env-targets.md)／[编辑](env-editing.md)。查询并不自动导入，也不因查询而接受外部变化。两次 observe 之间内容可能继续改变，导入前仍会再次读取。

```ts
const observed = await env.observe({ targetId });
if (observed.ok) {
  const { target, text } = observed.value;
  const shouldPrompt = target.externalChange
    && target.ignoredObservationRevision !== target.observationRevision;
  // 以 shouldPrompt 决定提示；text === null 时不能提供导入正文操作。
}
```

## 5. 操作能力

```ts
importObserved(input: { targetId: string; observationRevision: number; configId: string }): Promise<Result<EnvConfig>>
ignoreObserved(input: { targetId: string; observationRevision: number }): Promise<Result<EnvTarget>>
```

| 项目 | 导入行为 | 忽略行为 |
| --- | --- | --- |
| 前置与校验 | 目标 ready；再次读取后版本匹配、文件 present、文本有效；配置 ID 未占用 | 再次读取后版本匹配；可忽略缺文件／不可用提示 |
| 成功含义 | 新配置和导入 ID 绑定收据在同一事务保存；当前快照成为 accepted | 记录 ignoredObservationRevision，不改变 accepted |
| 外部副作用 | 不写目标、不改首次备份或已有配置 | 不写文件、不导入、不授权覆盖 |
| 修订／事件 | 增目标修订，发 imported；externalChange 清除，除非之后又变 | 第一次忽略增目标修订、发 ignored；externalChange 不变 |
| 重复调用 | 同 configId＋目标＋观察版本返回原配置；不重复新建 | 同版本重复忽略成功 no-op，无重复通知 |
| 稳定 ID | 同 ID 换目标／版本返回 ENV_OPERATION_MISMATCH；导入配置被删后，同请求返回 ENV_NOT_FOUND，ID 收据仍保留，不能重建 | 无配置 ID，也没有 operationId |
| 并发 | 全 Env 队列串行，文件读取在事务外；版本不同拒绝，无部分新配置 | 旧版本拒绝，用户必须看到新状态再决定 |
| 失败／取消 | 已知拒绝不保存；未知时先 listConfigs 查原 configId；不生成新 ID 自动补偿 | 未知时 getTarget 核对 ignoredObservationRevision；不直接重发 |

导入 API 不要求 externalChange 为 true，显式请求可保存当前可读快照；UI 的外部提示入口通常以该字段判断。导入 ID 的幂等绑定先于重新读取，所以成功后的同一请求可取得原配置，即使文件后来又变；该结果不代表当前文件仍是当时正文。用户修改该导入配置后，重复请求返回该 ID 的当前配置。

导入和忽略不使用应用 operation 收据，不能用 getOperation 查询 configId。若用户选择覆盖目标，则另走 `prepareApply`／`prepareRestore` → 确认 observationRevision → commit；这不是忽略的副作用。

## 6. 状态与 UI 对应行为

| 状态／核心结果 | UI 应做什么 |
| --- | --- |
| 正常且未变化 | 显示目标；无导入提示 |
| externalChange 且版本未忽略 | 提示检测到变化，显式 observe 后展示本次内容／状态 |
| present、text `''` | 允许将空文件导入为空配置，不能用 truthiness 判断 |
| missing／unavailable | 显示删除或不可用原因，不显示旧正文冒充当前内容；可忽略提示 |
| observationDegraded | 提示观察能力降级，并保留手动刷新入口；不禁用准确的显式读取 |
| 导入确认中 | 固定 configId 和观察版本，禁重复提交；文件再变则提示过期 |
| 已导入 | 显示新配置、刷新列表；保留原有配置，清理本次提示 |
| 已忽略 | 对该观察版本压下提示；准备覆盖时仍需确认 |
| 未知／过期 | 核对原 ID 或重新 observe；不可自动接受新内容 |

只有提示显隐可以由 UI 本地维护，导入成功和 accepted 状态需等真实回复。导航／卸载只取消 UI 订阅，核心观察持续；重新进入读最新状态。迟到 observe 回复按目标代次丢弃。示例中相关事件使旧准备失效；正在提交的已知结果与刷新失败分开保存。

`createEnvExample` 在发送前保存 `importReceipt:{targetId,observationRevision,configId,write,query,outcome}`；导入 UI 读取该收据的 outcome（pending／committed／not_committed／unknown），不用通用 phase 判断导入结果。`queryImport()` 按原 configId 查询列表，结果未确定时命中可确认 committed；未命中不能证明未导入，因为请求可能仍在执行或配置已被删除。后续查询失败／未命中不抹去此前确认的成功，也不覆盖后来编辑草稿的 phase。明确的写入拒绝优先于列表命中；例如原 ID 被普通配置占用时，查询不能将 ENV_ALREADY_EXISTS 误报为导入成功。切换目标后可用 `getImportReceipt(targetId)` 取回收据；同观察版本的默认重复调用沿用原动作，不再次发送。显式传入不同 configId，或观察到新版本后再次调用，代表用户确认的新导入动作。

## 7. 事件与流

`env.subscribe(listener: (event: EnvChanged) => void): () => void`。先订阅再 observe／查询，取消订阅只结束回调。

| reason | 触发／范围 | 接入语义 |
| --- | --- | --- |
| observation | 实际快照或观察降级元数据变化，targetId 非 null | 重查目标，需展示正文再 observe；不是 OS 原始事件直通 |
| imported | 新配置及 accepted 保存后 | 重查目标、listConfigs；通知不携带 configId，依据自己的回复定位新配置 |
| ignored | 新的忽略版本保存后 | 重查目标，按 ignoredObservationRevision 控制提示 |

目录提示合并为目标重读，事件不保证每个中间磁盘版本都能捕获；不是修改历史。没有回放或全局序号，不保证写回复与事件顺序。重复／漏事件通过合并刷新及前台／入口读取恢复。不要在每次无变化 observe 后再无条件循环刷新；未变化不会新增观察通知。

## 8. 错误与恢复

| code／状态 | 条件及副作用 | UI 恢复 |
| --- | --- | --- |
| VALIDATION_ERROR | ID／版本／未知字段无效，issues | 修正调用，不解析 message |
| ENV_OBSERVATION_STALE | 外部文件在展示与确认间变化 | 重新 observe 并重新确认，不能自动更新版本后导入 |
| ENV_OPERATION_MISMATCH | configId 已绑定另一导入目标／版本 | 查询原配置，使用新动作的新 ID 仅在用户确认新快照后 |
| ENV_ALREADY_EXISTS | configId 已被普通配置占用 | 核对请求身份，不覆盖已有配置 |
| ENV_NOT_FOUND | 目标不存在或导入收据对应配置已删除 | 刷新列表；不复活被删导入，不复用已绑定 ID |
| FILE_UNAVAILABLE | 缺文件、不可用或正文 null，无法导入 | 修复后重新 observe；不转成空文本 |
| ENV_ENCODING／ENV_ORIGINAL_UNAVAILABLE | 不可导入编码或目标未 ready | 处理目标状态，保留已有配置 |
| STORAGE_UNAVAILABLE／CORE_UNAVAILABLE | 数据保存或读取不可用 | 恢复后查原 configId／目标元数据 |
| OUTCOME_UNKNOWN | 导入／忽略请求已发出但结果未知 | 导入查 listConfigs 原 ID，忽略查 getTarget；不得自动换 ID 重试 |
| `observed.state:'unavailable'` | 成功读取到“不可用状态”，reason 结构化 | 展示 permission/path_changed/unsupported/io/encoding；与 Result 失败区分 |

公开错误通常带 writeOutcome not_committed，未知错误带 unknown；文件观察本身可能已更新元数据，not_committed 不表示磁盘未被外部程序修改。

## 9. 调用示例与 Mock 场景

以下可运行函数显式接收用户确认过的 `observed` 和发送前已保存的 `configId`。env 来自真实桥接或 [Mock 初始化](env-targets.md#9-调用示例与-mock-场景)，不记录正文日志；新动作可用 `newTaskId()` 创建 ID，未知结果恢复继续使用原 ID。

```ts
import type { EnvClient, EnvObserved } from '../../../src/contracts/env';
export async function importConfirmed(env: EnvClient, observed: EnvObserved, configId: string) {
  if (observed.text === null || observed.target.observed.state !== 'present') return;
  const result = await env.importObserved({
    targetId: observed.target.id,
    observationRevision: observed.target.observationRevision,
    configId,
  });
  if (!result.ok && result.error.code === 'ENV_OBSERVATION_STALE')
    return { result, refreshed: await env.observe({ targetId: observed.target.id }) };
  if (!result.ok && result.error.writeOutcome === 'unknown')
    return { result, configId, configs: await env.listConfigs({ targetId: observed.target.id }) };
  return { result, configId };
}
```

[客户端示例](../../../src/examples/env-client.ts)提供 observe、importObserved、queryImport、getImportReceipt、ignoreObserved、订阅和 dispose；`runEnvExample` 的独立 Mock actor 用 `setFile({displayPath:'/mock/project/.env',state:'present',text:'APP_MODE=external-demo\n'})` 触发合成外部变化。`setFile` 只改合成文件；随后显式 observe 才生成确定观察结果。

| 场景 | Mock 真实设置／测试 | 期望 |
| --- | --- | --- |
| 内容、身份或权限变化 | setFile present，改变 text／identity／mode | 观察版本变化，外部提示，不自动改配置 |
| 删除／不可读 | setFile missing 或 unavailable reason | text null，导入拒绝 |
| 忽略后再变化 | ignoreObserved 后再次 setFile／observe | 新版本再次提示，忽略不授权覆盖 |
| 导入双击／删除后重放 | 固定 configId，删配置，再相同请求 | 不重复新建；删除后返回不存在且 ID 保留 |
| 确认过期 | observe 后 setFile 再 importObserved | ENV_OBSERVATION_STALE，无新配置 |
| 跨重启导入绑定 | [真实导入测试](../../../tests/env-external-import.test.ts) | SQLite 收据持久，不靠内存去重 |

共享 Mock 选项为 `{env:{files,selections,now}}`；独立 Mock 另需 getProject。Mock 没有真实 fs.watch、轮询时延或权限故障；这些由文件／观察测试和桌面证据验证。慢响应／丢回复需按[流程测试](../../../tests/env-client-flow.test.ts)包装客户端。清理时取消 subscribe；controller 使用 dispose。

## 10. 跨模块影响

导入新增一套目标配置，因此[编辑列表](env-editing.md)刷新，同目标[应用](env-apply.md)／[恢复](env-restore.md)准备因目标修订而失效。忽略也改变目标修订。accepted 仅用于观察比较，不替换首次备份；导入后恢复仍使用首次原始内容。没有与任务、日历或服务日志的同步。

## 11. 验证与验收

| 用例 | 需求 | 实际验证 |
| --- | --- | --- |
| 文件变化、删除、不可用、观察降级和重新读取 | ENV-R16 | [观察测试](../../../tests/env-observation.test.ts)、[文件测试](../../../tests/env-files.test.ts)通过 |
| 导入新配置、旧配置不变、稳定 ID 与删除后绑定 | ENV-R17 | [真实导入](../../../tests/env-external-import.test.ts)、[Mock 导入](../../../tests/env-mock-import.test.ts)、parity 通过 |
| 忽略不授权覆盖、过期确认拒绝 | ENV-R16、R17 | 观察／应用测试及客户端流程通过 |
| 真实多窗口观察及重启 | ENV-R16 | 开发与打包双窗口、两次启动；macOS 轮询降级被实际记录 |

命令、环境及数量以[交付报告](../env-core.md)为准。U7 为文档结构／链接／签名检查；正式 UI 的提示、正文比较和焦点刷新体验未验收。

## 12. 已知限制与变更记录

观察提供当前状态而非完整外部修改历史。macOS 当前返回观察降级，使用每父目录一秒提示轮询；不承诺捕获每次瞬间变化或实时通知。无自动导入、已有配置覆盖、文本差异合并或文件恢复监听。

| 日期／版本 | 变化 | UI 影响／迁移 |
| --- | --- | --- |
| 2026-10-21／Env 0.1.0 | 增加观察版本、明确降级、导入稳定 ID 收据与版本化忽略 | 提示与覆盖授权分开；导入确认固定 configId＋observationRevision；schema 12 自动迁移 |
