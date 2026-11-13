# MINI-2026-11-14-product-name-icon：显示名称改为“Rei 工作台”并加上应用图标

## 目标

- 把用户看到的名字从 reiPanel 改成“Rei 工作台”，不动内部标识，不移动数据。
- 给应用一个自己的图标（之前用的是 Electron 默认图标）。

需求条目：PLATFORM-R18（`docs/modules/platform.md`）。

## 决策

- 名称由用户在几个候选里选定为“Rei 工作台”。用户明确“只改显示名字，包名不用改”。
- 显示名称集中在 `src/contracts/product.ts` 的 `PRODUCT_NAME`；`package.json` 的 `productName` 和 `src/renderer/index.html` 的 `<title>` 各重复一次，三处要一起改。
- 数据目录在 `main/app.ts` 里是写死的 `appData/reiPanel`，不跟 `app.setName` 走，所以 `app.setName` 可以放心改成显示名称。
- 应用包内的可执行文件名固定为 `reiPanel`（`scripts/package.mjs` 的 `executableName`），避免路径里出现中文和空格；两个 smoke 脚本里的路径同步修改。
- 图标：用户给了一张参考图说明画风（Q 版、细线、粉白配色），并说明那张图已被别的应用使用，需要同画风的新图。用图片生成工具出了三个构图，用户选了“从卡片后探头”。
- 生成的图自带的底板边缘和阴影毛糙，所以只取人物，底板用程序重画（824 的超椭圆放在 1024 画布上，带柔和阴影）；人物以外残留的浅灰痕迹按“轮廓线以外”清除。
- 菜单栏图标保持原来的单色符号：头像缩到 16 像素看不清。
- 开发模式下用 `app.dock.setIcon` 显示新图标；打包版从应用包读取。

## 实施结果

**Impact analysis**

- 名称：新增 `src/contracts/product.ts`；`main/app.ts`（`app.setName`、主窗口标题、两处退出相关的提示）、`main/tray.ts`、`main/dock-window.ts`、`main/dida-import-host.ts`、`main/task-notes-host.ts`、`renderer/app.tsx`、`renderer/dock/dock-card.tsx`、`renderer/pages/` 下的 `env.tsx`、`services.tsx`、`git.tsx`、`dida-import.tsx`、`renderer/index.html`；`package.json` 的 `productName`。
- 图标：新增 `build/icon-source.png`（生成的原图）、`build/icon.png`（1024）、`build/icon.icns`、`src/renderer/logo.png`（160），以及生成它们的 `scripts/make-icon.py`。
- 构建与打包：`scripts/build.mjs` 多复制一个 `logo.png`；`scripts/package.mjs` 加 `icon`、固定 `executableName`、打包时忽略 `build/`；`scripts/smoke.mjs`、`scripts/desktop-smoke.mjs` 的可执行文件路径。
- 界面：左上角的四格 logo 换成图标图片（`.rail-logo` 样式随之改动）。
- 没有改动数据目录、包标识、`window.reiPanel`、数据库和依赖。技术验证页（spike、diagnostics）里的 reiPanel 字样没有改。

**Regression risks**

- 打包产物的目录和应用包改名：`out/Rei 工作台-darwin-arm64/Rei 工作台.app`。旧的 `out/reiPanel-darwin-arm64/` 不会自动删除，程序坞里固定的旧图标会指向旧的应用包。
- 包标识没变，系统仍把它当作同一个应用；但 macOS 会缓存图标，重新打包后程序坞可能要过一会儿或重启 Dock 才显示新图标。
- 菜单栏里的“显示 Rei 工作台”、退出提示等文案变长了一些。
- 应用内 logo 现在是一张图片，依赖构建时把 `logo.png` 复制到 `dist/renderer/`；页面 CSP 的 `img-src 'self'` 允许它。
- `scripts/make-icon.py` 依赖本机的 Python、Pillow、numpy 和 `iconutil`，只在重新生成图标时需要，不参与日常构建。

**Test checklist**

- 已执行：`npx tsc --noEmit` 通过。
- 已执行：`build/icon.icns` 用 `iconutil` 解包核对，包含 16、32、128、256、512 各自的 1x 和 2x 共十个尺寸；`build/icon.png` 为 1024 且带透明通道。把图标缩到 128、64、32、16 分别放在浅色和深色底上目检。
- 已执行：在共享 Mock 预览里确认左上角显示新图标（44×44，图片加载成功，替代文字为“Rei 工作台”），控制台没有错误。
- 已执行：检索确认 `tests/`、`src/mocks/`、`src/examples/`、`scripts/` 里没有依赖被改动文案的断言。
- 未执行：没有运行 `npm run build`、`npm run package`、smoke 和桌面测试（需要授权，打包由用户执行）；没有在真实应用里验证程序坞图标、应用菜单名称和窗口标题。
- 建议自测：
  - `npm start` 后看程序坞图标、主窗口标题、菜单栏图标的提示和菜单、左上角 logo。
  - 确认原有数据都在（数据目录没有变）。
  - `npm run package` 后确认应用包名为“Rei 工作台.app”、图标正确、双击能启动。
  - 跑一次 `npm run test:packaged`，确认 smoke 脚本能找到新路径下的可执行文件。
