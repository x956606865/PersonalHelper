# F-G02 fetch、pull、push 与切换分支

更新日期：2026-10-21。

## 1. 交付状态与入口

| 项目 | 内容 |
| --- | --- |
| 文档／核心状态 | 核心可联调：四个操作、工作区检查、分叉选择、建立上游、错误分类、IPC 与 Mock 已实现 |
| UI 状态 | 正式 Git 面板未实现 |
| 契约／版本 | [Git 0.1.0](../../../src/contracts/git.ts)，应用 0.0.17 |
| 对应需求 | [GIT-R2、R9—R12](../../modules/git.md) |
| 核心代码 | [GitRunner](../../../src/main/git-runner.ts)、[错误分类](../../../src/core/git-parse.ts)、[GitHost](../../../src/main/git-host.ts) |
| 公共类型／入口 | `GitOperationResult`、`GitRejection`；`window.reiPanel.git` |
| Mock／示例 | [Git Mock](../../../src/mocks/git.ts)、[客户端流程](../../../src/examples/git-client.ts) |
| 分工／最近验证 | Claude 交付核心与示例；2026-10-21 验证见[交付报告](../git-core.md) |

## 2. 功能目的与范围

对已登记仓库（[F-G01](git-repositories.md)）执行日常同步与切换分支。pull 默认只快进，分叉时由用户本次选择 rebase 或 merge（GIT-R10），不提供全局默认。push 推送当前分支到上游；没有上游时先询问（GIT-R11）。不支持强制推送。

所有写操作在同一仓库内排队执行；每次开始前重新读取状态并检查前置条件。

## 3. 数据对象与字段

**`GitOperationResult`**（`kind` 区分），所有写操作（含 [F-G03](git-cherry-pick.md)）共用。每种结果都带 `status`（操作后重新读取的 `GitStatus`）：

| kind | 额外字段 | 含义 |
| --- | --- | --- |
| `done` | — | 命令成功 |
| `needs-choice` | `choice, remote, branch` | `pull-strategy`：已分叉，`branch` 是上游；`set-upstream`：没有上游，`remote`／`branch` 是将要推送的目标 |
| `conflict` | `operation, files` | git 停在 rebase／merge（pull 选择后）或 cherry-pick 中 |
| `rejected` | `reason, message` | 没有执行，或执行失败 |

**`rejected.reason`**：`dirty`、`auth`、`network`、`non-fast-forward`、`detached`、`nothing-in-progress`、`operation-in-progress`、`timeout`、`unavailable`、`git-failed`。`message` 是中文提示，只用于展示；分支逻辑用 `reason`。

## 4. 查询能力

本功能没有新的查询；操作前后的状态用 `status`，命令原文用 `lastOutput`（见 F-G01）。

## 5. 操作能力

| 项目 | `fetch` | `pull` | `push` | `switchBranch` |
| --- | --- | --- | --- | --- |
| 输入 | `{repositoryId}` | `{repositoryId, strategy?}`，`strategy` 为 `ff-only`（默认）／`rebase`／`merge` | `{repositoryId, setUpstream?}`，默认 false | `{repositoryId, branch}`，本地名或 `origin/name` |
| 执行的命令 | `git fetch` | `git pull --no-rebase --ff-only`／`git pull --rebase`／`git pull --no-rebase --ff` | 有上游：`git push`；建立上游：`git push --set-upstream <远端> HEAD` | 本地分支：`git switch <name>`；只在远端：`git switch --track <origin/name>` |
| 前置 | 可用；无进行中操作 | 可用；无进行中操作；无未提交改动；在分支上；有上游 | 可用；无进行中操作；在分支上 | 可用；无进行中操作；无未提交改动 |
| 成功 | `done` | `done` | `done` | `done`，状态为新分支 |
| 需要选择 | — | `ff-only` 遇到分叉：`needs-choice`/`pull-strategy` | 没有上游且 `setUpstream` 为 false：`needs-choice`/`set-upstream`，远端取 origin，没有则取第一个 | — |
| 冲突 | — | `rebase`／`merge` 冲突：`conflict`，继续／中止见 F-G03 | — | — |
| 超时 | 120 秒 | 120 秒 | 120 秒 | 30 秒 |

**前置检查对应的拒绝**：未提交改动 → `dirty`（只有未跟踪文件时允许，GIT-R9）；有进行中的 cherry-pick／rebase／merge → `operation-in-progress`；分离头指针 → `detached`；没有上游时 pull → `git-failed`，提示先推送并建立关联；远端分支对应的本地分支已存在或找不到分支 → `git-failed`。

**命令失败的分类**：认证失败（含 SSH 拒绝密钥、主机密钥未知）→ `auth`；连不上 → `network`；远端有本地没有的提交 → `non-fast-forward`；超时 → `timeout`；其他 → `git-failed`，原文在 `lastOutput`。

参数显式写出 `--no-rebase`／`--rebase`，所以用户的 `pull.rebase`、`pull.ff` 配置不会改变“只快进”的含义。

## 6. 状态与 UI 对应行为

| 当前状态 | 触发 | 结果 | UI 行为 |
| --- | --- | --- | --- |
| 落后、未分叉 | `pull` | `done` | 刷新状态 |
| 已分叉 | `pull` | `needs-choice`/`pull-strategy` | 弹出选择 rebase 或 merge，用选择的 `strategy` 再调用一次 |
| 新分支 | `push` | `needs-choice`/`set-upstream` | 提示“推送到 origin 的同名分支并建立关联”，确认后以 `setUpstream: true` 再调用 |
| 远端领先 | `push` | `rejected`/`non-fast-forward` | 提示先 pull |
| 工作区有改动 | `pull`／`switchBranch` | `rejected`/`dirty` | 提示先自行处理 |
| 任意 | 操作进行中 | — | 禁用该仓库的写按钮直到返回（核心本身也会排队） |
| 任意 | 操作结束 | — | 可提供“查看输出”，读取 `lastOutput` |

## 7. 事件与流

每个写操作结束后发出 `git.changed`（`reason: 'operation'`），其他窗口据此刷新状态。fetch／pull／push 不提供进度流，输出在结束后一次读取。

## 8. 错误与恢复

写操作的失败基本都是 `rejected` 结果（成功返回值），不是错误码。错误码只有：`VALIDATION_ERROR`（如分支名以 `-` 开头、含 `..`、`~`、`^`、`@{`）、`GIT_REPOSITORY_NOT_FOUND`、`OUTCOME_UNKNOWN`（回包丢失，读 `status` 核对，**不重发**）、`CORE_UNAVAILABLE`。

## 9. 调用示例与 Mock 场景

```ts
let result = await git.pull({ repositoryId });
if (result.ok && result.value.kind === 'needs-choice' && result.value.choice === 'pull-strategy') {
  const strategy = await askUser(['rebase', 'merge']);
  result = await git.pull({ repositoryId, strategy });
}
const pushed = await git.push({ repositoryId });
if (pushed.ok && pushed.value.kind === 'needs-choice' && await confirm(`推送到 ${pushed.value.remote}/${pushed.value.branch}？`))
  await git.push({ repositoryId, setUpstream: true });
```

`operateAndConfirm` 与 `describeResult` 见[示例](../../../src/examples/git-client.ts)。

| 场景 | 夹具（`git.repositories` 中的一项） | 结果 |
| --- | --- | --- |
| 分叉 | `ahead: 1, behind: 2` | `pull` → `needs-choice`；`strategy: 'rebase'` → `done` |
| 新分支推送 | `upstream: null` | `push` → `needs-choice`；`setUpstream: true` → `done` |
| 认证失败 | `authFails: true` | fetch／pull／push → `rejected`/`auth` |
| 未提交改动 | `dirty: true` | pull／switch → `rejected`/`dirty` |
| 远端分支切换 | `remoteBranches: ['origin/x']` | `switchBranch('origin/x')` → 本地 `x` 跟踪 `origin/x` |

## 10. 跨模块影响

无。仓库登记见 F-G01，cherry-pick 及冲突处理见 F-G03。

## 11. 验证与验收

| 用例 | 需求 | 结果 |
| --- | --- | --- |
| 已跟踪改动拒绝 pull／切换，只有未跟踪文件时允许；远端分支建立跟踪 | AE2、A1 | 通过：`tests/git-runner.test.ts` |
| 能快进直接成功；分叉返回选择；rebase 成功；远端领先时 push 被拒 | AE5 | 通过：同上 |
| 新分支先询问再 `--set-upstream`；之后直接 push；分离头指针拒绝 | AE6 | 通过：同上 |
| 认证失败立即返回；超时终止 | AE7、A3 | 通过：同上（本机 HTTP 服务） |
| merge 策略冲突后的继续／中止 | A2 | 未单独测试；共用 F-G03 的进行中处理 |
| 真实远端（GitHub 等）上的 SSH 与凭据助手 | GIT-R3、R4 | 未验证 |

## 12. 已知限制与变更记录

- 有上游时 `push` 使用用户的 `push.default`；上游与本地分支名不同时可能失败为 `git-failed`。
- fetch 只取默认远端（git 自身行为），不使用 `--all`、`--prune`。
- 多个远端时，建立上游默认选 origin，没有 origin 时选第一个。

| 日期／版本 | 变化 | 对 UI 的影响 |
| --- | --- | --- |
| 2026-10-21 / Git 0.1.0 | 首次交付 | 新接口 |
