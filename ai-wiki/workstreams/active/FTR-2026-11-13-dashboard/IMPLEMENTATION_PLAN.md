# 看板页（Dashboard）

- Workstream ID：`FTR-2026-11-13-dashboard`
- 创建日期：2026-11-13
- 状态：M1、M2、M3 已完成，待归档

## 背景

“全部项目”页的卡片已经能看服务状态、env 应用情况并直接操作（PROJECT-R44），但它是固定排版：每个项目一张卡片，内容和顺序都不能选。用户希望有一个自己摆放的看板页，把今日待办、某个项目的服务、某个 env 文件、完整项目卡片、本机 Docker 状态等自由组合在一起，每张卡片可以选尺寸，也可以选只读或可操作。

## 目标（Goals）

1. 新增“看板”页：一个由用户摆放的卡片网格。
2. 卡片 = 类型 + 配置 + 尺寸 + 是否可操作。同一类型可以放多张（例如两个项目各一张服务卡片）。
3. 可以添加、删除、调整顺序、改尺寸；布局保存在本机，重启后保留。
4. 第一批卡片复用现有组件和接口：项目完整卡片、项目服务、项目 env、今日待办。
5. 之后加入 Docker 卡片：查看本机容器状态并启停。

## 非目标（Non-goals）

- 不做任意像素的自由拖拽缩放，只在固定网格里按档位选尺寸。
- 不做多个看板、看板模板、导入导出、跨设备同步。
- 不替换“今日”页和“全部项目”页；它们保持现状。
- 不把布局存进数据库，不做任何数据库迁移。
- M1、M2 不新增依赖。
- 不做第三方插件式卡片；卡片类型由代码内的注册表决定。
- Docker 卡片不做镜像管理、日志查看、compose 编排，只做容器列表与启停（M3，细节届时单独定需求）。

## 关键设计决定

1. **入口**：主导航新增“看板”，路由 `{ page: 'dashboard' }`。位置和快捷键见“待确认问题”。
2. **布局存储**：`app.getPath('userData')/dashboard.json`，沿用边缘面板固定列表的做法（`main/json-file.ts` 的 `readJsonFile` / `writeJsonFile`，zod 校验，读失败视为空看板）。
   - 形状：`{ version: 1, cards: Card[] }`，数组顺序就是摆放顺序。
   - `Card = { id, type, size, interactive, config }`；`config` 按 `type` 区分（判别联合），例如 `{ projectId }`、`{ projectId, targetId }` 或空对象。
   - 不用 `localStorage`：布局是用户花时间摆出来的，放在 `userData` 的文件里更不容易丢，也和 `conventions.md` 的约定一致。
3. **跨进程接口**：按 `conventions.md` 的固定写法新增 `dashboard`：`getLayout`、`setLayout`（整体替换，带 `expectedRevision`，冲突时返回最新布局）和变更广播。布局很小，整体替换比逐项增删改简单，也不会出现顺序不一致。
4. **网格**：CSS Grid，宽窗口 4 列，窄窗口自动降到 2 列、1 列。行高固定为一个单位，卡片尺寸 = 占几列 × 几行，内容超出时在卡片内部滚动。
   - 尺寸档位：`1×1`、`2×1`、`1×2`、`2×2`、`4×2`。每种卡片在注册表里声明自己支持哪几档和默认档。
   - 窄窗口下列数不够时，卡片的列数按当前列数截断。
5. **卡片注册表**：`src/renderer/dashboard/registry.tsx` 里一张表，每项包含名称、图标、支持的尺寸、需要的配置种类（无 / 选项目 / 选项目下的 env 文件）、渲染函数 `render({ config, size, interactive })`。新增卡片类型只需加一项。
6. **复用现有组件**：把 `pages/projects.tsx` 里的 `ProjectCard`、`ProjectStatus`、`EnvStatusRow` 导出，并给 `ProjectStatus`、`EnvStatusRow` 加 `interactive` 参数（只读时不渲染启停按钮、env 行不可点）。“全部项目”页继续用同一套组件，行为不变。
7. **只读 / 可操作**：`interactive` 字段从 M1 起就在数据里（默认可操作），各卡片从 M1 起就遵守它；切换它的界面放在 M2。
8. **失效的配置**：卡片指向的项目被归档或删除、env 文件被取消接管时，卡片显示“内容已不存在”和删除按钮，不报错、不自动删除。
9. **状态检查的负担**：服务类卡片沿用 `useStatusWatch`。主进程按项目去重，所以同一项目放多张卡片不会重复探测。M2 加上“只检查滚动到可见区域的卡片”。
10. **拖拽**：M2 用浏览器原生拖放（今日页和日历已经这样做），不引入拖拽库。M1 先用“前移 / 后移”按钮。
11. **Docker（M3）**：通过本机 `docker` 命令读取和操作，走主进程，复用服务的登录 shell 环境。开始 M3 前先用 Context7 查证 docker CLI 的输出格式参数，并单独写需求条目（允许哪些操作、是否要确认、docker 未安装或未运行时怎么显示）。

## 需求条目（草案，M1 第一步写入 `docs/modules/dashboard.md`）

- DASH-R1. 提供“看板”页，显示用户自己摆放的卡片。没有卡片时显示添加入口。
- DASH-R2. 每张卡片由类型、配置、尺寸和是否可操作组成；同一类型可以添加多张。
- DASH-R3. 用户可以添加卡片（先选类型，需要时再选项目或 env 文件）、删除卡片、调整顺序、在该类型支持的档位里改尺寸。
- DASH-R4. 布局保存在本机配置文件，不进数据库；文件缺失或损坏时显示空看板。
- DASH-R5. 第一批卡片：项目完整卡片（同 PROJECT-R44 的卡片）、项目服务、项目 env、今日待办（今天要处理和已过期的任务，可勾选完成）。
- DASH-R6. 只读卡片不显示会改变状态的控件（启动、停止、应用配置、勾选完成），仍可点击跳转到对应页面。
- DASH-R7. 卡片指向的项目或 env 文件不存在时，卡片显示提示和删除按钮。
- DASH-R8.（M3，待细化）Docker 卡片显示本机容器及其状态，可操作时可以启动和停止容器。

## 影响范围

### 新增

- `docs/modules/dashboard.md`：需求条目。
- `src/contracts/dashboard.ts`、`src/contracts/dashboard-wire.ts`：布局 schema、`DashboardClient`、通道与操作名、变更广播通道。
- `src/client/dashboard-client.ts`：typed client。
- `src/main/dashboard-store.ts`：读写 `dashboard.json`。
- `src/main/dashboard-host.ts`：`getLayout` / `setLayout`、修订号、广播。
- `src/renderer/pages/dashboard.tsx`：看板页、网格、添加卡片对话框、卡片外框（标题、菜单：尺寸 / 前移 / 后移 / 删除）。
- `src/renderer/dashboard/registry.tsx`：卡片注册表。
- `src/renderer/dashboard/cards.tsx`：项目服务、项目 env、今日待办等卡片的内容组件。
- `tests/dashboard-store.test.ts`：布局读写主路径，外加损坏文件回退一条。

### 修改

- `src/contracts/desktop.ts`：`ReiPanelBridge` 增加 `dashboard`。
- `src/preload/index.ts`：组装 `dashboard` client。
- `src/main/app.ts`：创建 `DashboardHost`，注册 `ipcMain.handle`（每个 handler 先 `verifySender`）。
- `src/renderer/app.tsx`：`Route` 增加 `dashboard`，导航项与快捷键。
- `src/renderer/components/icon.tsx`：看板图标。
- `src/renderer/pages/projects.tsx`：导出卡片组件，增加 `interactive` 参数。
- `src/renderer/app.css`：看板网格与卡片外框样式。
- `ai-wiki/`：`project-structure.md`、`project-capabilities.md`、`INDEX.md`，本 workstream 的进度。

### M3 另计

- `src/contracts/docker*.ts`、`src/client/docker-client.ts`、`src/main/docker-host.ts`、对应卡片与测试；开始前再细化。

## 实施步骤（Implementation Steps）

### M1：看板骨架与第一批卡片（已完成）

1. 写 `docs/modules/dashboard.md`（DASH-R1～R7）。验证：条目编号与本计划一致。
2. 契约与存储：`contracts/dashboard.ts`、`dashboard-wire.ts`、`main/dashboard-store.ts`、`tests/dashboard-store.test.ts`。验证：新测试先失败后通过；`npm run typecheck`。
3. 主进程与 preload：`dashboard-host.ts`、`app.ts` 注册、`client/dashboard-client.ts`、`preload/index.ts`、`contracts/desktop.ts`。验证：`npm run typecheck`、`npm run test:contracts`。
4. 导出并参数化项目卡片组件（`interactive`）。验证：“全部项目”页在 Mock 预览里与改动前一致。
5. 看板页骨架：路由、导航项、网格、空状态、卡片外框（尺寸 / 前移 / 后移 / 删除）。验证：Mock 预览里增删、移动、改尺寸后刷新页面，布局保留。
6. 添加卡片对话框与注册表；实现四种卡片。验证：四种卡片各添加一张，内容与对应页面一致；指向已归档项目时显示“内容已不存在”。
7. 回填 ai-wiki 与 `WALKTHROUGH.md`（影响范围、回归点、自测清单）。

### M2：编辑体验（已完成）

1. 原生拖放调整顺序，保留按钮方式作为键盘可用的途径。
2. 卡片菜单里切换只读 / 可操作。
3. 各卡片的小尺寸版本打磨（`1×1` 只显示摘要，例如“3 个服务运行中”）。
4. 只对可见卡片做状态检查。
5. 验证：Mock 预览里拖放、切换只读、三种窗口宽度；回填文档。

### M3：Docker 卡片（已完成）

1. 用 Context7 查证 docker CLI；写 DASH-R8 的细化条目并请用户确认。
2. 契约、主进程执行与解析、卡片、测试。
3. 验证方式届时补充。

## Progress Checklist

### M1（已完成）

- [x] `docs/modules/dashboard.md`
- [x] 布局契约、存储与测试
- [x] 主进程 host、client、preload
- [x] 项目卡片组件导出并支持 `interactive`
- [x] 看板页骨架（路由、导航、网格、卡片外框）
- [x] 添加卡片对话框与注册表
- [x] 四种卡片：项目、项目服务、项目 env、今日待办
- [x] typecheck、相关测试、Mock 预览
- [x] ai-wiki 与 WALKTHROUGH

### M2（已完成）

- [x] 拖放排序
- [x] 只读 / 可操作切换
- [x] 一行高卡片的紧凑排版（原“小尺寸版本”）
- [x] 只检查可见卡片
- [x] 验证与文档（真实鼠标拖放未能在预览里验证，见 WALKTHROUGH）

### M3（已完成）

- [x] docker CLI 查证与需求确认
- [x] 契约、主进程、卡片、测试
- [x] 验证与文档

## Validation

- `npm run typecheck`、`npm run test:contracts`、`npm run test:core`（可直接运行）。
- 界面：在临时目录用共享 Mock 打包渲染端，在内置浏览器里验证，不启动真实应用。`dashboard` 和 `dock` 一样不在共享 Mock 的 `WorkspaceClient` 里，预览脚手架里用内存实现顶替。
- `npm run build`、smoke、桌面测试需要用户授权，默认不跑，列入建议自测。
- 真实应用里的验证由用户重启后进行，自测清单写入 `WALKTHROUGH.md`。

## 风险 & 回滚

- **状态检查变多**：看板上服务卡片多时，端口探测和状态命令随之增多。M1 依赖主进程按项目去重，M2 再限制到可见卡片。
- **组件两处使用**：项目卡片组件同时服务“全部项目”页和看板，改动可能互相影响；M1 第 4 步专门回归“全部项目”页。
- **固定行高与内容不匹配**：内容多的卡片在小尺寸下需要内部滚动，观感可能不好；M2 的小尺寸版本用来缓解，必要时调整档位。
- **布局文件损坏**：读失败时显示空看板并在控制台记录，不覆盖原文件，直到用户下一次修改布局。
- **回滚**：功能是新增的页面和接口，回滚时删除导航项即可停用；`dashboard.json` 留在本机不影响其他功能。没有数据库变更。

## 待确认问题

1. 导航位置与快捷键。推荐：放在“今日”下面，快捷键用 ⌘6，其余 ⌘1～⌘5 不变。理由：看板和今日一样是“打开就看”的页面，位置靠前；但不挪动已有快捷键，避免改掉肌肉记忆。
2. 今日待办卡片的内容。推荐：今天要处理的任务加已过期任务，可勾选完成，不含日程和里程碑。理由：日程和里程碑以后可以各做一张卡片，单张卡片保持单一用途。
3. 项目 env 卡片的粒度。推荐：一张卡片对应项目下的全部 env 文件，而不是单个文件。理由：和“全部项目”卡片里的 env 区块一致，添加时少选一步；只想看某个文件的需求出现后再加配置项。

## Decision Log

- 2026-11-13：创建计划。看板为新页面，不替换今日页和项目页；布局存 `userData/dashboard.json`，不进数据库；固定网格加尺寸档位，不做自由缩放；分 M1（骨架加四种卡片）、M2（拖放、只读切换、小尺寸）、M3（Docker）。原因：M1 不需要新依赖和新外部能力，可以尽早用起来，再根据使用情况决定 M2 的细节。
- 2026-11-13：用户确认三个待确认问题都按推荐方案：导航放在“今日”下面、快捷键 ⌘6；今日待办卡片只含今天和已过期的任务；项目 env 卡片显示项目下全部 env 文件。
- 2026-11-13：M1 实施时简化了布局接口：去掉 `expectedRevision` 和变更广播，`setLayout` 直接整体替换。原因：只有主窗口显示看板，没有第二个写入方；主进程内写入已串行。以后边缘面板等其他窗口也要显示看板时再加。
- 2026-11-13：卡片的配置字段直接放在卡片对象上（如 `projectId`），没有再包一层 `config`；注册表和卡片内容合在 `src/renderer/dashboard/cards.tsx` 一个文件里。原因：四种卡片的配置都很小，分层和分文件没有带来好处。
- 2026-11-13：`dashboard` 没有加进共享 Mock 的 `WorkspaceClient`，沿用 `dock` 的先例；预览脚手架里用内存实现。
- 2026-11-13：M2 的“小尺寸摘要版本”改为“一行高卡片的紧凑排版”（DASH-R9）。原因：摘要（如“3 个服务运行中”）会丢掉是哪一个服务的信息，而紧凑排版在同样高度里能放下约四个服务并保留启停按钮。
- 2026-11-13：拖放只能从卡片标题栏开始，放到另一张卡片上即占据它的位置。原因：卡片内部有按钮、可选文字和滚动区域，整张卡片可拖会互相干扰。
- 2026-11-13：M3 需求由用户确认：允许启动 / 停止 / 重启，不需要确认；显示范围三种都要（全部、按 compose 项目、手动勾选）。
- 2026-11-13：M3 用 `execFile('docker', [...])` 直接执行，不经过 shell，也不复用服务的运行器；只借用登录 shell 的环境变量来找到 `docker`。原因：参数固定，不需要 shell 语法，也就没有注入面。
- 2026-11-13：Docker 状态由卡片每 5 秒轮询（仅在屏幕内），主进程对 2 秒内的重复查询复用同一次结果；没有做成主进程推送。原因：`docker ps` 很轻，轮询比订阅 `docker events` 简单得多。
- 2026-11-13：手动勾选按容器名存储而不是 ID。原因：容器重建后 ID 会变，名字通常不变。
- 2026-11-13：用户反馈“小 / 宽 / 高 / 大 / 整行”的尺寸设计过于抽象，并希望不同类型有专门的排版、解决高度问题。经确认改为：尺寸固定为小（1×1）、中（2×1）、大（2×2）三种，所有类型都支持；每种类型为每个尺寸单独排版；卡片不再内部滚动，放不下时显示“还有 N 项”。尺寸选择从下拉改为画出形状的三个按钮。存储值改为 `s` / `m` / `l`，读取时把旧值映射过来（`1x1`→`s`，`2x1`→`m`，其余→`l`）。
- 2026-11-13：用户不喜欢卡片悬停时出现的一排工具按钮（三个尺寸、只读、前移、后移、删除）。改为悬停只显示一个设置按钮，点击打开卡片设置弹框，尺寸、位置、只读、删除都在弹框里，每项改动立即保存。拖动标题栏排序不变。
- 2026-11-13：用户认为小号项目卡片的核心应是服务。改为列出最多三个服务并带启停按钮，未完成任务数缩成一行；没有服务的项目保留数字排版。
- 2026-11-13：用户指出添加时有配置项的卡片应当能在设置弹框里修改。设置弹框加入项目选择和 Docker 范围选择，与添加对话框共用同一套表单组件。
