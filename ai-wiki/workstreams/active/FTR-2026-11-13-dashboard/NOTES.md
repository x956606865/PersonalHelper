# NOTES：看板页

已核对的代码事实（2026-11-13），实施时以代码为准。

## 可复用的部分

- 项目卡片：`src/renderer/pages/projects.tsx` 的 `ProjectCard`、`ProjectStatus`（服务行，含启动 / 停止 / 重启）、`EnvStatusRow`（应用中的配置标签，点击打开含 `TargetView` 的弹框）。目前都没有导出。
- 服务状态：`pages/services.tsx` 导出 `useRuntime`、`useStatusWatch`、`serviceStatus`、`serviceRunning`、`portStatus`。
- env 状态：`pages/env.tsx` 导出 `TargetView`、`targetStatus`、`appliedState`、`useEnvApplied`。
- 今日数据：`api.schedule.today({ date, timeZone })`，订阅 `api.schedule.subscribe`。`pages/today.tsx` 的 `TodayTasks` 带排序拖放，没有导出，也不适合直接塞进小卡片；边缘面板的 `TaskSection`（`dock/dock-card.tsx`）是更接近的紧凑写法。
- 本机配置文件：`main/json-file.ts`（`readJsonFile` / `writeJsonFile`，临时文件加 rename），`main/dock-store.ts` 是最小示例。
- 弹框可以叠加：`components/ui.tsx` 的 `Dialog` 按 Esc 只关最上层。

## 约束

- 状态检查：`main/services-host.ts` 只在有窗口 watch 且窗口可见时轮询，端口每 5 秒，没配端口的后台服务每 15 秒跑一次状态命令；按项目去重。
- 主窗口最小宽度 960（`main/app.ts`），主导航占 84。
- 页面 CSP 是 `style-src 'self'`：可以用 React 的 `style` 属性，不能注入带 `style` 的 HTML 字符串。网格跨度用类名或 `style` 属性都可以。
- 原生拖放已在 `pages/today.tsx`、`pages/calendar.tsx` 使用，样式见 `app.css` 的 `.row.dragging`、`.row.drop-before`。
- 共享 Mock 的 `WorkspaceClient` 不含 `dock`、`envApplied`、`didaImport`；预览脚手架需要自己补，`dashboard` 同理。

## Docker

- docker CLI 输出格式的查证结果记在 `ai-wiki/external-apis.md`。
- 本机 `docker` 在 `/usr/local/bin`，从 Finder 启动的应用 PATH 里没有它，所以执行前要取登录 shell 的环境（`main/service-shell.ts` 的 `readLoginEnvironment`）。
