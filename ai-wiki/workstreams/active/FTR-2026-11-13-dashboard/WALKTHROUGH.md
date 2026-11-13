# WALKTHROUGH：看板页 M1、M2

- Workstream：`FTR-2026-11-13-dashboard`
- 范围：M1（看板骨架与第一批卡片）、M2（编辑体验）。M3 未开始。下面先是 M1，M2 在文末。
- 日期：2026-11-13

## 做了什么

- 主导航新增“看板”（在“今日”下面，⌘6）。页面是 4 列的卡片网格，窄窗口降为 2 列、1 列。
- 添加卡片：选类型，需要时选项目。四种类型：今日待办、项目、项目服务、项目 env。
- 每张卡片鼠标移上去后，右上角出现尺寸下拉、往前移、往后移、删除。尺寸档位：小（1×1）、宽（2×1）、高（1×2）、大（2×2）、整行（4×2），每种卡片只列出它支持的档位。
- 布局存在 `userData/dashboard.json`，每次改动整体写入。
- 卡片指向的项目已归档或不存在时，显示“这个项目已归档 / 已不存在”，仍可删除。

## Impact analysis

- 新增跨进程接口 `dashboard`（`getLayout`、`setLayout`）：`src/contracts/dashboard.ts`、`dashboard-wire.ts`、`src/client/dashboard-client.ts`、`src/main/dashboard-store.ts`、`dashboard-host.ts`；在 `src/main/app.ts` 注册，`src/preload/index.ts` 组装，`src/contracts/desktop.ts` 的桥接类型增加一项。
- 新增页面 `src/renderer/pages/dashboard.tsx` 和卡片 `src/renderer/dashboard/cards.tsx`；`src/renderer/app.tsx` 增加路由与导航项；`components/icon.tsx` 增加 `grid` 图标；`app.css` 增加 `.dash-*` 样式。
- `src/renderer/pages/projects.tsx`：`ProjectCard` 的统计部分拆成导出的 `ProjectStats`；`ProjectStatus` 导出并新增 `show`、`interactive`、`empty` 参数；`EnvStatusRow` 新增可选的 `onOpen`。“全部项目”页用默认参数，行为不变。
- 测试：新增 `tests/dashboard-store.test.ts`，并登记到 `scripts/test-core.mjs`。
- 没有数据库变更，没有新增依赖。

## Regression risks

- “全部项目”页的卡片与看板共用 `ProjectStats`、`ProjectStatus`，以后改其中一处会影响两处。
- 主导航多了一项，窗口高度最小（600）时导航仍应放得下，值得看一眼。
- 看板上每张服务相关的卡片都会让主进程检查对应项目的端口和状态命令；同一项目的多张卡片不会重复检查，但项目多时负担会增加（M2 处理）。
- 卡片高度固定，内容多时在卡片内部滚动；“小”尺寸的项目服务卡片大约只能完整显示两个服务。
- 卡片右上角的工具按钮只在鼠标悬停或键盘聚焦到它们时出现，触控板轻点不会显示。
- `dashboard.json` 里出现当前版本不认识的卡片类型时，整个文件按损坏处理，显示空看板（文件本身不会被覆盖，直到下一次修改布局）。

## Test checklist

已执行：

- `npx tsc --noEmit` 通过。
- `npm run test:contracts`：373 项全部通过。
- `tests/dashboard-store.test.ts` 单独打包后用 `node --test` 运行通过（与 `dock-store.test.ts` 一起）：布局读写往返保持顺序；文件缺失、JSON 损坏、版本不对、尺寸非法时读为空看板。
- 在临时目录用共享 Mock 打包渲染端，在内置浏览器里验证（没有启动真实应用，`dashboard` 接口用内存实现顶替）：
  - 空看板显示提示；依次添加五张卡片，标题和内容正确。
  - 改尺寸、往前移、删除后，保存的布局与页面一致；刷新后布局保留。
  - 刷新后项目不存在的卡片显示“这个项目已不存在”，可以删除。
  - 没有服务的项目显示“这个项目还没有服务”。
  - 今日待办卡片勾选后任务消失，计数减一。
  - 卡片标题完整显示，悬停后工具按钮出现；控制台没有错误。

未执行：

- 没有运行 `npm run test:core`（整套在 Electron 里运行；新测试只单独跑过）、`npm run build`、smoke 和桌面测试。
- 没有在真实应用里验证：主进程读写 `dashboard.json`、preload 组装、真实的服务与 env 数据都只经过类型检查。

建议自测（重新构建并重启后）：

- 打开看板，添加四种卡片各一张；退出并重启，确认布局还在。
- 查看 `~/Library/Application Support/reiPanel/dashboard.json`（开发环境是 `.local-data/development/`）是否生成。
- 在项目服务卡片上启动、停止服务；在项目 env 卡片上点一个文件，在弹框里应用配置。
- 在今日待办卡片上勾选一个任务，确认今日页同步变化。
- 归档一个放在看板上的项目，确认卡片显示“这个项目已归档”；取消归档后恢复。
- 按 ⌘6 进入看板，⌘1～⌘5 仍是原来的页面。
- 把窗口缩窄，确认网格降为两列、一列。
- 回到“全部项目”页，确认卡片和之前一样。

---

# M2：编辑体验

## 做了什么

- 拖动卡片的标题栏放到另一张卡片上，可以调整顺序；“往前移 / 往后移”按钮保留。
- 卡片工具里多了锁形按钮，切换只读。只读卡片的标题旁有锁形标记，不显示启动、停止、重启和勾选，env 行点击后跳到 env 页而不是打开弹框。
- 只占一行高的卡片（小、宽）改用紧凑排版：每个服务或 env 文件一行。
- 滚动到屏幕外的卡片不再让主进程检查它的服务状态，回到屏幕内恢复。

## Impact analysis

- `src/renderer/pages/dashboard.tsx`：新增 `BoardCard`（拖放事件、`IntersectionObserver`）、只读按钮。
- `src/renderer/dashboard/cards.tsx`：卡片接收 `visible`，标题栏可拖，只读标记。
- `src/renderer/pages/projects.tsx`：`ProjectStatus` 新增 `dense`、`watch` 参数，默认值保持“全部项目”页原样。
- `src/renderer/pages/services.tsx`：`useStatusWatch` 新增可选的 `enabled` 参数，服务页和边缘面板不传，行为不变。
- `src/renderer/components/icon.tsx`：`lock` 图标。`src/renderer/app.css`：拖放状态、紧凑排版样式。
- `docs/modules/dashboard.md`：修订 DASH-R3、R6，新增 DASH-R9、R10。
- 没有改动契约、主进程和数据库，没有新增依赖。

## Regression risks

- 标题栏设了 `draggable`：点击标题跳转仍然有效，但在标题上按住并移动会变成拖动。
- 卡片初始视为“不可见”，由观察器在一帧内更正；极端情况下观察器不触发，服务卡片会一直显示最近一次已知的状态而不刷新端口。
- 紧凑排版下状态文字和端口挤在右侧，名称较长时两边都会被截断。
- `useStatusWatch` 的签名变了，服务页、边缘面板、“全部项目”页都在用，值得各看一眼端口状态是否照常更新。

## Test checklist

已执行：

- `npx tsc --noEmit` 通过。
- Mock 预览（1280 宽，九张卡片，其中几张在屏幕外）：
  - 打开看板时只有屏幕内的卡片发起状态检查；滚到底部后，离开屏幕的关闭、进入屏幕的开启；滚回顶部后反过来。
  - 点锁形按钮后，该卡片的启停按钮消失、标题旁出现锁形标记、保存的布局里 `interactive` 为 `false`。
  - “宽”“小”卡片显示为每项一行。
  - 用模拟的拖放事件验证：从标题栏开始拖时卡片进入拖动状态，目标卡片高亮，放下后顺序改变并保存，状态被清理；从卡片内容区开始的拖动被拒绝。
  - 控制台没有错误。

未执行：

- **真实鼠标拖放没有验证**：预览工具的鼠标拖动不会触发浏览器原生拖放，只能用模拟事件验证处理逻辑。
- 没有运行 `npm run test:core`、`npm run build`、smoke 和桌面测试；没有在真实应用里验证。

建议自测：

- 用鼠标拖动一张卡片的标题栏到另一张卡片上，确认换位；分别从标题文字和标题栏空白处开始拖各试一次。
- 把一张服务卡片设为只读，确认按钮消失；重启应用后仍是只读。
- 放十来张卡片，滚动时观察服务状态是否正常更新。
- 回到服务页、“全部项目”页和边缘面板，确认端口状态照常刷新。
