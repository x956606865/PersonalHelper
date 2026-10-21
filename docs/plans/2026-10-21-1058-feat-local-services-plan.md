---
title: Local Services and Quit Coordination - Plan
type: feat
date: 2026-10-21
artifact_contract: ce-unified-plan/v1
product_contract_source: ce-plan-bootstrap
execution: code
---

# Local Services and Quit Coordination - Plan

## Goal Capsule

- **Objective:** 用户能在项目中配置本机服务，按服务分别启停、重启和执行自定义操作，查看端口状态与当次实时日志；退出 reiPanel 时确认并停止自有进程，异常退出后遗留的自有进程在重新打开时被识别并可处理。
- **Means:** 服务定义进入现有 Worker／SQLite；进程句柄、日志缓冲、端口检查和退出协调放在主进程（ARCH-002），通过版本化 `Services` 0.1.0 契约交付共享 Mock、真实 IPC、可运行示例及菜单栏入口（KTD1）。
- **Authority:** 用户明确指令优先；产品范围以 [服务需求](../modules/services.md) SERVICE-R1—R37 和 [运行需求](../modules/platform.md) PLATFORM-R9—R12、R15、R16 为准。本计划 R-ID 细化行为，KTD 决定实现，U-ID 负责执行，后两者不得改写前者。
- **Execution profile:** 交付 F-S01—F-S04、F-A03 及 F-A02 的菜单栏子集的核心与前端对接能力。正式服务页面延续独立 UI 实施方式；验证只使用临时目录和合成命令（`sleep`、Node 脚本、本地临时端口）。
- **Stop conditions:** 若 KTD3 的 shell 探针证明 `-i -l -c` 下无法把子孙进程保持在同一进程组且没有可靠替代，或无法核对遗留进程身份（KTD6），停止相应实现并说明证据。普通命名、文件拆分和可验证技术修正由实施者处理。
- **Completion owner:** 实施者完成 U1—U7、验证及功能交接；不得把仅有 Mock、仅有文档或测试外的推测标成真实核心已交付。

---

## Product Contract

### Summary

交付项目内本地服务的完整核心流程：保存服务定义与自定义操作，以用户交互登录 shell 在指定目录运行，按进程组停止和重启，持续检查本机端口，在内存中缓冲并推送当次 stdout／stderr。退出时统一确认并停止全部自有进程；异常退出后记录仍可核对，重新打开时提示处理遗留进程。同时提供菜单栏的“显示 reiPanel／退出”入口。

### Problem Frame

项目目前没有服务契约、子进程管理或运行态模型。`src/main/app.ts` 的 `before-quit` 只关闭核心和宿主，没有确认步骤；窗口关闭直接调用 `app.quit()`。从 Finder 启动的应用环境变量很少，直接 `spawn` 用户命令通常找不到 nvm／Homebrew 的可执行文件。Electron 主进程被强制结束时不会清理脱离的子进程。

### Key Decisions

- **服务归属单个项目，界面只按 ID 执行已保存命令。** 沿用 SERVICE-R6、R15、R21。Governs R1、R2。
- **交互登录 shell、独立进程组、先停止命令再信号。** 沿用 SERVICE-R18、R22—R24。Governs R3、R4。
- **遗留进程必须核对身份后才可处理，不自动启动。** 沿用 SERVICE-R11、R28。Governs R7。
- **原生对话框确认退出，关机不确认，10 秒总时限。** 沿用 SERVICE-R35—R37、PLATFORM-R16。Governs R9。

### Requirements

**Definitions**

- R1. 服务属于一个项目，可新建、编辑、排序和删除；配置字段、运行目录与端口列表按 SERVICE-R15—R17 校验。编辑运行中的服务不影响当前实例（SERVICE-R20）；归档项目的服务不可启动但可停止（SERVICE-R16）。（F-S01）
- R2. 每项服务可配置有序的自定义操作（名称、命令），操作有稳定 ID；IPC 只接受服务／操作 ID，不接受命令字符串（SERVICE-R7、R21、R26）。（F-S01）

**Execution**

- R3. 启动、自定义操作与停止命令都通过用户登录 shell 的 `-i -l -c` 执行，运行目录为服务目录，标准输入为空（SERVICE-R2、R18、R19）。（F-S02）
- R4. 启动产生新运行实例；停止、重启、自行退出与停止失败按 SERVICE-R22—R25、R29 呈现实际终态。同一服务最多一个服务运行实例和一个自定义操作运行实例。（F-S02）
- R5. 端口状态按 SERVICE-R30—R32 检查并独立于进程状态展示；SSH 隧道按 SERVICE-R31 作为普通服务。（F-S03）
- R6. 服务和自定义操作的输出按 SERVICE-R33、R34 缓冲、截断、订阅与清除。（F-S04）

**Ownership, orphans and quit**

- R7. 每个自有运行实例在启动后持久记录身份；正常停止后删除。重新打开时核对仍存活且身份匹配的记录，标为遗留进程并提示处理；未处理前同一服务不能再次启动（SERVICE-R11、R27、R28）。（F-S02、F-A03）
- R8. 菜单栏提供“显示 reiPanel”与“退出”（PLATFORM-R10、R15）。（F-A02）
- R9. 所有正常退出入口进入同一协调器：有自有进程（含遗留进程）时原生对话框确认；确认后拒绝新启动、并行停止、10 秒后强制结束剩余进程组再继续原有关闭流程；关机／注销跳过确认（SERVICE-R10、R35—R37、PLATFORM-R12、R16）。（F-A03）

**Consistency and handoff**

- R10. Mock、真实核心和公开客户端行为一致，提供可执行示例、跨窗口／重启验证与功能交接；Mock 明确不是真实进程（[核心／UI 契约](../engineering/core-ui-contract.md)）。

### Assumptions

以下是本计划为 SERVICE-R28 等规则补充的实现默认值，**未经用户逐项确认**；审阅本计划时可修改，开始实施即采用。

- A1. **遗留进程的处理入口：** 启动完成后若发现遗留进程，主进程弹出一次原生对话框，列出服务名与启动时间，按钮“全部停止”／“稍后处理”。“稍后处理”后，服务列表中该服务显示“上次运行遗留”，提供“停止”和“不再管理”。“不再管理”只删除记录、放弃所有权，不发送信号。
- A2. **遗留进程的停止方式：** 与正常停止相同，先运行该次启动时快照的停止命令，再向进程组发 SIGTERM／SIGKILL。遗留进程没有可恢复的日志，日志区显示“上次运行的输出不可用”。
- A3. **遗留进程计入退出确认：** 未处理的遗留进程视同自有进程，退出确认会列出并停止它们；“不再管理”的则不再计入。
- A4. **删除限制：** 服务或其自定义操作有运行实例或遗留记录时不能删除；先停止。
- A5. **字段限制：** 名称去除两端空白后 1—80 字符，同一项目内不要求唯一；命令 1—8000 字符，不允许 NUL；端口为 1—65535 的整数，单服务最多 16 个且不重复；单服务最多 32 个自定义操作。
- A6. **Shell 选择：** 使用 `os.userInfo().shell`（Finder 启动时 `process.env.SHELL` 可能缺失）；只支持 zsh 和 bash，其他 shell 启动时返回明确错误。传给 shell 的基础环境去掉 Electron 专用变量（`ELECTRON_RUN_AS_NODE` 等）。
- A7. **自定义操作的停止：** 正在运行的自定义操作可以手动中止（只发信号，不运行停止命令）；其输出保留到该操作下次执行。
- A8. **菜单栏图标：** 使用单色 template 图片放在 `src/main` 的资源目录随包分发（不修改 `public/`）；点击图标只展开菜单，不切换窗口。

### Acceptance Examples

| ID | Covers | 场景与结果 |
| --- | --- | --- |
| AE1 | R1、R2 | 在项目 A 新建服务及两个操作并排序，另一窗口同时用旧 revision 编辑被拒绝；项目归档后启动返回明确错误，已运行的服务仍可停止。 |
| AE2 | R3 | 命令依赖只在 `.zshrc` 中加入 PATH 的可执行文件，从打包应用启动仍能找到；目录不存在时启动失败且不创建目录。 |
| AE3 | R4 | `npm run dev` 式命令派生孙进程，停止后整组退出；忽略 SIGTERM 的脚本在 5 秒后被 SIGKILL；状态只在进程实际退出后变为已停止。 |
| AE4 | R4、R6 | 重启后旧实例迟到的输出不进入新实例；新实例日志从空开始；服务自行以退出码 3 退出时显示退出码，日志保留到下次启动。 |
| AE5 | R2、R4、R6 | 服务未运行时执行“构建”操作，输出单独保存；同一服务第二个操作在第一个结束前被拒绝；再次执行同一操作时上一次输出被替换。 |
| AE6 | R5 | 服务监听 IPv6 `::1` 时显示监听中；端口被外部进程占用同样显示监听中，但服务运行状态仍是“未运行”；检查出错显示未知。 |
| AE7 | R6 | 输出超过 5000 行或 2 MB 时只保留最近部分并标注截断；含 ANSI 码与非 UTF-8 片段不中断流；取消订阅后服务继续运行。 |
| AE8 | R7 | 强制结束 reiPanel 后服务继续运行，重新打开时被识别为遗留并提示；选择停止后整组退出且记录删除；PID 已被无关进程复用时不被识别为遗留，记录直接清除。 |
| AE9 | R9 | 有运行服务时点击窗口关闭弹出原生确认；取消后应用与服务继续运行；确认后全部停止再退出；确认期间新的启动请求被拒绝。 |
| AE10 | R9 | 停止命令卡住超过 10 秒时剩余进程组被 SIGKILL，应用仍然退出；没有自有进程时退出不弹框。 |
| AE11 | R8、R10 | 菜单栏“显示 reiPanel”在窗口被最小化后恢复窗口；菜单栏“退出”走同一确认流程；两窗口收到同一服务状态事件。 |

### Scope Boundaries

范围是 F-S01—F-S04、F-A03 和 F-A02 的菜单栏子集的核心、契约、Mock、示例与交接；正式服务页面、日志视图与操作反馈的视觉实现归后续 UI。

**Considered and not built:** 不识别或接管工作台外启动的进程（SERVICE-R27）；不提供自定义状态检查命令、日志文件读取、历史日志落盘、自动重启或启动时自动恢复服务；不把 env 配置注入进程环境（SERVICE-R19）；不做项目级批量启停（SERVICE-R12）；不扫描系统 ssh 进程（SERVICE-R31）。不引入 PTY（node-pty 需要原生依赖），也不新增第三方进程管理库。

### Deferred to Follow-Up Work

- 正式服务页面、日志视图（ANSI 渲染、过滤）、操作按钮反馈，由 UI 工作消费本次接口。
- 菜单栏显示运行中服务等更多操作（PLATFORM-R15 只确认了两项）。
- 主窗口之外的单实例处理及其余 F-A02 能力。

---

## Planning Contract

### Key Technical Decisions

- KTD1. **定义在 Worker，运行态在主进程。** `ServiceStore` 在现有 `TaskStore` 连接上做短事务，负责服务、操作和运行记录；`tasks-worker.ts` 增加 `services.*` 分发。主进程新增 `ServicesHost`（IPC 校验、事件路由）与 `ServiceRunner`（子进程、停止状态机、日志缓冲、端口检查）。启动时主进程向 Worker 请求 `services.prepareRun`：Worker 校验服务存在、项目未归档、无遗留记录，返回命令、目录、停止命令快照；主进程 spawn 后再请求 `services.recordRun` 写入身份。满足 R1—R7；进程句柄不能跨线程传递，Worker 也不应持有子进程。
- KTD2. **schema 13 只追加服务表。** 新增 `0013-services.sql`，保持 0001—0012 原文与摘要不变。`services`：project FK、UUID、名称、启动命令、可空停止命令、运行目录、端口 JSON（由 zod 校验后写入，CHECK 约束为 JSON 数组）、位置、revision。`service_actions`：service FK、UUID、名称、命令、位置。`service_runs`：运行 ID、服务 ID、可空操作 ID、PID、PGID、进程启动时间标记、停止命令快照、应用会话 ID、启动时间。运行状态本身不入库；`service_runs` 只为 R7 的遗留识别存在。
- KTD3. **执行方式：`<shell> -i -l -c <command>`，detached，独立进程组。** 使用 `child_process.spawn(shell, ['-i', '-l', '-c', command], { cwd, detached: true, stdio: ['ignore', 'pipe', 'pipe'] })`；`detached` 在 macOS 上 setsid，进程组 ID 等于 PID。交互 shell 在没有终端时可能开启 job control，把管道或后台作业放进其他进程组，`.zshrc` 中的提示、更新检查也可能输出到日志或等待输入。**Execution note:** U3 先做探针：在临时 HOME 中放入含 `setopt monitor`、oh-my-zsh 式输出和 PATH 修改的 `.zshrc`，验证 PATH 生效、启动耗时、子孙进程 PGID 和无输入时不挂起。若组外逃逸成立，在命令前加 `setopt NO_MONITOR;`（bash 用 `set +m;`），停止时再按 PPID 链兜底收集后代；探针结论写入决策记录。
- KTD4. **停止状态机。** `running → stopping → stopped | stop_failed`。stopping：若有停止命令，按 KTD3 运行它（输出进入当前运行实例日志，最长 5 秒），然后 `process.kill(-pgid, 'SIGTERM')`，5 秒后 `SIGKILL`，再等 2 秒仍有组成员则 `stop_failed`（保留记录，可重试）。“已停止”以主进程 `exit` 事件和进程组探测（`kill(-pgid, 0)` 返回 ESRCH）同时成立为准，避免 shell 先退、孙进程仍在的假停止。重启 = 同一状态机完成后再走启动。
- KTD5. **运行实例 ID 隔离日志。** 每次启动或操作执行生成 `runId`；日志条目 `{ runId, seq, stream, text }`，按 `StringDecoder` 解码并在换行处切分，未结束的行最多等 100 ms 合并后发出；单行超过 64 KB 截断标注。缓冲为环形结构，按 5000 行和 2 MB 两个上限淘汰最旧条目，快照返回 `truncated: true`。订阅 `services.subscribeLog({ runId })` 返回快照及订阅 ID，主进程按 50 ms 批次推送到该窗口；窗口关闭自动释放。服务新实例开始时清除该服务旧实例缓冲（SERVICE-R9）；自定义操作缓冲按操作 ID 只保留最近一次（SERVICE-R34）。
- KTD6. **遗留进程身份 = PGID 存活 + 组长启动时间匹配。** 记录写入前用 `ps -o lstart= -p <pid>` 取启动时间标记（`ps` 是 macOS 系统自带工具）。重新打开时，对上一会话的记录执行一次 `ps -A -o pid=,pgid=,lstart=`：若存在 `pid == pgid` 的进程，要求其启动时间与记录一致，否则视为 PID 复用并删除记录；若组长已退出但仍有成员的 PGID 等于记录值，该组必然是原进程组（进程组非空时 PGID 不会被复用），视为遗留；无任何成员则删除记录。只有通过核对的进程组才可被停止，满足 [核心架构](../engineering/core-architecture.md#异常)“不能仅凭旧 PID 停止进程”。残余风险：spawn 成功到记录写入之间被强制结束，该次进程无法识别，写入交接说明。
- KTD7. **端口检查。** 主进程用 `net.connect` 对 `127.0.0.1` 与 `::1` 各尝试一次，超时 500 ms；连接成功立即关闭。`ECONNREFUSED` 为未监听，其他错误或超时为未知（IPv6 不可用时只看 IPv4 结果）。渲染端用 `services.watchStatus({ projectId })` 声明关注项目；有关注且任一窗口可见时每 5 秒检查一次，启动／停止完成后立即补查；全部隐藏或无关注时暂停。结果通过事件推送，不入库。
- KTD8. **退出协调器。** 替换 `app.ts` 中的 `before-quit` 处理：第一次进入时询问 `ServiceRunner.ownedSummary()`（运行实例、操作、未处理遗留）；为空则直接进入原关闭流程。非空时设置 `quitting` 拒绝新启动，弹出 `dialog.showMessageBox`（原生、挂在主窗口或无父窗口），取消则清除 `quitting` 并保持运行；确认后 `stopAll({ deadline: 10_000 })` 并行执行 KTD4，超时对剩余组 SIGKILL，然后执行原有 `notesHost`／`envHost`／`core` 关闭顺序。通过 `powerMonitor` 的 `shutdown` 事件标记系统关机，此时跳过对话框直接 `stopAll`。确认过程中再次触发退出不重复弹框。停止后删除对应 `service_runs` 记录需要 Worker 仍可用，因此服务停止排在 `core.close()` 之前。
- KTD9. **菜单栏。** 主进程创建 `Tray`，使用 template 图片；菜单两项：“显示 reiPanel”（恢复或聚焦主窗口，不存在时新建）与“退出”（`app.quit()`，进入 KTD8）。自动化 smoke 运行时不创建 Tray，避免影响隔离测试。
- KTD10. **公开契约 `Services` 0.1.0。** `window.reiPanel.services` 提供：`list({ projectId })`、`create`／`update`／`delete`／`reorder`（带 expectedRevision）、`chooseDirectory`（主进程原生选择，返回一次性令牌，沿用 env 选择令牌模式）、`start`／`stop`／`restart({ serviceId })`、`runAction`／`abortAction({ actionId })`、`getRuntime({ projectId })`、`subscribeLog`／`unsubscribeLog`、`watchStatus`／`unwatchStatus`、`stopOrphan`／`releaseOrphan({ serviceId })`，以及定义失效、运行态变化、端口状态三类事件。启动类请求返回实际结果（`started` 或带原因的失败），停止返回终态；IPC 超时不自动重放启动。具体签名由 U1 冻结。

### High-Level Technical Design

组件关系：KTD1、KTD10。

```mermaid
flowchart TB
  UI[UI 或示例客户端] --> Client[ServicesClient 与严格契约]
  Client --> Host[Main ServicesHost: IPC 校验与事件]
  Host --> Runner[ServiceRunner: 进程、停止、日志、端口]
  Host --> Worker[Worker ServiceStore]
  Runner --> Worker
  Worker --> DB[(SQLite: 定义与运行记录)]
  Runner --> Shell[用户 shell -i -l -c]
  Shell --> Children[服务进程组]
  Quit[退出协调器 / Tray] --> Runner
  Mock[浏览器共享 Mock] -.同一接口.-> Client
```

启动与停止：KTD1、KTD3、KTD4、KTD6。

```mermaid
sequenceDiagram
  participant C as Client
  participant M as Main Runner
  participant W as Worker
  participant P as 进程组
  C->>M: start(serviceId)
  M->>W: prepareRun 校验归档/遗留
  W-->>M: 命令、目录、停止命令快照
  M->>P: spawn shell -i -l -c（detached）
  M->>W: recordRun(pid, pgid, lstart)
  M-->>C: started(runId)
  C->>M: stop(serviceId)
  M->>P: 停止命令 → SIGTERM → 5s → SIGKILL
  P-->>M: exit 且进程组为空
  M->>W: deleteRun
  M-->>C: stopped
```

重新打开时的遗留识别：KTD6。

```mermaid
flowchart TB
  Start[启动完成] --> Read[读取上一会话 service_runs]
  Read --> PS[ps -A 一次快照]
  PS --> Leader{存在 pid == pgid?}
  Leader -->|是| Same{启动时间一致?}
  Same -->|否| Drop[PID 复用：删除记录]
  Same -->|是| Orphan[标为遗留]
  Leader -->|否| Members{仍有成员?}
  Members -->|是| Orphan
  Members -->|否| Drop2[已结束：删除记录]
  Orphan --> Dialog[原生提示：全部停止 / 稍后处理]
```

### System-Wide Impact

- `app.ts` 的 `before-quit` 与窗口 `close` 处理改为经过退出协调器；现有关闭顺序保持，只在其前插入服务停止。smoke 运行和无服务时的退出路径不应变化，需要回归。
- `tasks-worker.ts`、`task-wire.ts`、preload 白名单和 `desktop.ts` 增加 `services` 操作；事件路由不能落入其他领域的默认分支。
- 现有 `TaskCore` 10 秒请求超时：`prepareRun`／`recordRun` 是短事务，不受影响；但启动结果在 IPC 超时时为未知，示例只重新读取运行态，不重发启动。
- 应用版本升到 0.0.15／schema 13（以落地时为准）。错误、日志和测试证据不得包含用户真实命令输出；测试只用合成命令。

### Risks and Alternatives

- **交互 shell 的副作用（KTD3）：** `-i` 会执行 `.zshrc` 的全部内容，可能变慢、打印内容或改变 job control。这是用户为了获取终端 PATH 明确选择的方案；探针结果决定是否需要 `NO_MONITOR` 和后代兜底。替代方案“启动时读取一次 login shell 的 PATH 再直接 spawn”能避免每次执行 `.zshrc`，但无法覆盖 `.zshrc` 中的函数和别名，因此不采用。
- **遗留进程可能因管道断开自行退出：** reiPanel 被强制结束后，子进程下次写 stdout 会收到 SIGPIPE，很多服务会自行退出；安静的服务则一直运行。KTD6 对这两种情况都成立（前者在重开时记录直接清除）。
- **强制结束窗口期：** 见 KTD6 残余风险；用“先 spawn 后记录”而不是“先记录后 spawn”，是因为 PID 只能在 spawn 后获得。
- **不使用 PTY：** 部分工具在非 TTY 下关闭颜色或改变输出格式。引入 node-pty 需要原生编译，与当前 better-sqlite3 的安装约束冲突，不在本期范围。

### Implementation Details Left to Execution

函数名、SQL 索引、日志批次间隔的微调、Tray 图标绘制方式以及测试注入点可在实现中确定。执行方式、停止时限、遗留身份规则、缓冲上限和退出顺序已由 KTD 与需求决定，不作为实施时任意选择。未要求新增依赖。

---

## Implementation Units

### U1. Define service contracts and pure runtime rules

**Goal:** 冻结可供 UI 使用的类型，以及无 I/O 的日志缓冲和遗留身份判定。

**Requirements:** R1、R2、R4、R6、R7、R10；AE1、AE4、AE7、AE8。**Dependencies:** 无。

**Files:** 新建 `src/contracts/services.ts`、`src/contracts/services-wire.ts`、`src/core/service-log-buffer.ts`、`src/core/service-orphans.ts`、`tests/services-contracts.test.ts`、`tests/service-log-buffer.test.ts`、`tests/service-orphans.test.ts`；更新 `src/contracts/result.ts`、`scripts/test-contracts.mjs`、`scripts/test-core.mjs`。

**Approach:** 按 KTD10 定义输入／结果／事件 schema 与 A5 字段限制；按 KTD5 实现环形缓冲（行／字节双上限、长行截断、runId 隔离）；按 KTD6 把 `ps` 快照解析与身份判定写成纯函数。契约文件不导入 Node。

**Patterns to follow:** `src/contracts/env.ts`、`src/contracts/env-wire.ts` 的严格 zod 对象、request/reply 关联与 `interrupted` 结果。

**Test scenarios:**

- Covers AE7：5000 行与 2 MB 各自触发淘汰并标注截断；跨块的多字节 UTF-8 不被切坏；64 KB 长行截断。
- Covers AE4：不同 runId 的条目互不混入，清除旧实例后快照为空。
- Covers AE8：组长启动时间一致／不一致、组长已退出但仍有成员、无成员三种情况的判定。
- 非法端口、重复端口、超限操作数、含 NUL 的命令、相对路径目录被拒绝。

**Verification:** 契约与纯函数可被浏览器打包，测试加入显式 runner 并通过。

### U2. Persist service definitions and run records

**Goal:** 服务定义、操作和运行记录能跨重启存在，并遵守归档与删除规则。

**Requirements:** R1、R2、R7；AE1。**Dependencies:** U1。

**Files:** 新建 `src/core/schema/0013-services.sql`、`src/core/service-store.ts`、`tests/service-schema.test.ts`、`tests/service-store.test.ts`；更新 `src/core/task-migrations.ts`、`src/core/task-store.ts`、`src/core/tasks-worker.ts`、`src/contracts/task-wire.ts`、`scripts/test-task-schema.mjs`、`scripts/test-core.mjs`。

**Approach:** 按 KTD2 建立 STRICT 表、project FK、位置与 revision；提供 CRUD、reorder、`prepareRun`（校验归档、遗留记录、A4）、`recordRun`、`deleteRun`、`listPreviousRuns`。事件只在事务提交后发出。

**Patterns to follow:** `src/core/env-store.ts` 的短事务与 revision；`tests/env-schema.test.ts` 的旧库升级与回滚验证。

**Test scenarios:**

- Covers AE1：并发编辑只有一次成功；归档项目 `prepareRun` 被拒绝，`deleteRun` 仍可执行。
- 有运行记录时删除服务或操作被拒绝（A4）。
- 从 schema 12 数据库升级，既有任务、env 行与迁移摘要不变；迁移中途失败整体回滚。

**Verification:** SQLite 行为满足契约，Worker 分发可被直接核心测试调用。

### U3. Run, stop and restart real processes

**Goal:** 主进程能以用户 shell 运行服务和操作，并可靠停止整个进程组。

**Requirements:** R3、R4、R7；AE2、AE3、AE4、AE5。**Dependencies:** U2。

**Files:** 新建 `src/main/service-runner.ts`、`src/main/service-shell.ts`、`tests/service-runner.test.ts`、`tests/fixtures/service-scripts/`（派生孙进程、忽略 SIGTERM、指定退出码、持续输出的 Node 脚本）；更新 `scripts/test-core.mjs`。

**Approach:**

1. 先做 KTD3 探针（临时 HOME 与合成 `.zshrc`），结论写入本计划决策记录。
2. 实现 A6 的 shell 解析与环境清理、spawn、`recordRun`、KTD4 停止状态机、重启与自定义操作（同服务单操作并发限制、A7 中止）。
3. 自行退出时记录退出码／信号并删除运行记录。

**Execution note:** 测试使用真实子进程和临时目录，不做 Mock；每个测试结束确认没有残留进程组。

**Test scenarios:**

- Covers AE2：PATH 仅在临时 `.zshrc` 中设置的可执行文件可被找到；目录不存在时报错且不创建。
- Covers AE3：孙进程随组退出；忽略 SIGTERM 的脚本 5 秒后被 SIGKILL；shell 先退出而孙进程仍在时不报告已停止。
- Covers AE4、AE5：重启产生新 runId；退出码 3 被报告；操作并发被拒绝；停止命令输出进入当前实例日志。

**Verification:** 所有场景在真实进程上通过，测试结束后 `ps` 无残留。

### U4. Stream logs, check ports and expose the client

**Goal:** 前端可通过 Mock 或真实 IPC 管理服务、订阅日志并看到端口状态。

**Requirements:** R1—R6、R10；AE1、AE5—AE7、AE11。**Dependencies:** U3。

**Files:** 新建 `src/main/services-host.ts`、`src/main/service-ports.ts`、`src/client/services-client.ts`、`src/mocks/services.ts`、`src/mocks/services-fixtures.ts`、`tests/services-host.test.ts`、`tests/service-ports.test.ts`、`tests/services-client.test.ts`、`tests/services-mock.test.ts`、`tests/services-parity.test.ts`；更新 `src/main/app.ts`、`src/contracts/desktop.ts`、`src/preload/index.ts`、`src/mocks/workspace.ts`、测试 runner。

**Approach:** 按 KTD5 接入日志订阅与批量推送、窗口关闭释放；按 KTD7 实现端口检查与关注／可见性调度；按 KTD10 完成目录选择令牌、IPC 校验和三类事件。Mock 用定时器模拟输出与状态，所有结果标注来自 Mock。

**Patterns to follow:** `src/main/env-host.ts` 的窗口校验与选择令牌；现有事件只发失效提示、客户端重读的方式。

**Test scenarios:**

- Covers AE6：临时 IPv4／IPv6 监听、拒绝连接、超时分别得到监听中／未监听／未知；外部占用端口不改变运行状态。
- Covers AE7：先订阅后取快照不丢条目；取消订阅不停止服务；窗口关闭释放订阅。
- Covers AE11：两窗口收到同一运行态事件；Mock 与真实客户端对同一脚本场景结果一致。

**Verification:** 同一客户端场景在 Mock 和真实 IPC 下通过。

### U5. Detect and resolve orphaned processes

**Goal:** 异常退出后遗留的自有进程在重新打开时被准确识别并可处理。

**Requirements:** R7、R9；AE8。**Dependencies:** U4。

**Files:** 扩展 `src/main/service-runner.ts`、`src/main/services-host.ts`、`src/core/service-store.ts`、客户端与 Mock；新建 `tests/service-orphans-integration.test.ts`、`tests/fixtures/service-orphan-host.mjs`（模拟宿主：启动服务、记录后被 SIGKILL）。

**Approach:** 启动时按 KTD6 读取上一会话记录与 `ps` 快照，清除失效记录，按 A1 弹出一次原生提示；实现 `stopOrphan`（A2）与 `releaseOrphan`，遗留期间 `prepareRun` 拒绝启动该服务；A3 的遗留进程纳入 `ownedSummary`。

**Test scenarios:**

- Covers AE8：宿主被 SIGKILL 后服务存活，新宿主识别为遗留；停止后整组退出且记录删除；“不再管理”只删记录、进程仍在（测试自行清理）。
- 伪造记录中 PID 已被无关进程使用（启动时间不符），记录被清除且该进程不收到信号。
- 遗留存在时启动同一服务被拒绝，处理后可正常启动。

**Verification:** 真实进程场景通过；任何路径都不会对未通过身份核对的 PID 发信号。

### U6. Coordinate quit and add the menu bar entry

**Goal:** 所有退出入口经过同一确认与停止流程，菜单栏可呼出窗口或退出。

**Requirements:** R8、R9；AE9—AE11。**Dependencies:** U5。

**Files:** 新建 `src/main/quit-coordinator.ts`、`src/main/tray.ts`、`src/main/assets/trayTemplate.png`（及 @2x）、`tests/quit-coordinator.test.ts`；更新 `src/main/app.ts`、`scripts/build.mjs`／`scripts/package.mjs`（复制资源）、`src/contracts/task-smoke.ts`、`scripts/desktop-smoke.mjs`。

**Approach:** 按 KTD8 抽出退出协调器（对话框端口可注入以便测试），窗口 `close`、⌘Q、Dock、Tray 退出统一调用 `app.quit()` 进入协调器；`powerMonitor` 关机跳过确认。按 KTD9 创建 Tray。desktop smoke 增加：有运行服务时的退出（对话框端口在测试模式下自动确认）及取消路径。

**Test scenarios:**

- Covers AE9：无自有进程直接退出；取消后应用与服务继续；确认期间启动请求被拒绝；重复退出不重复弹框。
- Covers AE10：停止命令卡住时 10 秒后强制结束并退出；关机标记跳过对话框。
- Covers AE11：Tray 菜单两项分别恢复窗口和进入同一协调器（手动在打包应用中观察并记录）。

**Verification:** 协调器单元测试通过；开发与打包桌面 smoke 覆盖带服务的退出路径；既有无服务退出路径不变。

### U7. Prove the client workflow and deliver handoffs

**Goal:** 前端开发者无需猜测服务行为，且交付有真实桌面证据。

**Requirements:** R10，以及 F-S01—F-S04、F-A02（菜单栏子集）、F-A03 的需求映射。**Dependencies:** U6。

**Files:** 新建 `src/examples/services-client.ts`、`scripts/services-example.mjs`、`tests/services-client-flow.test.ts`、`docs/engineering/features/service-definitions.md`、`service-execution.md`、`service-status.md`、`service-logs.md`、`application-quit.md`、`desktop-host.md`（均位于 features 目录）、`docs/engineering/services-core.md`、`docs/engineering/evidence/services-<执行日期>.json`；更新 `package.json`（`example:services` 脚本与版本）、`docs/engineering/feature-index.md`、`docs/engineering/core-architecture.md`（第 7、8 节）、`docs/engineering/data-storage.md`、`README.md`。

**Approach:** 示例演示新建服务、启动、订阅日志、端口状态、重启、执行操作、停止和遗留处理；IPC 超时后只重新读取运行态。按 `docs/engineering/feature-handoff-template.md` 的十二节结构编写六份交接文档。`services-core.md` 作为交付文档，包含影响范围（Impact analysis）、可能回归点（Regression risks）和自测清单（Test checklist），区分已执行验证与建议自测，并写明 KTD6 残余风险与 KTD3 探针结论。

**Test expectation:** 客户端流程测试覆盖一个主路径（启动→日志→停止）和一个失败路径（IPC 中断后不重发启动）；其余为文档核查。

**Verification:** 六份文档均可从索引访问，明确区分已交付核心／Mock 与未实现的正式 UI；示例实际运行。

### Phased Delivery

第一批 U1—U3 完成定义与真实进程控制；第二批 U4—U5 完成对外接口、日志、端口与遗留处理；第三批 U6—U7 完成退出协调、菜单栏、桌面验证和交接。阶段可用于提交边界，完成标准是 U1—U7。

---

## Verification Contract

规划阶段未运行程序或测试。

| Gate | 命令／证据 | 完成条件 |
| --- | --- | --- |
| 类型与浏览器边界 | `npm run typecheck`、`npm run test:contracts` | 新契约、客户端、Mock、纯函数可校验和浏览器打包，无 Node 泄漏。 |
| 持久化与进程 | `npm run test:task-schema`、`npm run test:core` | schema 13 升级与回滚；真实子进程的启停、强制结束、遗留识别、端口检查通过，测试后无残留进程。 |
| 可运行示例 | 新增 `npm run example:services` | 不依赖正式 UI，公开客户端可演示完整流程。 |
| 开发桌面 | `npm run test:desktop` | 真实 Worker、preload、事件、双窗口、两次启动及带服务的退出路径通过。 |
| 打包桌面 | `npm run package`、`npm run test:desktop:packaged` | 与开发相同关键链路通过；`.zshrc` PATH 在打包应用中生效；Tray 资源随包分发。 |
| 交接与回归 | 十二节功能模板及现有测试集 | 既有任务、项目、日程、今日排序、env 行为不退化。 |

按全局协作规则，`npm run package` 与桌面端到端套件在执行前需要用户单独授权；未获授权时在交付文档中标为未验证。新增测试必须加入显式枚举的 runner。

---

## Definition of Done

- R1—R10 和 AE1—AE11 都有已通过的实现或验证证据，U1—U7 的 Verification 全部满足（需授权的门槛除外，并如实标注）。
- 任何路径都不会对未通过 KTD6 身份核对的进程发信号；工作台外进程不受影响。
- 所有正常退出入口经过同一协调器；有自有进程时必须确认，取消后状态不变。
- 功能交接和索引描述实际交付范围；`services-core.md` 包含影响范围、回归点和自测清单。
- 完成适用代码审查并处理阻断问题，移除临时测试数据和调试代码，测试结束后无残留进程。

## Implementation Decision Record

- **2026-10-21 — U1 contract shape:** 日志订阅按目标（服务或某个自定义操作）而不是按 runId 建立：重启后同一订阅继续收到新实例的输出，批次以 `reset: true` 和新 runId 通知界面清空，KTD5 的实例隔离不变。端口状态并入 `services.runtime` 事件，事件只有定义失效和运行态两类（另加日志批次），不再单设端口事件。启动失败（目录不存在、shell 不受支持、spawn 失败）作为运行态 `start_failed` 返回，不作为错误码。U1 的三组纯测试不依赖 Node API，放入 `test:contracts` 而非 `test:core`。
- **2026-10-21 — U1 orphan identity:** `ps -o lstart=` 精度为 1 秒；同一秒内 PID 被回收并复用为新组长的情况无法区分，记为已知残余风险，写入 U7 交接。已用本机 `LC_ALL=C ps` 输出核对解析格式。

- **2026-10-21 — U2 store boundary:** Worker 侧新增内部操作 `services.prepareRun`／`recordRun`／`deleteRun`／`listRuns`，与公开操作共用 `services-wire.ts`；公开的 `create`／`update` 在 Worker 侧用 `directory` 替代 `directorySelectionId`，由主进程解析选择令牌后转换（沿用 env 的选择能力模式）。每条运行记录带应用会话 ID：`prepareRun` 把其他会话留下的记录视为遗留并返回 `SERVICE_BUSY`／`orphaned`，本会话内的运行冲突由主进程判断。A4 完全由运行记录约束：有记录时不能删除服务，也不能删除对应的自定义操作；仍可编辑正在运行的操作（下次生效）。SERVICE-R16 的“不能启动”同样适用于归档项目里的自定义操作，因为它们也会新建进程。排序会给项目内每个服务的 revision 加一，与成员不符或 revision 过期时整体返回 `SERVICE_ORDER_CONFLICT`。服务定义不保存创建／修改时间，契约中没有这两个字段。

- **2026-10-21 — U3 KTD3 probe:** 在临时 HOME 中用含 `setopt monitor`、横幅输出和 PATH 修改的 `.zshrc` 运行 `/bin/zsh -i -l -c`（stdin 为空、无终端、detached）。结论：无终端时 zsh 报 `can't change option: monitor`，job control 无法开启，管道、`&` 后台作业和子 shell 全部留在组长进程组内；`NO_MONITOR` 前缀和 PPID 兜底均不需要，未实现。`.zshrc` 的 PATH 生效，横幅进入 stdout，警告进入 stderr——用户 rc 的输出会出现在每次运行的日志开头。用户本机真实配置启动约 2.1 秒，stderr 有十余行输出（内容未记录）。bash 的 `-i -l` 只读 profile 文件，`.bashrc` 需要由 profile 引入，写入交接说明。自行脱离进程组的命令（`setsid`、`docker compose up -d` 等守护化）不属于自有进程，需要配置停止命令。
- **2026-10-21 — U3 runner details:** 停止命令作为不记录的辅助进程运行，退出或超时后对其进程组发 SIGKILL，防止留下无记录进程。读取启动时间失败而进程组仍存活、或运行记录保存失败时，立即 SIGKILL 并报告 `start_failed`／`spawn_failed`，不保留无法识别的进程。启动、停止和重启按服务串行；自定义操作每个服务一把锁。测试直接使用内联 shell 命令，未建 `tests/fixtures/service-scripts/`。另发现：带 command 列的全量 `ps` 输出超过 1 MB（Node `execFileSync` 默认缓冲会报 ENOBUFS），U5 读取快照时必须只取 `pid,pgid,lstart` 并放大缓冲。

- **2026-10-21 — U4 host and client:** `ServicesHost` 持有 `ServiceRunner`，缓存服务定义以合并端口状态；端口检查结果只在状态变化时广播运行态事件（`checkedAt` 变化不单独广播，避免每 5 秒刷屏）。日志按订阅批量推送（50 ms），新实例的第一批带 `reset`；客户端先缓存在订阅回包之前到达的批次，再按订阅 ID、runId 和序号去重补发，保证“先订阅后取快照不丢条目”。共享 Mock 不启动任何进程，运行中的服务把端口报告为监听中，日志全部是 `[mock]` 合成行，仅供界面开发。`stopOrphan`／`releaseOrphan` 在 U5 之前固定返回 `SERVICE_ORPHAN_NOT_FOUND`。**过渡状态：** U6 之前退出应用不会停止服务，运行记录留在库中，下次启动会被 U5 识别为遗留进程。

- **2026-10-21 — U5 orphans:** 遗留识别放在 `ServiceRunner.initialize()`：读取其他会话留下的运行记录，用一次 `ps -A -o pid=,pgid=,lstart=` 快照（16 MB 缓冲）分类；已结束或 PID 被复用的记录直接删除，不发任何信号；读不到快照时保留记录、服务继续被拦截，不做任何推断。停止遗留进程前再取一次快照重新核对身份，再按“停止命令→SIGTERM→SIGKILL”执行；因为不是自己的子进程，用轮询进程组代替退出事件。停止命令使用服务当前的运行目录（运行记录只存了停止命令快照，没有存目录；有记录时服务不能删除，目录总能读到），为此 Worker 新增 `services.get`。发送 SIGKILL 后仍存活时保留遗留条目，可重试或不再管理。启动提示在主进程初始化后弹出一次（A1），smoke 运行不弹。**实测发现：** 宿主被强制结束后，仍会写 stdout／stderr 的服务会因 SIGPIPE 自行退出（计划风险中已预见），因此测试夹具在服务输出完第一行后才结束宿主；不写输出的服务会一直运行，正是 SERVICE-R28 要处理的情形。

- **2026-10-21 — U6 quit and tray:** `QuitCoordinator` 接管 `before-quit`：确认框一出现就拒绝新的启动，取消后恢复；确认后由 `ServiceRunner.stopAll(10 s)` 先等进行中的启动结束，再读取当时的运行集合，并行停止服务（含停止命令）、自定义操作和未处理的遗留进程，超时后对剩余进程组 SIGKILL，然后执行原有关闭顺序。原来 `before-quit` 一开始就置 `closing`，现在只在确认后的关闭阶段置位，取消时窗口和 IPC 保持可用。`launch` 在准备完成后再检查一次退出状态，防止与确认竞争。关机用 `powerMonitor` 的 `shutdown` 事件标记并跳过确认；Electron 44 文档说明该事件可 `preventDefault()` 延迟关机，但类型声明没有事件参数，代码按文档实现并注明。菜单栏图标在代码中绘制 template 位图（16 pt 与 @2x，仅 alpha 通道），不新增图片资源，也不改构建和打包脚本；smoke 运行不创建菜单栏图标。计划中 U6 的 desktop smoke 扩展需要运行端到端套件，按全局规则须先获授权，改到 U7 与桌面验证一并进行；本单元未在真实应用中观察确认框、菜单栏图标和退出流程。

- **2026-10-21 — U7 handoff:** 六份十二节交接文档、`services-core.md` 交付报告（含影响范围、可能回归点、已执行验证与建议自测清单）、证据文件、索引／架构／存储／README 更新、`npm run example:services` 与客户端流程测试已完成；应用版本升到 0.0.15。经用户授权后运行开发与打包桌面验证，均通过（schema 断言改为 13）；desktop smoke 中“服务运行时退出”的扩展未实现，真实应用中的确认框、菜单栏和遗留提示仍需人工观察。

## Implementation Progress

| 单元 | 状态与提交 | 实际证明 |
| --- | --- | --- |
| U1 | 完成，3847138 | 契约、wire、错误码、日志环形缓冲与遗留身份纯函数；typecheck 通过，`test:contracts` 323 项全部通过（新增 9 项） |
| U2 | 完成，8349f12 | schema 13 及旧库升级／回滚、SQL 约束、ServiceStore（定义 CRUD、排序、运行记录、归档与遗留拦截）、Worker 分发；typecheck 通过，`test:task-schema` 新增 2 项通过，`test:core` 331 项全部通过（新增 3 项），`test:contracts` 323 项通过 |
| U3 | 完成，dc0c193 | 用户 shell 解析与环境清理、交互登录 shell 执行、进程组停止状态机（停止命令→SIGTERM→SIGKILL→stop_failed）、重启、自定义操作与中止、运行记录写入；真实子进程测试 4 项（孙进程、组长先退、忽略 SIGTERM、退出码、目录缺失、shell 不支持、日志分离），`test:core` 335 项连续 3 次全部通过且无残留进程 |
| U4 | 完成，ceb9208 | 端口检查（真实 IPv4／IPv6 套接字）、`ServicesHost`（目录选择令牌、定义缓存、关注与可见性调度、日志批量推送）、`ServicesClient`、共享 Mock、preload／桥接类型／主进程 IPC 接线；Mock 与真实 host 同一场景结果一致；`test:contracts` 326 项、`test:core` 340 项（连续 2 次）全部通过且无残留进程 |
| U5 | 完成，2a264d0 | 启动时分类上次会话的运行记录（遗留／已结束／PID 复用）、遗留拦截启动、停止前重新核对身份、执行快照的停止命令、不再管理只删记录不发信号、启动原生提示、Mock 遗留模拟；真实崩溃宿主集成测试（SIGKILL 宿主后识别、复用 PID 不被信号、停止命令执行、处理后可重新启动）连续 3 次通过；`test:contracts` 327 项、`test:core` 341 项（连续 2 次）、`test:task-schema` 全部通过且无残留进程 |
| U6 | 完成，43c97ed | 退出协调器（取消／再次退出重新询问／重复请求只弹一次／关机跳过确认／停止失败仍关闭）、`stopAll` 真实进程测试（服务、操作、忽略 SIGTERM 的进程在截止时间内全部结束，之后拒绝启动）、菜单栏两项、关机事件；`test:contracts` 327 项、`test:core` 347 项（连续 2 次）、`test:task-schema` 全部通过且无残留进程。**未验证：**真实应用中的确认框、菜单栏和退出流程（留到 U7 桌面验证） |
| U7 | 完成，496036a；验证回填未提交 | 六份交接文档、交付报告与证据、示例 `example:services` 通过、客户端流程测试 2 项（主路径与回包丢失不重发）；`test:contracts` 329 项通过；文档内部链接全部有效。`test:desktop` 与 `test:desktop:packaged` 双窗口两次启动通过，`package` 产出 0.0.15。**未执行：**真实应用中的人工观察 |
