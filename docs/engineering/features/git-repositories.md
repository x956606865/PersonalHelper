# F-G01 Git 仓库登记、状态与运行环境

更新日期：2026-10-21。

## 1. 交付状态与入口

| 项目 | 内容 |
| --- | --- |
| 文档／核心状态 | 核心可联调：仓库登记（schema 15）、状态读取、登录 shell 环境、按仓库排队、退出等待、IPC 与 Mock 已实现 |
| UI 状态 | 项目内 Git 面板、仓库登记界面未实现 |
| 契约／版本 | [Git 0.1.0](../../../src/contracts/git.ts)，应用 0.0.17，schema 15 |
| 对应需求 | [GIT-R1、R3、R4、R12—R14](../../modules/git.md) |
| 核心代码 | [GitStore](../../../src/core/git-store.ts)、[GitRunner](../../../src/main/git-runner.ts)、[GitHost](../../../src/main/git-host.ts)、[解析器](../../../src/core/git-parse.ts) |
| 公共类型／入口 | `GitRepository`、`GitSelection`、`GitStatus`、`GitBranch`、`GitOutput`、`GitChanged`；`window.reiPanel.git` |
| Mock／示例 | [Git Mock](../../../src/mocks/git.ts)（不运行 git）、[客户端流程](../../../src/examples/git-client.ts)、`npm run example:git` |
| 分工／最近验证 | Claude 交付核心与示例；2026-10-21 验证见[交付报告](../git-core.md) |

## 2. 功能目的与范围

一个项目可以登记多个本机 Git 仓库（GIT-R1）；同一仓库只能属于一个项目。目录只能通过原生对话框选择，渲染进程从不传路径。选中仓库内任意子目录，登记的都是仓库根目录（AE1）。移除登记不动磁盘。

**执行方式（GIT-R3、R4）**：主进程直接调用 `git -C <根目录> …`，参数逐个传递，不经过 shell。环境取自用户登录 shell（zsh／bash，`-i -l`，会读 `.zshrc`），在第一次 Git 请求时读取一次并缓存；`.zshrc` 打印的内容不会混入。在此之上强制：`GIT_TERMINAL_PROMPT=0`、`GIT_ASKPASS=`、`SSH_ASKPASS=`、`SSH_ASKPASS_REQUIRE=never`、`GCM_INTERACTIVE=never`、`GIT_EDITOR=true`、`LC_ALL=C`，并以新会话运行（没有控制终端）。因此 git 与 ssh 都无法提示输入；沿用用户已有的 SSH key、ssh-agent、`core.sshCommand` 与凭据助手。reiPanel 不保存任何凭据。

不包含：提交、stash、新建／删除分支、diff、冲突编辑器、子模块和 LFS 的专门处理。

## 3. 数据对象与字段

**`GitRepository`**：`{ id, projectId, name, root, revision }`。`root` 是仓库根目录的绝对路径，只用于显示，不能作为输入。`name` 默认取根目录最后一段（1—80 字）。

**`GitSelection`**：`{ canceled, selectionId, displayPath }`。取消时后两项为 null；`displayPath` 是解析后的根目录。

**`GitStatus`**（`state` 区分）：

| state | 字段 | 含义 |
| --- | --- | --- |
| `unavailable` | `repositoryId, reason` | `missing`：目录不存在；`not-repository`：已不是仓库，或根目录已不是工作区顶层（A5）。登记保留 |
| `ready` | `repositoryId, branch, head, upstream, ahead, behind, dirty, untracked, conflicted, inProgress` | 见下 |

- `branch`：分离头指针时为 null。`head`：7 位短哈希，空仓库为 null。
- `upstream`：如 `origin/main`，没有上游为 null；此时 `ahead`、`behind` 也为 null。
- `dirty`：有已跟踪文件的改动（暂存或未暂存，含冲突）。`untracked`：未跟踪文件数，不算未提交改动（GIT-R9）。
- `conflicted`：冲突文件路径（相对根目录）。`inProgress`：`none`／`cherry-pick`／`rebase`／`merge`，从 git 目录读取，应用重启后仍准确。

**`GitBranch`**：`{ name, kind: 'local'|'remote', current, upstream, commit, subject, date }`。远端分支写作 `origin/name`，`origin/HEAD` 不列出。

**`GitOutput`**：`{ command, output, truncated, exitCode, at }`。`command` 是终端里的写法，如 `git pull --no-rebase --ff-only`。`output` 为 stdout 与 stderr 按到达顺序合并，最多保留末尾 256 KB（A6）。超时被终止时 `exitCode` 为 null。

## 4. 查询能力

| 方法 | 输入 | 返回 | 说明 |
| --- | --- | --- | --- |
| `list` | `{projectId}` | `GitRepository[]` | 按名称、ID 排序；项目不存在返回 `PROJECT_NOT_FOUND` |
| `status` | `{repositoryId}` | `GitStatus` | 每次都实时运行 git；目录问题返回 `unavailable` 状态而不是错误 |
| `branches` | `{repositoryId}` | `GitBranch[]` | 本地分支在前 |
| `lastOutput` | `{repositoryId}` | `GitOutput \| null` | 只记录写操作；只保留最近一次（GIT-R12）；只在内存，重启后为 null |

读操作不排队，以 `GIT_OPTIONAL_LOCKS=0` 运行，不会与正在进行的写操作争锁。

## 5. 操作能力

| 项目 | `chooseRepository` | `register` | `rename` | `unregister` |
| --- | --- | --- | --- | --- |
| 输入 | `{}` | `{id, projectId, selectionId, name?}` | `{id, expectedRevision, name}` | `{id, expectedRevision}` |
| 前置 | — | 选择令牌由本窗口取得且未使用 | 修订一致 | 修订一致 |
| 成功含义 | 打开对话框并解析根目录；返回一次性令牌 | 新登记，`revision` 为 1 | 名称相同时原样返回，修订不变 | 只删登记 |
| 副作用 | 同一窗口之前的令牌作废 | `git.changed`/`registered` | `git.changed`/`renamed` | `git.changed`/`unregistered`；清除最近一次输出 |
| 失败 | 所选目录不是仓库：`GIT_NOT_A_REPOSITORY` | 令牌失效：`SELECTION_EXPIRED`；已登记：`GIT_REPOSITORY_EXISTS`（带已有登记的 `repositoryId`） | `GIT_REPOSITORY_CONFLICT` | 同左 |

**排队（GIT-R13）**：同一仓库的写操作（F-G02、F-G03）按到达顺序一个一个执行，不同仓库互不影响。

**退出（GIT-R14）**：Git 操作不算“reiPanel 启动的服务”，退出不弹确认。退出时先拒绝新请求，再最多等待 10 秒让排队中的写操作结束，然后照常关闭。

**超时（A3）**：本地命令 30 秒，fetch／pull／push 120 秒。超时向整个进程组发 SIGTERM，2 秒后 SIGKILL，返回 `rejected`/`timeout`；仓库实际状态以随后读取的状态为准。

## 6. 状态与 UI 对应行为

| 当前状态 | 触发 | 结果 | UI 行为 |
| --- | --- | --- | --- |
| 无登记 | 选择目录 | 令牌或 `GIT_NOT_A_REPOSITORY` | 非仓库提示“不是 Git 仓库” |
| 有令牌 | `register` | 新登记或 `GIT_REPOSITORY_EXISTS` | 已存在时可跳转到已有登记（可能在别的项目） |
| `ready` | 窗口重新获得焦点 | — | **UI 调用 `status` 刷新**（GIT-R13 后半）；核心不轮询、不监听文件 |
| `unavailable` | — | — | 显示“仓库不可用”，提供移除；写操作都返回 `rejected`/`unavailable` |
| `inProgress` 不为 `none` | — | — | 显示进行中的操作与冲突文件，见 [F-G03](git-cherry-pick.md) |

## 7. 事件与流

| 事件 | 触发 | 载荷 | 订阅 |
| --- | --- | --- | --- |
| `git.changed` | 登记、改名、移除（Worker 发出）；任一写操作结束（主进程发出，`reason: 'operation'`） | `{ type, projectId, repositoryId, reason }` | `git.subscribe` |

载荷不含状态；收到后对该仓库调用 `status`。在终端或 IDE 中的改动不会产生事件。

## 8. 错误与恢复

| 错误码 | 触发 | 信息 | UI 处理 |
| --- | --- | --- | --- |
| `GIT_REPOSITORY_NOT_FOUND` | 登记已移除 | `repositoryId` | 重读列表 |
| `GIT_REPOSITORY_EXISTS` | 重复登记同一根目录或 ID | 已有登记的 `repositoryId` | 提示已登记 |
| `GIT_REPOSITORY_CONFLICT` | 修订不一致 | `repositoryId/expectedRevision/currentRevision` | 重读后再操作 |
| `GIT_NOT_A_REPOSITORY` | 选择的目录不是仓库；对不可用仓库读分支或候选 | — | 提示 |
| `SELECTION_EXPIRED` | 令牌已用过、属于其他窗口或已被新选择替换 | — | 重新选择 |
| `PROJECT_NOT_FOUND` | 项目不存在 | `projectId` | 重读项目 |
| `OUTCOME_UNKNOWN` | 写操作回包丢失 | — | 读取 `status` 核对，不重发 |
| `CORE_UNAVAILABLE` | 窗口关闭、应用退出中或核心不可用 | — | 稍后重试 |

## 9. 调用示例与 Mock 场景

```ts
const selection = await git.chooseRepository();
if (selection.ok && !selection.value.canceled) {
  const repo = await git.register({ id: newTaskId(), projectId, selectionId: selection.value.selectionId! });
  if (!repo.ok && repo.error.code === 'GIT_REPOSITORY_EXISTS') { /* 定位到 repo.error.repositoryId */ }
}
window.addEventListener('focus', () => void git.status({ repositoryId }));
```

| 场景 | 夹具 | 结果 |
| --- | --- | --- |
| 子目录登记 | `git.directories: ['/r/src']`，`git.repositories: [{ root: '/r', … }]` | 令牌的 `displayPath` 为 `/r` |
| 非仓库目录 | `directories` 中给一个不在任何 `root` 下的路径 | `GIT_NOT_A_REPOSITORY` |
| 取消 | `directories` 为空或给 null | `canceled: true` |

Mock 把每个预置根目录当作一个脚本化仓库，不运行 git，不能证明真实命令行为。

## 10. 跨模块影响

项目被归档后仓库仍可查看与操作（A7）。有仓库登记的项目不能被物理删除（外键 RESTRICT；当前项目只有归档）。退出协调见 [F-A03](application-quit.md)：Git 不进入退出确认列表，只在关闭阶段等待。

## 11. 验证与验收

| 用例 | 需求 | 结果 |
| --- | --- | --- |
| schema 15 升级与回滚，约束（项目外键、根目录唯一且为绝对路径、名称） | GIT-R1 | 通过：`tests/git-schema.test.ts` |
| 登记、重复登记、改名修订、移除、重开数据库后保留、事件 | GIT-R1 | 通过：`tests/git-store.test.ts` |
| 子目录解析为根目录、目录消失或不是仓库时 `unavailable` | AE1、A5 | 通过：`tests/git-runner.test.ts`（临时目录中的真实仓库） |
| 认证失败立即返回、无提示；超时终止；同仓库排队；退出等待 | AE7、AE8、A3 | 通过：同上（本机 HTTP 服务模拟） |
| `.zshrc` 输出不污染环境读取 | GIT-R3 | 通过：同上 |
| 选择令牌只限本窗口、只用一次；Mock 与真实结果一致 | — | 通过：`tests/git-host.test.ts` |
| 真实应用中的对话框与登录 shell 环境 | GIT-R3 | 未验证，见[交付报告](../git-core.md) |

## 12. 已知限制与变更记录

- 凭据助手若仍弹出系统对话框（如钥匙串授权），操作会等到超时。
- 未知 SSH 主机密钥会失败为“认证失败”，需要先在终端连接一次。
- 登录 shell 环境只在第一次 Git 请求时读取；之后修改 `.zshrc` 需重启应用。
- 错误分类依赖 `LC_ALL=C` 下的英文输出，无法识别的归为 `git-failed`，并在最近一次输出中显示原文。

| 日期／版本 | 变化 | 对 UI 的影响 |
| --- | --- | --- |
| 2026-10-21 / Git 0.1.0 | 首次交付 | 新接口 |
