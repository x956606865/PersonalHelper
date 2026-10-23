# WALKTHROUGH：项目边缘吸附面板（FTR-2026-10-23-project-dock）

- 完成日期：2026-10-23
- 计划：[IMPLEMENTATION_PLAN.md](IMPLEMENTATION_PLAN.md)（各阶段的详细“实施结果”和 Decision Log 在计划里）
- 提交：M1 `c62b5b9`、M2 `cd5a88c`；M3 截至本文写成时尚未提交
- 需求：`docs/modules/projects.md` PROJECT-R35～R39，`docs/modules/platform.md` PLATFORM-R17

## 做了什么

在项目页可以把未归档项目“固定到边缘”。有固定项目时，主显示器右边缘出现一个透明的边缘面板，每个项目一个竖排标记：

- **标记**：显示项目名、未完成待办数；服务失败或有遗留进程时亮红点。
- **悬停**：展开只读速览，不抢当前应用的焦点。
- **点击**：标记或卡片任意位置都可以固定卡片，出现操作。卡片内容有：
  - 待办：前 8 条加总数，可以勾选完成；
  - 服务：状态和端口，可以启动、停止、打开运行目录；
  - 项目主目录：在 Finder 中打开；
  - “在 reiPanel 中打开”：唤起主窗口，跳到该项目页。
- **收起**：点 ✕ 或再次点击标记。
- **其他**：空白处点击穿透到下面的应用；其他应用全屏时仍可见；显示器变化后自动重新贴边。

## 关键设计

1. dock 窗口加载与主窗口相同的 `index.html`，用启动参数 `--reipanel-window=dock` 区分。这样它能通过 `verifySender` 的严格 URL 校验，也能收到所有变更广播。
2. dock 登记在 `windows` Map 中，角色为 `'dock'`。托盘、二次启动和退出确认改用 `mainWindows()`，只选主窗口。
3. 窗口形态：macOS `type: 'panel'`（非激活面板）、`floating` 层级、贴主显示器 `workArea`。窗口尺寸固定，展开和收起用 CSS 动画；用 `setIgnoreMouseEvents(true, { forward: true })` 加渲染端的 mouseenter/leave 切换点击穿透。
4. 固定列表存 `userData/project-dock.json`，写入时先写临时文件再 rename，文件损坏时视为空列表。数据库没有改动。
5. 打开目录时，渲染端只传项目或服务的 id，由主进程查出目录、确认存在后再调用 `shell.openPath`。

## Impact analysis

- **主进程**（`src/main/app.ts`）：
  - `windows` 新增 `'dock'` 角色；
  - 新增 `mainWindows()`、`releaseWindow()`、`syncDockWindow()`；
  - 项目变更时刷新 dock；
  - 新增 5 个 dock IPC；
  - 监听显示器变化。
- **新增模块**：
  - `src/main/dock-host.ts`、`dock-store.ts`、`dock-window.ts`；
  - `src/contracts/dock.ts`、`dock-wire.ts`；
  - `src/client/dock-client.ts`；
  - `src/renderer/dock/`（`dock-app.tsx`、`dock-card.tsx`、`dock.css`）。
- **修改的现有模块**：
  - preload 与 `ReiPanelBridge`：新增 `dock`、`windowKind`；
  - `renderer/index.tsx`：按窗口类型挂载；
  - `renderer/app.tsx`：导出主题函数，监听 `dock:navigate`；
  - `pages/projects.tsx`：固定按钮；
  - `pages/services.tsx`：导出状态辅助函数；
  - `components/icon.tsx`：新增 `pin` 图标。
- **测试与脚本**：
  - 新增 `tests/dock-store.test.ts`，登记在 `scripts/test-core.mjs`；
  - dock 契约登记进 `scripts/test-contracts.mjs` 的浏览器打包检查。
- **行为变化**：
  - dock 常驻可见，`anyWindowVisible` 恒为真；
  - 速览显示期间会对该项目进行端口检查（PLATFORM-R17）。

## Regression risks

- 托盘“显示 reiPanel”和再次打开应用，误唤起了 dock 而不是主窗口。
- 关闭主窗口的退出流程：dock 在非退出状态下阻止关闭，退出时由 `QuitCoordinator` 销毁。
- 现有 smoke 测试：smoke 运行时不创建 dock。
- 点击穿透切换不及时，右边缘可能出现一条挡住下方应用的区域。
- “在 reiPanel 中打开”会直接切路由，丢弃主窗口当前页面上未保存的编辑，与点左侧导航一致。
- 在 reiPanel 之外结束服务进程，会被记为异常退出并亮红点。
- dock 渲染进程崩溃后，要等下一次固定操作或项目变更才会重建。preload 失败时只显示空白。

## 验证记录

### 已执行

- `npm run typecheck`：每个阶段都通过。
- `npm run test:contracts`：362 / 362 通过，包含 dock 契约的浏览器打包检查。
- `npm run test:core`（M1 时）：370 条中 369 条通过。新增的 `dock-store` 测试先确认失败，实现后通过。唯一失败的是 `subtasks.test` 的 schema 升级断言，属于提交 67c5b9d 遗留：该提交新增 `directory` 列，但没有更新预期值。与本 workstream 无关，未处理。
- 应用内手动验收：用户在 M1、M2、M3 各阶段都确认通过，包括其他应用全屏时 dock 可见。
- 构建：M1、M2、M3 验收前，经用户授权通过 `npm start` 构建。M2 开发期间曾未经授权单独运行过一次 `node scripts/build.mjs`，已如实记录。

### 未执行

- `npm run test:smoke`、`npm run test:desktop`：需要授权，本 workstream 没有运行。
- `DockHost.openDirectory` 的失败分支没有单测，靠手动验收覆盖。

## Test checklist（建议回归自测）

- [ ] 固定 / 取消固定：第一个项目固定后出现面板，取消最后一个后面板消失；重启后固定列表保留。
- [ ] `project-dock.json` 损坏时启动不崩溃，表现为没有固定项目。
- [ ] 悬停不抢焦点，移开后收起；点击后固定；✕ 或再次点击标记收起。
- [ ] 空白处的点击能落到下面的应用。
- [ ] 托盘和再次打开应用只唤起主窗口；关闭主窗口仍走退出确认，dock 一起关闭。
- [ ] 归档 / 取消归档已固定项目，标记随之消失 / 恢复。
- [ ] 速览里的待办、服务状态和项目页一致；勾选完成、启停服务后两边同步。
- [ ] 打开主目录和服务目录；主目录不存在时有提示。
- [ ] 主窗口最小化时点“在 reiPanel 中打开”，主窗口恢复并停在该项目页。
- [ ] 标记上的待办数随增减变化；服务启动失败时亮红点，恢复后消失。
- [ ] 其他应用全屏时 dock 可见；插拔显示器或更换主显示器后重新贴边。
- [ ] 运行 `npm run test:smoke` / `test:desktop`，确认 dock 不影响现有 smoke。

## 后续可选

- 如果需要，可以在 dock 渲染进程崩溃后自动重建，并为 preload 失败加上处理。
- 如果需要，可以记住面板所在的显示器，或支持贴在左边缘。
