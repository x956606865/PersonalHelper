---
title: Project Git Shortcuts - Plan
type: feat
date: 2026-10-21
artifact_contract: ce-unified-plan/v1
product_contract_source: ce-plan-bootstrap
execution: code
---

# Project Git Shortcuts - Plan

## Goal Capsule

- **Objective:** 在项目内登记本机 Git 仓库，查看状态，执行 fetch／pull／push／切换分支，并从其他分支选择若干提交 cherry-pick，冲突时可中止、继续或跳过。
- **Means:** 仓库登记存 SQLite（schema 15）；git 命令由主进程执行（ARCH-002 进程归主进程管理），沿用 service-shell 的登录 shell 环境；通过版本化 `Git` 0.1.0 契约交付 Mock、IPC、示例与交接（KTD1）。
- **Authority:** 用户明确指令优先；产品范围以 [Git 需求](../modules/git.md) GIT-R1—R14 为准。R-ID 细化行为，KTD 决定实现，U-ID 负责执行。
- **Execution profile:** 交付 F-G01—F-G03 的核心与前端对接能力；正式页面由 UI 实现。自动化验证只在临时目录中的合成仓库（含本地裸仓库作远端）上进行，不碰用户真实仓库。
- **Stop conditions:** 本机 git 版本缺少计划依赖的参数（`--porcelain=v2`、`cherry-pick --skip`、`switch`）；或无法可靠阻止交互式凭据提示。出现时停止相应实现并说明证据。
- **Completion owner:** 实施者完成 U1—U5、验证与交接；不得把 Mock 结果描述为真实 git 行为。

---

## Product Contract

### Requirements

- R1. 登记、改名、移除仓库（移除只删登记，不动磁盘）；目录经原生对话框选择，按仓库根目录去重，同一仓库只属于一个项目（GIT-R1）。
- R2. 状态：当前分支（或分离头指针）、上游、领先／落后数、是否有未提交改动、是否处于 cherry-pick／rebase／merge 进行中（GIT-R2、R9）。
- R3. fetch、pull（`--ff-only`，分叉时本次选择 rebase 或 merge）、push（无上游时先返回“需要建立上游”，确认后 `-u`；不支持强制）、切换分支（GIT-R2、R9—R11）。
- R4. cherry-pick：列出可选提交、按时间顺序应用、冲突时中止／继续／跳过、`-x` 开关（GIT-R5—R9）。
- R5. 每次操作返回执行的命令与输出，仓库内只保留最近一次；同仓库操作排队；退出时最多等待 10 秒（GIT-R12—R14）。
- R6. 禁止交互式凭据输入，认证失败明确报告；不保存凭据（GIT-R3、R4）。
- R7. Mock、真实核心与客户端行为一致，提供示例、桌面验证与交接。

### Assumptions

以下为本计划补充的实现默认值，**未经用户逐项确认**，审阅时可修改。

- A1. **切换到只在远端存在的分支：** 允许，使用 `git switch <name>` 自动建立同名跟踪分支。这在技术上会新建本地分支，但不提供任意命名的新建分支入口。
- A2. **pull 选择 rebase／merge 后出现冲突：** 与 cherry-pick 一样停下并列出冲突文件，提供“中止”（`rebase --abort`／`merge --abort`）和“已在外部解决，继续”；rebase 另提供“跳过”。
- A3. **操作超时：** 本地操作 30 秒，fetch／pull／push 120 秒；超时终止该 git 进程并报告，仓库状态以随后的状态读取为准。
- A4. **可选提交列表：** `git log --cherry-pick --right-only --no-merges HEAD...<来源>`，最多 200 条；合并提交不列出。
- A5. **仓库被移走或已不是 Git 仓库：** 状态返回“仓库不可用”，登记保留，用户可移除。
- A6. **输出大小：** 最近一次输出最多保留 256 KB，超出截断并标注。
- A7. **项目归档：** 归档项目的仓库仍可查看状态与操作（不涉及数据安全），与服务不同。

### Acceptance Examples

| ID | 场景与结果 |
| --- | --- |
| AE1 | 选择仓库子目录登记，记录的是仓库根目录；同一仓库再次登记返回已有登记。 |
| AE2 | 工作区有已修改文件时 pull、切换分支、cherry-pick 被拒绝；只有未跟踪文件时允许。 |
| AE3 | 来源分支有 3 个新提交，其中 1 个内容已 cherry-pick 过，列表只显示 2 个；倒序勾选仍按时间顺序应用。 |
| AE4 | 第 2 个提交冲突：返回冲突文件；“中止”回到操作前的 HEAD；外部解决后“继续”完成剩余提交；“跳过”丢弃该提交继续。 |
| AE5 | 本地与远端分叉时 `--ff-only` 失败并返回“已分叉”；选择 rebase 后成功；能快进时直接成功。 |
| AE6 | 新分支 push 返回“需要建立上游”，确认后推送并建立关联；已有上游直接推送。 |
| AE7 | 远端需要认证而无凭据时立即失败为“认证失败”，不卡住、不弹窗。 |
| AE8 | 同一仓库连续发起两次操作，第二次在第一次结束后执行；退出时等待进行中的操作。 |

### Scope Boundaries

不包含：提交、stash、新建／删除分支入口、合并、rebase 入口（仅 pull 分叉时）、diff、冲突编辑器、强制推送、子模块、Git LFS 专门处理、凭据管理。

---

## Planning Contract

### Key Technical Decisions

- KTD1. **登记在 Worker，执行在主进程。** `GitStore` 保存仓库登记；`GitHost`（主进程）负责目录选择令牌、按仓库排队、执行 git、保存最近一次输出。与服务一致，进程不进入 Worker。
- KTD2. **调用方式。** `execFile('git', ['-C', root, ...args])`，不经过 shell；环境 = 登录 shell 环境快照（启动时用 `-i -l -c 'env -0'` 读取一次，复用 service-shell 的 shell 解析）＋ `GIT_TERMINAL_PROMPT=0`、`GIT_ASKPASS=`、`SSH_ASKPASS=`、`GCM_INTERACTIVE=never`、`GIT_SSH_COMMAND` 未设置时加 `ssh -o BatchMode=yes`、`LC_ALL=C`（便于解析英文输出）。
- KTD3. **纯解析器。** `status --porcelain=v2 --branch -z`、`for-each-ref` 分支列表、`log` 自定义格式（`%x1f` 分隔）与错误分类（认证、非快进、冲突、不是仓库、无上游）写成纯函数并以真实 git 输出样本测试。
- KTD4. **cherry-pick 交给 git 的 sequencer。** 一次 `git cherry-pick [-x] <c1> <c2> …`（按 A4 列表的时间顺序），冲突时 git 自己停下；继续／中止／跳过对应 `--continue`／`--abort`／`--skip`。进行中状态由 `CHERRY_PICK_HEAD`／`sequencer` 目录判断，应用重启后仍可继续或中止。
- KTD5. **公开契约 `Git` 0.1.0。** `chooseRepository`、`register`、`rename`、`unregister`、`list`、`status`、`branches`、`candidates`、`fetch`、`pull`、`push`、`switchBranch`、`cherryPick`、`continueOperation`、`abortOperation`、`skipOperation`、`lastOutput`、`subscribe`。写操作返回操作结果联合（`done`／`needs-choice`／`conflict`／`rejected`）与最新状态。

### Risks

- git 输出格式随版本变化；只解析 porcelain 与自定义格式，错误分类依赖 `LC_ALL=C` 的英文信息，无法识别时归为“git 失败”并原样显示输出。
- 凭据助手若仍弹出系统对话框（如钥匙串授权），会阻塞到超时；记录为限制。

---

## Implementation Units

- **U1. 契约与纯解析：** `src/contracts/git.ts`、`git-wire.ts`、`src/core/git-parse.ts`（状态、分支、日志、错误分类）及测试。
- **U2. 仓库登记：** schema 15（`git_repositories`：项目、根目录、名称、修订）、`GitStore`、Worker 分发；升级与回滚测试。
- **U3. 执行与操作：** 主进程 `GitRunner`（环境快照、排队、超时、输出截断）与全部操作；在临时目录中用 `git init --bare` 作远端的真实仓库测试 AE1—AE8。
- **U4. IPC、客户端与 Mock：** `GitHost`、preload、桥接类型、`GitClient`、共享 Mock、退出协调中等待进行中的 git 操作；Mock 与真实一致性测试。
- **U5. 示例、交接与验证：** `npm run example:git`、`features/git-repositories.md`、`git-sync.md`、`git-cherry-pick.md`、交付报告；桌面与打包验证运行前征得授权。

## Verification Contract

| Gate | 完成条件 |
| --- | --- |
| `typecheck`、`test:contracts` | 契约与解析器可浏览器打包，样本解析正确 |
| `test:task-schema`、`test:core` | schema 15 升级回滚；真实 git 场景全部通过且只使用临时目录 |
| 示例 | `example:git` 用 Mock 演示完整流程 |
| 桌面 | 运行前征得用户授权 |

## Definition of Done

- R1—R7、AE1—AE8 有实现与验证证据；U1—U5 完成。
- 测试不访问网络、不使用用户真实仓库或凭据。
- 交接文档说明首版不做的操作与凭据限制。

## Implementation Decision Record

- **2026-10-21 — U1:** 解析器的测试样本取自本机 git 2.54（Apple Git-157）在临时目录合成仓库中的真实输出（`LC_ALL=C`、隔离全局配置）：状态 v2（含重命名的附加路径、含空格的冲突路径、`(initial)`／`(detached)`）、`for-each-ref`、`log`、cherry-pick 冲突、`--ff-only` 分叉、推送被拒（`non-fast-forward`／`fetch first`）、无上游、切换时工作区不干净、非仓库。认证失败需要真实远端，样本使用 git 与 SSH 的标准提示文本；分类时认证先于网络判断，因为 SSH 拒绝密钥时也会出现“Could not read from remote repository”。写操作的结果（完成、需要选择、冲突、被拒绝）都作为成功返回值并附最新状态，只有校验、找不到仓库、修订冲突等才是错误码。分支名在契约层拒绝以 `-` 开头和 `..`、`~`、`^`、`@{` 等修订表达式，避免被当作参数或范围；cherry-pick 只接受完整哈希。最近一次输出超过 256 KB 时保留末尾（结论在末尾）。Worker 侧的内部操作（登记写入根目录）随 U2 定义。
- **2026-10-21 — U2:** 登记只存根目录（主进程解析选择后传入），Worker 不运行 git。同一根目录再次登记（无论哪个项目）返回 `GIT_REPOSITORY_EXISTS` 并带已有登记 id，实现“同一仓库只属于一个项目”；默认名称取根目录末段并截到 80 字。项目外键为 RESTRICT：有仓库登记的项目不能被物理删除（与现有项目只归档不删除一致）。改名与移除使用修订号并发保护，改名为相同名称不增加修订。移除只删登记，不动磁盘。`git.get` 与 `git.registerRoot` 只在 Worker 内部契约中，不进入公开 `Git` 0.1.0。
- **2026-10-21 — U3:** 与 KTD2 的两处差异：（1）不设置 `GIT_SSH_COMMAND`，以免覆盖用户的 `core.sshCommand`；改为让 git 以新会话（`detached`，无控制终端）运行，并设 `SSH_ASKPASS=`、`SSH_ASKPASS_REQUIRE=never`，ssh 因此既无终端也无对话框可用，主机密钥未知时失败为“认证失败”。（2）额外设 `GIT_EDITOR=true`、`GIT_MERGE_AUTOEDIT=no`，让 `--continue` 与 merge 直接使用默认提交信息；并清除 shell 中可能导出的 `GIT_DIR`、`GIT_WORK_TREE` 等变量。登录 shell 环境用 NUL 分隔的标记定位 `env -0` 输出，`.zshrc` 打印的内容不会混入；读取失败时退回应用自身环境。写操作排队，读操作（状态、分支、候选）不排队，以 `GIT_OPTIONAL_LOCKS=0` 运行；写操作开始前重新读取状态并执行 GIT-R9 检查（工作区有改动、进行中操作、分离头指针）。cherry-pick 的顺序用 `rev-list --topo-order --reverse <所选> --not HEAD` 求出，父提交总在子提交之前，同一秒内的提交也不会乱序；所选提交有任何一个已在当前分支或不存在时整体拒绝。搜索条件对提交信息或作者做“或”匹配，在最多 200 条候选内筛选（git 自带的 `--grep` 与 `--author` 是“且”）。pull 的 ff-only 使用 `--no-rebase --ff-only`、merge 使用 `--no-rebase --ff`，避免被用户的 `pull.rebase`／`pull.ff` 配置改变含义。推送新分支使用 `git push --set-upstream <远端> HEAD`，远端取 origin，没有 origin 时取第一个。命令失败后若 git 仍处于进行中状态，一律返回冲突结果（含“提交变为空”这类无冲突文件的停止）。只有写操作的命令与输出会被记为“最近一次输出”。测试用 `GIT_CEILING_DIRECTORIES` 防止临时目录向上找到 reiPanel 自身的仓库。
- **2026-10-21 — U4:** 目录选择时就用 `rev-parse --show-toplevel` 解析根目录，非仓库目录在选择阶段返回 `GIT_NOT_A_REPOSITORY`，令牌里存的已是根目录，登记时不再访问磁盘。读写操作先向 Worker 读取登记（`git.get`）得到根目录，渲染进程从不传入路径。写操作完成后由主进程广播 `git.changed`（reason `operation`），登记类事件仍由 Worker 发出。退出不弹确认（GIT-R14）：关闭阶段先让 GitHost 拒绝新请求，再 `drain` 最多 10 秒，超时只记录日志并继续关闭；查找登记期间开始退出的写操作也会被拒绝，不会排到等待之后。登录 shell 环境在第一次 Git 请求时才读取并缓存，启动不等待用户的 shell。Mock 把每个预置根目录当作脚本化仓库，按真实规则改变分支、领先／落后、候选与进行中状态；“继续”视为已在外部解决。窗口重新获得焦点时刷新状态（GIT-R13 后半）由界面调用 `status` 实现，核心不轮询。
- **2026-10-21 — U5:** 沿用此前交付单元的做法，schema 升级随交付把应用版本升到 0.0.17（`package.json` 与 `package-lock.json` 的自身版本）。示例中的 `operateAndConfirm` 说明回包丢失时以读取状态核对、不重发写操作。交接文档如实记录：冲突或其他操作进行中时，除继续／中止／跳过外的所有写操作（含 fetch、push）都被拒绝。

## Implementation Progress

| 单元 | 状态与提交 | 实际证明 |
| --- | --- | --- |
| U1 | 完成，20c99e9 | `Git` 0.1.0 契约与 wire、4 个错误码、状态／分支／日志解析、报错分类、输出截断；以真实 git 输出样本测试，新增 4 项，`test:contracts` 360 项全部通过 |
| U2 | 完成，d20694e | schema 15 `git_repositories`（项目外键 RESTRICT、根目录唯一且为绝对路径、名称去首尾空格、修订）；`GitStore` 列表／读取／登记根目录／改名／移除与 `git.changed` 事件；Worker 内部操作 `git.get`、`git.registerRoot`；新增 schema 测试 2 项（升级回滚、约束）与 store 测试 1 项；`test:task-schema` 9、`test:contracts` 360、`test:core` 359 项全部通过 |
| U3 | 完成，1fe831a | `GitRunner`（参数数组调用、不经 shell，按仓库排队写操作，超时先 SIGTERM 后 SIGKILL 整个进程组，输出保留末尾 256 KB）与登录 shell 环境读取 `readLoginEnvironment`；全部 11 个操作及根目录解析。新增 `git-runner.test.ts` 6 项，在临时目录用裸仓库作远端、本机 HTTP 服务模拟认证失败与无响应，覆盖 AE1—AE8、A1、A3、A5，连续 3 次通过；`test:contracts` 360、`test:core` 365 项全部通过 |
| U4 | 完成，2d39ce1 | `GitHost`（窗口绑定、一次性的目录选择令牌，选择时即解析为仓库根目录；写操作后广播 `git:changed`）、`GitClient`、preload 与桥接类型 `window.reiPanel.git`、共享 Mock `src/mocks/git.ts`（接入 workspace）；退出时关闭 GitHost 并最多等待 10 秒。拒绝文案移入契约供真实与 Mock 共用。新增 `git-host.test.ts` 3 项（选择令牌、事件与关闭、真实与 Mock 一致性）；`test:task-schema` 9、`test:contracts` 360、`test:core` 368 项全部通过；Mock 与客户端可按浏览器目标打包 |
| U5 | 完成，708ebef；验证回填未提交 | `example:git` 与示例测试 2 项；F-G01—F-G03 三份对接文档、[交付报告](../engineering/git-core.md)、索引、README 与存储文档；应用升到 0.0.17。`test:contracts` 362、`test:task-schema` 9、`test:core` 368 项全部通过；经授权运行 `test:desktop`、`package`（0.0.17）、`test:desktop:packaged` 均通过（smoke 无 Git 专项检查） |
