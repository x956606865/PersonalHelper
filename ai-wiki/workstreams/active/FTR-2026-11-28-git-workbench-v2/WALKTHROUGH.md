# Git 工作台体验升级：同级图标导航、全局悬浮提示、软件级本地忽略与格式化噪音过滤完成说明（Walkthrough）

- Workstream ID：`FTR-2026-11-28-git-workbench-v2`
- 完成日期：2026-11-28
- 交付阶段：M1～M4 全量完成（测试先行、零新增 npm 依赖、零数据库变更、零 CSP 违规、零单边色条）
- 对应正式需求：`docs/modules/git.md`（保留 `GIT-R1`～`GIT-R33` 100% 兼容，新增 `GIT-R34`～`GIT-R36`）

---

## 1. 概述（Overview）

### 用户视角
针对 Git 工作台高频真实使用中的 5 项体验痛点，完成了从信息架构到核心审阅能力的全面升级：

1. **左栏顶部 5 图标同级导航与主从双列表架构（`GIT-R34`）**：
   - 取消早期「上方强行常驻工作区文件变动 + 下方堆叠 4 个折叠盒」的臃肿布局，左栏顶部升级为 **5 个紧凑同级图标 Tab**（带数量/状态角标与悬浮提示）：**文件变动（Changes） / Stashes 暂存堆栈 / 提交历史（Commits，含单文件 Timeline 过滤态） / 摘取提交（Cherry-pick） / Git 命令日志（Output）**。
   - **Commit 提交框仅在「文件变动」视图下显示**；切换到 Stashes、提交历史或摘取提交时，左栏呈现 **上下两个可折叠主从列表**（上方主记录列表 + 下方当前选中记录的变更文件列表，支持列表/目录树一键切换），右栏 **100% 全高** 纯粹呈现对应代码 Diff（Cherry-pick 候选提交点击后亦可直接在右侧预览其全部变更文件 Diff）。
2. **折叠面板间距治理与全量图标 Hover 悬浮提示修复（`GIT-R34`）**：
   - 修复了折叠面板内容区顶部 `padding-top: 0` 导致首行输入框（如「暂存备注（可选）」）贴死标题栏底边与焦点轮廓的视觉缺陷，统一补齐呼吸留白。
   - 排查并修复全局 `icon-button-hints.ts` 因原生 `title` 属性与角标数字过滤而跳过提示的根因：清理全部纯图标按钮上的冗余 `title`，补全语义化中文 `aria-label`，并新增 `[data-hint]` 属性使带数字角标的图标 Tab 及 `M/A/D/R/C/U` 状态徽标均能快速弹出顶层 `.icon-button-hint` 气泡提示（响应延迟调优至 `260ms`）。
3. **软件级「本地忽略（Local Ignore）」与冲突/阻拦自动穿透告警（`GIT-R35`）**：
   - 支持按仓库维护仅在本软件生效的类 `.gitignore` 本地忽略规则（通配符 `*`、`**`、`?`、目录规则、`#` 注释与 `!` 反向取消忽略），持久化于 `userData/git-local-ignore.json`，**绝不触碰仓库 `.gitignore`、`.git/info/exclude` 或 `git update-index`**。
   - 平时匹配的未暂存/未跟踪文件（如私有 `.sh` 脚本、本地笔记、长期定制但不可上传的配置）自动收纳至底部默认折叠的 **「已本地忽略 (N)」** 分组；点击 **「全部暂存 / 全部暂存并提交 / 放弃全部更改」时自动跳过本地忽略文件**，防止误提交或误还原。
   - **安全穿透机制**：一旦本地忽略文件发生 **合并冲突（`conflicted`）**、已在 **暂存区（`staged`）**，或在 `pull / switchBranch / cherryPick` 时被 Git 报错点名阻拦，系统立即突破隐藏，在主列表顶部强制穿透展示并标注醒目的 `本地忽略·冲突` / `本地忽略阻拦告警`。
4. **词法 Token 流「智能过滤格式化差异（Semantic Formatting-Noise Filter）」黑科技（`GIT-R36`）**：
   - 针对同事代码格式化规则（Prettier/缩进/引号/分号/尾逗号/折行宽度）不一致导致保存后满屏假差异的痛点，Diff 工具栏新增 **「过滤格式」** 胶囊开关。
   - 开启后：① **100% 纯格式变化的 Hunk** 自动折叠为单行柔和提示条（支持展开查看或一键 `↶ 放弃纯格式块`）；② **混合 Hunk**（例如多行代码被重新折行缩进，但其中仅改了 1 个参数值）中纯格式重排行柔和淡化降噪，仅高亮真正发生语义变化的源码行与精确词级 Token；③ 左侧文件列表对整文件纯格式修改自动标注 **`仅格式`** 徽标，并提供工具栏/行内一键还原纯格式改动；④ **底层 Hunk 与多选行补丁（`git apply`）始终基于原始真实字节构造**，确保审阅降噪的同时 Git 索引 100% 精确无损。

### 系统视角
- **纯前端安全核心层**：新增 `src/core/git-local-ignore.ts`（零 `node:*` 依赖的类 `.gitignore` 规则编译器与路径增删器），并在 `src/core/git-diff.ts` 基于既有 `diff@9.0.0` 的 `diffArrays` 实现 `lexSemanticTokens`、`isFormattingOnlyChange` 与 `buildDiffModel(..., { filterFormattingNoise, filePath })`。
- **主进程独立持久化层**：新增 `src/main/git-local-ignore-store.ts`，复用 `readJsonFile / writeJsonFile` 原子写临时文件再 `rename` 机制读写 `userData/git-local-ignore.json`；在 `GitHost`、`git-wire`、`git-client` 与 `mocks/git.ts` 打通 `git.getLocalIgnore / git.setLocalIgnore`。

---

## 2. 关键决策（Key Decisions）

1. **左栏同级 5 图标 Tab 替代底部抽屉堆叠**：将文件变动、Stashes、提交历史、摘取提交、命令日志确立为平级工作模式；抽象通用组件 `GitReadOnlyFileList` 统一承载 Stash、历史提交与 Cherry-pick 候选提交的文件列表（兼顾 List/Tree 切换与过滤），彻底消除「看 Stash 时左栏还被迫显示工作区变动、Stash 文件列表却挤在右上角」的割裂感。
2. **软件级本地忽略零污染仓库 + 双向保护**：不用 `git update-index --skip-worktree`（会阻塞分支切换且容易被开发者遗忘在 `.git/index` 中难以排查），而是 100% 存储在 `userData/git-local-ignore.json`；前端对「全部暂存 / 放弃全部」做差集保护，同时结合 `conflicted`、`staged` 状态与 `extractMentionedPathsFromGitMessage(stderr)` 实现冲突/报错自动穿透置顶。
3. **基于 `diffArrays` 的多语言安全词法语义对齐**：经 Context7 核对 `diff@9.0.0` 的 `diffArrays(oldArr, newArr, { comparator })` 接口，将源码切分为保留精确行列坐标的词法 Token 流：
   - 字符串字面量内部的所有空格、引号与分号原样保护，绝不误判；
   - 单双引号统一、可选 ASI 分号、闭合括号前尾逗号与单参箭头函数圆括号 `(x) =>` ↔ `x =>` 归一化仅对 JS/TS/JSX/TSX/CSS 族启用；
   - 对 Python/YAML 等缩进敏感语言保留行首缩进语义，对 Go/Rust/C/Java 等区分字符字面量 `'a'` 与字符串 `"a"` 的语言不做跨引号归一化。
4. **严守 CSP 与 UI 规范**：全量新增样式写入 `src/renderer/pages/git.css`，注意与 `app.css`（后加载）之间的选择器特异性（如 `.git-workbench .search > .input`）；所有激活 Tab、穿透告警、折叠条与选中态均采用整块底色或完整四边轮廓，**零内联 `style`、零单边色条**。

---

## 3. 改动范围（Change Map）

| 模块分类 | 文件路径 | 说明 |
|---|---|---|
| 需求文档 | `docs/modules/git.md` | 新增 `GIT-R34`（同级图标导航与间距/提示）、`GIT-R35`（软件级本地忽略与穿透）、`GIT-R36`（词法 Token 流格式噪音过滤） |
| 契约与持久化 | `src/contracts/git.ts`、`src/contracts/git-wire.ts`、`src/client/git-client.ts`、`src/mocks/git.ts`、`src/main/git-local-ignore-store.ts`、`src/main/git-host.ts`、`src/main/app.ts` | 新增 `getLocalIgnore / setLocalIgnore` 契约、`userData/git-local-ignore.json` 原子存储及 Host/Mock 对齐实现 |
| 纯函数核心层 | `src/core/git-local-ignore.ts`、`src/core/git-diff.ts` | 类 `.gitignore` 编译匹配、反选 `!` 自动补全与报错路径提取；词法 Token 流扫描、`diffArrays` 语义对齐、纯格式 Hunk 折叠与混合块降噪模型 |
| 全局组件与图标 | `src/renderer/components/icon.tsx`、`src/renderer/components/icon-button-hints.ts` | 新增 `sparkles` 图标；扩展顶层 Popover 悬浮提示支持 `[data-hint]`（覆盖带数字角标的 Tab 与状态徽标） |
| 渲染端工作台 | `src/renderer/pages/git.tsx`、`src/renderer/pages/git-changes.tsx`、`src/renderer/pages/git-diff-view.tsx`、`src/renderer/pages/git-merge-editor.tsx`、`src/renderer/pages/git-history.tsx`、`src/renderer/pages/git.css` | 顶部 5 图标 Tab 栏、双可折叠主从列表、间距修复、本地忽略弹窗/折叠组/穿透横幅、Diff「过滤格式」开关与 `仅格式` 文件标记 |
| 测试与验收脚本 | `tests/git-local-ignore.test.ts`、`tests/git-diff.test.ts`、`tests/git-layout-alignment.test.tsx`、`tests/git-host.test.ts`、`scripts/test-contracts.mjs`、`scripts/git-workbench-smoke.mjs` | 本地忽略语法与存储单测、多语言词法格式降噪与补丁字节守恒单测、5-Tab/无 `title` 提示单测、Host/Mock 一致性测试及 10 场景打包版 E2E |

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
   - 结果：Browser bundle 零 `node:*` 依赖检查通过，**431 / 431** 单测全部通过（含新增 `git-local-ignore.test.ts`、`git-diff.test.ts` 词法降噪套件与 `git-layout-alignment.test.tsx` 5-Tab 及无 `title` 守卫）。
3. **Electron Node 主进程真实 Git 仓库集成测试**：
   ```bash
   ELECTRON_RUN_AS_NODE=1 ./node_modules/.bin/electron --test \
     .cache/core-tests/git-store.test.cjs \
     .cache/core-tests/git-runner.test.cjs \
     .cache/core-tests/git-host.test.cjs \
     .cache/core-tests/git-runner-workbench.test.cjs
   ```
   - 结果：**19 / 19** 真实 Git 仓库测试全部通过（含 `getLocalIgnore / setLocalIgnore` 真实文件持久化与 Mock 行为等价校验）。
4. **桌面全量编译、macOS 打包与 10 场景针对性 E2E**：
   ```bash
   node scripts/build.mjs && node scripts/package.mjs
   node scripts/git-workbench-smoke.mjs
   ```
   - 结果：成功产出 `out/Rei 工作台-darwin-arm64/Rei 工作台.app`；升级版 10 场景 Playwright E2E 全绿通过，渲染进程控制台 **0 条 CSP 违规、0 条页面错误**。

### 10 张 V2 真实界面截图逐张核验记录（`docs/plans/assets/git-workbench-v2/`）

| 序号 | 截图文件 | 视觉与交互核验结论 |
|---|---|---|
| 01 | `01-v2-peer-tabs-hover-hint-and-tree.png` | 左栏顶部 5 个紧凑图标 Tab 排版均衡，鼠标悬停 Stash 图标真实弹出顶层深色气泡 `Stashes 暂存堆栈 (0)`；下方紧凑目录树与 `仅格式` 胶囊、右侧 `M/A/R/U` 徽标严格对齐 |
| 02 | `02-v2-semantic-formatting-noise-filter.png` | 开启 `过滤格式` 后，Hunk #1（单双引号/分号纯格式变化）自动折叠为单行提示条（支持展开或 `↶ 放弃纯格式块`）；Hunk #2 多行折行重排柔和淡化，仅高亮 `maxRetries` 从 `3` 改为 `5` 的真实语义变更 |
| 03 | `03-v2-local-ignore-and-inline-selection.png` | 搜索框与右侧工具栏按钮间距整洁无重叠；`scripts/local-debug.sh` 加入本地忽略后自动归入底部 `已本地忽略 (1)` 组（`.gitignore` 未被修改）；右侧行内多选 2 行暂存工具条清晰可辨 |
| 04 | `04-v2-stage-all-skips-local-ignore-and-amend.png` | 点击「全部暂存」后，正常业务改动全部进入 `暂存的更改 (6)`，而 `scripts/local-debug.sh` 安全留在 `已本地忽略 (1)` 未被误暂存；勾选 Amend 自动回填上次提交信息 |
| 05 | `05-v2-cherry-pick-master-detail-preview.png` | 切至第 4 个「摘取提交」图标 Tab，Commit 框自动隐藏；左栏展示紧凑搜索框 +「待摘取的提交」与「候选提交变更文件」上下双可折叠列表，右栏 100% 全高直接预览候选提交的文件 Diff |
| 06 | `06-v2-local-ignore-conflict-breakthrough-and-merge.png` | 当本地忽略文件 `config/dev-local.json` 在 `cherry-pick` 中产生冲突时，自动突破隐藏置顶在 `合并冲突 (2)` 并醒目标注 `本地忽略·冲突`；右侧三路合并解决器完整展示多行冲突块与实时合成结果 |
| 07 | `07-v2-stash-spacing-and-master-detail.png` | 切至第 2 个「Stashes」图标 Tab，`暂存备注（可选）` 输入框与面板标题栏之间具备充足呼吸留白（彻底修复原贴边问题）；左栏下方 `stash@{0} 变更文件` 标题完整无截断，右侧全高预览未跟踪文件 Diff |
| 08 | `08-v2-commits-timeline-and-branch-popover.png` | 切至第 3 个「提交历史」图标 Tab 并激活 `单文件历史: src/server-port.ts`（`--follow` 跨重命名追踪 2 条记录），左栏上下主从列表联动右侧重命名 Diff，顶栏可搜索分支面板层次清晰 |
| 09 | `09-v2-dark-mode-tabs-and-merge.png` | 深色模式（`data-theme="dark"`）下顶部 5 图标 Tab、穿透冲突徽标、三路合并双栏与 Result 编辑区色彩对比度和谐统一 |
| 10 | `10-v2-compact-viewport-focus-and-ellipsis.png` | `980×720` 紧凑视口下 5 图标 Tab 栏与列表优雅自适应无横向溢出，超长路径省略号截断自然，列表项 `:focus-visible` 四边圆角内轮廓完整闭合 |

---

## 5. 边界情况与已知限制（Edge Cases & Limitations）

- **本地忽略的作用域边界**：本地忽略为纯软件视图与「全部暂存 / 放弃全部」防误触层，不改变命令行终端里用户手动执行 `git status` 或 `git add .` 的行为；若用户在外部终端手动将本地忽略文件 `git add` 进暂存区，工作台会自动识别其处于 `staged` 状态并保留在「暂存的更改」中可见，杜绝暗中提交。
- **语义格式化过滤的语言策略**：词法过滤不依赖外部 AST 解析器，不会把 `const a = 1; const b = 2;` 重排成其它控制流（如 `if/else` 加减花括号仍视为真实 Token 差异以防遗漏作用域变化）；对于超过 `1 MiB` 的超大文件，自动跳过后台整文件 `仅格式` 预扫描以保障侧栏流畅度。

---

## 6. 回滚说明（Rollback）

- 本工作流 **零 SQLite 数据库变更、零新增 npm 依赖**。
- `userData/git-local-ignore.json` 为独立的小型 JSON 配置文件，与 `userData/git-repositories.json` 完全解耦；如需回退至 V1 工作台，直接还原本次涉及的源码文件即可，无需任何数据迁移。

---

## 7. 上线前检查清单（Release Checklist）

- [x] 左栏顶部 5 同级图标 Tab 切换顺畅，Commit 框仅在「文件变动」下展示，Stashes / 提交历史 / Cherry-pick 主从双折叠列表与右侧全高 Diff 联动正常
- [x] 折叠面板顶部与内部间距已全局修复，所有纯图标按钮与状态徽标悬停均可快速弹出 `.icon-button-hint` 提示
- [x] 软件级本地忽略支持类 `.gitignore` 通配与 `!` 反选，不污染 `.gitignore`/`.git`，「全部暂存」自动跳过，冲突/报错时强制穿透置顶告警
- [x] 「过滤格式」准确折叠纯格式 Hunk、淡化混合块重排行、标注 `仅格式` 文件，且局部暂存/还原补丁字节 100% 精确
- [x] 渲染端零内联 `style` 属性、控制台 0 条 CSP 报错、全界面严守 `AGENTS.md`「禁任何方向单边色条」规范
- [x] 10 张打包版真实截图已逐张人工审阅通过，`IMPLEMENTATION_PLAN.md`、`WALKTHROUGH.md` 与 `ai-wiki` 已同步更新
