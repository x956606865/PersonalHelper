# 项目组与项目视角工作空间（Project Workspace）完成说明

- Workstream ID：`FTR-2026-12-01-project-workspace`
- 完成日期：2026-12-01
- 状态：M1–M5（已完成，待归档）

## 1. 关键架构决策

1. **轻量项目组聚合与统一工作空间投影（零 SQLite 迁移）**：
   - 新增 `ProjectGroup` 契约与 `FileProjectGroupsStore`（原子写入 `userData/project-groups.json`），支持将 `1..20` 个现有 `Project` 编入同一项目组（支持同一项目跨多个项目组复用），并指定 `primaryProjectId` 作为跨子项目共用模块的默认新建归属。
   - 纯函数 `resolveWorkspace` 将「多项目组（`group:<id>`）」与「未编组单项目（`project:<id>`）」统一收敛为 `ResolvedWorkspace`，所有项目视角视图组件共用同一套渲染逻辑。
2. **左侧主导航「功能视角 ⇄ 项目视角」双模式切换**：
   - 在功能视角下保持原有主导航与快捷键 100% 不变，顶部提供一键「项目视角」胶囊入口，并在「全部项目」页新增项目组卡片区。
   - 切入项目视角后，左侧 `84px` 导航栏顶部变为工作空间切换触发器（点击弹出搜索切换与项目组管理弹框），中部直接展示该项目组的专属模块栏（`概览 / 任务 / Git / 服务 / env / 接口 / 数据库 / 终端 / 文档 / 表格`），各模块独享全屏画布并支持按项目组隐藏不需要的模块（`hiddenTabs`）。
3. **单实例多作用域保活终端与组内目录 / SSH 快捷开启**：
   - 在单实例 `TerminalPage` 中通过 `TerminalTab.scope` 隔离全局终端（`'global'`）与各工作空间终端（`'group:<id>'` / `'project:<id>'`），`#terminal-workspace` 容器在切换作用域时保持挂载隐藏，所有后台 PTY 进程与 xterm 实例 100% 保活，且 `terminal-layout.json` 向后兼容持久化恢复。
   - 概览目录卡片支持一键「打开终端」直达对应子项目目录；终端标签栏 `+` 旁下拉框自动注入组内所有成员项目目录与关联 SSH 主机快捷项。
4. **CSP 与 UI 规范门禁**：
   - 全部新增组件严格遵循 `style-src 'self'`（零 JSX 内联 `style` 属性），并通过 `AGENTS.md` 禁单边色条门禁（全部选中态与焦点采用整项圆角底色填充与完整外轮廓）。

## 2. 改动文件清单

### 新增

- 需求文档：`docs/modules/project-workspace.md`（`WORKSPACE-R1`～`WORKSPACE-R12`）
- 契约与核心纯函数：`src/contracts/project-groups.ts`、`src/contracts/project-groups-wire.ts`、`src/core/project-workspace.ts`
- 主进程存储与 IPC：`src/main/project-groups-store.ts`、`src/main/project-groups-host.ts`
- 客户端与 Mock：`src/client/project-groups-client.ts`、`src/mocks/project-groups.ts`
- 渲染端工作空间模块：`src/renderer/workspace/workspace-meta.ts`、`workspace-rail.tsx`、`workspace-switcher.tsx`、`project-group-dialog.tsx`、`workspace-subproject-bar.tsx`、`workspace-overview.tsx`、`workspace-tasks.tsx`、`workspace-docs.tsx`、`workspace-git.tsx`、`workspace-services.tsx`、`workspace-env.tsx`、`workspace.css`
- 测试与打包验收脚本：`tests/project-groups-core.test.ts`、`tests/project-groups-store.test.ts`、`tests/project-workspace-layout.test.tsx`、`scripts/project-workspace-smoke.mjs`

### 最小化修改

- IPC 桥挂载：`src/contracts/desktop.ts`、`src/preload/index.ts`、`src/main/app.ts`
- 双视角路由与已有模块聚焦适配：`src/renderer/app.tsx`、`src/renderer/pages/projects.tsx`、`src/renderer/pages/todo.tsx`、`src/renderer/pages/git.tsx`、`src/renderer/pages/services.tsx`、`src/renderer/pages/http-projects.tsx`、`src/renderer/pages/database.tsx`、`src/renderer/pages/tables.tsx`、`src/contracts/terminal-workspace.ts`、`src/renderer/pages/terminal.tsx`
- 测试入口：`scripts/test-contracts.mjs`

## 3. 验证记录

- `npm run typecheck`：通过（0 错误）。
- `npm run test:contracts`：通过（Browser bundle 检查通过，13 个测试套件共 **518 项测试全部通过**，含 `ProjectGroup` 契约、`FileProjectGroupsStore` 持久化与损坏恢复、`WorkspaceRail` / `WorkspaceSwitcherDialog` / `ProjectGroupDialog` SSR、CSP 零内联样式静态扫描与禁单边色条静态扫描）。
- `npm run package`：通过（成功构建并打包 `out/Rei 工作台-darwin-arm64/Rei 工作台.app`）。
- `node scripts/project-workspace-smoke.mjs`：通过（0 CSP 违规，实测前后端双项目创建、组建「商城全栈系统」项目组、双视角来回切换、任务/文档/Git 双仓 Diff/本地服务/HTTP 接口/数据库/多级表格聚焦联动、项目组终端与全局终端双向隔离保活、组内前后端目录一键开终端及应用重启状态恢复）。
- 真实界面截图逐张核验（共 11 张，均无遮挡、异常截断或单边色条）：
  - `01-project-group-dialog-light.png`（浅色：新建项目组弹框、成员排序与主项目设定、模块显隐胶囊）
  - `02-workspace-overview-light.png`（浅色：项目视角 10 模块左侧栏、全屏概览统计、前后端目录与服务卡片）
  - `03-projects-page-with-group-card-light.png`（浅色：功能视角「项目」页顶部的项目组卡片与单项目「项目视角」入口）
  - `04-workspace-tasks-aggregated-light.png`（浅色：跨前后端任务合并列表、子项目筛选胶囊、主项目默认归属与右侧详情）
  - `05-workspace-git-multi-repo-light.png`（浅色：全屏 Git 工作台同时聚合前后端双仓胶囊与并排语法着色 Diff）
  - `06-workspace-services-light.png`（浅色：全屏本地服务面板聚合前后端服务与实时状态）
  - `07-workspace-http-dark.png`（深色：接口模块自动定位主项目并聚焦组内项目选择）
  - `08-workspace-database-dark.png`（深色：数据库模块聚焦展示组内关联连接）
  - `08b-workspace-tables-dark.png`（深色：多级表格模块聚焦展示组内关联表格）
  - `09-workspace-terminal-isolated-dark.png`（深色：项目组独立保活终端同时开启「商城前端」与「商城后端」目录标签）
  - `10-workspace-switcher-dialog-dark.png`（深色：工作空间快速搜索切换弹框）

## 4. 回滚说明

项目组数据独立存储于 `userData/project-groups.json`，`terminal-layout.json` 新增的 `scope` 为可选向后兼容字段，未涉及任何 SQLite 表变更。如需回滚，移除 `project-groups*`、`renderer/workspace/*` 并还原 `app.tsx`、`terminal.tsx`、`projects.tsx` 等挂载点即可，所有既有项目与模块数据不受影响。
