# NOTES：FTR-2026-10-23-project-dock

## 已核对的代码事实（2026-10-23）

- `src/main/app.ts`
  - `windows: Map<BrowserWindow, 'driver' | 'observer'>`；`verifySender` 要求发送方在 map 中且 `senderFrame.url === trustedURL`。
  - 任务、组织、资源变更广播：遍历 `windows`，只发给 `webContents.getURL() === trustedURL` 的窗口。
  - 使用 `windows` 当主窗口的地方：托盘 `show()`（取第一个未销毁窗口）、`second-instance`（取第一个）、退出确认 parent（聚焦窗口或第一个可见窗口）、`ServicesHost.anyWindowVisible`。
  - `createWindow` 内 `window.on('close')` 会 `preventDefault` 并 `app.quit()`；`closed` 时调用各 Host 的 `releaseWindow`。
  - smoke 运行通过 `additionalArguments` 传 `--reipanel-test-run`、`--reipanel-test-role`，preload 从 `process.argv` 读取。
- `ServicesHost`：`watchStatus` 按窗口登记，`releaseWindow` 清理；端口轮询仅在有 watch 且 `anyWindowVisible()` 为真时运行。
- 任务视图：`{ kind: 'project', projectId }` 可直接列出项目任务。
- 渲染端路由是 `App` 内部 `useState<Route>`，`Route` 含 `{ page: 'projects', projectId?, tab? }`。
- `renderer/index.tsx` 根据 `bridge.testing` 在 `CoreDiagnostics` 与 `App` 之间切换，dock 分支可以加在这里。

## 待评审时确认

见 IMPLEMENTATION_PLAN 末尾的评审要点（在对话中给出）。
