# Git 工作台体验升级：同级图标导航、全局悬浮提示、软件级本地忽略与格式化噪音过滤（M1–M4）

- Workstream ID：`FTR-2026-11-28-git-workbench-v2`
- 创建日期：2026-11-28
- 状态：已完成（M1–M4 全量完成，待归档）

## 背景

在完成 `FTR-2026-11-28-git-workbench`（M1–M6）首轮交付后，结合真实项目仓库高频使用体验，识别出 5 项核心交互与研发痛点改进点：

1. **折叠面板间距贴边问题**：原 `.git-drawer-body` 顶部 `padding-top` 为 `0`，展开后首行输入框（如「暂存备注」）直接贴死标题栏底边与焦点框。
2. **左侧折叠盒堆叠臃肿 & 主从层级错位**：原设计把「文件变动」强行固定在左栏上半部，把「Stashes / 提交历史 / Cherry-pick / 命令输出」做成挂在底部的折叠盒；当查看 Stash 或历史提交时，左栏仍被无关的工作区变动占据，而所选 Stash/提交的文件列表却挤在右上角胶囊条里。应当将 **文件变动、Stashes、提交历史、Cherry-pick、命令日志** 提升为同级视图，通过左栏顶部紧凑图标 Tab 切换——切到哪个模式，左栏就专注呈现该模式的主从可折叠列表（如 Stash 列表 + 所选 Stash 的文件列表），右栏 100% 全高呈现代码 Diff。
3. **纯图标按钮缺失快速 Hover 提示**：项目全局 `src/renderer/components/icon-button-hints.ts` 在检测到按钮带有原生 `title` 属性时会直接跳过（`if (button.title) return;`），退回延迟极高且在无边框窗口常失效的原生系统提示，导致大量图标按钮悬停时看不出用途。
4. **缺少软件级「本地忽略（Local Ignore）」能力**：日常开发常有本地调试脚本（`.sh`）、私有说明文档或一直保持本地定制修改但绝不能发到服务器的已跟踪配置文件——既不想写进 `.gitignore` 提交入库，`.git/info/exclude` 又管不了已跟踪文件。需要在本软件内提供纯本地忽略：平时从变动列表隐藏且在「全部暂存」时自动跳过防误提；一旦产生合并冲突、已在暂存区或被 Git 操作报错点名阻拦时自动穿透置顶告警。
5. **跨团队代码格式化规则不一致导致 Diff 满屏噪音**：同事使用不同 Prettier/缩进/引号/分号/尾逗号/折行宽度时，保存文件会产生满屏格式差异，掩盖真正的业务改动。需要在 **100% 保证底层补丁与 Git 索引绝对正确** 的前提下，提供基于词法 Token 流语义归一化的「过滤格式化差异」审阅黑科技，自动折叠纯格式块、淡化混合块中的重排行并聚焦真实逻辑修改。

---

## 目标（Goals）

1. **M1 — 左栏顶部紧凑图标 Tab 同级主从重构、间距治理与全局 Hover 提示修复**：
   - 左栏顶部采用 **5 个紧凑图标 Tab**（带数字/状态角标与悬浮提示）切换同级视图：**文件变动（Changes） / 暂存堆栈（Stashes） / 提交历史（Commits，含单文件 Timeline 过滤态） / 摘取提交（Cherry-pick） / 命令日志（Output）**。
   - Commit 提交框仅在「文件变动」视图下展示；切到 Stashes / 提交历史 / Cherry-pick 时，左栏呈现上下两个可折叠列表（主记录列表 + 当前选中记录的变更文件列表），右栏全高展示纯粹的代码 Diff（Cherry-pick 候选提交也支持点击直接在右侧预览文件 Diff）。
   - 修复所有折叠分组头部与内容区之间的纵向间距；移除纯图标按钮上阻塞 `icon-button-hints.ts` 的原生 `title`，补全语义化中文 `aria-label` 并支持状态徽标悬浮说明。
2. **M2 — 软件级「本地忽略（Local Ignore）」与冲突/阻拦自动穿透告警**：
   - 新增浏览器安全匹配引擎 `src/core/git-local-ignore.ts`（支持类 `.gitignore` 通配 `*`、`**`、`?`、目录规则、`#` 注释与 `!` 反向取消忽略规则，支持文件/目录一键加入或移出规则）。
   - 新增主进程 `userData/git-local-ignore.json` 存储（按 `repositoryId` 隔离，零污染仓库 `.git`、零 SQLite 变更）与 `getLocalIgnore / setLocalIgnore` IPC 契约。
   - 平时将匹配的未暂存/未跟踪文件收纳进底部默认折叠的「已本地忽略 (N)」组，「全部暂存 / 全部暂存并提交」自动跳过它们；当文件处于 `conflicted`、已在 `staged`、或被 `pull / switchBranch / cherryPick` 报错阻拦时，强制在主列表顶部穿透高亮告警。
3. **M3 — 词法 Token 流「智能过滤格式化差异（Semantic Formatting-Noise Filter）」**：
   - 基于 `diff@9.0.0` 的 `diffArrays` 实现多语言词法 Token 流语义对比（剥离自由空白与自动折行重排；对 JS/TS/JSX/TSX/CSS 额外归一化等价单双引号、可选行尾分号、尾随逗号与单参箭头函数括号；严格保护字符串字面量内部字符与 Python/Go 等语言语法语义）。
   - 开启「过滤格式差异」后：① 100% 纯格式变化的 Hunk 自动折叠为单行提示条（支持一键展开或直接放弃该纯格式块）；② 混合块中纯重排行柔和淡化，仅高亮真正发生语义变化的源码行与词级 Token；③ 左侧变动列表对整文件纯格式修改标注 `仅格式` 提示徽标并支持一键还原纯格式文件；④ 底层暂存/还原补丁始终基于原始真实字节构造。
4. **M4 — 全量单测、桌面打包、针对性 E2E 与截图逐张像素级自审收尾**：
   - 通过全部 TypeScript、契约/单测、Electron 真实 Git 集成测试、桌面构建打包及升级版 Playwright E2E（含悬浮提示弹出、同级主从视图、本地忽略与冲突穿透、格式噪音过滤真实截图），逐张 `read_file` 审阅无误后更新 `WALKTHROUGH.md` 与 `ai-wiki`。

---

## 非目标（Non-goals）

- **零新增 npm 依赖、零 SQLite 数据库变更**。
- **不修改仓库内 `.gitignore`、`.git/info/exclude` 或 `git update-index --skip-worktree`**（本地忽略 100% 仅保存在软件 `userData`）。
- **严守 CSP（禁内联 `style={{ ... }}`）与 `AGENTS.md`（严禁任何方向单边色条）**。

---

## 影响范围（Change Map）

### 新增文件
- `src/core/git-local-ignore.ts`：本地忽略规则编译、路径匹配与规则增删纯函数。
- `src/main/git-local-ignore-store.ts`：基于 `json-file.ts` 的 `userData/git-local-ignore.json` 持久化存储。
- `tests/git-local-ignore.test.ts`：本地忽略规则语法、Store 与 `GitHost` 联动单测。

### 修改文件
- `docs/modules/git.md`：补充 `GIT-R34`～`GIT-R36`。
- `src/contracts/git.ts`、`src/contracts/git-wire.ts`、`src/client/git-client.ts`、`src/mocks/git.ts`、`src/main/git-host.ts`、`src/main/app.ts`：接入 `getLocalIgnore / setLocalIgnore` 契约与 `userData` 存储路径。
- `src/core/git-diff.ts`：新增 `lexSemanticTokens`、`isFormattingOnlyChange` 与 `buildDiffModel` 的 `filterFormattingNoise` 语义对齐降噪能力。
- `src/renderer/components/icon-button-hints.ts`、`src/renderer/components/icon.tsx`：补充所需图标（如 `eyeOff` / `sparkles` / `terminal`）与 `[data-hint]` 非按钮徽标提示支持。
- `src/renderer/pages/git.tsx`、`src/renderer/pages/git-changes.tsx`、`src/renderer/pages/git-diff-view.tsx`、`src/renderer/pages/git-merge-editor.tsx`、`src/renderer/pages/git-history.tsx`、`src/renderer/pages/git.css`：实现顶部 5 图标 Tab 同级主从架构、间距治理、全量图标无障碍 Hover 提示、本地忽略规则弹窗/行内操作/冲突穿透告警、以及 Diff「过滤格式」开关与「仅格式」标记。
- `scripts/test-contracts.mjs`、`tests/git-diff.test.ts`、`tests/git-layout-alignment.test.tsx`、`scripts/git-workbench-smoke.mjs`：补充全套单测与针对性 E2E 视觉截图校验。

---

## 实施步骤（Implementation Steps）

### M1：左栏顶部紧凑图标 Tab 同级主从重构、间距治理与全局 Hover 提示修复（已完成）
1. 补充 `docs/modules/git.md` 需求条目 `GIT-R34`～`GIT-R36`。
2. 在 `tests/git-layout-alignment.test.tsx` 先写组件测试：验证顶部 5 图标 Tab 切换、纯图标按钮具备中文 `aria-label` 且不含阻塞 `icon-button-hints` 的 `title`、折叠面板间距与状态徽标右对齐。
3. 扩展 `src/renderer/components/icon.tsx`（新增 `eyeOff`、`eye`、`sparkles`、`terminal` 等图标）与 `src/renderer/components/icon-button-hints.ts`（支持 `[data-hint]` 状态徽标快速提示，并将悬浮响应调优至灵敏舒适的 `260ms`）。
4. 重构 `git.tsx`、`git-changes.tsx`、`git-history.tsx`、`git.css`：
   - 左栏顶部放置 5 个紧凑图标 Tab（文件变动 / Stashes / 提交历史 / Cherry-pick / 命令日志）；
   - Stashes、提交历史、Cherry-pick 均改为「左栏上下双可折叠主从列表（记录列表 + 所选记录变更文件列表）+ 右栏全高 Diff」；
   - 修复 `.git-drawer-body` 与所有可折叠区块的内边距；清理全部纯图标按钮上的冗余 `title`。

### M2：软件级「本地忽略（Local Ignore）」与冲突/阻拦自动穿透告警（已完成）
1. 测试先行编写 `tests/git-local-ignore.test.ts`，覆盖通配符、`!**` 反选、路径增删、防重复、Store 原子读写。
2. 实现 `src/core/git-local-ignore.ts`、`src/main/git-local-ignore-store.ts`，并在契约、`mocks/git.ts`、`git-host.ts`、`app.ts` 打通 `getLocalIgnore / setLocalIgnore`。
3. 在 `git-changes.tsx` 与 `git.tsx` 接入：行内一键「加入/移出本地忽略」、工具栏「本地忽略规则」弹窗、底部折叠的「已本地忽略 (N)」组、「全部暂存 / 全部暂存并提交」自动跳过本地忽略文件，以及 `conflicted` / `staged` / Git 脏文件阻拦报错时的顶部强制穿透告警。

### M3：词法 Token 流「智能过滤格式化差异」引擎与视图闭环（已完成）
1. 测试先行扩展 `tests/git-diff.test.ts`：覆盖缩进/折行重排、JS/TS 单双引号/尾分号/尾逗号/箭头函数单参括号等价识别、混合块中「多行格式重排夹杂 1 处真实常量/标识符变更」的精准行与词级定位、字符串字面量内部空格与分号保护、Go/Python 语言安全边界，以及开启过滤时 `buildHunkPatch / buildSelectedLinesPatch` 原始字节守恒。
2. 在 `src/core/git-diff.ts` 基于 `diffArrays` 实现 `lexSemanticTokens`、`isFormattingOnlyChange` 与 `buildDiffModel(..., { filterFormattingNoise, filePath })`。
3. 在 `git-diff-view.tsx`、`git-changes.tsx`、`git.tsx`、`git.css` 接入：
   - Diff 工具栏新增 **「过滤格式」** 胶囊开关（开启后自动折叠纯格式 Hunk 为单行提示条并支持展开/直接放弃该块，混合 Hunk 中淡化纯重排行、聚焦真实语义修改）；
   - 工作区已修改文本文件异步/缓存计算 `isFormattingOnlyChange`，在左侧文件行展示柔和 `仅格式` 标签并提供一键放弃纯格式修改。

### M4：全量单测、桌面打包、针对性 E2E 与截图逐张像素级自审收尾（已完成）
1. 运行 `./node_modules/.bin/tsc --noEmit`、`node scripts/test-contracts.mjs` 与 Electron 主进程 Git 测试全绿。
2. 执行 `node scripts/build.mjs && node scripts/package.mjs`，更新并运行 `node scripts/git-workbench-smoke.mjs` 输出全场景真实截图（覆盖同级 5 Tab、修正后的间距、真实悬停弹出的 `.icon-button-hint` 气泡、本地忽略隐藏与穿透告警、格式化噪音过滤前后对比、深色模式与窄视口）。
3. 使用 `read_file` 逐张核验所有截图，确认零排版贴边、零截断遮挡、零单边色条、零 CSP 违规后，生成中文 `WALKTHROUGH.md` 并同步更新 `ai-wiki`。

---

## Progress Checklist

### M1：左栏顶部紧凑图标 Tab 同级主从重构、间距治理与全局 Hover 提示修复（已完成）
- [x] `docs/modules/git.md` 补充 `GIT-R34`～`GIT-R36`
- [x] 扩展 `icon.tsx` 与 `icon-button-hints.ts`，清理纯图标按钮冗余 `title` 并补全中文 `aria-label`（含单测）
- [x] 重构左栏为顶部 5 图标 Tab 同级主从架构（文件变动 / Stashes / 提交历史 / Cherry-pick / 命令日志），修复所有折叠面板间距

### M2：软件级「本地忽略（Local Ignore）」与冲突/阻拦自动穿透告警（已完成）
- [x] `src/core/git-local-ignore.ts` 类 `.gitignore` 匹配与增删纯函数（含单测）
- [x] `src/main/git-local-ignore-store.ts` 与 `getLocalIgnore / setLocalIgnore` 契约/Host/Mock 打通
- [x] 前端「已本地忽略」折叠组、行内一键忽略、规则编辑弹窗、「全部暂存」跳过保护与冲突/阻拦穿透告警

### M3：词法 Token 流「智能过滤格式化差异」引擎与视图闭环（已完成）
- [x] `src/core/git-diff.ts` 实现 `lexSemanticTokens`、`isFormattingOnlyChange` 与 `filterFormattingNoise` 模型构建（含多语言与边界单测）
- [x] `git-diff-view.tsx` 接入「过滤格式」开关、纯格式 Hunk 折叠条与混合块纯重排行降噪样式
- [x] 左侧变更文件列表展示 `仅格式` 标识并支持一键还原纯格式修改

### M4：全量单测、桌面打包、针对性 E2E 与截图逐张像素级自审收尾（已完成）
- [x] `tsc --noEmit`、`test-contracts.mjs` 与 Electron Git 套件 100% 通过
- [x] 桌面构建打包与升级版 `git-workbench-smoke.mjs` 全绿通过
- [x] `read_file` 逐张审阅全部新截图并通过视觉与规范核验
- [x] 输出中文 `WALKTHROUGH.md` 并同步更新 `ai-wiki`

---

## Validation

- `./node_modules/.bin/tsc --noEmit`
- `node scripts/test-contracts.mjs`
- `ELECTRON_RUN_AS_NODE=1 ./node_modules/.bin/electron --test .cache/core-tests/git-store.test.cjs .cache/core-tests/git-runner.test.cjs .cache/core-tests/git-host.test.cjs .cache/core-tests/git-runner-workbench.test.cjs`
- `node scripts/build.mjs && node scripts/package.mjs && node scripts/git-workbench-smoke.mjs`

---

## 风险 & 回滚

- **格式化过滤误伤字符串或缩进敏感语言风险**：词法扫描器显式识别字符串字面量与注释边界，字符串内部任何字符均不剥离；单双引号/分号/尾逗号等价归一化仅对 JS/TS/CSS 族后缀启用，对 Python/YAML 等缩进敏感语言及 Go/Rust 等字符字面量区分语言采用安全空白策略，且底层 `git apply` 补丁始终使用原始精确文本。
- **本地忽略文件遗忘导致拉取/切分支受阻风险**：不仅保护「全部暂存」不误提，还在 `conflicted`、`staged` 及 Git 操作返回 `dirty` 阻拦文件时强制穿透到主列表顶部醒目提示。
- **回滚方案**：零数据库改动、零依赖新增；`userData/git-local-ignore.json` 为独立设置文件，按模块回退代码即可无损恢复。

---

## Decision Log

- **2026-11-28**：创建 `FTR-2026-11-28-git-workbench-v2`。用户确认三项核心设计决策：① 左栏采用顶部紧凑图标 Tab 栏切换 5 个同级视图，Commit 框仅在「文件变动」下显示，Stashes/提交历史/Cherry-pick 采用左栏主从双折叠列表 + 右栏全高 Diff；② 本地忽略默认从主列表隐藏且在「全部暂存」时自动跳过，遇冲突/已暂存/Git 阻拦报错时强制穿透告警；③ 格式化噪音过滤采用 Token 级深度语义降噪（含折行重排与 JS/TS 单双引号/尾分号/尾逗号等价识别，左侧文件标注 `仅格式`）。
- **2026-11-28**：经 Context7 查证 `diff@9.0.0`（`/kpdecker/jsdiff`）内置 `diffArrays(oldArr, newArr, { comparator })` 接口，确认可直接在浏览器安全层对自定义词法 Token 流做 O(ND) 语义对齐而无需引入任何外部解析包。
