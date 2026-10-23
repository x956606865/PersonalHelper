# 外部 API 与库

## Electron 44.9.x

- 版本：`electron` 44.9.0（devDependency）。
- 窗口相关文档（2026-10-23 经 Context7 查证，v44.9.1）：
  - BaseWindow API：https://github.com/electron/electron/blob/v44.9.1/docs/api/base-window.md
  - 自定义窗口交互（点击穿透）：https://github.com/electron/electron/blob/v44.9.1/docs/tutorial/custom-window-interactions.md
- 已核实的要点：
  - `type: 'panel'`（macOS）：加上 NonactivatingPanel 样式，窗口可浮在全屏应用之上，并出现在所有 Space。
  - `setVisibleOnAllWorkspaces(visible, { visibleOnFullScreen, skipTransformProcessType })`：默认会切换进程类型，导致窗口和 Dock 短暂隐藏。
  - `setAlwaysOnTop(flag, level)`：默认 `floating`；`floating`～`status` 在 macOS Dock 之下，`pop-up-menu` 及以上在 Dock 之上。
  - `setIgnoreMouseEvents(true, { forward: true })`：点击穿透，同时把鼠标移动转发给页面，`mouseleave` 等事件仍可触发；`ignore=false` 时 forward 无效。
  - `setFocusable(false)` 在 macOS 上不会移除已有焦点。

## better-sqlite3 13.0.3

安装注意事项见 README 和 `docs/engineering/storage-spike.md`。

## Google 日历 iCal（作品发售）

见 `docs/engineering/releases-core.md`。
