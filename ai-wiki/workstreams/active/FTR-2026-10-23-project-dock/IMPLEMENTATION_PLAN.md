# 项目边缘吸附面板（Project Dock）

- Workstream ID：`FTR-2026-10-23-project-dock`
- 创建日期：2026-10-23
- 状态：M1、M2、M3 已完成，待归档

## 背景

现在查看某个项目的待办、服务是否在跑、打开项目目录，都要切到 reiPanel 主窗口、进入项目页再切 tab。希望像 macOS 便签吸附那样，把常用项目“钉”在屏幕右边缘：平时只露一条标记，鼠标悬停弹出项目速览，点击后可以直接操作。

## 目标（Goals）

1. 一个常驻的边缘窗口，贴在主显示器右边缘，按顺序显示所有“已固定”项目的标记（一个项目一个标记）。
2. 项目页可以“固定到屏幕边缘 / 取消固定”；固定列表存在 `userData/project-dock.json`，不改数据库。
3. 交互两态：
   - 悬停：展开只读速览，不抢当前应用的焦点。
   - 点击标记：浮窗固定住，可以操作；点 ✕ 或再次点击标记收起。
4. 浮窗内容：
   - 项目未完成待办（前若干条 + 总数），可勾选完成。
   - 项目服务列表：运行状态、端口状态，可启动 / 停止。
   - 打开目录：项目主目录、每个服务的运行目录，用 Finder 打开。
   - “在 reiPanel 中打开”：唤起主窗口并跳到该项目页。
5. 标记本身显示状态：未完成待办数；有服务异常（`exited` 非 0、`start_failed`、`stop_failed`、有遗留进程）时显示红色提示。

## 非目标（Non-goals）

- 不做多张便签式自由文本编辑（截图里的便签形态只借鉴交互）。
- 不支持把标记拖到左边缘 / 上下边缘、自由拖动位置（M3 只做显示器选择）。
- 不在浮窗内新建 / 编辑任务内容、编辑服务配置、查看服务日志（跳主窗口处理）。
- 不改变 PLATFORM-R9：关闭主窗口仍退出整个应用，dock 随之关闭。
- 不做数据库迁移，不把固定列表做成跨设备同步。
- smoke / desktop smoke 运行时不创建 dock 窗口，不为 dock 新增 e2e 套件。
- 不支持 Windows / Linux 的专门适配（项目本身只面向 macOS）。

## 关键设计决定

1. **dock 窗口加载同一个 `index.html`**，通过 `webPreferences.additionalArguments` 传 `--reipanel-window=dock`。preload 读取后暴露 `windowKind: 'main' | 'dock'`，`renderer/index.tsx` 据此挂载 `DockApp` 或 `App`。
   - 原因：`verifySender` 要求 `senderFrame.url === trustedURL`，所有广播也只发给 URL 等于 `trustedURL` 的窗口。换 HTML 或加 hash 会让 dock 的 IPC 全部被拒、收不到变更事件。这样也不用改 `scripts/build.mjs`。
2. **dock 登记进 `windows` Map，角色为 `'dock'`**，以复用 `verifySender`、广播和各 Host 的 `isWindowAlive`。同时逐个修正把 `windows` 当“主窗口集合”的地方（见影响范围）。
3. **窗口形态**：`frame: false`、`transparent: true`、`hasShadow: false`、`resizable: false`、`skipTaskbar`、macOS `type: 'panel'`（非激活面板，所有 Space 可见、可浮在全屏应用上）、`setAlwaysOnTop(true, 'floating')`。窗口尺寸固定为“展开时的宽度 × 工作区高度”，贴主显示器 `workArea` 右边缘，不随状态 `setBounds`。展开 / 收起用 CSS 动画。
4. **鼠标穿透**：默认 `setIgnoreMouseEvents(true, { forward: true })`；渲染端在标记或浮窗上 `mouseenter` 时通过 `dock.setMouseThrough(false)` 关闭穿透，`mouseleave` 时恢复（Electron 官方文档模式）。
5. **焦点**：悬停态靠 `showInactive()` + panel 非激活特性，不抢焦点。固定态收起方式以 ✕ 按钮和再次点击标记为准，不依赖 `blur`（非激活面板可能收不到 blur / 键盘事件；Esc 能用则作为补充）。
6. **打开目录**：新增 `dock.openDirectory({ kind: 'project', projectId } | { kind: 'service', serviceId })`。主进程自己查出目录（项目主目录 / `ServiceDefinition.directory`），校验存在后调用 `shell.openPath`，并检查其返回的错误字符串。渲染端不传任何路径。
7. **固定列表存储**：`app.getPath('userData')/project-dock.json`，内容 `{ version: 1, projectIds: string[] }`，zod 校验，写入用临时文件 + rename。读失败或格式错误时视为空列表并在控制台记录，不崩溃。项目被归档或删除时，读取时过滤掉，不主动改文件。
8. **窗口生命周期**：固定列表为空时不创建 dock 窗口；变为非空时创建，归零时销毁。
9. **跳转主窗口项目页**：新增 main → renderer 通道 `dock:navigate`，主窗口 `App` 监听后 `setRoute({ page: 'projects', projectId })`。

## 影响范围

### 新增

- `src/contracts/dock.ts`、`src/contracts/dock-wire.ts`：固定列表 schema、`DockClient` 接口、通道与操作名（`getPins`、`setPinned`、`openDirectory`、`openInMain`、`setMouseThrough`），以及 `DOCK_CHANGED_CHANNEL`、`DOCK_NAVIGATE_CHANNEL`。
- `src/client/dock-client.ts`：typed client。
- `src/main/dock-store.ts`：读写 `project-dock.json`。
- `src/main/dock-window.ts`：创建 / 定位 / 销毁 dock 窗口，处理显示器变化（M3）。
- `src/main/dock-host.ts`：IPC 业务（固定、打开目录、跳转、穿透开关）。
- `src/renderer/dock/dock-app.tsx`（及同目录样式 / 子组件）：标记列、悬停速览、固定浮窗。
- `tests/dock-store.test.ts`：固定列表读写的主路径 + 损坏文件回退（可选第二条）。

### 修改

- `src/main/app.ts`：
  - `windows` 类型加入 `'dock'`；`createWindow` 不复用给 dock（dock 的 `close` 不能触发 `app.quit()`）。
  - 托盘 `show()`、`second-instance`、退出确认 parent 选择：只挑主窗口（排除 `'dock'`）。
  - `closed` 时 dock 也调用各 Host 的 `releaseWindow`。
  - `anyWindowVisible`：保持把 dock 计入（固定项目需要持续端口检查），在计划和需求里写明行为变化。
  - smoke 运行时不创建 dock。
  - 注册 dock IPC handler，退出流程 `close` 时销毁 dock。
- `src/preload/index.ts`：组装 `dock` client，暴露 `windowKind`。
- `src/contracts/desktop.ts`：`ReiPanelBridge` 加 `dock: DockClient`、`windowKind`。
- `src/renderer/index.tsx`：按 `windowKind` 挂载。
- `src/renderer/app.tsx`：监听 `dock:navigate`。
- `src/renderer/pages/projects.tsx`：项目页加“固定到屏幕边缘”开关。
- `src/renderer/app.css`（或 dock 自带样式）：dock 透明背景与动画。
- `scripts/test-contracts.mjs`（如 dock 契约测试放这里）或 `scripts/test-core.mjs`：登记新测试文件。
- `docs/modules/projects.md`、`docs/modules/platform.md`：新增需求条目（如 PROJECT-R35～、PLATFORM-R17），说明 dock 不改变 PLATFORM-R9。

### 复用的现有接口（不改）

- `tasks.list({ view: { kind: 'project', projectId } })` + `tasks.subscribe` + `tasks.setCompleted`。
- `services.list` / `getRuntime` / `start` / `stop` / `watchStatus` / `subscribe`。
- `projectDirectory.get`（含 `missing` 状态）、`projects.get` / `subscribe`。

## 实施步骤（Implementation Steps）

### M1：边缘窗口骨架 + 固定列表 + 项目页开关（已完成）

1. 写 `contracts/dock.ts` / `dock-wire.ts` / `client/dock-client.ts`，先只含 `getPins`、`setPinned`、`setMouseThrough` 和 `DOCK_CHANGED_CHANNEL`。
   - 验证：`npm run typecheck`。
2. 写 `main/dock-store.ts`，加 `tests/dock-store.test.ts`（正常读写 + 损坏文件回退为空）。
   - 验证：先确认测试失败，再实现到通过。
3. 写 `main/dock-window.ts` 和 `main/dock-host.ts`；在 `app.ts` 按“影响范围”逐项接入 `windows` 的 `'dock'` 角色，smoke 下跳过。
   - 验证：typecheck；代码自查托盘 / second-instance / 退出确认 / close 五处行为。
4. preload 与 `desktop.ts` 暴露 `dock`、`windowKind`；`index.tsx` 分支挂载；`DockApp` 先渲染每个固定项目的标记（项目名竖排、项目颜色），实现悬停展开（空白卡片 + 项目名）和点击固定 / ✕ 收起，以及鼠标穿透切换。
5. 项目页加固定开关；固定 / 取消后通过 `DOCK_CHANGED_CHANNEL` 广播，dock 与项目页同步。
   - 验证（需用户运行 `npm start`）：见 Validation 中 M1 手动项。
6. 在 `docs/modules/projects.md`、`platform.md` 补需求条目。

#### M1 实施结果

**改动文件**

- 新增：`src/contracts/dock.ts`、`src/contracts/dock-wire.ts`、`src/client/dock-client.ts`、`src/main/dock-store.ts`、`src/main/dock-host.ts`、`src/main/dock-window.ts`、`src/renderer/dock/dock-app.tsx`、`src/renderer/dock/dock.css`、`tests/dock-store.test.ts`。
- 修改：`src/main/app.ts`、`src/preload/index.ts`、`src/contracts/desktop.ts`、`src/renderer/index.tsx`、`src/renderer/app.tsx`（导出主题读写函数供 dock 复用）、`src/renderer/components/icon.tsx`（新增 `pin` 图标）、`src/renderer/pages/projects.tsx`、`scripts/test-core.mjs`、`docs/modules/projects.md`、`docs/modules/platform.md`。
- 与计划的差异：`DOCK_WINDOW_ARGUMENT` 放在 `contracts/dock.ts`，避免 preload 引入主进程模块；`scripts/build.mjs` 不需要改动。

**Impact analysis**

- 主进程 `windows` Map 新增 `'dock'` 角色。托盘“显示 reiPanel”、`second-instance`、退出确认 parent 改用 `mainWindows()`，只挑主窗口；smoke 报告 handler 拒绝 dock。
- 主窗口的 `closed` 清理抽成 `releaseWindow()`，主窗口和 dock 共用。
- 项目变更事件（`project.changed`）会触发 `dockHost.refresh()`，归档 / 恢复项目时 dock 自动增减标记，窗口按数量创建或销毁。
- 新 IPC：`dock:get-pins`、`dock:set-pinned`、`dock:set-mouse-through`，广播 `dock:changed`。`setMouseThrough` 只接受 dock 窗口调用。
- 新本机文件：`userData/project-dock.json`。数据库未改动。

**Regression risks**

- 托盘 / 再次打开应用唤起了 dock 而不是主窗口（已改为 `mainWindows()`，需手动确认）。
- 关闭主窗口的退出流程（dock 的 `close` 在非退出时被阻止，退出时由 `QuitCoordinator.close` 销毁）。
- 现有 smoke：smoke 运行时 `syncDockWindow` 直接返回，不会多出窗口。
- 鼠标穿透切换不及时会导致右边缘一条区域挡住下方应用的点击。
- dock 渲染进程崩溃时窗口被销毁，要等下一次固定操作或项目变更触发 `refresh()` 才会重建。
- dock 窗口没有单独处理 `preload-error`，preload 失败时只会显示空白，不会报错退出。

**已执行验证**

- `npm run typecheck`：通过。
- `npm run test:contracts`：362 / 362 通过。
- `npm run test:core`：370 条中 369 条通过；新增 `dock-store` 测试通过（先确认因模块缺失失败，再实现到通过）。唯一失败为 `subtasks.test` 的 “schema 2 upgrades preserve every task/project/list value…”：断言的预期行缺少 schema 16 新增的 `directory` 列，属于上一提交（67c5b9d）遗留：该提交修改了 `src/core/task-migrations.ts`，但没有更新 `tests/subtasks.test.ts` 的预期值。与本次改动无关，未处理。
- 2026-10-23：经用户授权运行 `npm start`（含全量构建），构建成功；用户完成 M1 手动验收并确认通过。
- 未执行：`test:smoke`、`test:desktop`。

**Test checklist（建议自测）**

- 见下方 Validation 的 M1 手动验收项，另加：
  - 在项目页点“固定到边缘”后，按钮变为“取消固定”，右边缘出现标记；再开一个项目固定，两个标记按固定顺序排列。
  - 归档一个已固定项目，标记消失；取消归档后标记回来。
  - 切换主窗口的浅色 / 深色主题，dock 跟着变化。

### M2：浮窗内容（已完成）

1. 浮窗待办区：`tasks.list` 项目视图，只显示未完成父任务前 N 条（建议 8）+ 总数；勾选调用 `setCompleted`；订阅变更刷新。
2. 服务区：`services.list` + `getRuntime` + `subscribe`；固定态显示启动 / 停止按钮；dock 对每个固定项目调用 `watchStatus`，取消固定或窗口销毁时关闭。
3. 目录区：项目主目录（`projectDirectory.get`，`missing` 时置灰并提示）+ 每个服务目录；点击调用 `dock.openDirectory`。主进程实现 `openDirectory`（按 id 查目录 → 存在性检查 → `shell.openPath` → 返回 `Result`）。
4. “在 reiPanel 中打开”：`dock.openInMain(projectId)` → 主进程显示并聚焦主窗口，发送 `dock:navigate`；`App` 监听并切换路由。
5. 悬停态只读（不显示按钮或按钮禁用），固定态可操作。
   - 验证：typecheck、`test:contracts`；手动验收 M2 项。

#### M2 实施结果

**改动文件**

- 新增：`src/renderer/dock/dock-card.tsx`（待办、服务、目录三个区块和“在 reiPanel 中打开”）。
- 修改：`scripts/test-contracts.mjs`（登记 dock 契约的浏览器打包检查）、`src/contracts/dock.ts`、`src/contracts/dock-wire.ts`、`src/client/dock-client.ts`、`src/preload/index.ts`（新增 `openDirectory`、`openInMain`、`onNavigate` 与 `dock:navigate` 通道）；`src/main/dock-host.ts`、`src/main/app.ts`（主进程查目录、`shell.openPath`、唤起主窗口并发送跳转）；`src/renderer/app.tsx`（监听跳转）；`src/renderer/pages/services.tsx`（导出 `runStatus`、`portStatus`、`useRuntime`、`active` 供 dock 复用）；`src/renderer/dock/dock-app.tsx`、`dock.css`；`docs/modules/projects.md`（PROJECT-R38）。

**Impact analysis**

- 新 IPC：`dock:open-directory`（输入只有 `{ kind: 'project', projectId }` 或 `{ kind: 'service', projectId, serviceId }`，主进程自己查目录并检查存在后才 `shell.openPath`）、`dock:open-in-main`；主窗口新增 `dock:navigate` 监听。
- 服务页的四个辅助函数改为导出，行为不变。
- 速览显示期间 dock 对该项目调用 `services.watchStatus`，卡片收起即关闭。

**Regression risks**

- 主窗口收到 `dock:navigate` 会直接切到项目页，正在编辑的未保存内容（如有）会随页面切换丢失，与点击左侧导航的行为一致。
- 速览里勾选完成走 `tasks.setCompleted`，冲突时 toast 提示并重读；toast 在 dock 窗口内显示，处于鼠标穿透区域时不可点击（只读提示，无影响）。
- 固定卡片后才出现操作按钮；预览态点击卡片任意位置会固定，可能和“只是想看看”的预期有出入。

**已执行验证**

- `npm run typecheck`：通过。
- `npm run test:contracts`：362 / 362 通过；浏览器打包检查列表补入 `contracts/dock.ts`、`contracts/dock-wire.ts`、`client/dock-client.ts`（M1 漏登记），通过。
- `dock-store` 测试单独运行：通过。
- `DockHost.openDirectory` 的两条失败分支未加测试：逻辑只是转发到主进程端口，靠手动验收覆盖。
- 运行了 `node scripts/build.mjs` 检查渲染端打包，构建成功。注意：这一步属于全量构建，本应先征得授权，是我执行时的疏漏。它覆盖了 `dist/`，而终端里运行中的应用主进程仍是 M1 代码，新建的 dock 窗口会加载 M2 的页面却找不到新的 IPC，所以验收 M2 前必须重启应用。
- 2026-10-23：经用户授权停掉旧实例并重新运行 `npm start`（含构建），构建成功；用户完成 M2 手动验收并确认通过。
- 未执行：`test:smoke`、`test:desktop`。

**Test checklist（建议自测）**

- 见下方 Validation 的 M2 手动验收项，另加：
  - 项目没有服务时服务区不显示；没有设置主目录时目录区不显示。
  - 服务有遗留进程时，启动按钮置灰并提示先在 reiPanel 中处理。
  - 主窗口最小化时点“在 reiPanel 中打开”，主窗口恢复并停在该项目页。

### M3：标记状态提示 + 全屏 / 多显示器（已完成）

1. 标记显示未完成待办数；服务异常（`exited` 且 exitCode 非 0、`start_failed`、`stop_failed`、`orphans` 非空）时显示红点。
2. 显示器：监听 `screen` 的 `display-added` / `display-removed` / `display-metrics-changed`，重新贴到主显示器 `workArea` 右缘。可选：在 `project-dock.json` 记住 `displayId`，找不到时回到主显示器（需评审后决定是否做）。
3. 全屏与 Space：实测 `type: 'panel'` 在全屏应用上的表现；不够时补 `setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true })`。
4. 标记过多时：标记列可滚动，或限制固定数量（评审决定）。
   - 验证：手动验收 M3 项。

#### M3 实施结果

**改动文件**

- `src/renderer/dock/dock-app.tsx`：新增 `MarkerStatus`，用 `projects.getOverview` 取未完成数，用服务页的 `useRuntime` + `runStatus` 判断异常。
- `src/renderer/dock/dock.css`：标记改为纵向排列数字和名称，新增数字徽标和红点样式。
- `src/main/dock-window.ts`：抽出 `dockBounds()`，新增 `followPrimaryDisplay()` 监听显示器变化并 `setBounds`。
- `src/main/app.ts`：初始化时调用 `followPrimaryDisplay(() => dockWindow)`。
- `docs/modules/projects.md`：PROJECT-R39。

**Impact analysis**

- 每个标记各自订阅任务、项目、服务变更；固定项目多时订阅数随之增加，但都是事件驱动，不轮询。
- 红点判断与服务页的状态文案共用 `runStatus`，“异常”的定义与服务页的红色状态一致，另加遗留进程。
- 显示器监听在应用启动时注册一次，dock 不存在时不做任何事。

**Regression risks**

- 在 reiPanel 里停止服务会记为“已停止”，不亮红点；但在 reiPanel 之外结束进程（如终端里 kill）会记为被信号结束的“异常退出”，会亮红点（与服务页红色状态一致）。
- 外接显示器设为主显示器后，dock 会跟着移到新的主显示器。
- 其他应用全屏时 dock 是否可见没有改代码，完全依赖 `type: 'panel'`；若实测不可见，需要再评估 `setVisibleOnAllWorkspaces`（它默认会让窗口和 Dock 短暂消失）。

**已执行验证**

- `npm run typecheck`：通过。
- `npm run test:contracts`：362 / 362 通过。
- 2026-10-23：经用户授权停掉旧实例并重新运行 `npm start`（含构建），构建成功；用户完成 M3 手动验收并确认通过，其他应用全屏时边缘面板可见。
- 未执行：`test:smoke`、`test:desktop`。

**Test checklist（建议自测）**

- 见下方 Validation 的 M3 手动验收项，另加：
  - 把一个服务的启动命令改成必定失败的命令（如 `exit 1`）后启动，标记亮红点；改回并正常启动后红点消失。
  - 完成或新增待办，标记上的数字同步变化；全部完成后数字消失。

## Progress Checklist

- [x] M1：边缘窗口骨架 + 固定列表 + 项目页开关（已完成）
  - [x] dock 契约、wire、client
  - [x] dock-store + 测试
  - [x] dock 窗口与 host，`app.ts` 接入 `'dock'` 角色（托盘 / second-instance / 退出确认 / close / releaseWindow / smoke 跳过）
  - [x] preload、`windowKind`、`DockApp` 标记 + 悬停 / 固定两态 + 鼠标穿透
  - [x] 项目页固定开关与同步
  - [x] 需求文档补条目（PROJECT-R35～R37、PLATFORM-R17）
  - [x] 用户在真实应用中完成 M1 手动验收（2026-10-23 通过）
- [x] M2：浮窗内容（已完成）
  - [x] 待办区（前 8 条 + 总数 + 勾选完成）
  - [x] 服务区（状态 + 启停 + watchStatus 生命周期）
  - [x] 目录区 + `dock.openDirectory`
  - [x] 跳转主窗口项目页
  - [x] 悬停只读 / 固定可操作
  - [x] 需求文档补 PROJECT-R38
  - [x] 用户在真实应用中完成 M2 手动验收（2026-10-23 通过）
- [x] M3：状态提示 + 全屏 / 多显示器（已完成）
  - [x] 待办数与异常红点
  - [x] 显示器变化重定位
  - [x] 全屏 Space 可见性（未改代码，依赖 `type: 'panel'`，2026-10-23 实测可见）
  - [x] 标记过多时的处理（M1 已实现标记列滚动）
  - [x] 需求文档补 PROJECT-R39
  - [x] 用户在真实应用中完成 M3 手动验收（2026-10-23 通过）
- [x] 交付文档 `WALKTHROUGH.md`（Impact analysis / Regression risks / Test checklist）

## Validation

### 可直接运行

- `npm run typecheck`
- `npm run test:contracts`（若 dock 契约测试登记在此）
- `npm run test:core` 或单独运行 `tests/dock-store.test.ts` 所在脚本

### 需用户授权或由用户运行

- `npm run build` / `npm start`（全量构建，按全局规则需授权）
- `npm run test:smoke`、`npm run test:desktop`：确认 dock 不影响现有 smoke（smoke 下不创建 dock）

### 手动验收

M1：
- [ ] 无固定项目时没有 dock 窗口；固定第一个项目后右边缘出现标记，取消最后一个后窗口消失。
- [ ] 悬停标记展开，移开后收起；悬停期间正在打字的其他应用不失去焦点。
- [ ] 标记以外的透明区域可以点击到下面的应用。
- [ ] 点击标记后浮窗固定，✕ 或再次点击收起。
- [ ] 托盘“显示 reiPanel”和再次打开应用都只唤起主窗口，不唤起 dock。
- [ ] 关闭主窗口仍走退出确认并退出整个应用，dock 一起关闭。
- [ ] 重启应用后固定列表保留；手动把 `project-dock.json` 改坏后启动不崩溃，视为空列表。

M2：
- [ ] 待办数量和内容与项目页一致；在浮窗勾选完成，项目页同步更新。
- [ ] 服务状态与服务页一致；在浮窗启动 / 停止生效；固定项目的端口状态在主窗口最小化时仍会刷新。
- [ ] 打开主目录 / 服务目录会在 Finder 打开；主目录不存在时置灰并提示。
- [ ] “在 reiPanel 中打开”唤起主窗口并停在该项目页。
- [ ] 悬停态不能误触启停 / 勾选。

M3：
- [ ] 有未完成待办时标记显示数量；服务异常退出时标记变红，恢复后红点消失。
- [ ] 插拔外接显示器、改分辨率后 dock 仍贴在正确位置。
- [ ] 其他应用全屏时 dock 仍可见（或按评审结论处理）。

## 风险 & 回滚（Risks & Rollback）

| 风险 | 影响 | 缓解 |
|---|---|---|
| `windows` Map 被多处当主窗口集合使用 | 托盘 / 二次启动唤起的是 dock；关闭 dock 触发退出 | M1 步骤 3 逐处修正，并列入手动验收 |
| 非激活 panel 收不到 blur / 键盘 | “点击外部收起”和 Esc 不可靠 | 固定态以 ✕ 和再次点击为准，不依赖 blur |
| `setIgnoreMouseEvents` 切换时机错误 | 透明区域挡住下面应用，或标记点不到 | 按官方 mouseenter / mouseleave 模式；手动验收覆盖 |
| `anyWindowVisible` 因 dock 常驻恒为真 | 有 watch 时端口检查一直运行（包括主窗口里的 watch） | 预期行为，写进需求；轮询本身只针对被 watch 的项目 |
| `setVisibleOnAllWorkspaces` 默认切换进程类型 | 调用时窗口和 Dock 短暂消失 | 优先只用 `type: 'panel'`；需要时传 `skipTransformProcessType: true` |
| 右侧 macOS Dock 或其他浮窗遮挡 | `floating` 层级在系统 Dock 之下 | 使用 `workArea` 避开系统 Dock；M3 再评估 |
| smoke 测试受影响 | 现有 smoke 失败 | smoke 运行时不创建 dock |

**回滚**：dock 是增量功能，不改数据库。回滚只需撤销本 workstream 的提交；`userData/project-dock.json` 残留无害，可手动删除。

## Decision Log

- 2026-10-23：创建计划。
  - dock 加载同一个 `index.html`，用 `additionalArguments` 区分窗口类型。原因：`verifySender` 与广播都按 `trustedURL` 严格匹配，换 URL 会让 IPC 全部失败，也免改构建脚本。
  - 单个边缘窗口承载所有项目标记，而不是每个项目一个窗口。原因：只有一个渲染进程和一套订阅，排列与多显示器更好处理。
  - 固定列表存 `userData/project-dock.json`，不改数据库。原因：数据库迁移只能由用户执行，且这是本机偏好。
  - 固定态收起以 ✕ 和再次点击标记为准。原因：macOS 非激活 panel 可能收不到 blur。
- 2026-10-23：评审确认，五个待确认问题全部采用推荐。
  - 固定列表为空时销毁 dock 窗口，非空时创建。
  - M1、M2 只贴主显示器 `workArea` 右缘，M3 再考虑记住显示器。
  - 浮窗待办显示未完成的前 8 条 + 总数。
  - 窗口层级 `floating`，用 `workArea` 避开系统 Dock。
  - 固定项目过多时标记列可滚动，不限制数量。
- 2026-10-23：M1 实施。
  - `DOCK_WINDOW_ARGUMENT` 放在 `contracts/dock.ts`，preload 与主进程共用，避免 preload 引入主进程模块。
  - `getPins` 在主进程按项目状态过滤，只返回未归档项目；文件里保留原始顺序与已归档项目的 id，取消归档后自动恢复。
  - dock 跟随主窗口主题：读取同一个 `localStorage` 键，并监听 `storage` 事件。
- 2026-10-23：用户确认 M1 手动验收通过，M1 标为已完成，M2 进入开发中。
- 2026-10-23：M2 实施。
  - 端口检查改为“速览显示期间”调用 `watchStatus`，而不是对所有固定项目常驻，减少后台轮询；计划中“主窗口最小化时端口状态仍刷新”在卡片显示时依然成立。
  - 打开服务目录的目标带上 `projectId`，主进程用已有的 `services.list` 查找服务，不新增按 id 查询的核心接口。
  - 预览态点击卡片任意位置即固定（原计划只有点标记），让操作入口更好找。
  - 复用服务页的状态文案函数和 `useRuntime`，改为导出，不复制第二份。
- 2026-10-23：用户确认 M2 手动验收通过，M2 标为已完成，M3 进入开发中。
- 2026-10-23：M3 实施。
  - 不做“记住显示器”，始终贴主显示器（评审结论）；显示器变化时重新贴边。
  - 全屏可见性先不加代码，依赖 `type: 'panel'`（文档写明可浮在全屏应用之上）；`setVisibleOnAllWorkspaces` 默认会切换进程类型、让窗口和 Dock 短暂隐藏，仅在实测不够时再加。
  - 标记过多已由 M1 的滚动处理，不限制数量（评审结论）。
- 2026-10-23：用户确认 M3 手动验收通过（全屏时可见，无需 `setVisibleOnAllWorkspaces`），M3 标为已完成；三个阶段全部完成，补写 WALKTHROUGH.md，待归档。
