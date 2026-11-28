# VS Code 全体验 Git 源代码管理工作台与三路冲突解决器（M1–M6）

- Workstream ID：`FTR-2026-11-28-git-workbench`
- 创建日期：2026-11-28
- 状态：已完成（M1–M6 全量交付通过，待归档）

## 背景

当前项目的 Git 模块（`src/renderer/pages/git.tsx`、`src/main/git-runner.ts`）按早期快捷操作范围（`GIT-R1`～`GIT-R14`）仅提供了仓库状态概览、`fetch / pull / push`、切换分支及 `cherry-pick`。在真实日常研发中仍存在明显断层：

1. **看不见改动明细，也无法在工作台内暂存、还原与提交**：仅显示「有未提交改动」和未跟踪计数，没有 VS Code Source Control 式的冲突/暂存/工作区变更树（List / Tree 双视图）、状态字母徽标（`M/A/D/R/U`），也无法直接在应用内写 Commit Message、执行 `Commit / Commit & Push / Amend`。
2. **看不见代码 Diff，更无法按 Hunk 或按选中行局部暂存**：无法对比 `Index ↔ Working Tree` 或 `HEAD ↔ Index`，无法像 VS Code 那样查看词级差异高亮、折叠未改动上下文，也无法把一个文件里的某一个 Hunk 或某几行单独暂存/取消暂存/放弃。
3. **遇到冲突必须切出工作台**：当 `cherry-pick`、`pull --rebase` 或 `merge` 停在冲突时，只能列出文件名让用户去外部工具手改 `<<<<<<<` 标记；缺少 VS Code Merge Editor 式的「Current vs Incoming 左右点选对照 + 下方 Result 实时合成与微调 + 一键 Complete Merge 自动暂存并继续」闭环。
4. **缺少 Stash 暂存堆栈、完整分支管理与可视化提交历史/单文件演进历史**：切分支被脏工作区阻拦时无法一键 Stash 暂存与预览恢复；缺少新建/重命名/删除分支、最近提交图谱引用徽标、点击提交查看变更文件 Diff 以及单文件历史（Timeline / File History）。

用户已确认全部推荐设计方案，并要求将本计划细化至**可直接通过 `/goal` 目标模式无人值守完整交付、全方位还原 VS Code Git 工作台与三路冲突解决器核心体验**的精细度。全流程采用**路线 A（原生 React + 项目已安装 `diff@9.0.0` + 本机 `git` CLI 索引阶段能力）**，零新增 npm 依赖、零 DB schema 改动、严守 CSP 与禁单边色条视觉红线。

---

## 已锁定的设计决策（无需在执行期再次中断询问）

1. **主工作区布局形态**：采用「顶部紧凑仓库切换胶囊条与同步操作栏（仓库切换、分支可搜索选择器、同步 `↑ahead ↓behind`、`fetch / pull / push / 发布分支`）+ 主体双栏工作台（左栏：Commit 输入框 + 冲突/暂存/更改文件列表或目录树 + 底部可折叠的 Stashes / Commits / Cherry-pick / 命令输出抽屉；右栏：主画布，动态承载双模式 Diff 编辑器、三路合并冲突解决器、Stash Diff 预览或单次提交详情检查器）」。
2. **三路冲突解决器落盘联动**：点击主按钮 **「完成合并并暂存（Complete Merge）」** 时，将下半区合并结果安全写回工作区文件并自动执行 `git add -- <path>` 移入暂存区（若结果中仍存在未处理冲突块或残留冲突标记，弹出二次确认提示后再执行）；自动聚焦下一个未解决冲突文件；当所有冲突文件清空后，顶部横幅直接高亮 **「继续 cherry-pick / 继续 rebase / 完成合并提交」** 一键收尾。
3. **体积/二进制安全边界与放弃更改确认**：
   - 主进程读取文本快照前先通过 `git cat-file -s` 或 `fs.lstat` 检查体积，上限 **`1 MiB`（`1,048,576` 字节）**，并扫描前 `8 KB` 是否含 `\0` 字节识别二进制文件；超限或二进制文件返回元数据提示而不拉取全文阻塞渲染（二进制冲突额外提供「采用当前版本 / 采用传入版本」整文件检出暂存按钮）。
   - 执行「放弃更改（Discard）」（含单文件放弃、删除未跟踪新文件、放弃 Hunk/选中行、批量放弃全部）一律弹出清晰说明后果的二次确认对话框。

---

## 目标（Goals）

1. **M1 — VS Code 风格源代码管理侧栏（Source Control）与完整提交工作流**：
   - 紧凑多仓库切换头与同步栏（显示当前分支、`↑ahead ↓behind`、一键同步/拉取/推送/抓取、无上游一键「发布分支」）。
   - 置顶多行 Commit Message 面板：支持首行字数提示、编辑框内 `⌘Enter / Ctrl+Enter` 提交、主按钮与组合操作（**提交 Commit / 提交并推送 Commit & Push / 修正上次提交 Amend**，勾选 Amend 时支持自动回填 `HEAD` 提交说明；暂存区为空但工作区有改动时支持确认后「全部暂存并提交」；`merge` 解决完冲突时自动预填 `.git/MERGE_MSG`）。
   - 结构化变更分组（**合并冲突 Merge Changes**、**暂存的更改 Staged Changes**、**更改 Changes 含 Untracked**）：支持 **列表视图（List）与紧凑目录树视图（Tree，单子目录自动折叠为 `a/b/c`）** 一键切换、按路径搜索过滤、单文件与组级批量暂存（`+`）/取消暂存（`-`）/放弃更改（`↶`）、复制相对路径，以及严格右对齐的 VS Code 状态徽标（`M / A / D / R / C / U`）。
2. **M2 — 双模式高精度代码 Diff 编辑器（Inline & Side-by-Side Diff Viewer）**：
   - 支持 **左右并排（Side-by-Side）** 与 **行内（Inline）** 视图无缝切换，支持 `Index ↔ Working Tree`（未暂存）与 `HEAD ↔ Index`（已暂存）对比切换。
   - 基于 `jsdiff`（`structuredPatch` + `diffWordsWithSpace`）实现**行内词级差异高亮**、等宽双列行号、**长段未改动上下文折叠与分段/全部展开**、**忽略空白字符切换（Ignore Whitespace）**、**上一处/下一处差异跳转（↑ / ↓）** 与上一文件/下一文件快速切换。
   - 内置零依赖轻量语法着色器（注释/字符串/关键字/数字/类型，覆盖 TS/TSX/JS/JSON/CSS/HTML/Python/Go/Rust/Shell/SQL/Markdown），妥善展示新增、删除、重命名（含相似度）、可执行权限变更、二进制与超 `1 MiB` 大文件状态。
3. **M3 — 交互式 Hunk 与选中行局部暂存/取消暂存/还原（Interactive Hunk & Line Staging）**：
   - Diff 视图每个改动块（Hunk）头部提供一键 **「+ 暂存此块」「- 取消暂存此块」「↶ 放弃此块」**。
   - 支持在 Diff 行上点击或 `Shift+点击` 多选任意新增/删除行，动态浮现 **「暂存所选 N 行」「取消暂存所选 N 行」「放弃所选 N 行」**，由纯函数精确构造合法 unified patch 并经 `git apply --cached --unidiff-zero -`（stdin 管道）无临时文件原子应用。
4. **M4 — VS Code 同款三路合并冲突解决器（3-Way Merge Editor）**：
   - 主进程读取 `:1:<path>`（Base）、`:2:<path>`（Current / Ours）、`:3:<path>`（Incoming / Theirs）及工作区冲突文件，完整支持 `UU`（双方修改）、`AA`（双方新增）、`UD / DU`（单方修改单方删除）与二进制冲突。
   - **上半区左右双栏对照**（Current vs Incoming，可选展开 Base 对照），每个冲突块配备四态点选胶囊（**采用当前 / 采用传入 / 保留双方·当前在前 / 保留双方·传入在前**）与词级差异着色；顶部显示 **「剩余 N 处冲突」** 与 **「↑ 上一处 / ↓ 下一处冲突」** 导航。
   - **下半区「合并结果（Result）」实时合成与手改微调**：上方点选实时更新下方结果，同时允许直接手动编辑融合代码（手改块自动标为 `手动已编辑` 不被其他块按钮覆盖）；点击 **「完成合并并暂存」** 原子落盘 + `git add`，全部解决后一键触发 `continueOperation` 完成 `cherry-pick / rebase / merge`。
5. **M5 — Stash 暂存柜、完整分支管理、提交历史检查器与单文件历史（Timeline）**：
   - **Stash 暂存堆栈**：支持带备注推入 Stash（可选包含未跟踪文件 `-u` 或保留暂存区 `--keep-index`）、查看 Stash 列表、点击任意 Stash 在右侧直接预览其变更文件与 Diff、执行 Apply / Pop / Drop；当切分支或 Pull 因本地改动被拒时提供一键「Stash → 执行 → Pop」快捷辅助。
   - **完整本地分支管理**：可搜索分支下拉面板、基于当前 HEAD 或指定提交/分支新建并切换分支、重命名本地分支、安全删除分支（`-d` 及未合并确认后 `-D`）。
   - **提交历史与单文件 Timeline**：展示带分支/远端/Tag 引用胶囊与 Merge 标识的提交历史列表（支持按关键词/作者/哈希检索），点击提交在右侧检查器查看完整提交信息、变更文件清单及任意文件的提交 Diff；支持在任意文件上打开 **单文件提交历史（`git log --follow -- <path>`）**。
6. **M6 — 全量单测、桌面打包、10 场景针对性 E2E 与深浅双主题像素级截图自审收尾**：
   - 通过全部 TypeScript 类型检查、浏览器端契约隔离打包测试、Electron 主进程真实 Git 仓库单测、打包版 Playwright E2E（10 个核心场景）及至少 10 张真实截图逐张人工级视觉自检，输出中文 `WALKTHROUGH.md` 并同步更新 `ai-wiki`。

---

## 非目标（Non-goals）

- **不安装任何新 npm 依赖**：完全基于项目已有的 `diff@9.0.0`、`zod@4.6.7`、React 19 与本机 `git` CLI，禁止引入 `monaco-editor`、`@codingame/monaco-vscode-api` 或 CodeMirror。
- **不做任何数据库表结构变更或迁移**：`reipanel.sqlite` 保持零改动；既有 `GitStatus` 字段与 18 个存量 `GitClient` 方法保持 100% 向后兼容。
- **不放宽渲染进程 CSP，严禁 HTML 内联 `style` 属性**：`src/renderer/index.html` 的 CSP 为 `style-src 'self'; style-src-elem 'self' 'unsafe-inline'`（未开放 `style-src-attr`），新增前端组件一律通过 `src/renderer/pages/git.css` 中的语义化 CSS 类控制样式。
- **严禁任何方向的单边色条（`AGENTS.md` 硬红线）**：Diff 新增/删除行、Hunk 聚焦框、三路冲突块、选中文件行、选中代码行与焦点态，一律使用整行/整块柔和底色（配合 `oklch(...)` 深浅自适应）、行号列底色、字重或完整四边圆角边框/内轮廓，绝不使用 `border-left/right/top/bottom` 色条、单侧 `box-shadow: inset` 或渐变伪元素色条。
- **不做复杂多泳道曲线拓扑画布或交互式 `rebase -i` 变基编排器**；继续遵守 `GIT-R4`（不存凭据、禁终端交互提示）与 `GIT-R11`（不支持 `--force` 强推）。

---

## 影响范围与模块职责设计

### 新增文件

- `src/core/git-diff.ts`（纯浏览器安全，零 `node:*` 依赖）：
  - 基于 `diff`（`structuredPatch`、`diffWordsWithSpace`）构建 `GitFileDiffModel`（Inline 行序列、Side-by-Side 左右配对行序列、词级高亮片段、未改动折叠区段计算）；
  - 实现 `buildHunkPatch` 与 `buildSelectedLinesPatch`（精确重算 unified diff `@@` 行号与计数、保留 `\ No newline at end of file`，供 Hunk 级与行级暂存/取消暂存/放弃使用）；
  - 实现 `tokenizeCodeLine(line, ext)` 轻量多语言词法着色 token 切分纯函数。
- `src/core/git-merge.ts`（纯浏览器安全，零 `node:*` 依赖）：
  - 解析工作区冲突文本与 Base/Current/Incoming 三路内容，生成 `GitConflictDocument`（非冲突上下文段 + 编号冲突块列表，兼容 `UU`、`AA`、`UD`、`DU`）；
  - 四态决策（`current` / `incoming` / `both-current-first` / `both-incoming-first`）与单块手动微调（`manual`）合成纯函数 `composeConflictResult`；
  - 剩余未决冲突计数与冲突标记（`<<<<<<<` / `=======` / `>>>>>>>`）残留检测纯函数。
- `src/renderer/pages/git-changes.tsx`：
  - VS Code 风格左侧源代码管理面板（置顶 Commit 框 + `Commit / Commit & Push / Amend` 操作组、搜索框、List / Tree 紧凑目录树切换、冲突/暂存/更改三组折叠树、严格对齐的状态字母徽标与行级操作按钮）。
- `src/renderer/pages/git-diff-view.tsx`：
  - 右侧双模式 Diff 编辑器（面包屑、Staged/Unstaged 切换、Inline/Side-by-Side 切换、忽略空白切换、上下差异/上下文件跳转、折叠上下文展开条、Hunk 操作胶囊、多选行局部暂存/还原浮条、轻量语法高亮与二进制/大文件/重命名空态）。
- `src/renderer/pages/git-merge-editor.tsx`：
  - 右侧 VS Code 同款三路冲突解决器（顶部剩余冲突计数与上下冲突定位、全局采用当前/传入/重置、可选 Base 对照、上半区 Current vs Incoming 双栏同步点选、下半区 Result 实时合成与手改编辑器、`UD/DU`/二进制专用解决面板、底部/顶部「完成合并并暂存」闭环按钮）。
- `src/renderer/pages/git-history.tsx`：
  - Stash 暂存堆栈抽屉与右侧 Stash Diff 预览器、分支管理弹窗（新建/重命名/安全删除分支）、提交历史列表（含 HEAD/分支/Tag 引用胶囊）与右侧单次提交详情检查器 + 单文件 Timeline 历史视图。
- `src/renderer/pages/git.css`：
  - Git 工作台全量布局、深浅双主题 Diff 与三路冲突配色、紧凑目录树、按钮对齐及焦点态样式（零单边色条、零 CSP 违规）。
- 测试与验收脚本：
  - `tests/git-diff.test.ts`：Diff 双模式对齐、词级高亮、折叠区展开、轻量词法切分、单 Hunk 与多选行 Patch 构造单测。
  - `tests/git-merge.test.ts`：`UU / AA / UD / DU` 三路冲突解析、四态点选、单块手改保留、冲突残留检测单测。
  - `tests/git-layout-alignment.test.tsx`：变更列表 List/Tree 渲染及同级文件行状态徽标对齐组件单测（不直接依赖 `window.reiPanel`）。
  - `tests/git-runner-workbench.test.ts`：主进程 `GitRunner` 在真实临时 Git 仓库上的暂存/取消暂存（含空仓首提）、放弃修改、Hunk/行级 `applyPatch`、Commit/Amend、三路冲突读取与解决、路径越界与符号链接拦截、Stash、分支增删改及提交/文件历史集成测试。
  - `scripts/git-workbench-smoke.mjs`：打包版 Electron 10 场景全链路 Playwright E2E 与深浅双主题高清截图生成 + DOM 几何对齐断言脚本。

### 修改文件

- `docs/modules/git.md`：更新模块定位说明并按 M1～M5 补充正式需求编号（`GIT-R15` 起）。
- `src/contracts/git.ts`、`src/contracts/git-wire.ts`、`src/client/git-client.ts`：在完全保留存量类型与 18 个操作不变的前提下，新增结构化变更、文件 Diff、暂存/取消暂存/丢弃、Hunk/行级 Patch 应用、Commit、三路冲突读取与写回解决、Stash 全套操作、分支新建/重命名/删除、提交历史/提交详情与单文件历史契约。
- `src/core/git-parse.ts`：新增 `parseGitChanges`（解析 `status --porcelain=v2 -z` 明细含普通变更 `1`、重命名/复制 `2`、未合并冲突 `u` 含双方 stage mode 与 `XY` 子码、未跟踪 `?`）、`parseGitStashList`、`parseGitLogDetailed`（含 `%D` refs 装饰与完整 `%B` 正文）、`parseGitCommitFiles`。
- `src/main/git-runner.ts`、`src/main/git-host.ts`：
  - 为 `GitRunner.run` 增加可选 `stdin?: string | Buffer` 管道写入与二进制安全 `runRaw`（Buffer 输出 + 体积上限保护）；
  - 实现 `resolveSafeRepoPath(root, relPath)`（禁止空路径、绝对路径、`..` 逃逸、`.git` 内部目录直写，并在写入/删除前用 `lstat` 校验目标与各级父目录不含逃逸符号链接）；
  - 实现 M1～M5 全部新增 `GitRunner` 方法并接入 `GitHost`（所有写操作走仓库级串行队列 `this.queues` 并在完成后广播 `git:changed`）。
- `src/mocks/git.ts`：完整实现新增 `GitClient` 接口的内存模拟，确保契约与 Mock 测试全绿。
- `src/renderer/pages/git.tsx`（及必要的 `src/renderer/index.tsx` 样式引入）：重构为紧凑顶栏 + 左右双栏 VS Code 工作台架构，消除旧内联 `style` 属性，完整串联 M1～M5 各子面板与既有 `CherryPickCard` / `OutputCard` / 分叉拉取弹窗。
- `scripts/test-contracts.mjs`：将 `src/core/git-diff.ts`、`src/core/git-merge.ts` 加入 browser bundle 入口检查，并将 `tests/git-diff.test.ts`、`tests/git-merge.test.ts`、`tests/git-layout-alignment.test.tsx` 加入单测运行列表。
- `ai-wiki/`：持续维护进度状态，最终补齐 `WALKTHROUGH.md`、`project-capabilities.md`、`project-structure.md`、`INDEX.md`。

---

## 实施步骤（Implementation Steps，按 M1 → M6 渐进式测试先行推进）

> 执行纪律：每进入一个 Mx 阶段，先将本文档对应阶段标题更新为 `（开发中）`，完成并通过该阶段验证命令后立即勾选 Progress Checklist 并更新为 `（已完成）`，确保跨轮次上下文清晰可追踪。

### M1：VS Code 风格源代码管理侧栏与完整提交工作流（已完成）

1. **补充需求文档**：
   - 修改 `docs/modules/git.md`，新增 `GIT-R15`～`GIT-R20`（结构化变更列表与 List/Tree 切换、暂存/取消暂存/带确认放弃更改、Commit / Commit & Push / Amend 与空暂存智能引导）。
2. **明细状态解析与契约扩展（测试先行）**：
   - 在 `tests/git-parse.test.ts` 新增 `parseGitChanges` 用例（覆盖已暂存新增/修改/删除/重命名含原路径、工作区修改/删除、同时存在暂存与工作区二次修改 `MM`、未跟踪文件 `?`、以及 `UU/AA/UD/DU` 各类冲突子状态，同时确保原 `parseGitStatus` 用例一字不改继续通过）。
   - 在 `src/core/git-parse.ts` 实现 `parseGitChanges`；在 `src/contracts/git.ts`、`src/contracts/git-wire.ts`、`src/client/git-client.ts`、`src/mocks/git.ts` 新增：`changes`、`stage`（单/多路径或全部）、`unstage`（单/多路径或全部）、`discard`（已跟踪还原 `git checkout --` / `git restore --worktree` 与未跟踪安全删除）、`commit`（支持 `message`、`amend`、`allowEmpty` 合并提交场景）及 `headCommitMessage`（供勾选 Amend 或 `.git/MERGE_MSG` 预填）。
   - 验证：`./node_modules/.bin/tsc --noEmit && node scripts/test-contracts.mjs`。
3. **主进程 `GitRunner` 路径安全边界、暂存还原与提交实现（测试先行）**：
   - 新建 `tests/git-runner-workbench.test.ts`，先写失败单测覆盖：空仓库首次 `stage → unstage → stage → commit`、含空格与中文文件名、重命名检测、`MM` 双态文件独立 `stage/unstage`、`discard` 已跟踪修改与未跟踪新文件、`commit --amend`、以及传入 `../outside` 或符号链接逃逸路径时返回校验拒绝。
   - 在 `src/main/git-runner.ts` 与 `src/main/git-host.ts` 实现 `resolveSafeRepoPath`、`stdin` 管道支持（`git commit -F -`）及上述操作（注意空仓库 `head === null` 时取消暂存自动走 `git rm --cached -- <paths>`，常规仓库走 `git reset -q HEAD -- <paths>`）。
   - 验证：用 esbuild 编译并运行 `ELECTRON_RUN_AS_NODE=1 ./node_modules/.bin/electron --test` 执行 `git-runner.test`、`git-host.test`、`git-runner-workbench.test` 全绿。
4. **前端源代码管理面板与紧凑顶栏改造**：
   - 新建 `tests/git-layout-alignment.test.tsx`，验证 `git-changes.tsx` 的分组计数、List / 紧凑目录树折叠逻辑及状态字母徽标结构。
   - 实现 `src/renderer/pages/git-changes.tsx`、`src/renderer/pages/git.css` 并重构 `src/renderer/pages/git.tsx` 骨架（顶部紧凑多仓库胶囊 + 同步操作栏 + 左侧 Source Control 面板 + 右侧主工作区容器 + 二次确认放弃更改对话框）。
   - 验证：`./node_modules/.bin/tsc --noEmit && node scripts/test-contracts.mjs && node scripts/build.mjs`。

### M2：双模式高精度代码 Diff 编辑器（Inline & Side-by-Side）（已完成）

1. **补充需求文档**：
   - 在 `docs/modules/git.md` 补充 `GIT-R21`～`GIT-R23`（行内与左右并排 Diff、词级差异与未改行折叠、二进制与 `1 MiB` 大文件保护）。
2. **Diff 模型、词级着色、上下文折叠与轻量语法高亮纯函数（测试先行）**：
   - 新建 `tests/git-diff.test.ts`：测试 `buildDiffModel(oldText, newText, { contextLines, ignoreWhitespace })` 生成的 Inline 行与 Side-by-Side 左右配对行、相邻删改行的 `diffWordsWithSpace` 词级区间计算、长段未改动行折叠块（支持局部展开 20 行与全部展开）、空文件/纯新增/纯删除边界，以及 `tokenizeCodeLine` 对常见语言的 token 分类。
   - 实现 `src/core/git-diff.ts` 并注册到 `scripts/test-contracts.mjs`。
3. **主进程 `git.diff` 安全快照读取（测试先行）**：
   - 在契约、`mocks/git.ts`、`git-runner.ts`、`git-host.ts` 新增 `diff({ repositoryId, path, scope: 'unstaged' | 'staged' })`：
     - `staged` 读取 `HEAD:<oldPath>`（空仓为空串）与 `:0:<path>`；
     - `unstaged` 读取 `:0:<path>`（未跟踪文件为空串）与工作区磁盘文件；
     - 先查体积（超 `1 MiB` 返回 `{ kind: 'too-large', oldSize, newSize }`），再查前 `8 KB` NUL 字节（二进制返回 `{ kind: 'binary', oldSize, newSize }`），正常文本返回 `{ kind: 'text', oldText, newText, oldPath, newPath, status, modeChanged }`，让前端既能用默认折叠上下文秒开，又能在本地零 IPC 延迟展开任意折叠段落且精确生成 Hunk 补丁！
   - 在 `tests/git-runner-workbench.test.ts` 补充文本 Diff、未跟踪新文件 Diff、二进制文件识别与超 `1 MiB` 拦截单测并跑绿。
4. **前端 `git-diff-view.tsx` 实现与接入**：
   - 实现 `src/renderer/pages/git-diff-view.tsx`：顶部文件头（路径、Staged/Unstaged 切换胶囊、`+add/-del` 统计、Inline/Side-by-Side 切换、忽略空白切换、`↑ / ↓` 差异块定位、上下文件切换）、等宽行号 + 词级高亮 + 轻量语法着色 + 未改动折叠展开横条。
   - 严检样式：新增行/删除行仅用整行柔和底色与行号列底色，词级差异用圆角芯片底色，当前聚焦 Hunk 用完整四边描边，零单边色条。

### M3：交互式 Hunk 与选中行局部暂存/取消暂存/还原（已完成）

1. **补充需求文档**：
   - 在 `docs/modules/git.md` 补充 `GIT-R24`～`GIT-R25`（Hunk 级与选中行范围级局部暂存、取消暂存与带确认放弃）。
2. **单 Hunk 与选中行 Unified Patch 构造器（测试先行）**：
   - 在 `tests/git-diff.test.ts` 新增详尽单测：
     - 多 Hunk 文件单独提取第 1 或第 2 个 Hunk 生成正向/反向 unified patch；
     - 同一 Hunk 内仅选中部分 `+` 行、仅选中部分 `-` 行、以及混合选中若干 `+`/`-` 行时，验证未选中的 `-` 行在暂存正向补丁中转为 `' '` 上下文行、未选中的 `+` 行被省略（取消暂存与工作区丢弃对称验证），以及文件末尾无换行符（`\ No newline at end of file`）边界。
   - 在 `src/core/git-diff.ts` 实现 `buildHunkPatch` 与 `buildSelectedLinesPatch`（强制基于 `ignoreWhitespace: false` 的精确 Hunk 生成补丁，确保即使界面开启了忽略空白展示，应用补丁依然 100% 精确命中 Git 索引）。
3. **主进程 `git.applyPatch` 实现与真实仓库验证（测试先行）**：
   - 在契约、`mocks/git.ts`、`git-runner.ts`、`git-host.ts` 新增 `applyPatch({ repositoryId, patch, target: 'stage' | 'unstage' | 'discard' })`：
     - `stage` → `git apply --cached --unidiff-zero --whitespace=nowarn -`（经 `stdin` 喂入）；
     - `unstage` → `git apply --cached --reverse --unidiff-zero --whitespace=nowarn -`；
     - `discard` → `git apply --reverse --unidiff-zero --whitespace=nowarn -`。
   - 在 `tests/git-runner-workbench.test.ts` 用真实 `git` 验证：单文件两处修改仅暂存第 2 个 Hunk、同一 Hunk 5 行修改仅暂存其中 2 行、随后取消暂存其中 1 行、以及放弃工作区单个 Hunk 后文件内容与索引完全符合预期。
4. **前端 Hunk 动作条与多选行交互接入**：
   - 在 `src/renderer/pages/git-diff-view.tsx` 为每个 Hunk 头部挂载 `暂存此块 / 取消暂存此块 / 放弃此块`，支持点击新增/删除行号或行体（支持 `Shift` 范围连选与清空选择）弹出 `暂存所选 N 行 / 取消暂存所选 N 行 / 放弃所选 N 行` 动作胶囊，操作完成后平滑保留当前文件滚动上下文。

### M4：VS Code 同款三路合并冲突解决器（3-Way Merge Editor）（已完成）

1. **补充需求文档**：
   - 在 `docs/modules/git.md` 补充 `GIT-R26`～`GIT-R29`（`:1/:2/:3` 索引三路读取、上下分栏点选合并与实时结果微调、`UD/DU`/二进制冲突解决、一键完成合并自动暂存并衔接继续操作）。
2. **三路冲突解析与四态/手动合成引擎（测试先行）**：
   - 新建 `tests/git-merge.test.ts`：覆盖单文件多处 `<<<<<<< / ======= / >>>>>>>`（含 `|||||||` diff3 可选祖先段兼容）拆解、与 `:1:` Base 行的对齐映射、分别切换 `current` / `incoming` / `both-current-first` / `both-incoming-first` 时 `composeConflictResult` 的实时输出、对第 1 块手改后点击第 2 块按钮不覆盖第 1 块手改内容、`AA` 无 Base 冲突、`UD/DU` 删除修改冲突及残留冲突标记检测。
   - 实现 `src/core/git-merge.ts` 并接入 `scripts/test-contracts.mjs`。
3. **主进程 `readConflict` 与 `resolveConflict` 实现（测试先行）**：
   - 在契约、`mocks/git.ts`、`git-runner.ts`、`git-host.ts` 新增：
     - `readConflict({ repositoryId, path })`：调用 `git ls-files -u -z -- <path>` 获取精确 stage 条目，读取 `:1:<path>`、`:2:<path>`、`:3:<path>` 及工作区当前文件（含二进制与 `1 MiB` 检测）；
     - `resolveConflict({ repositoryId, path, strategy })`：支持 `{ kind: 'content', content: string }`（安全路径 + `lstat` 校验后原子写回工作区文件并执行 `git add -- <path>`）、`{ kind: 'ours' | 'theirs' }`（执行 `git checkout --ours/--theirs -- <path>` + `git add -- <path>`，适用于整文件快速决策与二进制冲突）、`{ kind: 'remove' }`（适用于 `UD/DU` 确认删除文件时执行 `git rm -f -- <path>`）。
   - 在 `tests/git-runner-workbench.test.ts` 构造真实双分支 `cherry-pick` 与 `merge` 冲突（含多冲突块 `UU`、双方新增 `AA`、单方删除 `UD`），跑通 `readConflict → resolveConflict → continueOperation` 全闭环单测。
4. **前端 `git-merge-editor.tsx` 实现与冲突工作流串联**：
   - 实现 `src/renderer/pages/git-merge-editor.tsx`：
     - 顶栏：文件路径、冲突子类型徽标、实时 **「剩余 N 处冲突」** 胶囊、`↑ / ↓` 冲突跳转、「全部采用当前 / 全部采用传入 / 展开 Base 对照 / 重置」、主按钮 **「完成合并并暂存」**；
     - 上半区：左栏 **当前更改（Current）** + 右栏 **传入更改（Incoming）**（开启 Base 时三列对照），每个冲突块顶部提供整块圆角工具条与四态点选胶囊，非冲突区默认折叠为紧凑上下文；
     - 下半区：**合并结果（Result）** 实时预览与代码编辑区（等宽行号 + 实时同步上方选择 + 支持直接键盘修改融合代码）；
     - 在 `git-changes.tsx` 点击冲突文件默认直接打开三路合并解决器；解决完当前文件自动切到下一个未解决冲突文件，全部解决后在左栏与顶栏醒目引导一键 **「继续 cherry-pick / 继续 rebase / 提交合并」**。

### M5：Stash 暂存柜、完整分支管理、提交历史检查器与单文件 Timeline（已完成）

1. **补充需求文档**：
   - 在 `docs/modules/git.md` 补充 `GIT-R30`～`GIT-R33`（Stash 推入/预览/恢复/丢弃、本地分支新建/重命名/删除、提交历史引用徽标与提交详情 Diff、单文件提交历史）。
2. **后端解析与 `GitRunner` 扩展（测试先行）**：
   - 在 `src/core/git-parse.ts` 与 `tests/git-parse.test.ts` 新增 Stash 列表、带 `%D` 引用装饰（解析出 `HEAD`、本地分支、远端分支、Tag 列表及是否 Merge 提交 `%P` 多父哈希）的日志解析与提交文件变更清单解析。
   - 在契约、`mocks/git.ts`、`git-runner.ts`、`git-host.ts` 新增：
     - Stash：`stashList`、`stashPush({ message?, includeUntracked?, keepIndex? })`、`stashApply`、`stashPop`、`stashDrop`、`stashShow({ index, path? })`（列出 Stash 变更文件及单文件 Diff）；
     - 分支：`createBranch({ name, startPoint?, checkout? })`、`renameBranch({ oldName, newName })`、`deleteBranch({ name, force? })`；
     - 历史与检查：`log({ limit?, query?, branchOrAll?, path? })`（当传入 `path` 时使用 `git log --follow` 返回单文件 Timeline 历史）、`commitDetail({ hash })`（返回完整提交说明、作者、父提交及变更文件状态列表）、`commitFileDiff({ hash, path })`（读取该次提交前后文件快照复用 M2 `GitFileDiffModel` 展示）。
   - 在 `tests/git-runner-workbench.test.ts` 补齐 Stash 推入（含 `-u`）/预览/Pop/Drop、分支新建/重命名/未合并删除保护与强删、提交详情与单文件重命名追踪 `--follow` 单测并全部跑绿。
3. **前端 `git-history.tsx` 与分支/Stash/Timeline 集成**：
   - 升级顶栏分支控件为可搜索分支面板（支持一键切换、新建分支、重命名当前分支、删除其他本地分支）；
   - 在左栏下方整合可折叠手风琴面板：**Stashes（暂存堆栈）**、**Commits（提交历史）**、**Cherry-pick（跨分支摘取）**、**最近输出（Git Output）**；
   - 点击任意 Stash 或任意历史提交，右侧主画布切换为对应的变更文件清单 + 双模式代码 Diff 检查器；在变更文件行与 Diff 头部提供「查看文件历史」按钮一键抽拉该文件的演进记录；
   - 当切换分支或拉取因 `dirty` 被拒时，弹出便捷提示支持一键「暂存到 Stash 并继续」。

### M6：全链路打包、10 场景 E2E、深浅双主题像素级截图自检与文档收尾（已完成）

1. **全量类型与单元/集成测试门禁**：
   - 运行 `./node_modules/.bin/tsc --noEmit`（必须 0 错误）；
   - 运行 `node scripts/test-contracts.mjs`（确认 browser bundle 零 Node 依赖且全部契约/解析/Diff/Merge/组件对齐单测通过）；
   - 运行 Electron Node 下全部 Git 测试（`git-store.test`、`git-runner.test`、`git-host.test`、`git-runner-workbench.test`）确认 100% 通过。
2. **桌面全量构建打包与 10 场景 Playwright E2E + 真实截图生成**：
   - 执行 `node scripts/build.mjs && node scripts/package.mjs` 生成最新桌面应用包；
   - 编写并执行 `node scripts/git-workbench-smoke.mjs`，在独立临时目录动态创建含多分支、重命名、二进制文件、多处修改与多块冲突的真实 Git 仓库，驱动打包版应用完整验证并输出 **10 张高清截图** 至 `docs/plans/assets/git-workbench/`：
     1. `01-source-control-list-and-tree.png`：变更分组、List 与紧凑目录树切换、状态字母右对齐 DOM 几何断言（误差 `< 1px`）；
     2. `02-diff-side-by-side.png`：左右并排 Diff、行内词级差异着色、轻量语法高亮、折叠未改动上下文展开；
     3. `03-diff-inline-hunk-and-line-stage.png`：行内 Diff、选中多行执行「暂存所选行」与单 Hunk 暂存后验证暂存区/工作区精准拆分；
     4. `04-commit-and-amend.png`：在工作台直接填写 Commit Message 提交，再勾选 Amend 回填并修正提交；
     5. `05-merge-editor-three-way.png`：发起多提交 cherry-pick 触发多冲突块暂停，打开三路冲突解决器展示 Current vs Incoming 四态胶囊点选 + 下方 Result 实时合成与手动融合编辑；
     6. `06-merge-editor-complete-and-continue.png`：点击「完成合并并暂存」自动 `git add`，剩余冲突归零后一键点击「继续」完成整轮 cherry-pick；
     7. `07-stash-push-preview-pop.png`：推入带备注与未跟踪文件的 Stash、点击 Stash 在右侧预览文件 Diff、一键 Pop 恢复；
     8. `08-branch-popover-and-commit-inspector.png`：可搜索分支管理面板新建分支 + 提交历史引用胶囊徽标与点击提交查看文件 Diff + 单文件历史 Timeline；
     9. `09-dark-mode-workbench-and-merge.png`：切换深色模式（`data-theme="dark"`）下的 Diff 与三路冲突解决器视觉呈现；
     10. `10-compact-viewport-focus-and-ellipsis.png`：紧凑窗口尺寸下的长文件路径省略、工具栏不挤压不折行、键盘 `:focus-visible` 完整内轮廓显示。
3. **强制截图逐张审阅与像素级修复循环（Self-Audit Loop）**：
   - 使用 `read_file` 亲自逐一查看上述全部 10 张 PNG 截图，逐项核查：
     - 是否存在任何上下左右单边色条（含伪元素、内阴影、渐变）？
     - 同级文件行右侧状态徽标（`M/A/D/U`）是否严格垂直对齐，悬浮按钮是否挤压错位？
     - Diff 行号列、代码列、词级背景与语法着色在浅色/深色主题下是否清晰易读、无横向截断丢失滚动能力？
     - 三路合并器上下分栏比例、胶囊按钮文字是否完整无折行挤压？
     - 渲染进程控制台是否零 CSP 报错？
   - 若发现任何一处视觉瑕疵，立即定位修改 `git.css` 或对应 TSX 组件，重新执行 `build → package → git-workbench-smoke` 并再次查看截图，直至 10 张截图全部达到可直接交付品质。
4. **文档与 Wiki 归口收尾**：
   - 生成中文验收报告 `ai-wiki/workstreams/active/FTR-2026-11-28-git-workbench/WALKTHROUGH.md`（汇总改动架构、测试命令结果与截图说明）；
   - 同步更新 `ai-wiki/project-capabilities.md`、`ai-wiki/project-structure.md`、`ai-wiki/WORKSTREAMS.md` 与 `ai-wiki/INDEX.md`。

---

## Progress Checklist

### M1：VS Code 风格源代码管理侧栏与完整提交工作流（已完成）
- [x] `docs/modules/git.md` 补充 M1 需求条目（`GIT-R15`～`GIT-R20`）
- [x] `parseGitChanges` 解析 `porcelain=v2 -z` 全类型变更明细及契约/Mock 扩展（含单测）
- [x] `GitRunner` 实现安全路径校验 `resolveSafeRepoPath`、`stdin` 管道、`stage / unstage / discard / commit / amend`（含空仓首提与越界拦截单测）
- [x] `git-changes.tsx`、`git.css` 与 `git.tsx` 实现紧凑顶栏、置顶 Commit 面板、List/Tree 变更视图与放弃更改确认框（含对齐组件单测）

### M2：双模式高精度代码 Diff 编辑器（Inline & Side-by-Side）（已完成）
- [x] `docs/modules/git.md` 补充 M2 需求条目（`GIT-R21`～`GIT-R23`）
- [x] `src/core/git-diff.ts` 实现 Inline / Side-by-Side 行对齐、词级差异、未改行折叠展开与轻量语法着色纯函数（含单测）
- [x] `GitRunner` 实现 `git.diff`（Staged/Unstaged 读取、`1 MiB` 大文件与二进制前置检测，含单测）
- [x] `git-diff-view.tsx` 实现双模式切换、忽略空白、差异跳转与上下文展开（无单边色条、零 CSP 报错）

### M3：交互式 Hunk 与选中行局部暂存/取消暂存/还原（已完成）
- [x] `docs/modules/git.md` 补充 M3 需求条目（`GIT-R24`～`GIT-R25`）
- [x] `buildHunkPatch` 与 `buildSelectedLinesPatch` 单块与多选行 unified patch 构造纯函数（含末尾无换行等边界单测）
- [x] `GitRunner` 实现 `applyPatch`（`stage / unstage / discard` 经 `git apply --unidiff-zero -` 管道应用，含真实仓库集成单测）
- [x] `git-diff-view.tsx` 接入 Hunk 头部动作胶囊与行级多选（支持 `Shift` 连选）局部暂存/取消暂存/放弃交互

### M4：VS Code 同款三路合并冲突解决器（3-Way Merge Editor）（已完成）
- [x] `docs/modules/git.md` 补充 M4 需求条目（`GIT-R26`～`GIT-R29`）
- [x] `src/core/git-merge.ts` 实现三路冲突块拆解、四态点选决策、手改块保留与残留冲突检测纯函数（含 `UU/AA/UD/DU` 单测）
- [x] `GitRunner` 实现 `readConflict`（`:1/:2/:3` + 工作区读取）与 `resolveConflict`（安全写回 + 自动 `git add` / `ours` / `theirs` / `remove`，含真实冲突闭环单测）
- [x] `git-merge-editor.tsx` 实现上半区 Current vs Incoming 点选 + 下半区 Result 实时合成微调 + 一键完成合并衔接 `continueOperation`

### M5：Stash 暂存柜、完整分支管理、提交历史检查器与单文件 Timeline（已完成）
- [x] `docs/modules/git.md` 补充 M5 需求条目（`GIT-R30`～`GIT-R33`）
- [x] `GitRunner` 与解析层实现 `stash*`（含 Stash Diff 预览）、`createBranch / renameBranch / deleteBranch`、`log`（含引用装饰与单文件 `--follow`）及 `commitDetail / commitFileDiff`（含单测）
- [x] `git-history.tsx` 与顶栏接入可搜索分支管理面板、Stash 抽屉预览、可视化提交历史检查器、单文件 Timeline 与脏工作区一键 Stash 助手

### M6：全链路打包、10 场景 E2E、深浅双主题像素级截图自检与收尾（已完成）
- [x] `./node_modules/.bin/tsc --noEmit`、`node scripts/test-contracts.mjs` 与 Electron Node 全套 Git 单测 100% 通过
- [x] `node scripts/build.mjs && node scripts/package.mjs` 桌面打包成功
- [x] `node scripts/git-workbench-smoke.mjs` 跑通全部 10 个端到端场景并输出 10 张高清截图（含深浅主题与窄视口）
- [x] 亲自逐张审阅全部 10 张截图并通过对齐、可读性、焦点轮廓、CSP 零报错与「禁单边色条」核验
- [x] 生成中文 `WALKTHROUGH.md` 并同步更新 `ai-wiki` 索引与项目说明文档

---

## Validation

1. **类型与跨端契约隔离测试**：
   - `./node_modules/.bin/tsc --noEmit`
   - `node scripts/test-contracts.mjs`
2. **Electron 主进程真实 Git 集成测试**：
   - 使用 esbuild 编译 `tests/git-store.test.ts`、`tests/git-runner.test.ts`、`tests/git-host.test.ts`、`tests/git-runner-workbench.test.ts` 至 `.cache/core-tests/`，并以 `ELECTRON_RUN_AS_NODE=1 ./node_modules/.bin/electron --test` 执行全绿。
3. **全量构建、桌面打包与针对性 E2E 视觉验收（常驻授权）**：
   - `node scripts/build.mjs && node scripts/package.mjs`
   - `node scripts/git-workbench-smoke.mjs`
   - 核查渲染进程 console 零 CSP 警告/错误，并用 `read_file` 逐张人工级检查 `docs/plans/assets/git-workbench/*.png` 全部 10 张截图。

---

## 风险 & 回滚

- **路径穿越与符号链接越界风险**：主进程所有接受 `path` 的读写/删除接口统一经过 `resolveSafeRepoPath` 规范化边界检查 + `lstat` 逐级防符号链接逃逸校验，严禁触碰仓库根目录之外或 `.git/` 内部元数据文件。
- **忽略空白模式下的局部暂存补丁失配风险**：界面开启「忽略空白」仅影响展示层对比视图；生成单 Hunk 或选中行 `git apply` 补丁时，强制从精确空白（`ignoreWhitespace: false`）的 Hunk 数据构造，避免补丁上下文与真实索引不匹配。
- **空仓库（Unborn HEAD）与超大二进制文件风险**：针对尚未产生首个提交的新建仓库，单独分支处理 `HEAD` 引用不存在时的 `staged diff` 与 `unstage`；读取任意 Git 对象或工作区文件前先做 O(1) 字节长度检查（`1 MiB` 上限）与 NUL 字节探测，杜绝内存暴涨与界面卡死。
- **CSP 内联样式拦截风险**：严格遵循 `src/renderer/index.html` 的 `style-src 'self'` 规则，所有新增组件禁止使用 React `style={{ ... }}` 内联属性，全部写入 `src/renderer/pages/git.css`。
- **回滚方案**：零数据库迁移、零新增第三方包；任意阶段可按模块独立回退 `src/contracts/git*.ts`、`src/core/git*.ts`、`src/main/git*.ts`、`src/mocks/git.ts` 与 `src/renderer/pages/git*`。

---

## Decision Log

- **2026-11-28**：创建 Workstream `FTR-2026-11-28-git-workbench`。根据用户决定采用路线 A（原生 React + 项目已有 `diff@9.0.0` + 本机 `git` 索引阶段能力），不引入重型编辑器依赖。
- **2026-11-28**：经 Context7 与本地类型定义核对 `jsdiff`（`diff@9.0.0`）的 `structuredPatch`（支持 `context`、`ignoreWhitespace`、`stripTrailingCr`）、`diffWordsWithSpace` 与 `parsePatch` API，确认其纯浏览器 ESM 兼容性。
- **2026-11-28**：用户确认全部三项推荐设计决策（双栏主工作台布局、三路冲突完成合并自动 `git add` 衔接继续操作、`1 MiB`/二进制保护与放弃更改二次确认），并要求扩展深化计划以支持夜间 `/goal` 目标模式一次性还原完整 VS Code Git 体验。据此将计划升级为 M1～M6 六阶段可执行蓝图：补入 List/Tree 紧凑目录树切换、`Commit & Push / Amend`、轻量多语言语法着色、忽略空白切换、**行级多选局部暂存/取消暂存（Stage Selected Lines）**、Stash Diff 预览与脏工作区一键 Stash 助手、可搜索分支增删改面板、带分支/Tag 引用徽标的提交检查器与单文件 Timeline（`git log --follow`），并制定 10 张深浅主题与窄视口真实截图强制自审清单，消除夜间无人值守执行期的所有决策断点。
