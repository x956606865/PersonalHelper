# 项目组与双视角工作空间（Project Workspace）技术笔记

- Workstream ID：`FTR-2026-12-01-project-workspace`
- 更新日期：2026-12-01

## 1. 已核对的代码事实

1. **主导航与页面挂载机制（`src/renderer/app.tsx`）**：
   - 渲染端无 URL 路由，由 `App` 内 `useState<Route>` 驱动。
   - 最左侧导航 `.rail` 固定宽 `84px`（`.rail-item` 宽 `64px`，整项圆角胶囊选中态 `background: var(--sidebar-accent)`）。
   - `TerminalPage` 与 `HttpPage` 采用「首次打开后常驻挂载 + `visible` 属性控制显隐」的模式，保证终端 PTY 流与未发送的 HTTP 请求草稿在切页时不丢失。
2. **各模块现有的 `projectId` 关联现状**：
   - `projects`（SQLite）：单项目仅有 1 个主目录（`projectDirectory.get({ id })`），详情页内含 `overview / tasks / docs / env / services / git` 6 个二级标签，容器为 `.page-inner.narrow`（最大宽 `1024px`）。
   - `git`（`userData/git-repositories.json`）：`GitRepository` 按 `projectId` 归属，单个项目本身可登记多个仓库；`RepoWorkbench` 支持传入任意 `repos: GitRepository[]` 数组切换。
   - `services` & `env`：`ServiceDefinition` 与 `EnvTarget` 均按 `projectId` 查询（`api.services.list({ projectId })`、`api.env.listTargets({ projectId })`）；端口探测 `useStatusWatch(projectId, enabled)` 仅在窗口观察该项目时运行。
   - `tasks` / `milestones` / `projectContent`（SQLite）：支持按单 `projectId` 查询；在项目组内对 `1..N` 个成员项目并发查询后在纯函数层归并排序，无需改动 `TaskCore` 或 SQLite schema。
   - `http`：`api.httpForProject(projectId)` 按 `projectId` 独立隔离接口文件夹与请求。
   - `database`：`DatabaseProfile` 已具备 `projectId?: string` 字段（`src/contracts/database.ts`）。
   - `ssh` / `terminal`：`SshHost` 已具备 `projectId?: string` 字段（`src/contracts/ssh.ts`）；`TerminalHost.create(owner, id, cols, rows, directoryFrom, restoredCwd)` 第 5 参数已支持安全的已校验绝对路径恢复（目录不可访问时自动回退 `homedir()`）。
   - `tables`：`TableSummary` 已具备 `projectId?: string` 字段（`src/contracts/tables.ts`）。
3. **终端工作区单实例约束（`src/main/terminal-workspace.ts` & `src/renderer/pages/terminal.tsx`）**：
   - 主进程每个窗口仅维护一份 `terminal-layout.json`（`api.terminal.setWorkspace`），且 `TerminalPage` 内部持有窗口级事件订阅、Agent 审批抽屉与退出/刷新会话计数。
   - 因此不能并行挂载多个 `<TerminalPage>` 实例；正确做法是在**单实例 `TerminalPage`** 内为 `TerminalTab` 增加可选 `scope?: string`（未填默认 `'global'`，项目视角下为 `'group:<id>'` 或 `'project:<id>'`），按当前激活的 `scopeKey` 过滤可见标签栏，所有作用域的 `<TerminalPane>` 均在后台保持存活，并在 `terminal-layout.json` 中一并持久化。
4. **CSP 与 UI 铁律**：
   - `src/renderer/index.html` 的 CSP 为 `style-src 'self'; style-src-elem 'self' 'unsafe-inline'`，**严禁在新增 JSX 元素上写内联 `style={{ ... }}` 属性**，所有样式必须写入 `.css` 文件。
   - 严格遵守 `AGENTS.md`：全项目的选中、焦点、强调均**严禁使用上下左右任何单边色条**（含 border-left/right/top/bottom 强调色、内阴影、渐变或伪元素色条）；列表、胶囊与模块按钮统一采用整项底色与字重区分选中态，滚动区内焦点轮廓确保完整可见。
   - 严格遵守数据库铁律：不在 SQLite 中新增或修改任何表，项目组数据采用 `main/json-file.ts` 原子存储于 `userData/project-groups.json`。

## 2. Context7 文档查证记录

- **Zod v4（`/websites/zod_dev`，项目版本 `4.6.7`）**：
  - 查证 `z.strictObject()`、`z.discriminatedUnion()` 与 `.refine()` 校验行为：在定义 `projectGroupSchema`、`projectGroupsFileSchema` 与 IPC 输入契约时使用 `z.strictObject` 拒绝未知字段，并用 `.refine()` 保证 `projectIds` 去重且 `primaryProjectId` 必定包含于 `projectIds` 中。
- **React 19（`/reactjs/react.dev`，项目版本 `19.3.1`）**：
  - 查证跨标签/工作空间状态保留策略：React 19 的 `<Activity mode="hidden">` 在隐藏期间会卸载副作用（`useEffect` cleanup），不适合需要持续消费主进程 PTY 输出流的 `TerminalPage`；因此 `TerminalPage` 与 `HttpPage` 继续采用显式 `visible` prop + CSS 隐藏以保持后台流式订阅存活，而普通展示型模块按 `workspace.key` 作为 React `key` 在切换工作空间时干净重置局部选中状态。
