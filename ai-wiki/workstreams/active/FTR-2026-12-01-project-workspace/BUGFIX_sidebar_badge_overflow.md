# 缺陷修复说明：项目视角侧栏目标按钮与子项目徽章横向溢出

- 关联 Workstream：`FTR-2026-12-01-project-workspace`
- 修复日期：2026-12-01

## 1. Bug 现象介绍

在「项目视角 → env」（以及同构的「项目视角 → 本地服务」）页面中，当目标文件末两级路径较长且子项目名称也较长时（例如 `solidcore-backend/.env` 搭配子项目徽章 `solidcore-backend`），左侧列表项首行的子项目胶囊徽章会向右超出 `280px` 侧栏边界，直接闯入右侧主内容区并被右侧顶部的提示条（`.notice`）遮挡截断。

## 2. 产生根因

1. **父级纵向 Flex 容器的交叉轴无上限扩展**：全局基础样式 `.target-btn`（`src/renderer/app.css`）声明了 `display: flex; flex-direction: column; align-items: flex-start; width: 100%`。在 `flex-direction: column` 下，`align-items: flex-start` 会让子元素在水平交叉轴上按自身的 `max-content` 固有内容宽度布局，而不会自动施加 `max-width: 100%` 约束。
2. **首行横向 Flex 容器缺少宽度封顶与换行策略**：在为符合 CSP 移除内联 `style` 时，按钮首行复用了 `.ws-switcher-title-row`（仅设置了 `display: flex; min-width: 0`，未设置 `width: 100%; max-width: 100%` 且未允许换行）。结果当 `solidcore-backend/.env`（约 `172px`）与不收缩的 `.badge`（`flex: 0 0 auto`，约 `112px`）同处一行时，总宽度（约 `290px`）超出了侧栏可用内容宽度（`256px`）：
   - 由于首行自身没有 `max-width: 100%`，内部 `.ellipsis` 文本完全不会触发收缩省略；
   - `.target-btn` 也没有 `overflow: hidden` 兜底，导致右侧徽章直接溢出侧栏，与 DOM 顺序靠后的右侧 `.ws-split-main` 提示框发生图层重叠遮挡。

## 3. 修复思路

1. **既要严防溢出，又不能牺牲 `.env` 文件后缀的可辨识度**：如果单纯强制单行截断文件名，`solidcore-backend/.env` 与 `solidcore-backend/.env.local` 都会被截断成 `solidcore-ba…`，导致用户无法区分具体是哪个环境文件。因此首行应采用**「受限 100% 宽度 + 按需自动折行（`flex-wrap: wrap`）+ 超长单项省略兜底」**的组合策略：
   - 短名称（如 `config/.env.local` + `solidcore-fe`）继续保持紧凑的单行并排；
   - 长名称（如 `solidcore-backend/.env` + `solidcore-backend`）保持文件名完整可读，子项目徽章自动折入下一行并完全包裹在按钮圆角底色内部；
   - 极端超长的单段文件名或超长子项目名各自通过 `max-width` + `text-overflow: ellipsis` 独立截断，绝不撑破容器。
2. **全模块同类布局一并加固**：同步排查并加固 `WorkspaceServices`、`WorkspaceSwitcherDialog`、`ProjectGroupDialog`、`WorkspaceOverview` 目录卡片/项目组卡片（Grid 子项补齐 `min-width: 0; overflow: hidden`）以及 `WorkspaceGit` 仓库胶囊宽度上限，消除同类 Flexbox/Grid 最小内容宽度溢出隐患。

## 4. 具体修复方式

- `src/renderer/workspace/workspace.css`：
  - 新增 `.ws-target-btn`（`align-items: stretch; min-width: 0; max-width: 100%; overflow: hidden; gap: 4px`），覆盖 `.target-btn` 的 `align-items: flex-start`；
  - 新增 `.ws-target-head`（`display: flex; flex-wrap: wrap; width: 100%; max-width: 100%; min-width: 0; gap: 4px 6px`）、`.ws-target-name` 与 `.ws-target-meta`；
  - 为 `.ws-subproject-tag` 增加 `max-width: 168px; overflow: hidden; text-overflow: ellipsis` 兜底，为 `.ws-switcher-title-row`、`.ws-group-card`、`.ws-dir-card`、`.ws-member-option` 补齐 `max-width: 100%` / `min-width: 0` / `overflow: hidden`。
- `src/renderer/workspace/workspace-env.tsx` 与 `src/renderer/workspace/workspace-services.tsx`：
  - 侧栏目标按钮统一迁移至 `.target-btn.ws-target-btn` + `.ws-target-head` + `.ws-target-meta` 结构，并为子项目徽章补充完整 `title` 悬浮提示。
- 回归测试与打包核验：
  - `tests/project-workspace-layout.test.tsx` 新增样式与结构约束单测（519 项单测全绿）；
  - `scripts/project-workspace-smoke.mjs` 新增 `solidcore-backend/.env` + `solidcore-fe` 真实复现场景、DOM `getBoundingClientRect()` 几何不越界断言与 `06b-workspace-env-long-names-light.png` 截图核验。
