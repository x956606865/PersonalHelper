# VS Code 全体验 Git 源代码管理工作台与三路冲突解决器完成说明（Walkthrough）

- Workstream ID：`FTR-2026-11-28-git-workbench`
- 完成日期：2026-11-28
- 交付阶段：M1～M6 全量完成（测试先行、零新增 npm 依赖、零数据库变更、零 CSP 违规、零单边色条）
- 对应正式需求：`docs/modules/git.md`（保留 `GIT-R1`～`GIT-R14` 100% 兼容，新增 `GIT-R15`～`GIT-R33`）

---

## 1. 概述（Overview）

### 用户视角
项目页的 **Git** 标签页已从早期的「快捷操作卡片」全面升级为 **VS Code 同款源代码管理工作台（Source Control Workbench）与三路合并冲突解决器（3-Way Merge Editor）**，研发日常高频 Git 操作无需再切出工作台：

1. **源代码管理侧栏与完整提交流（M1）**：顶部紧凑仓库胶囊条与同步栏展示分支、`↑ahead ↓behind`、一键抓取/拉取/推送/发布分支；左栏置顶多行 Commit Message 面板（首行字数提示、`⌘Enter / Ctrl+Enter` 快捷键、**提交 / 提交并推送 / 修正上次提交 Amend**、空暂存智能引导与 `.git/MERGE_MSG` 自动预填）；下方按「合并冲突 / 暂存的更改 / 更改」分组展示文件，支持 **列表视图（List）与紧凑目录树视图（Tree，单子目录链自动折叠为 `a/b/c`）** 一键切换、路径过滤、单文件与目录/组级暂存（`+`）、取消暂存（`-`）、带二次确认的放弃更改（`↶`）及严格右边缘对齐的状态徽标（`M / A / D / R / C / U`）。
2. **双模式高精度代码 Diff 编辑器（M2）**：右侧主画布支持 **左右并排（Side-by-Side）** 与 **行内（Inline）** 无缝切换、已暂存/未暂存双范围切换（`MM` 双态文件）、`jsdiff` 行内词级差异高亮、长段未改动上下文折叠与分段/全部展开、忽略空白字符切换、上下差异块跳转、上下文件切换，以及覆盖 TS/TSX/JS/JSON/CSS/HTML/Python/Go/Rust/Shell/SQL/Markdown 的零依赖轻量词法着色。
3. **交互式 Hunk 与多选行局部暂存/还原（M3）**：每个改动块（Hunk）头部提供一键 **「+ 暂存此块 / - 取消暂存此块 / ↶ 放弃此块」**；点击或 `Shift+点击` 多选任意增删代码行即可浮现 **「暂存所选 N 行 / 取消暂存所选 N 行 / 放弃所选 N 行」**，精确拆分同一文件内的多处改动。
4. **VS Code 同款三路合并冲突解决器（M4）**：遇到 `cherry-pick`、`rebase` 或 `merge` 冲突时，点击冲突文件直接进入上下分栏解决器——上半区左右并排对照 **当前更改（Current）** 与 **传入更改（Incoming）**（可选展开 Base 共同祖先三列对照），每个冲突块配备四态胶囊（**采用当前 / 采用传入 / 保留双方·当前在前 / 保留双方·传入在前**）；下半区 **合并结果（Result）** 实时合成代码并支持键盘直接手改微调（手改块自动标记为 `手动已编辑`，点击其他块按钮绝不覆盖手改内容）；点击 **「完成合并并暂存」** 原子写回并执行 `git add`，冲突归零后一键触发 **「继续完成」** 跑完序列操作。
5. **Stash 暂存堆栈、可搜索分支管理、提交检查器与单文件 Timeline（M5）**：顶栏分支触发器升级为可搜索分支面板（支持新建、重命名、`-d` 安全删除与未合并二次确认 `-D` 强删）；左栏底部整合可折叠 **Stashes**（支持 `-u` 含未跟踪文件推入、右侧直接预览 Stash 内含 `^3` 未跟踪树的文件 Diff、Apply / Pop / Drop，以及切分支/拉取遇脏工作区一键 Stash 助手）、**Commits**（展示 `HEAD`/分支/远端/Tag 引用胶囊与提交详情文件 Diff）以及任意文件的 **单文件演进历史（`git log --follow`）**。

### 系统视角
- **纯前端安全核心引擎**：新增 `src/core/git-diff.ts` 与 `src/core/git-merge.ts`（零 `node:*` 依赖，通过 `scripts/test-contracts.mjs` 浏览器端隔离打包校验），承担双模式 Diff 对齐、词法切分、配对行级 Unified Patch 构造与三路冲突解析合成。
- **主进程安全 Git 执行层**：在 `src/main/git-runner.ts` 与 `src/main/git-host.ts` 扩展 `stdin` 管道、`runRaw` 二进制安全读取、`resolveSafeRepoPath`（规范化路径 + 拦截 `..`/绝对路径/`.git` 内部目录 + `lstat`/`realpath` 逐级防符号链接越界）、`1 MiB` 体积上限与前 `8 KB` NUL 二进制嗅探，所有写操作复用仓库级串行队列 `this.queues` 并在完成后广播 `git:changed`。
- **向后兼容契约**：`src/contracts/git.ts`、`src/contracts/git-wire.ts`、`src/client/git-client.ts` 与 `src/mocks/git.ts` 在 100% 保留原有 `GitStatus` 字段与 18 个存量接口的基础上增量扩展至 40 个强类型契约操作。

---

## 2. 关键决策（Key Decisions）

1. **路线 A（原生 React + 既有 `diff@9.0.0` + 本机 `git` 索引能力）**：不引入 Monaco / CodeMirror 等重型编辑器包，保持零新增 npm 依赖，包体积轻量且完全契合严格 CSP。
2. **同行配对局部补丁算法（`buildSelectedLinesPatch`）**：`jsdiff` 的 `structuredPatch` 默认把连续替换拆为「先全部 `-` 行、再全部 `+` 行」；若用户仅暂存多行替换中的第 2、4 行，朴素顺序会把新增行排到旧行末尾。`buildSelectedLinesPatch` 先将连续 `-`/`+` 段按行配对处理，再规整为标准 Unified Diff Hunk 并强制基于 `ignoreWhitespace: false` 的精确快照构造，经 `git apply --cached [--reverse] --unidiff-zero -` stdin 管道无临时文件原子应用。
3. **三路冲突单块手改保护（`applyManualResultEdit`）**：下方 Result 编辑器在用户手改代码时按未改上下文锚点反向定位被修改的冲突块，将其标记为 `choice: 'manual'` 并记录 `manualLines`，后续点击其他冲突块的四态快捷胶囊不会覆盖已手改的代码块。
4. **Stash 未跟踪文件完整预览（`stash@{N}^3`）**：`git stash push -u` 将未跟踪文件存储在第三父提交 `stash@{N}^3` 而非 `stash@{N}^1..stash@{N}` 常规树差异中；`GitRunner.stashShow` 同步探测 `stash@{N}^3^{tree}` 并读取 `stash@{N}^3:<path>`，使 Stash 检查器能够完整列出并预览未跟踪文件 Diff。
5. **严守视觉与安全红线**：
   - 全量样式集中在 `src/renderer/pages/git.css`，渲染组件零 HTML `style={{ ... }}` 内联属性，满足 `style-src 'self'` CSP；
   - 变更行、并排 Diff 分栏（`1px` 网格间隙底色）、词级差异芯片、聚焦 Hunk、三路冲突块与 `:focus-visible` 焦点态全部采用整行/整块 `oklch` 底色或完整四边圆角轮廓，**零上下左右任何方向单边色条**（由单测与 E2E 计算样式断言双重守卫）。

---

## 3. 改动范围（Change Map）

| 模块分类 | 文件路径 | 说明 |
|---|---|---|
| 需求文档 | `docs/modules/git.md` | 升级模块定位说明，新增 `GIT-R15`～`GIT-R33` 正式需求条目 |
| 契约与客户端 | `src/contracts/git.ts`、`src/contracts/git-wire.ts`、`src/client/git-client.ts`、`src/mocks/git.ts` | 新增变更明细、暂存/还原/提交、双态 Diff、局部补丁、三路冲突、Stash、分支管理、提交详情与单文件历史契约及内存 Mock |
| 纯函数核心层 | `src/core/git-parse.ts`、`src/core/git-diff.ts`、`src/core/git-merge.ts` | `porcelain=v2 -z` 明细/Stash/带 `%D` 引用日志解析；Inline/Side-by-Side Diff 模型、轻量语法着色与 Hunk/多行补丁生成；三路冲突解析与四态/手动合成 |
| 主进程执行层 | `src/main/git-runner.ts`、`src/main/git-host.ts` | `resolveSafeRepoPath` 安全边界、`stdin` 管道、`1 MiB` 与二进制前置检测、空仓首提兼容及 M1～M5 全量 Git 命令实现 |
| 渲染端工作台 | `src/renderer/pages/git.tsx`、`src/renderer/pages/git-changes.tsx`、`src/renderer/pages/git-diff-view.tsx`、`src/renderer/pages/git-merge-editor.tsx`、`src/renderer/pages/git-history.tsx`、`src/renderer/pages/git.css`、`src/renderer/components/icon.tsx` | 紧凑顶栏、Source Control List/Tree 侧栏、双模式 Diff 视图、三路冲突解决器、分支管理面板、Stash/Commit/Timeline 检查器及深浅双主题样式 |
| 测试与验收脚本 | `tests/git-parse.test.ts`、`tests/git-diff.test.ts`、`tests/git-merge.test.ts`、`tests/git-layout-alignment.test.tsx`、`tests/git-runner-workbench.test.ts`、`scripts/test-contracts.mjs`、`scripts/test-core.mjs`、`scripts/git-workbench-smoke.mjs` | 解析/Diff/Merge/组件对齐单测、真实 Git 仓库主进程集成测试、打包版 10 场景 Playwright E2E 与截图几何核验 |

---

## 4. 如何运行与验证（How to Run & Verify）

### 已通过的自动化门禁命令

1. **全量 TypeScript 类型检查**：
   ```bash
   ./node_modules/.bin/tsc --noEmit
   ```
   - 结果：`0` 错误通过。
2. **浏览器端契约隔离打包 + 纯函数与组件单测**：
   ```bash
   node scripts/test-contracts.mjs
   ```
   - 结果：Browser bundle 零 `node:*` 依赖检查通过，**424 / 424** 单测全部通过（含 `git-parse`、`git-diff`、`git-merge`、`git-layout-alignment` 徽标对齐与 CSS 单边色条静态守卫）。
3. **Electron Node 主进程真实 Git 仓库集成测试**：
   ```bash
   ELECTRON_RUN_AS_NODE=1 ./node_modules/.bin/electron --test \
     .cache/core-tests/git-store.test.cjs \
     .cache/core-tests/git-runner.test.cjs \
     .cache/core-tests/git-host.test.cjs \
     .cache/core-tests/git-runner-workbench.test.cjs
   ```
   - 结果：**19 / 19** 真实 Git 仓库测试全部通过（含 `git-store`、`git-runner`、`git-host`、`git-runner-workbench`：空仓首提、中文/空格路径、`../` 与符号链接越界拦截、`1 MiB`/二进制检测、单 Hunk 与多行局部暂存/还原、`UU/AA/UD` 三路冲突解决闭环、Stash `-u` 预览与 Pop、分支保护删除与强删、`git log --follow` 重命名追踪）。
4. **桌面全量编译、macOS 打包与 10 场景针对性 E2E**：
   ```bash
   node scripts/build.mjs && node scripts/package.mjs
   node scripts/git-workbench-smoke.mjs
   ```
   - 结果：成功产出 `out/Rei 工作台-darwin-arm64/Rei 工作台.app`；10 场景 Playwright E2E 全绿，DOM 徽标右对齐误差 `< 1px`，计算样式零单边色条，渲染进程控制台 **0 条 CSP 违规、0 条页面错误**。

### 10 张真实界面截图逐张核验记录（`docs/plans/assets/git-workbench/`）

| 序号 | 截图文件 | 视觉与交互核验结论 |
|---|---|---|
| 01 | `01-source-control-list-and-tree.png` | 紧凑目录树 `ui/widgets/deep` 正确折叠，List/Tree 图标清晰，同级文件行右侧 `A/R/U/M` 徽标严格垂直对齐，右侧并排 Diff 50%/50% 对称展示且 `+ 暂存此块 / ↶ 放弃此块` 胶囊完整可见 |
| 02 | `02-diff-side-by-side.png` | 列表视图目录提示清晰，并排 Diff 展开隐藏上下文后双列行号、语法高亮与词级差异芯片对比度舒适，无横向裁切 |
| 03 | `03-diff-inline-hunk-and-line-stage.png` | 行内 Diff 多选 2 行改动后浮现整条柔和底色选择栏（`+ 暂存所选 2 行 / ↶ 放弃所选 2 行 / 取消选择`），选中行采用四边内轮廓标识 |
| 04 | `04-commit-and-amend.png` | 勾选「修正上次提交 (Amend)」自动回填上次提交说明，`首行 52 字` 计数与 `修正提交` 主按钮状态准确，右侧清晰展示 `已暂存 (HEAD ↔ Index)` Diff |
| 05 | `05-merge-editor-three-way.png` | 多提交 `cherry-pick` 冲突暂停后，三路冲突解决器完整展示冲突 #1（`已保留双方 (当前在前)`）与冲突 #2（`手动已编辑`）多行代码无纵向截断，下方 Result 编辑器实时融合手改代码并标识 `全部冲突已解决` |
| 06 | `06-merge-editor-complete-and-continue.png` | 点击「完成合并并暂存」后文件自动移入「暂存的更改」，左侧横幅变为 `冲突已全部解决` 且高亮激活 `继续完成` 按钮，右侧同步呈现合并结果的暂存 Diff |
| 07 | `07-stash-push-preview-pop.png` | 推入含 `-u` 未跟踪文件的 Stash 后，右侧 Stash 检查器完整列出并预览未跟踪文件 `notes/stash-draft.md`（`+3 -0`），提供一键 `弹出恢复 (Pop)` 与 `应用并保留 (Apply)` |
| 08 | `08-branch-popover-and-commit-inspector.png` | 顶栏可搜索分支面板清晰展示新建的 `feat/workbench-v2` 及重命名/删除操作；右侧同时展示跨重命名追踪的 `单文件演进历史 (--follow · 2)`（日期不折行）与 `DEFAULT_PORT` 重命名修改快照 |
| 09 | `09-dark-mode-workbench-and-merge.png` | 深色模式（`data-theme="dark"`）下工作台卡片、语法着色、词级高亮、冲突状态胶囊与三路合并双栏层次分明、对比度优良 |
| 10 | `10-compact-viewport-focus-and-ellipsis.png` | `980×720` 紧凑视口下顶栏与双栏自适应无横向溢出，超长文件名与路径优雅省略，滚动列表内变更行键盘 `:focus-visible` 四边圆角内轮廓完整清晰，未跟踪文件隐藏无意义的「文件历史」按钮 |

---

## 5. 边界情况与已知限制（Edge Cases & Limitations）

- **空仓库首次提交（Unborn `HEAD`）**：当 `HEAD === null` 时，取消暂存自动切换为 `git rm --cached -- <paths>`，`staged` Diff 将旧侧视为空文本，避免 `HEAD` 引用不存在报错。
- **超大文件与二进制保护**：文本快照读取上限为 `1 MiB`（`1,048,576` 字节），并在前 `8 KB` 检测 `\0` 字节识别二进制文件；超限或二进制文件返回元数据提示而不拉取全文阻塞渲染，二进制冲突提供「采用当前版本 / 采用传入版本」整文件检出暂存。
- **凭据与强推安全边界**：严格延续 `GIT-R4`（`GIT_TERMINAL_PROMPT=0`、`GCM_INTERACTIVE=never`、`BatchMode=yes`，不存储任何 Git 凭据）与 `GIT-R11`（不提供 `--force` 强推，删除未合并本地分支需用户在弹窗中显式二次确认）。
- **范围边界**：本阶段聚焦日常高频源代码管理、交互式局部暂存与三路冲突解决闭环，不包含多泳道 SVG 拓扑曲线画布或交互式 `rebase -i` 变基编排器。

---

## 6. 回滚说明（Rollback）

- 本工作流 **零 SQLite schema 变更、零新增 `userData` 持久化文件格式破坏、零 `package.json` 依赖改动**。
- 如需回滚，仅需按模块还原 `src/contracts/git*.ts`、`src/client/git-client.ts`、`src/core/git*.ts`、`src/main/git*.ts`、`src/mocks/git.ts` 与 `src/renderer/pages/git*`，既有仓库登记列表（`userData/git-repositories.json`）无需任何迁移或清理即可直接兼容运行。

---

## 7. 上线前检查清单（Release Checklist）

- [x] `GIT-R1`～`GIT-R14` 存量功能与 18 个原有 `GitClient` 方法 100% 向后兼容
- [x] `GIT-R15`～`GIT-R33`（M1～M5）全部功能按测试先行模式实现并通过单测与真实 Git 仓库集成测试
- [x] `resolveSafeRepoPath` 路径规范化与 `lstat` 符号链接越界拦截已通过单测验证
- [x] 渲染端零内联 `style` 属性、打包版运行控制台 0 条 CSP 报错
- [x] 全部组件与深浅双主题样式严守 `AGENTS.md`「禁任何方向单边色条」规范
- [x] 10 张打包版真实截图已逐张人工审阅通过
- [x] `IMPLEMENTATION_PLAN.md`、`WALKTHROUGH.md` 与 `ai-wiki` 索引已同步更新
