# WALKTHROUGH：看板页 M1、M2、M3

- Workstream：`FTR-2026-11-13-dashboard`
- 范围：M1（看板骨架与第一批卡片）、M2（编辑体验）、M3（Docker 卡片）。下面依次是 M1、M2、M3。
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

---

# M3：Docker 卡片

## 做了什么

- 新增卡片类型“Docker”。添加时选显示范围：全部容器、某个 compose 项目、手动勾选。
- 每个容器一行：名称（compose 项目卡片里显示服务名）、Docker 的状态文字；图标绿色为运行中，红色为不健康，橙色为启动中 / 重启中 / 暂停，灰色为未运行。
- 可操作的卡片上可以启动、停止、重启；只读卡片不显示按钮。
- 没有 docker 命令、Docker 没运行时显示提示。

## Impact analysis

- 新增跨进程接口 `docker`（`list`、`start`、`stop`、`restart`）：`src/contracts/docker.ts`、`docker-wire.ts`、`src/client/docker-client.ts`、`src/main/docker-host.ts`；在 `src/main/app.ts` 注册，`src/preload/index.ts` 组装，`src/contracts/desktop.ts` 增加一项。
- `src/contracts/dashboard.ts`：卡片联合类型增加 `docker`（带 `scope`）。
- `src/renderer/dashboard/cards.tsx`：`DockerCard`；`src/renderer/pages/dashboard.tsx`：添加对话框里的范围选择；`icon.tsx` 增加 `box`；`app.css` 少量样式。
- 测试：新增 `tests/docker-host.test.ts`，登记到 `scripts/test-core.mjs`。
- `docs/modules/dashboard.md`：DASH-R8 确认并细化。
- 没有数据库变更，没有新增依赖。

## Regression risks

- 这是 reiPanel 第一次执行 `docker`。命令固定为 `ps`、`start`、`stop`、`restart`，容器 ID 必须是 12～64 位十六进制，否则在契约层被拒绝。
- 从 Finder 启动的应用 PATH 里通常没有 docker，所以首次使用时会读一次登录 shell 的环境（和 Git、服务的做法相同），第一次显示可能慢一两秒。
- 旧版本的 reiPanel 读到含 `docker` 卡片的 `dashboard.json` 会把整个文件当作损坏，显示空看板。
- 停止容器不需要确认：误点会停掉数据库这类容器，再点启动即可恢复。
- 一张卡片上的操作，其他 Docker 卡片最多 5 秒后才反映出来。
- 启动 / 停止最长等待 60 秒；超时后提示失败，但容器可能仍在停止过程中，下一次刷新会显示真实状态。

## Test checklist

已执行：

- `npx tsc --noEmit` 通过；`npm run test:contracts` 373 项通过。
- `tests/docker-host.test.ts` 单独打包后用 `node --test` 运行通过：解析容器列表（含带逗号的标签值、无法解析的行）；2 秒内重复查询只执行一次 `docker ps`；非法的容器 ID 不会到达命令；操作后重新读取列表；命令不存在返回 `not_installed`，daemon 不可用返回 `unavailable`。
- 用真实的 `DockerHost` 对本机 Docker（29.9.3）做了一次只读查询：7 个容器全部解析成功并通过契约校验，compose 项目与服务名识别正确。**没有对真实容器执行启动、停止或重启。**
- Mock 预览（内存里的三个容器）：三种范围各添加一张卡片，显示的容器和保存的 `scope` 正确；手动选择未勾选时“添加”不可用；点停止后该行变为 Exited 并只剩启动按钮；控制台没有错误。

未执行：

- 没有在真实应用里验证，也没有对真实容器做任何操作。
- 没有运行 `npm run test:core`、`npm run build`、smoke 和桌面测试。

建议自测：

- 添加一张“全部”的 Docker 卡片，对照 `docker ps -a` 检查。
- 对一个不重要的容器（如 `redis-local`）点停止、启动、重启，用 `docker ps` 确认。
- 添加一张 `jianqing-dev` 的 compose 卡片和一张手动勾选的卡片。
- 退出 Docker Desktop，确认卡片显示“Docker 没有在运行”；重新打开后恢复。
- 把 Docker 卡片设为只读，确认按钮消失。

---

# 尺寸与排版调整（2026-11-13，M3 之后）

## 做了什么

- 尺寸从五档改为小、中、大三种固定大小；卡片工具里的尺寸下拉换成三个画出形状的按钮。
- 五种卡片各有三套排版（见 DASH-R9）：小是一个数字加说明，中是每项一行，大是每项两行。
- 卡片内部不再滚动；放不下时最后一行显示“还有 N 项”，点击进入对应页面（Docker 卡片没有对应页面，只显示数量）。
- 行高从 160 调到 184，使中卡片正好放下四行。

## Impact analysis

- `src/contracts/dashboard.ts`：尺寸枚举改为 `s` / `m` / `l`，读取时兼容旧值。
- `src/renderer/dashboard/cards.tsx`：整体重写内容部分，新增 `Figure`、`More`、`fit`、`useServiceCounts`、`ServicesFigure`、`ProjectFigure`；`cardKinds` 去掉 `sizes`。
- `src/renderer/pages/projects.tsx`：`ProjectStatus` 新增 `limit` 参数和“还有 N 项”行；默认不限制，“全部项目”页不变。
- `src/renderer/pages/dashboard.tsx`、`app.css`：尺寸按钮、网格与数字样式。
- `tests/dashboard-store.test.ts`：改用新尺寸值，并覆盖旧值映射。
- `docs/modules/dashboard.md`：修订 DASH-R3、R9。

## Regression risks

- 各尺寸能放几行是按固定行高算出来的常量（中 4 行，大 6 行，今日待办大卡片 10 行，项目卡片因顶部有统计再少一些）。以后改行高、字号或卡片内边距时要一起调，否则会被裁掉半行。
- 内容少的大卡片下方会留白，这是固定尺寸的代价。
- 旧布局里的“高（1×2）”“整行（4×2）”都变成“大”，摆放位置可能和之前不同。
- 窄窗口（两列）下小卡片变宽，数字排版仍然可用但偏空。

## Test checklist

已执行：

- `npx tsc --noEmit` 通过；`npm run test:contracts` 373 项通过；`tests/dashboard-store.test.ts`（含旧尺寸映射）和 `tests/docker-host.test.ts` 单独运行通过。
- Mock 预览（1280 宽）：13 张卡片覆盖五种类型的三个尺寸，逐张检查内容区没有溢出；6 个任务的中号今日待办显示 3 项加“还有 3 项”；Docker 运行中的容器排在前面；点形状按钮在小 / 中 / 大之间切换并保存；控制台没有错误。

未执行：

- 没有运行 `npm run test:core`、构建和 smoke；没有在真实应用里验证。

建议自测：

- 每种卡片切一遍小、中、大，看内容是否完整、有没有被裁掉半行。
- 给一个项目配 6 个以上服务，确认中、大卡片出现“还有 N 项”，点击进入服务页。
- 如果之前已经在真实应用里摆过看板，确认旧布局还能读出来。

---

# 卡片设置弹框（2026-11-13）

## 做了什么

- 卡片悬停时右上角只剩一个设置按钮；点击打开“卡片设置”弹框。
- 弹框里有：尺寸（小 / 中 / 大，带形状）、位置（往前移、往后移，并显示“第 N 张，共 M 张”）、只读开关、删除卡片。每项改动立即保存，弹框保持打开；删除后弹框关闭。

## Impact analysis

- `src/renderer/pages/dashboard.tsx`：新增 `CardSettingsDialog`，卡片的 `tools` 只剩设置按钮。
- `src/renderer/app.css`：删掉工具条专用样式，形状图标可用于分段按钮。
- `docs/modules/dashboard.md`：修订 DASH-R3、R6 的操作入口。

## Regression risks

- 改尺寸、切只读、删除都从“悬停后一次点击”变成“两次点击”。
- 删除卡片仍然没有二次确认（布局可以重新添加）。
- 键盘调整顺序的途径现在只在弹框里。

## Test checklist

- 已执行：`npx tsc --noEmit` 通过。Mock 预览里每张卡片只有一个工具按钮；在弹框里改尺寸、往前移（到第一张后按钮停用，位置文字更新）、勾选只读（卡片出现锁形标记、启停按钮消失）、删除（卡片移除、弹框关闭），保存的布局与页面一致；控制台没有错误。
- 已执行（用户反馈弹框没对齐后）：三个尺寸选项的形状放进同样大小的框里并与文字垂直居中；位置说明与按钮同字号、同行高；删除按钮左移，使图标落在内容左边缘。在预览里量过：每个尺寸选项的形状、文字、按钮中线相同，三个选项的文字起点相同；位置一行三项中线相同；标题、尺寸、位置、勾选框、删除图标的左边缘相同。
- 未执行：没有在真实应用里验证。
- 建议自测：悬停卡片确认只出现一个设置图标；在弹框里把上面四项各试一次；按 Esc 和点弹框外部都能关闭。

---

# 小号项目卡片以服务为主（2026-11-13）

- 做了什么：小号项目卡片不再是“未完成任务数”的大数字，改为一行“N 项未完成”，下面最多三个服务，每个一行，带启动 / 停止 / 重启；超过三个时第三行换成“还有 N 项”。没有服务的项目仍显示未完成任务数的大数字。只读卡片不显示按钮。
- Impact analysis：只改 `src/renderer/dashboard/cards.tsx`（`ProjectFigure` 换成 `ProjectSmall`）和 `docs/modules/dashboard.md`（DASH-R9）。
- Regression risks：小卡片宽度有限，服务名长或端口多时，右侧的状态文字和端口会被截断（图标颜色仍表示状态）；小号项目卡片不显示 env 文件。
- 已执行：`npx tsc --noEmit` 通过。Mock 预览里四个项目各放一张小卡片：有服务的显示服务行和按钮，内容区没有溢出；点启动后该行变为运行中并出现重启、停止；没有服务的项目显示数字。
- 未执行：没有在真实应用里验证。
- 建议自测：在小号项目卡片上启动、停止一个服务；给一个项目配四个以上服务，确认出现“还有 N 项”。

---

# 设置弹框里修改卡片配置（2026-11-13）

- 做了什么：卡片设置弹框顶部多了该卡片自己的配置。项目、项目服务、项目 env 卡片可以换项目；Docker 卡片可以换显示范围（全部 / compose 项目 / 手动选择）。今日待办没有配置项。改动立即保存；手动选择时一个都没勾则不保存，并提示“至少选一个容器”。已经不存在的容器、已归档的项目仍会出现在选项里，方便看到当前选的是什么。
- Impact analysis：`src/renderer/pages/dashboard.tsx`。把添加对话框里的项目选择和 Docker 范围选择抽成 `ProjectField`、`DockerScopeField`，添加和设置两个弹框共用；`CardSettingsDialog` 的 `onChange` 改为传整张卡片。`docs/modules/dashboard.md` 修订 DASH-R3。
- Regression risks：添加对话框的表单是重写的，默认项目、“添加”按钮何时可用都要再看一眼；Docker 范围在三种之间切换时会立即保存，切到“compose 项目”会自动选中第一个项目。
- 已执行：`npx tsc --noEmit` 通过。Mock 预览里：打开手动选择的 Docker 卡片，弹框显示当前勾选（含一个不存在的容器）；再勾一个后保存的名单更新；切到 compose 项目、全部后保存的范围和卡片内容随之变化；项目服务卡片换项目后标题和保存的项目更新；今日待办的弹框没有配置项；添加对话框里项目默认选中第一个、手动选择未勾选时不能添加并有提示；控制台没有错误。
- 未执行：没有在真实应用里验证。
- 建议自测：把一张 Docker 卡片从“全部”改成手动选择几个容器；把一张项目服务卡片换到另一个项目。

---

# M4：Git、端口占用、Homebrew、自定义命令（2026-11-13）

## 做了什么

- 项目 Git 卡片：每个登记的仓库一行（分支、↑↓ 提交数、有改动 / 有冲突），可 fetch、pull、push。
- 端口占用卡片：每个关注的端口一行（占用进程和 PID，或空闲），可结束占用进程（先确认）。
- Homebrew 服务卡片：每个服务一行，可启动、停止、重启；可选全部或手动勾选。
- 自定义命令卡片：显示命令输出的末尾几行、退出码和时间，可手动或按间隔刷新。
- 添加和设置弹框按卡片类型显示对应的配置项。

## Impact analysis

- 新增跨进程接口 `localTools`（`listPorts`、`endPortProcess`、`listBrewServices`、`brewAction`、`runCommand`）：`src/contracts/local-tools.ts`、`local-tools-wire.ts`、`src/client/local-tools-client.ts`、`src/main/local-tools-host.ts`；在 `app.ts` 注册，`preload/index.ts` 组装，`contracts/desktop.ts` 增加一项。`app.ts` 里读取登录 shell 环境的逻辑改为 Docker 与本机工具共用。
- `src/contracts/dashboard.ts`：卡片联合类型增加 `project-git`、`ports`、`brew`、`command`。
- `src/renderer/dashboard/cards.tsx`：四张卡片，以及共用的 `usePolling`、`StatusRow`、`RowButton`。
- `src/renderer/pages/dashboard.tsx`：`ConfigFields`、`PortsField`、`BrewField`、`CommandFields`、`DockerConfig`，添加与设置弹框改为基于配置草稿。
- 测试：新增 `tests/local-tools-host.test.ts`，登记到 `scripts/test-core.mjs`。
- 没有数据库变更，没有新增依赖。

## Regression risks

- **自定义命令能执行任意命令**，权限等同于你在终端里手动执行。命令只来自你在弹框里填写的内容；设了刷新间隔的卡片会在看板打开且卡片可见时反复执行。
- 结束端口进程不可撤销。主进程会核对 PID 仍在监听该端口，但核对和发信号之间仍有极短的间隔。
- `brew services start` 会把服务登记为登录时自启，这是 Homebrew 的行为，不是只启动一次。
- 命令超时只中止 shell 本身；命令自己拉起的后台子进程可能继续运行。
- 端口卡片只能看到当前用户的进程。
- 添加对话框现在有九种卡片，类型按钮排成两列共五行；添加和设置弹框的表单是重写的，之前的 Docker 范围、项目选择也在其中。
- 旧版本读到含这些新卡片的 `dashboard.json` 会按损坏处理，显示空看板。

## Test checklist

已执行：

- `npx tsc --noEmit` 通过；`npm run test:contracts` 373 项通过。
- `tests/local-tools-host.test.ts` 单独运行通过（与另外两个看板测试一起）：解析 `lsof` 输出并按进程去重；PID 不在该端口上时拒绝结束；解析 `brew services list --json`；非法的服务名到不了命令；命令作为单个参数交给登录 shell，目录按项目查出，项目没有目录时拒绝。
- 用真实的 `LocalToolsHost` 在本机做了只读验证：端口查询（6379 是 Docker、7000 是 ControlCenter、3000 和 5432 空闲）、Homebrew 服务列表（7 个，均未运行）、执行 `echo hello; pwd`（退出码 0，目录是主目录）和 `exit 3`（退出码 3），结果都通过契约校验。**没有结束任何进程，没有启动或停止任何 Homebrew 服务。**
- Mock 预览：添加对话框列出九种类型；端口输入为空或含非数字时不能添加；命令的标题和命令都填了才能添加；四张卡片显示正确、内容区无溢出；结束进程弹出确认框，确认后该端口变为空闲；停止 Homebrew 服务后状态更新；在设置里改命令，输入过程中不执行，离开输入框后执行一次并保存，退出码非 0 时标红；控制台没有错误。

未执行：

- **Git 卡片有仓库时的显示和 fetch / pull / push 没有验证**：预览里的项目没有登记仓库，只看到了“还没有登记 Git 仓库”的提示。
- 命令超时、输出截断没有实际触发过。
- 没有运行 `npm run test:core`、`npm run build`、smoke 和桌面测试；没有在真实应用里验证。

建议自测：

- 给登记了仓库的项目添加 Git 卡片，对照 Git 页检查分支和提交数，试一次 fetch。
- 添加端口卡片（3000、5432、6379），启动一个服务后看是否显示占用进程；对一个不要紧的进程试结束。
- 添加 Homebrew 卡片，对照 `brew services list`。
- 添加命令卡片 `df -h /`，再加一张关联项目、命令为 `git log --oneline -5` 的；试 `sleep 20` 确认 10 秒后中止。
- 把命令卡片设为每 10 秒刷新，滚出屏幕后确认不再执行。

---

# 端口输入改为标签式（2026-11-13）

- 做了什么：端口卡片的配置从“逗号分隔的文本框”改为标签输入。输入端口后按回车、空格或逗号生成标签；可以一次粘贴多个；点标签上的 ✕ 或在空输入框按退格移除；不是 1–65535 的数字时输入框标红并提示，已有标签不受影响。下方有最多 8 个建议端口，点一下添加：先是各项目服务里配置过的端口（悬停显示来自哪个服务），再是常见开发端口。
- Impact analysis：`src/renderer/pages/dashboard.tsx`（重写 `PortsField`，新增 `suggestedPorts`）、`src/renderer/app.css`（`.port-input`、`.port-tag`）、`docs/modules/dashboard.md`（DASH-R11）。标签的增删是离散操作，所以在设置弹框里也立即保存，不再等离开输入框。
- Regression risks：打开端口配置时会读取所有进行中项目的服务列表来生成建议，项目很多时会多几次查询；设置弹框里把标签删光后卡片保持原来的端口，并提示“还没填完”。
- 已执行：`npx tsc --noEmit` 通过。Mock 预览里：回车、逗号、一次输入多个都生成标签；输入 `abc` 提示错误且不影响已有标签；空输入框退格删掉最后一个；点 ✕ 删除指定端口；建议里先出现服务的端口（5173、3000、54321、54325），点击后加入并从建议中消失；没有标签时不能添加；添加后保存的端口正确；设置弹框里显示同样的标签，删除一个后立即保存；控制台没有错误。
- 未执行：没有在真实应用里验证。

---

# 多个看板（2026-11-13）

## 做了什么

- 看板页标题下多了一排标签，每个标签是一个看板；末尾的加号新建看板。
- 页头的“看板设置”可以给当前看板改名、调整标签顺序、删除。
- 卡片设置弹框里多了“移到其他看板”。
- 上次停留的看板会被记住。

## Impact analysis

- `src/contracts/dashboard.ts`：布局从 `{ cards }` 改为 `{ boards: [{ id, name, cards }] }`，文件版本升到 2；保留版本 1 的读取 schema。
- `src/main/dashboard-store.ts`：读取时兼容版本 1（变成第一个看板）；文件缺失或损坏时返回一个空看板；写入一律是版本 2。`dashboard-host.ts` 没有改动。
- `src/renderer/pages/dashboard.tsx`：标签栏、`BoardSettingsDialog`、卡片跨看板移动；添加卡片、看板设置、新建看板共用一个 `dialog` 状态。
- `src/renderer/app.css`：标签名截断和加号按钮。
- `tests/dashboard-store.test.ts`：改为多看板，并覆盖版本 1 迁移。
- `docs/modules/dashboard.md`：新增 DASH-R15。
- 没有数据库变更，没有新增依赖。

## Regression risks

- **文件格式变了**。版本 1 的文件能读，但第一次改动后就写成版本 2；之后如果退回旧版本的 reiPanel，旧版本会把它当作损坏文件，显示空看板（文件不会被覆盖，直到在旧版本里改动布局）。
- 文件缺失或损坏时生成的那个空看板每次读取 ID 都不同，直到第一次保存才固定；记住的“上次停留的看板”在此之前对不上，会回到第一个。
- 删除看板会连同卡片一起删除，不可撤销（有确认）。
- 标签很多时标签栏横向滚动，加号可能要滑到最右边才看得到。
- 切换看板时卡片会重新挂载：命令卡片会重新执行一次，各卡片重新读取数据。

## Test checklist

已执行：

- `npx tsc --noEmit` 通过；`npm run test:contracts` 通过；`tests/dashboard-store.test.ts` 单独运行通过（多看板往返、无文件、版本 1 迁移含旧尺寸、四种损坏文件）。
- Mock 预览：旧格式的布局显示为名为“看板”的单个标签，卡片都在；新建“本机”后自动切过去并显示空状态；把一张卡片移到“本机”，两个看板的卡片随之变化，弹框关闭；改名、往后移后标签顺序和位置文字更新；删除有卡片的看板先确认，确认后切到剩下的看板；只剩一个看板时删除按钮停用；记住的看板 ID 与当前一致；控制台没有错误。

未执行：

- 没有运行 `npm run test:core`、构建和 smoke；没有在真实应用里验证（包括真实文件从版本 1 到版本 2 的迁移）。

建议自测：

- 重启后确认原来的卡片都在第一个看板里；建议先备份 `dashboard.json`。
- 新建两个看板，各放几张卡片，重启后确认都在，且停在上次的看板。
- 把一张卡片移到另一个看板；删除一个有卡片的看板。

---

# 看板标签栏的样式（2026-11-13）

- 做了什么：用户反馈标签栏难看（灰底横贯整页、名字短的标签只有一小块）。改为标签栏只包住标签本身、不再拉满整行；每个标签最小宽度 84、文字居中；加号按钮的颜色调淡。
- Impact analysis：`src/renderer/app.css`（`.dash-tabs`）、`src/renderer/pages/dashboard.tsx`（标签栏加一个类名）。项目页的标签栏不受影响。
- 已执行：`npx tsc --noEmit` 通过；Mock 预览里用“看板”“2”“本机服务与容器”三个名字检查，前两个标签都是 84 宽，标签栏随内容收窄。
- 未执行：没有在真实应用里验证；没有检查标签多到需要横向滚动时的样子。
