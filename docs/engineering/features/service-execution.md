# F-S02 服务启停、重启、自定义操作与遗留进程

更新日期：2026-10-21。

## 1. 交付状态与入口

| 项目 | 内容 |
| --- | --- |
| 文档／核心状态 | 核心可联调：真实进程组启停、运行记录、遗留识别、IPC、Mock 已实现 |
| UI 状态 | 正式启停按钮、操作按钮、遗留进程处理界面未实现 |
| 契约／版本 | [Services 0.1.0](../../../src/contracts/services.ts)，应用 0.0.15，schema 13 |
| 对应需求 | [SERVICE-R2、R7、R10—R12、R18、R22—R29](../../modules/services.md) |
| 核心代码 | [ServiceRunner](../../../src/main/service-runner.ts)、[service-shell](../../../src/main/service-shell.ts)、[遗留判定](../../../src/core/service-orphans.ts)、[ServicesHost](../../../src/main/services-host.ts) |
| 公共类型／入口 | `ServiceRuntime`、`ServiceRunState`、`ServiceActionRun`、`ServiceOrphan`；`window.reiPanel.services` |
| Mock／示例 | [服务 Mock](../../../src/mocks/services.ts)（不启动任何进程）、[客户端流程](../../../src/examples/services-client.ts) |
| 分工／最近验证 | Codex 交付核心与示例；2026-10-21 验证见[交付报告](../services-core.md) |

## 2. 功能目的与范围

用户按服务分别启动、停止、重启，或执行某个自定义操作（SERVICE-R12，没有项目级批量操作）。只有本次 reiPanel 启动的进程属于工作台（SERVICE-R22）；工作台外启动的进程不识别、不接管（SERVICE-R27）。打开应用不自动启动或恢复任何服务（SERVICE-R11）。

**执行方式（SERVICE-R18）**：命令交给用户账户的登录 shell（只支持 zsh 和 bash）以 `-i -l -c` 执行，会读取 `.zshrc`；标准输入为空；每次运行是独立进程组的组长。实测在无终端时 zsh 不能开启 job control，管道、后台作业和子 shell 都留在同一进程组。rc 文件打印的内容会出现在日志开头。bash 的 `-i -l` 只读取 profile 文件，`.bashrc` 需由 profile 引入。自行脱离进程组的命令（`setsid`、`docker compose up -d` 等）不再属于工作台，需要配置停止命令。

完整流程：`getRuntime({projectId})` → 订阅 `services.runtime` → `start` → 运行中 → `stop`／`restart`；或 `runAction`／`abortAction`。离开页面不影响进程。

## 3. 数据对象与字段

**`ServiceRuntime`**：`{ serviceId, projectId, run, actions, orphans, ports }`。`ports` 见 [F-S03](service-status.md)。

**`run: ServiceRunState`**（`state` 区分）：

| state | 字段 | 含义 |
| --- | --- | --- |
| `idle` | — | 本次会话从未运行 |
| `running` | `runId, pid, startedAt` | 进程组存在；shell 组长先退出而子孙仍在时也是 running |
| `stopping` | 同上 | 正在执行停止流程 |
| `stop_failed` | 同上 | SIGKILL 后 2 秒仍有组成员；记录保留，可再次 `stop` |
| `stopped` | `runId, startedAt, endedAt` | 由停止流程结束（整个进程组已消失） |
| `exited` | `runId, startedAt, endedAt, exitCode, signal` | 自行退出；`exitCode` 与 `signal` 来自 shell 组长，可为 null |
| `start_failed` | `runId, endedAt, reason, message` | `directory_missing`／`shell_unsupported`／`spawn_failed` |

`pid` 同时是进程组 ID。时间为 UTC ISO 字符串，精确到毫秒。

**`actions: ServiceActionRun[]`**：本次会话执行过的操作 `{ actionId, run }`，`run` 不会是 `idle`；只保留每个操作最近一次。

**`orphans: ServiceOrphan[]`**：上次会话遗留且通过身份核对的进程组 `{ runId, actionId, pid, startedAt }`。

## 4. 查询能力

`getRuntime({ projectId })` → `ServiceRuntime[]`，顺序同 `list`；无服务返回 `[]`。运行态只在内存中，应用重启后回到 `idle`（遗留进程除外）。只读，无副作用。

## 5. 操作能力

| 项目 | `start` | `stop` | `restart` | `runAction` | `abortAction` | `stopOrphan` | `releaseOrphan` |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 输入 | `{serviceId}` | `{serviceId}` | `{serviceId}` | `{serviceId, actionId}` | 同左 | `{serviceId, runId}` | 同左 |
| 前置 | 项目未归档；无运行实例；无遗留记录；未在退出 | 有运行实例 | 未在退出 | 同 start；本服务没有其他操作在运行 | 该操作在运行 | 遗留存在 | 遗留存在 |
| 成功含义 | 已 spawn 且运行记录已写入；返回 `running`，或目录／shell 问题返回 `start_failed` | 进程组已全部消失（`stopped`），或 `stop_failed` | 先停止并确认退出，再启动；停止失败时不启动 | 同 start，记录在 `actions` | 只发信号，无停止命令 | 重新核对身份后停止并删除记录 | 只删记录，不发信号 |
| 副作用 | 新 runId，日志从空开始 | 先执行停止命令（最长 5 秒，输出进当次日志），再 SIGTERM，5 秒后 SIGKILL | 同左 | 该操作上一次的输出被替换 | — | 执行记录中的停止命令，再发信号 | 进程继续运行，不再归工作台管理 |
| 重复调用 | 运行中返回 `SERVICE_BUSY`/`running` | 停止进行中则等待同一结果 | 进行中返回 `SERVICE_BUSY` | 返回 `SERVICE_BUSY`/`action_running` | 同 stop | 进行中返回 `SERVICE_BUSY`/`stopping` | 记录不存在返回 `SERVICE_ORPHAN_NOT_FOUND` |
| 失败 | 无法读进程身份或无法写记录时立即结束进程，返回 `start_failed`/`spawn_failed` | `stop_failed` 可重试 | — | 同 start | 同 stop | SIGKILL 后仍存活时条目保留 | — |

**关于结果未知**：`start` 等操作的 IPC 回包丢失时返回 `OUTCOME_UNKNOWN`。进程可能已经启动，必须用 `getRuntime` 核对，不能重发（示例 `startAndConfirm`）。

**遗留进程（SERVICE-R28）**：每个运行实例在启动后保存 PID、进程组 ID、进程启动时间、会话 ID 和停止命令快照。新会话启动时用一次 `ps` 快照分类：组长启动时间不符视为 PID 被复用，删除记录且不发信号；组长已退出但组内仍有进程视为遗留；无任何成员视为已结束。读不到快照时保留全部记录，服务保持被拦截。启动后弹一次原生提示（见 [F-A03](application-quit.md)）。

## 6. 状态与 UI 对应行为

| 当前状态 | 触发 | 新状态 | UI 行为 |
| --- | --- | --- | --- |
| idle／stopped／exited／start_failed | `start` | running 或 start_failed | 等待结果再切换按钮，不乐观更新 |
| running | `stop` | stopping → stopped／stop_failed | stopping 期间禁用启动 |
| running | 进程自行退出 | exited | 显示退出码或信号，日志保留 |
| stop_failed | `stop` | stopping → … | 提示停止失败，允许重试 |
| 有 orphans | `start` | `SERVICE_BUSY`/`orphaned` | 显示“上次运行遗留”，提供停止和不再管理 |
| 操作 running | 同服务再执行操作 | `SERVICE_BUSY`/`action_running` | 禁用其他操作按钮 |
| 应用正在退出 | `start`／`restart`／`runAction` | `SERVICE_BUSY`/`quitting` | 无需处理，窗口即将关闭 |

页面卸载、切换项目不会停止进程。

## 7. 事件与流

| 事件 | 触发 | 载荷 | 订阅 |
| --- | --- | --- | --- |
| `services.runtime` | 运行态变化（启动、停止各阶段、自行退出、遗留处理）及端口状态变化 | `{ type, runtime: ServiceRuntime }` 完整快照 | `services.subscribe`，与 `services.changed` 同一订阅 |

载荷是该服务当时的完整运行态，直接替换本地副本即可；漏事件时 `getRuntime` 恢复。

## 8. 错误与恢复

| 错误码 | 触发 | 信息 | UI 处理 |
| --- | --- | --- | --- |
| `SERVICE_NOT_FOUND` | 服务已删除 | `serviceId` | 重读列表 |
| `SERVICE_PROJECT_ARCHIVED` | 归档项目启动或执行操作 | `serviceId` | 提示项目已归档 |
| `SERVICE_ACTION_NOT_FOUND` | 操作已删除 | `serviceId/actionId` | 重读配置 |
| `SERVICE_BUSY` | `running`／`stopping`／`action_running`／`orphaned`／`quitting` | `serviceId/reason` | 按 reason 提示 |
| `SERVICE_NOT_RUNNING` | 停止或中止时没有运行实例 | `serviceId` | 重读运行态 |
| `SERVICE_ORPHAN_NOT_FOUND` | 遗留已处理 | `serviceId/runId` | 重读运行态 |
| `OUTCOME_UNKNOWN` | IPC 中断 | — | `getRuntime` 核对，不重发 |
| `CORE_UNAVAILABLE`／`STORAGE_UNAVAILABLE` | 核心不可用 | — | 稍后重试 |

`start_failed` 不是错误码，而是运行态；`message` 只用于展示，分支用 `reason`。

## 9. 调用示例与 Mock 场景

```ts
const settled = await startAndConfirm(client, projectId, serviceId); // 见 src/examples/services-client.ts
if (settled.outcome === 'unknown') { /* 显示“状态未知”，提供刷新 */ }
const stopped = await client.stop({ serviceId });
if (stopped.ok && stopped.value.run.state === 'stop_failed') { /* 提示并允许重试 */ }
```

| 场景 | 夹具 | 结果 |
| --- | --- | --- |
| 正常启停 | 共享 Mock | start → running（端口报告 listening）→ stop → stopped |
| 操作并发 | `services.actionMs` 设为大于 0 | 运行期间第二个操作返回 `SERVICE_BUSY` |
| 遗留进程 | `services.initialServices` + `services.orphans` | start 返回 `orphaned`；`stopOrphan`／`releaseOrphan` 后可启动 |

Mock 不 spawn 任何进程，不能证明真实停止行为。

## 10. 跨模块影响

退出时所有运行实例、操作和遗留进程由 [F-A03](application-quit.md) 统一停止。日志见 [F-S04](service-logs.md)，端口见 [F-S03](service-status.md)。项目归档只阻止启动（SERVICE-R16）。

## 11. 验证与验收

| 用例 | 需求 | 结果 |
| --- | --- | --- |
| `.zshrc` PATH 生效、退出码、stderr、目录不存在、shell 不支持 | SERVICE-R18 | 通过：`tests/service-runner.test.ts`（真实子进程） |
| 孙进程随组停止、shell 先退仍算运行、忽略 SIGTERM 时 5 秒后 SIGKILL | SERVICE-R22、R23 | 通过：同上 |
| 停止命令输出进入日志、重启换 runId、操作单并发与中止、退出中拒绝启动 | SERVICE-R24、R26 | 通过：同上 |
| 宿主被 SIGKILL 后识别遗留、PID 复用不发信号、停止命令执行、不再管理只删记录 | SERVICE-R28 | 通过：`tests/service-orphans-integration.test.ts` |
| 真实应用中的启动提示 | SERVICE-R28 | 未验证，见[交付报告](../services-core.md) |

## 12. 已知限制与变更记录

- 进程启动时间精度为 1 秒；同一秒内 PID 被回收并成为新组长时无法区分。
- spawn 成功到写入运行记录之间若应用被强制结束，该次进程无法被识别为遗留。
- 宿主异常退出后，仍在写输出的服务会因 SIGPIPE 自行退出；不写输出的会一直运行，即遗留进程。
- 遗留进程的停止命令在服务当前的运行目录执行。

| 日期／版本 | 变化 | 对 UI 的影响 |
| --- | --- | --- |
| 2026-10-21 / Services 0.1.0 | 首次交付 | 新接口 |
