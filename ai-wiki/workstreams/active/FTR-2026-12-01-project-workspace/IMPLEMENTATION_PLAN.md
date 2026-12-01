# 项目组与项目视角工作空间（Project Workspace）实施计划

- Workstream ID：`FTR-2026-12-01-project-workspace`
- 创建日期：2026-12-01
- 状态：M1–M5（已完成，待归档）

## 背景

目前 Rei 工作台的主导航采用单一的**「功能视角」**（左侧栏依次为今日、看板、日历、待办、项目、表格、便利贴墙、工具、RSS、接口、数据库、终端）：

1. **模块层级割裂**：虽然底层数据几乎都支持关联 `projectId`，但 `概览 / 任务 / 文档 / env / 服务 / Git` 藏在「项目」详情页的二级标签内（且受限于窄版容器），而开发联调高频使用的 `接口`、`数据库`、`终端 / SSH`、`表格` 却散落在最左侧全局主导航上，无法在同一层级围绕当前项目快速切换。
2. **多仓 / 前后端分离场景错位**：现有单个 `Project` 仅绑定一个主目录。实际开发中，一个业务系统往往由前端项目、后端项目等多个代码仓库与目录组成——拆成多个项目会导致待办任务、文档、HTTP 接口、数据库被迫割裂在两边；强行塞进单个项目又缺乏前后端目录与子项目的清晰边界。

因此需要引入平级的**「项目视角（工作空间模式）」**与轻量的**「项目组（Project Group）」**聚合层：选定一个项目组（或未编组的单个项目）后，左侧主导航直接切换为该项目组的专属模块栏，各模块享有全屏空间并自动聚合组内前后端项目的数据与独立终端工作区。

## 目标（Goals）

1. **轻量「项目组」聚合模型（零数据库迁移）**：
   - 新增 `ProjectGroup` 实体（原子持久化于 `userData/project-groups.json`），支持将 `1..N` 个现有 `Project`（如前端仓项目 + 后端仓项目）编入同一项目组，并指定其中一个作为**「默认主项目（`primaryProjectId`）」**。
   - 未编组的单个进行中项目也可直接进入「项目视角」，底层统一收敛为 `ResolvedWorkspace` 模型，单项目与多项目组零逻辑分叉。
2. **左侧主导航「功能视角 ⇄ 项目视角」双模式切换**：
   - **功能视角**：保持现有左侧全局模块导航与快捷键完全不变；在「项目」总览页新增项目组卡片区与一键「进入项目视角」入口。
   - **项目视角**：左侧 `84px` 主导航顶部展示当前项目组/项目切换器（支持搜索秒切项目组或单项目、新建/编辑项目组、一键返回功能视角），主导航列表直接变为当前工作空间的模块栏（`概览 / 任务 / Git / 服务 / env / 接口 / 数据库 / 终端 / 文档 / 表格`），各模块独享全屏画布并记忆上次停留模块。
3. **跨子项目智能聚合与主项目默认归属**：
   - **按目录/仓库区分的模块（`Git`、`服务`、`env`）**：自动汇总展示组内全部成员项目的 Git 仓库、本地服务（含并行端口与状态监测）和 `.env` 文件，标注所属子项目徽章并支持 `[全部 | 子项目]` 胶囊筛选。
   - **跨前后端共用的模块（`任务`、`文档`、`接口`、`数据库`、`表格`）**：合并展示组内所有子项目关联的数据（带子项目徽章区分）；新建任务、文档、数据库连接、表格或打开 HTTP 接口库时，默认归属/定位到组的 `primaryProjectId`（同时支持在组内子项目间按需切换）。
4. **项目组独立终端会话区与目录/SSH 快捷开启**：
   - 在单实例 `TerminalPage` 中按工作空间 `scopeKey`（`'global'` vs `'group:<id>'` / `'project:<id>'`）隔离终端标签页，切换项目组或切回功能视角时后台 PTY 与 xterm 实例完全保活，重启应用后从 `terminal-layout.json` 自动恢复各组终端布局与工作目录。
   - 项目视角下首次打开空终端优先定位主项目目录；终端标签栏 `+` 旁提供组内快捷菜单，可一键选择组内任一成员项目主目录（如前端目录、后端目录）或组内关联的 SSH 主机开启新终端。
5. **严格遵守安全、CSP 与 UI 规范**：
   - 零 SQLite 表结构变更、零新增第三方依赖、零 JSX 内联 `style` 属性（严格满足 CSP）、零单边色条（整项底色区分选中态）。

## 非目标（Non-goals）

- 不修改或迁移任何 SQLite 数据库表（`projects`、`tasks` 等原表结构与语义保持 100% 兼容）。
- 解散或删除「项目组」仅移除编组配置，绝不级联删除或归档底层的成员 `Project` 及其任务、仓库、接口或数据库配置。
- 不将纯全局日常模块（如 `RSS`、`全局日历`、`开发小工具`）塞入项目视角导航栏（切回功能视角即可一键访问）。

## 影响范围

### 新增文件

- `docs/modules/project-workspace.md`：项目组与项目视角需求条目（`WORKSPACE-R1`～`WORKSPACE-R12`）。
- `src/contracts/project-groups.ts`、`src/contracts/project-groups-wire.ts`：项目组 Zod v4 契约与 IPC 通道定义。
- `src/core/project-workspace.ts`：`WorkspaceTarget` → `ResolvedWorkspace` 纯函数解析器、跨子项目列表归并排序、主项目回退与终端 `scopeKey` 计算。
- `src/main/project-groups-store.ts`、`src/main/project-groups-host.ts`：基于 `json-file.ts` 的 `userData/project-groups.json` 原子存储与 `verifySender` IPC Host。
- `src/client/project-groups-client.ts`、`src/mocks/project-groups.ts`：渲染端类型安全 Client 与内存 Mock。
- `src/renderer/workspace/workspace-rail.tsx`、`workspace-switcher.tsx`、`project-group-dialog.tsx`：双视角左侧导航栏、工作空间快速切换浮层、项目组新建/编辑/排序弹框。
- `src/renderer/workspace/workspace-shell.tsx`、`workspace-overview.tsx`、`workspace-tasks.tsx`、`workspace-docs.tsx`、`workspace-git.tsx`、`workspace-services.tsx`、`workspace-env.tsx`、`workspace.css`：项目视角全屏容器与多子项目聚合视图组件。
- `tests/project-groups-core.test.ts`、`tests/project-groups-store.test.ts`、`tests/project-workspace-layout.test.tsx`：纯函数、存储往返与 UI 结构/CSP/禁单边色条单元测试。
- `scripts/project-workspace-smoke.mjs`：打包版端到端自动化验证与深浅主题多场景截图脚本。

### 最小化修改文件

- `src/contracts/desktop.ts`、`src/preload/index.ts`、`src/main/app.ts`：挂载 `window.reiPanel.projectGroups` IPC 接口。
- `src/contracts/terminal-workspace.ts`、`src/renderer/pages/terminal.tsx`：为持久化终端标签向后兼容增加可选 `scope` 字段，支持按 `scopeKey` 过滤可见标签栏、后台保活及组内目录/SSH 快捷新建菜单。
- `src/renderer/pages/projects.tsx`：在「全部项目」页顶部展示「项目组」区块与「进入项目视角」按钮，在项目详情页标题栏提供「切换到项目视角」入口。
- `src/renderer/pages/http-projects.tsx`、`src/renderer/pages/database.tsx`、`src/renderer/pages/tables.tsx`：增加可选的 `workspaceScope`（成员 `projectIds` 与 `primaryProjectId`）过滤与新建预填支持，保持原有全局功能视角行为不变。
- `src/renderer/components/icon.tsx`、`src/renderer/app.tsx`：接入双视角状态切换、快捷键路由及常驻模块复用。
- `scripts/test-contracts.mjs`、`ai-wiki/`：注册新增单测并同步更新知识库文档。

## 实施步骤（Implementation Steps）

### M1：项目组契约、工作空间解析纯引擎与原子持久化层（已完成）

1. 先编写 `tests/project-groups-core.test.ts` 与 `tests/project-groups-store.test.ts`，覆盖：
   - `ProjectGroup` 校验（名称边界、`projectIds` 去重非空、`primaryProjectId` 归属约束）；
   - `resolveWorkspace` 对多项目组、单项目、子项目归档/缺失主项目自动降级的纯函数行为；
   - `FileProjectGroupsStore` 的创建、更新、排序、删除、损坏文件容错恢复与 Mock/Client 一致性。
2. 实现 `src/contracts/project-groups.ts`、`src/contracts/project-groups-wire.ts`、`src/core/project-workspace.ts`、`src/main/project-groups-store.ts`、`src/main/project-groups-host.ts`、`src/client/project-groups-client.ts`、`src/mocks/project-groups.ts`，并接入 `desktop.ts`、`preload/index.ts`、`main/app.ts`；补齐 `docs/modules/project-workspace.md` 需求条目。

### M2：双视角主导航框架、工作空间切换器与项目组管理 UI（已完成）

1. 先编写 `tests/project-workspace-layout.test.tsx`，验证双视角 Rail 渲染、工作空间切换器、项目组管理弹框的 DOM 可访问性属性，以及静态扫描新增 `.tsx`/`.css` 确保**零 JSX 内联 `style` 属性**与**零单边色条**。
2. 实现 `workspace-rail.tsx`、`workspace-switcher.tsx`、`project-group-dialog.tsx`、`workspace.css`，并在 `app.tsx` 与 `projects.tsx` 接入：
   - 支持从左侧导航顶部或「项目」页卡片一键进入任意项目组 / 单项目的「项目视角」，或一键切回「功能视角」；
   - 支持新建、编辑、调整子项目顺序、设置默认主项目与解散项目组；
   - 在 `localStorage` 持久化当前视角、当前工作空间及各工作空间上次停留的模块标签。

### M3：项目视角核心聚合模块（概览 / 任务 / 文档 / Git / 服务 / env）（已完成）

1. 补充多项目数据聚合投影单测（任务/文档/服务/仓库合并排序与子项目筛选）。
2. 实现全屏化的 `workspace-overview.tsx`、`workspace-tasks.tsx`、`workspace-docs.tsx`、`workspace-git.tsx`、`workspace-services.tsx`、`workspace-env.tsx`：
   - **概览**：汇总组内任务与里程碑统计、展示各子项目主目录（支持在 Finder 打开及一键跳入项目组终端对应目录）、聚合服务启停与 `.env` 快捷弹窗、聚合里程碑/说明/常用链接；
   - **任务 & 文档**：合并组内全部成员项目的任务和文档（带子项目徽章与 `[全部 | 子项目]` 筛选胶囊），新建时默认选中 `primaryProjectId` 并允许改选其他子项目；
   - **Git**：汇总组内全部成员项目的 Git 仓库直通全屏 `RepoWorkbench`，仓库切换栏清晰展示子项目归属与分支/变更状态，登记新仓库可选目标子项目；
   - **服务 & env**：全屏分栏聚合组内所有本地服务（并行开启端口/状态监测）与 `.env` 目标，支持按子项目筛选与指定子项目新增。

### M4：全屏联调与独立终端工作区联动（接口 / 数据库 / 表格 / 终端与 SSH）（已完成）

1. 先补充 `terminal-workspace` schema 向后兼容单测（无 `scope` 旧存档默认归入 `'global'`，带 `scope` 标签按工作空间隔离恢复与计数）。
2. 升级 `src/contracts/terminal-workspace.ts` 与 `src/renderer/pages/terminal.tsx`：
   - 单实例 `TerminalPage` 支持传入 `scopeKey` 与 `workspaceQuickTargets`（组内有效项目主目录列表 + 关联 `projectId` 的 SSH 主机列表）；
   - 各项目组拥有独立的终端标签组并在切换时后台保活，首次进入空组终端自动以主项目有效目录作为初始 `cwd`，标签栏 `+` 旁提供一键打开「前端/后端目录」或「组内 SSH 主机」菜单。
3. 为 `HttpPage`、`DatabasePage`、`TablesPage` 接入可选 `workspaceScope`：
   - **接口**：默认选中 `primaryProjectId`，下拉框仅聚焦列出组内成员项目，请求草稿跨模块切换常驻保活；
   - **数据库 & 表格**：自动过滤展示组内成员项目关联的连接与多级表格（带子项目徽章），新建连接/表格时默认预填 `primaryProjectId`（数据库空态支持一键绑定已有连接）。

### M5：全量编译、桌面打包与针对性 E2E 真实截图验收（已完成）

1. 运行 `npm run typecheck`、`npm run test:contracts`、`npm run build`、`npm run package` 确保零编译与单测错误。
2. 编写并运行 `scripts/project-workspace-smoke.mjs`：在打包版 `Rei 工作台.app` 中创建「前端项目 + 后端项目」并组建项目组，完整走通双视角切换、概览/任务/Git/服务/接口/数据库/表格跨子项目聚合、项目组独立终端目录快捷开启与后台保活、应用重启恢复，导出浅色与深色多张真实界面截图并逐张人工检视排版、遮挡、焦点轮廓与「禁单边色条」合规性。
3. 生成 `WALKTHROUGH.md`，同步更新 `ai-wiki/INDEX.md`、`project-capabilities.md` 与 `project-structure.md`。

## Progress Checklist

- [x] M1：项目组契约、工作空间解析纯引擎与原子持久化层（含 `tests/project-groups-core.test.ts`、`tests/project-groups-store.test.ts`）
- [x] M2：双视角主导航框架、工作空间切换器与项目组管理 UI（含 `tests/project-workspace-layout.test.tsx`）
- [x] M3：项目视角核心聚合模块（概览 / 任务 / 文档 / Git / 服务 / env）
- [x] M4：全屏联调与独立终端工作区联动（接口 / 数据库 / 表格 / 终端与 SSH）
- [x] M5：全量编译、桌面打包与针对性 E2E 真实截图验收（含 `scripts/project-workspace-smoke.mjs` 与 `WALKTHROUGH.md`）

## Validation

- `npm run typecheck`
- `npm run test:contracts`
- `npm run package`
- `node scripts/project-workspace-smoke.mjs`（针对性打包版 E2E 与深浅色全模块截图逐项核验）

## 风险 & 回滚（Risks & Rollback）

- **左侧导航栏纵向高度溢出风险**：项目视角下模块最多可达 10 项（概览、任务、Git、服务、env、接口、数据库、终端、文档、表格），在最小窗口高度下若不滚屏可能挤压底部按钮。通过为 `.rail` 中部列表区设置独立弹性滚动容器（`overflow-y: auto; overflow-x: hidden; scrollbar-width: none`）固定首尾切换器与设置按钮来彻底规避。
- **终端多作用域状态冲突风险**：复用单实例 `TerminalPage` 并仅在 `TerminalTab` 层标记 `scope`，避免多实例争抢 `terminal-layout.json` 写入与窗口级退出确认计数；旧版无 `scope` 的布局文件自动视为 `'global'`，零兼容破坏。
- **多项目端口轮询开销风险**：仅对当前激活工作空间内 `status === 'active'` 的成员项目挂载 `useStatusWatch`，切换工作空间或回功能视角后立即释放监听。
- **回滚策略**：项目组配置独立存储于 `userData/project-groups.json`，`terminal-layout.json` 的 `scope` 字段为可选字段；如需回滚，移除 `project-groups*` 与 `renderer/workspace/*` 并还原 `app.tsx` / `terminal.tsx` 等挂载点即可，不影响任何已有 SQLite 数据与模块配置。

## Decision Log

- 2026-12-01：经与用户对齐确认四项核心设计决策——（1）采用左侧主导航「功能视角 ⇄ 项目视角」双模式切换，选定项目组后左侧栏变为项目组专属模块栏，各模块享全屏空间；（2）采用轻量「项目组」聚合多个现有 `Project`（并兼容未编组单项目直接进入项目视角），存 `userData/project-groups.json` 实现零数据库迁移；（3）跨前后端共用模块自动合并组内子项目数据（带子项目标签）并指定 `primaryProjectId` 承接默认新建；（4）每个项目组拥有独立保活的终端会话区，支持一键选择组内前后端目录或关联 SSH 主机新建终端。
- 2026-12-01：用户确认按推荐解法推进两项细节——（1）允许同一 `Project` 同时加入多个项目组（非互斥多对多引用）；（2）`ProjectGroup` 增加可选 `hiddenTabs?: WorkspaceTab[]` 字段，默认跟随全局已启用模块展示，允许按项目组隐藏不需要的模块。
