# Git 快捷操作交付记录

更新日期：2026-10-21。应用 0.0.17；Git 0.1.0；SQLite schema 15。实施依据见[计划](../plans/2026-10-21-1734-feat-project-git-plan.md)，需求见 [GIT-R1—R14](../modules/git.md)。

## 已交付

用户在项目内通过原生对话框登记本机 Git 仓库（选子目录也登记仓库根目录），查看当前分支、上游、领先／落后、未提交改动与进行中的操作；执行 fetch、pull（默认只快进，分叉时本次选择 rebase 或 merge）、push（没有上游时先询问，不支持强制推送）、切换分支；从其他分支列出可选提交，按提交顺序 cherry-pick，冲突时中止、外部解决后继续或跳过。每次写操作保留最近一次的命令与输出。

| 功能 | 前端对接 |
| --- | --- |
| F-G01 仓库登记、状态与运行环境 | [git-repositories.md](features/git-repositories.md) |
| F-G02 fetch、pull、push 与切换分支 | [git-sync.md](features/git-sync.md) |
| F-G03 从其他分支 cherry-pick | [git-cherry-pick.md](features/git-cherry-pick.md) |

真实入口为 `window.reiPanel.git`（tasks 模式）；共享 Mock 为 `createMockWorkspaceClient({ git: { directories, repositories } }).git`；`npm run example:git` 运行完整客户端示例。

## 实现与数据边界

| 层 | 代码与责任 |
| --- | --- |
| 契约 | [git.ts](../../src/contracts/git.ts)、[git-wire.ts](../../src/contracts/git-wire.ts)、[客户端](../../src/client/git-client.ts)：输入校验（分支名不能像参数或修订表达式，提交只收完整哈希），回包与请求的仓库对应 |
| 纯解析 | [git-parse.ts](../../src/core/git-parse.ts)：porcelain v2 状态、分支、日志、错误分类、输出截断；无 Node 依赖 |
| 存储 | [schema 15](../../src/core/schema/0015-git-repositories.sql)、[GitStore](../../src/core/git-store.ts)：只存登记，Worker 不运行 git |
| 执行 | [GitRunner](../../src/main/git-runner.ts)、[登录 shell 环境](../../src/main/service-shell.ts)：主进程内，参数数组调用，不经 shell |
| 宿主 | [GitHost](../../src/main/git-host.ts)、[app.ts](../../src/main/app.ts)、[preload](../../src/preload/index.ts)：窗口绑定的一次性目录令牌，退出时等待 |
| Mock | [mocks/git.ts](../../src/mocks/git.ts)：脚本化仓库，不运行 git |

渲染进程从不传入路径：选择时主进程解析出根目录并发放令牌，之后每次操作都按登记 ID 从 Worker 读取根目录。reiPanel 不保存、不读取任何 Git 凭据；git 与 ssh 运行时没有终端，也被禁止使用密码对话框。

## 影响范围（Impact analysis）

- **数据库**：schema 15 新增 `git_repositories` 表与一个索引；不改动已有表，旧库自动升级。项目外键为 RESTRICT：有仓库登记的项目不能被物理删除（当前项目只有归档，无删除入口）。
- **桥接**：`window.reiPanel` 新增 `git`；共享 Mock 的 `WorkspaceClient` 新增 `git`，新增可选项 `git`。其他客户端无变化。
- **主进程**：新增 17 个 `git:*` IPC 通道与 `git:changed` 事件；关闭阶段新增“关闭 GitHost 并最多等待 10 秒”。第一次 Git 请求时读取一次登录 shell 环境。
- **服务模块**：`service-shell.ts` 新增 `readLoginEnvironment`，服务启动方式不变。
- **Worker**：新增内部操作 `git.list/get/registerRoot/rename/unregister`；资源事件新增 `git.changed`。
- **错误码**：新增 `GIT_REPOSITORY_NOT_FOUND`、`GIT_REPOSITORY_EXISTS`、`GIT_REPOSITORY_CONFLICT`、`GIT_NOT_A_REPOSITORY`。
- **版本与脚本**：应用 0.0.16 → 0.0.17；新增 `example:git`；没有新增依赖。

## 可能回归点（Regression risks）

- **迁移**：旧库升级到 15 后不能再被旧版应用打开。
- **退出**：有 Git 写操作进行中时，退出最多多等 10 秒；Worker 在此之后才关闭。
- **按错误码分支的通用代码**：新增 4 个错误码，穷举错误码的代码需要处理。
- **测试改动**：多处旧测试的 schema 版本断言从 14 改为 15；`release-schema` 测试固定在第 14 版迁移上。
- **凭据**：凭据助手若弹出系统对话框，操作会等到超时（120 秒）。

## 验证

### 已执行

| 命令 | 结果 |
| --- | --- |
| `npm run typecheck` | 通过 |
| `npm run test:contracts` | 362 项全部通过（含解析器样本 4 项、示例 2 项） |
| `npm run test:task-schema` | 9 项全部通过（含 schema 15 升级回滚与约束 2 项） |
| `npm run test:core` | 368 项全部通过（含 store 1 项、真实 git 6 项、Host 与 Mock 一致性 3 项） |
| `npm run example:git` | 通过：登记、分叉 pull、冲突 cherry-pick、中止、继续、push |
| Mock 与客户端按浏览器目标打包 | 通过（单独的 esbuild 检查） |
| `npm run test:desktop` | 通过：双窗口、两次完整启动，检查数 observer／driver 为 77／95 与 69／82，迁移到 schema 15，证据目录 `.cache/desktop-tests/development-yBam2B` |
| `npm run package` | 通过：`out/reiPanel-darwin-arm64/reiPanel.app`，版本 0.0.17 |
| `npm run test:desktop:packaged` | 通过：检查数同上，证据目录 `.cache/desktop-tests/packaged-rUb0QH`；结束后无残留应用进程 |

桌面 smoke 没有 Git 专项检查：它证明 schema 15 在开发版与打包版中正常迁移、带 `git` 的桥接能加载且原有功能不受影响，不证明真实应用中的 Git 操作。真实 git 测试全部在 `.cache/` 下的临时目录进行：以本地裸仓库作远端，隔离 HOME 与全局配置，禁用系统配置，并用 `GIT_CEILING_DIRECTORIES` 防止找到 reiPanel 自身的仓库；认证失败与远端无响应用本机 HTTP 服务模拟。测试不联网，不使用用户的仓库或凭据，结束后临时目录已清除。`git-runner` 测试单独连续运行 3 次均通过。本机 git 为 2.54.0（Apple Git-157）。

### 未执行（需要用户操作）

- 真实应用中的原生目录对话框、登录 shell 环境读取，以及对真实远端（GitHub 等）的 SSH／凭据助手：需用户在自己的仓库上手动确认。

## 自测清单（Test checklist）

- [ ] 在项目中选择某仓库的子目录，确认登记的是仓库根目录；再次登记同一仓库提示已登记。
- [ ] 选择一个普通目录，提示不是 Git 仓库。
- [ ] 修改一个已跟踪文件后 pull／切换分支被拒绝；只新建未跟踪文件时允许。
- [ ] 本地与远端分叉时 pull 提示选择；选择 rebase 后成功。
- [ ] 新建分支后 push 提示建立上游，确认后推送成功，状态显示上游。
- [ ] 从另一分支选 2—3 个提交 cherry-pick，制造冲突：中止后 HEAD 不变；在编辑器解决并暂存后继续完成；或跳过。
- [ ] 对需要认证但没有凭据的远端 fetch，立即提示认证失败，没有弹窗。
- [ ] 查看最近一次输出，命令与终端写法一致。
- [ ] 在终端里切换分支后回到窗口，状态刷新（需要 UI 在获得焦点时调用 `status`）。
- [ ] 执行 fetch 的同时退出应用，不弹确认，应用在操作结束后（最多 10 秒）退出。

## 限制与接入注意

- 项目内 Git 面板尚未实现；窗口获得焦点时刷新状态由 UI 负责。
- 不做提交、stash、新建／删除分支、合并入口、diff、冲突编辑器、强制推送、子模块与 LFS 的专门处理（GIT-R2）。
- 登录 shell 环境只在第一次 Git 请求时读取；修改 `.zshrc` 后需重启应用。
- 未知 SSH 主机密钥会失败为“认证失败”，需先在终端连接一次。
- 错误分类依赖 `LC_ALL=C` 下的英文输出；无法识别时为 `git-failed`，原文见最近一次输出。
