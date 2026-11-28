# FTR-2026-11-28-git-workbench 代码事实与实现技术细则（供实现阶段直接对齐）

## 1. 已核对的现有架构约束

- **核心与主进程职责分离（`src/contracts/git-wire.ts`、`src/main/git-host.ts`、`src/main/git-runner.ts`）**：
  - Worker（`src/core/git-store.ts`）仅管理 SQLite 中的仓库登记元数据（`git.list`、`git.get`、`git.registerRoot`、`git.rename`、`git.unregister`），**从不运行 `git` 命令**，数据库表结构无需任何改动。
  - 所有真实 `git` 子进程均在主进程 `GitRunner` 中通过参数数组（`spawn('git', ['-C', cwd, ...args])`，不经 shell）执行，并注入非交互环境变量（`LC_ALL=C`、`GIT_TERMINAL_PROMPT=0`、`GIT_OPTIONAL_LOCKS=0`、`GIT_EDITOR=true`、`GIT_MERGE_AUTOEDIT=no`）。
  - 同一仓库的所有写操作经 `this.queues` 串行排队，完成后由 `GitHost.write` 广播 `git:changed`（`reason: 'operation'`）。
- **契约校验与双端浏览器打包约束（`scripts/test-contracts.mjs`、`scripts/build.mjs`、`src/web/board-client.ts`）**：
  - `src/contracts/git.ts`、`src/contracts/git-wire.ts`、`src/core/git-parse.ts` 及新增的 `src/core/git-diff.ts`、`src/core/git-merge.ts` 会被 `scripts/test-contracts.mjs` 以 `platform: 'browser'` 打包检查，**严禁导入任何 `node:*` 或 `electron` 模块**。
  - `src/web/board-client.ts` 通过 `Pick<Bridge['git'], 'list' | 'status'>` 引用 Git 接口，保持 `list` 与 `status` 签名不变即可保证局域网白板前端编译零影响。
  - `tests/git-parse.test.ts` 对 `parseGitStatus` 返回值做了 `assert.deepEqual` 全字段断言，**绝对不要改动 `GitStatus` 字段或 `parseGitStatus` 现有返回结构**；明细变更一律走新增的 `parseGitChanges` 与 `git.changes`。
  - 组件单测（如 `tests/git-layout-alignment.test.tsx`）运行在 Node 测试环境，`window` 默认未定义；因此纯展示子组件（`git-changes.tsx`、`git-diff-view.tsx`、`git-merge-editor.tsx`）应通过 props 接收数据与回调，**不要在纯展示组件顶层直接 `import { api } from '../lib/bridge'`**（统一由容器 `git.tsx` 调用 `api.git.*` 向下传递）。

## 2. 渲染层 CSP 与根目录 `AGENTS.md` 视觉红线细则

- **CSP 内联样式禁令（`src/renderer/index.html`）**：
  - 当前 CSP：`default-src 'self'; script-src 'self'; style-src 'self'; style-src-elem 'self' 'unsafe-inline'; img-src 'self' reipanel-asset: data:; connect-src 'none'`。
  - 注意 `style-src 'self'` 未包含 `style-src-attr 'unsafe-inline'`，因此 HTML 元素上的 `style={{ ... }}` 内联属性以及 `element.style.setProperty(...)` 均会被 Chromium CSP 拦截报错！
  - **强制做法**：在 `src/renderer/pages/git.css` 中定义全部布局与状态类（并在 `src/renderer/pages/git.tsx` 顶层 `import './git.css'`，esbuild 会自动将其合并进 `dist/renderer/index.css`），动态状态一律通过 `className` 或 `data-*` 属性切换。
- **禁单边色条红线（`AGENTS.md`）**：
  - 现有设计系统变量位于 `src/renderer/app.css`（`--background`、`--card`、`--muted`、`--accent`、`--primary`、`--destructive`、`--warning`、`--success`、`--border`、`--ring`，已内置浅色与 `:root[data-theme="dark"]` 双套 `oklch` 变量）。
  - **Diff 行配色方案（零单边色条）**：
    - 新增行：整行背景 `oklch(from var(--success) l c h / 12%)`，行号格背景 `oklch(from var(--success) l c h / 20%)`；行内新增词块圆角芯片 `oklch(from var(--success) l c h / 28%)`（`border-radius: 4px`）。
    - 删除行：整行背景 `oklch(from var(--destructive) l c h / 12%)`，行号格背景 `oklch(from var(--destructive) l c h / 20%)`；行内删除词块圆角芯片 `oklch(from var(--destructive) l c h / 28%)`。
    - 冲突块容器：四边完整 `1px solid oklch(from var(--warning) l c h / 42%)` + `border-radius: var(--radius-md)`，Current 区块用柔和主色/青色整块底色，Incoming 区块用柔和琥珀/紫调整块底色。
    - 列表选中项与多选代码行：整行底色（`var(--accent)`）+ 字重，滚动容器内 `:focus-visible` 使用四边完整内轮廓 `outline: 2px solid var(--ring); outline-offset: -2px` 避免被 `overflow: auto` 裁切。
  - **按钮特异性陷阱预防**：`src/renderer/app.css` 中 `.btn.btn-icon.btn-sm` 具有 `(0,3,0)` 特异性且设置了固定宽高；若变更列表行内有悬浮显隐图标按钮，切记保证选择器特异性高于 `(0,3,0)` 或使用固定动作槽位，确保右侧状态徽标（`M / A / D / R / U`）在任何行、任何悬浮态下严格垂直对齐。

## 3. Git 命令行与 `jsdiff` 关键边界备忘

- **`diff@9.0.0`（`/kpdecker/jsdiff`）已核实签名**：
  - `structuredPatch(oldFileName, newFileName, oldStr, newStr, oldHeader, newHeader, { context, ignoreWhitespace, stripTrailingCr })` → `{ oldFileName, newFileName, hunks: StructuredPatchHunk[] }`。
  - **重要陷阱预防**：当用户在界面开启 `ignoreWhitespace` 查看 Diff 时，仅对展示模型传入 `ignoreWhitespace: true`；在构造 `buildHunkPatch` 或 `buildSelectedLinesPatch` 喂给 `git apply` 时，**必须始终基于 `ignoreWhitespace: false` 计算出的精确 Hunk 构造补丁**，否则 `git apply --cached` 会因空白字符不一致拒绝打补丁。
- **Git 关键边界处理清单**：
  1. **空仓库（Unborn `HEAD`，即 `status.head === null`）**：
     - 读取 `staged` 旧文件内容：不可调用 `git show HEAD:<path>`，直接视 `oldText = ""`；
     - 取消暂存 `unstage`：不可调用 `git reset HEAD -- <path>`，应调用 `git rm --cached -- <paths>`（当 `head !== null` 时调用 `git reset -q HEAD -- <paths>`）。
  2. **大文件与二进制 O(1) 预检**：
     - Git 对象先执行 `git cat-file -s <rev>` 获取精确字节数；工作区文件先执行 `lstat(absPath)` 获取 `size`；超过 `1,048,576` 字节直接返回 `{ kind: 'too-large' }`，绝不将超大 Buffer 读入内存。
     - 读取 `<= 1 MiB` 的 Buffer 后检查 `buf.subarray(0, 8192).includes(0)`，命中则判定为 `{ kind: 'binary' }`。
  3. **局部行暂存 / 取消暂存算法（`git apply --unidiff-zero`）**：
     - 正向暂存（`target === 'stage'`，从 Index 到选中状态）：遍历目标 Hunk 的 `lines`，选中的 `'-'` 行保留为 `'-'`，**未选中的 `'-'` 行改写为 `' '` 上下文行**；选中的 `'+'` 行保留为 `'+'`，**未选中的 `'+'` 行直接丢弃**；原 `' '` 行保持不变；重新统计 `oldLines`（`' '` 行数 + `'-'` 行数）与 `newLines`（`' '` 行数 + `'+'` 行数），配合 `--unidiff-zero` 即可被 `git apply --cached -` 100% 接收。
     - 反向取消暂存 / 工作区还原（`target === 'unstage' | 'discard'`，配合 `git apply --reverse`）：由于传入了 `--reverse`，Git 会将补丁反向应用到当前 Index/工作区（即补丁里的 `'+'` 会被移除，补丁里的 `'-'` 会被加回）。因此构造补丁时（以新状态为基准回退选中行）：选中的 `'+'` 行保留为 `'+'`，**未选中的 `'+'` 行改写为 `' '` 上下文行**（代表新版本中已存在且本次保留不动）；选中的 `'-'` 行保留为 `'-'`，**未选中的 `'-'` 行直接丢弃**（代表新版本中本来就没有，无需匹配）；重新计算 `oldLines` 与 `newLines`，必须单测正反验证！
  4. **沙盒执行提示（macOS Seatbelt）**：
     - 在本机开发环境中，`tsc` 与 `node scripts/test-contracts.mjs` 可在默认沙盒直接运行；而 `node scripts/build.mjs`（调用 `xcrun clang`）、`node scripts/package.mjs`（调用 `codesign`）与 Playwright `_electron.launch` 若遇 `EPERM`，按规则先尝试默认沙盒，被拦截时仅对该条命令开启 `BypassSandbox: true` 重试。
