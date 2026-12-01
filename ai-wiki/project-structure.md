# 项目结构

> 只记录已核对过的结构。更完整的设计说明在 `docs/engineering/`（如 `core-architecture.md`、`core-ui-contract.md`）和需求文档 `docs/modules/`。

## 目录概览

```
src/
  main/       Electron 主进程：窗口、IPC 入口、各 Host（env/services/git/notes/project-directory）、托盘、退出协调
  preload/    contextBridge，把各 client 组装成 window.reiPanel
  client/     渲染端可用的 typed client（经 IPC 调主进程）
  contracts/  zod schema + 类型；*-wire.ts 定义 IPC 通道与操作名
  core/       Worker 内运行的任务核心（SQLite、业务规则）
  renderer/   React UI：app.tsx（路由与主框架）、pages/、components/、lib/
  mocks/      与真实接口同形的 Mock
  tools/      开发工具函数（UUID、编码、哈希、JWT、时间）
scripts/      构建、启动、测试、示例脚本（.mjs）
tests/        node --test 测试（经 esbuild 打包后运行）
docs/         需求（modules）、工程交付（engineering）、计划（plans）
```

## 关键入口

- 主进程：`src/main/index.ts` → `src/main/app.ts`（`createWindow`、`verifySender`、各 Host 初始化、托盘）。
- 预加载：`src/preload/index.ts`，导出 `ReiPanelBridge`（类型在 `src/contracts/desktop.ts`）。
- 渲染端：`src/renderer/index.tsx` 挂载 `App`（smoke 测试时挂载 `CoreDiagnostics`）；`src/renderer/lib/bridge.ts` 导出 `api`。
- 构建：`scripts/build.mjs`，主进程/preload/worker 一组 esbuild，渲染端一组（`index.tsx`、`spike.tsx`）。

## 重要约定

- 主窗口只加载 `dist/renderer/index.html`；`verifySender` 要求 `senderFrame.url === trustedURL`，广播也只发给 URL 等于 `trustedURL` 的窗口。新增窗口若需要用 IPC，必须加载同一个 HTML，并登记到 `windows` Map。
- 渲染端路由是 `App` 内部 `useState<Route>`，没有 URL 路由。
- 边缘面板（dock）窗口：`main/dock-window.ts` 创建，加载同一个 `index.html`，用 `--reipanel-window=dock` 启动参数区分；preload 暴露 `windowKind`，`renderer/index.tsx` 据此挂载 `DockApp`（`renderer/dock/`）。固定列表由 `main/dock-host.ts` + `main/dock-store.ts` 管理，存 `userData/project-dock.json`。
- 看板：`renderer/pages/dashboard.tsx`（网格与卡片外框）加 `renderer/dashboard/cards.tsx`（卡片类型注册表 `cardKinds` 与各卡片内容）。布局由 `main/dashboard-host.ts` + `main/dashboard-store.ts` 管理，存 `userData/dashboard.json`（版本 2：多个看板，每个有名称和卡片；版本 1 的单看板文件读取时自动转换）；新增卡片类型要同时改 `contracts/dashboard.ts` 的判别联合和 `cardKinds`。Docker 卡片的数据来自 `main/docker-host.ts`（固定参数执行 `docker`，见 `external-apis.md`）。端口占用、Homebrew、自定义命令卡片的数据来自 `main/local-tools-host.ts`（`lsof`、`brew`、用户的登录 shell）。卡片的配置项表单在 `pages/dashboard.tsx` 的 `ConfigFields`，添加和设置弹框共用。
- env 当前应用记录（ENV-R20）：env 核心不记录应用了哪些配置。`main/env-host.ts` 在准备时记下所选配置，提交成功后，由 `main/env-applied-store.ts` 写入 `userData/env-applied.json`；渲染端通过 `api.envApplied.get` 读取，并与目标文件的哈希比对，判断状态。不经过 `env-wire`，也不进数据库。
- 通用 RSS 阅读器：`main/rss.ts`（`userData/rss.sqlite` 存储、`rss:*` IPC、`userData/rss-fulltext/` 按需提取全文缓存与 `reipanel-asset://rss-image` 受控图片代理，仅限主窗口调用，退出时由 `QuitCoordinator` 关闭连接并清理自动刷新定时器）+ `main/rss-settings.ts`（`userData/rss-settings.json` 保存自动刷新频率、缓存保留期、配图开关、关键词静音规则、订阅自定义标题/分组/默认提取全文偏好与收藏文章 ID，`userData/rss-http-cache.json` 保存条件请求校验头）+ `main/rss-image-cache.ts`（`userData/rss-images/` 200 MB LRU 离线光栅图片缓存）+ `main/rss-feed.ts` / `main/rss-readability.ts` / `main/rss-html.ts` / `main/rss-net.ts` / `main/rss-opml.ts` + `renderer/pages/rss.tsx` / `rss-menus.tsx` / `rss-dialogs.tsx` / `rss-reader-body.tsx`。
- Git 源代码管理工作台：`main/git-host.ts` + `main/git-runner.ts` + `main/git-store.ts` + `main/git-local-ignore-store.ts`（仓库列表存 `userData/git-repositories.json`，软件级本地忽略规则按仓库存 `userData/git-local-ignore.json`，均不进 SQLite；按仓库串行队列执行本机 `git` CLI，读写前经 `resolveSafeRepoPath` 校验路径与符号链接边界并对快照实施 `1 MiB`/二进制前置检测）+ `core/git-parse.ts` / `core/git-diff.ts` / `core/git-merge.ts` / `core/git-local-ignore.ts`（纯浏览器安全的 `porcelain=v2` 解析、Inline/Side-by-Side Diff + 词法 Token 流格式噪音过滤与局部补丁构造、三路冲突解析合成、类 `.gitignore` 本地忽略规则编译）+ `renderer/pages/git.tsx` / `git-changes.tsx` / `git-diff-view.tsx` / `git-merge-editor.tsx` / `git-history.tsx` / `git.css`。
- 多层级表格模块：`main/tables-host.ts` + `main/tables-store.ts`（通过 `TablesStore` 接口抽象，将索引与单表文档原子存储于 `userData/tables/index.json` 与 `<tableId>.json`，不进 SQLite）+ `core/tables-rank.ts` / `core/tables-columns.ts` / `core/tables-commands.ts` / `core/tables-projection.ts`（纯浏览器安全的 62 进制字典序排序键、列类型注册表、命令归约状态机与多层级树/多级分组/看板投影引擎）+ `renderer/pages/tables.tsx` / `tables-toolbar.tsx` / `tables-grid.tsx` / `tables-cell.tsx` / `tables-board.tsx` / `tables-drawer.tsx` / `tables.css`。
- 项目组与双视角工作空间：`main/project-groups-host.ts` + `main/project-groups-store.ts`（将多项目编组与默认主项目配置原子存储于 `userData/project-groups.json`，不进 SQLite）+ `core/project-workspace.ts`（`WorkspaceTarget` → `ResolvedWorkspace` 纯解析与多子项目归并筛选）+ `renderer/workspace/`（`workspace-rail.tsx` 负责「功能视角 ⇄ 项目视角」双模式主导航，各聚合视图负责跨子项目的概览、任务、文档、Git、本地服务与 env；`HttpPage`、`DatabasePage`、`TablesPage` 通过 `workspaceScope` 聚焦当前项目组，单实例 `TerminalPage` 通过 `TerminalTab.scope` 实现全局与各项目组终端后台隔离保活）。
- `userData` 下的小型 JSON 设置文件统一使用 `main/json-file.ts` 读写：损坏时读为空，写入时先写临时文件再 rename。
