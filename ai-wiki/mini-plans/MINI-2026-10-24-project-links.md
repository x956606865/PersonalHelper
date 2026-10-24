# MINI-2026-10-24-project-links：项目的链接与信息、边缘面板分标签

## 目标（Goals）

- 项目可以保存 Jira、官网等常用链接，以及工单前缀之类的短文字，之后一点就打开或复制。
- 边缘面板的速览内容变多后不显得乱：分成“待办 / 服务 / 链接”三个标签。

## 背景与决策（用户确认）

- 内容：链接和文字两类。文字点击复制，以明文保存，界面提示不要放密码或密钥。
- 项目页：不新增标签页，也不放在顶部；放在“概览”下方单独一块。用户只说了“下方”，我选择放在概览的里程碑、说明和最近文档下面。
- 边缘面板：“待办 / 服务 / 链接”。env 并入“服务”；主目录改为标题行的文件夹按钮；没有内容的标签隐藏；每个项目记住上次的标签。
- 存储：`projects` 表新增 JSON 列（和服务的 `env_json` 一样），整表保存，用项目修订检查冲突。条目少、总是作为一个列表编辑，不需要子表。
- 需求：[PROJECT-R41、R42](../../docs/modules/projects.md)。

## 影响范围（Files/Modules）

- 核心与契约
  - `src/core/schema/0018-project-links.sql`：`projects.links_json`，CHECK 为 JSON 数组。注册在 `task-migrations.ts`。
  - `src/contracts/organization.ts`（Organization 0.4.0）：`projectLinkSchema`、`projectLinkItemsSchema`、`projectLinksSchema`、`setProjectLinksSchema`、`PROJECT_LINK_LIMITS`、`newProjectLinkId`；`ProjectsClient` 新增 `getLinks`、`setLinks`。
  - `src/contracts/organization-wire.ts`：`projects.getLinks`、`projects.setLinks` 的操作名、通道、输入和输出。主进程按操作列表统一注册 IPC，不用改 `app.ts`。
  - `src/core/task-store.ts`：`readProjectLinks`、`storeProjectLinks`；`src/core/tasks-worker.ts` 增加两个分支。
  - `src/client/organization-client.ts`：两个方法；`getLinks` 失败时按读取处理（`CORE_UNAVAILABLE`），不报“结果未知”。
  - `src/mocks/workspace.ts`：`initialProjectLinks` 选项和两个方法。
- 界面
  - `src/renderer/pages/project-links.tsx`（新增）：`ProjectLinksSection`、编辑对话框，以及给边缘面板复用的 `useProjectLinks`、`useLinkActions`、`linkLabel`。
  - `src/renderer/pages/projects.tsx`：概览底部挂上区块。
  - `src/renderer/dock/dock-card.tsx`
    - `DockCard` 统一读取服务、env 目标、链接和概览，决定显示哪些标签。
    - `TaskSection`、`ServiceSection`、`EnvSection` 改为接收数据。
    - 新增 `LinkSection` 和 `DockDirectoryButton`，删除 `DirectorySection`。
  - `src/renderer/dock/dock-app.tsx`：标题行加文件夹按钮。
  - `src/renderer/app.css`、`src/renderer/dock/dock.css`：区块、对话框和标签栏的样式。
- 测试
  - 新增 `tests/project-links-schema.test.ts`，已加入 `test:task-schema`。
  - `tests/organization.test.ts`：Mock 和 SQLite 共用一个用例，覆盖保存、读取、无变化不改修订、修订冲突、拒绝 `javascript:`。
  - schema 版本断言 17→18；`service-background-schema` 改为只迁移到 17。
- 文档：`docs/modules/projects.md`（R41、R42），`docs/engineering/feature-index.md`，`docs/engineering/features/project-links.md`。

## Checklist

- [x] schema 18、契约、存储、Worker、客户端、Mock
- [x] 概览区块和编辑对话框
- [x] 边缘面板分标签、主目录移到标题行
- [x] 测试和文档
- [x] typecheck、build、共享 Mock 预览（主窗口和 dock）
- [x] 用户运行测试：`test:task-schema`、`test:core`、`test:contracts`、`test:desktop`（2026-10-24 用户确认通过）
- [ ] 用户在应用内验收（尤其是边缘面板里复制文字）

## Validation

已执行：
- `npx tsc --noEmit`、`npm run build` 通过。
- 内置浏览器、共享 Mock 中验证：
  - 主窗口：概览底部显示 5 条（链接、文字、mailto），网址去掉协议显示。
  - 编辑对话框：新增 `github.com/reipanel/app` 后保存为 `https://github.com/reipanel/app`，`localhost:5173/admin` 保存为 `https://localhost:5173/admin`（只有带 `://` 或 `mailto:` 的才算已写协议，所以 `localhost:` 不会被当成协议）；空内容提示“内容不能为空。”；上移、删除后顺序正确；连续两次打开并保存都没有冲突。
  - dock 模式（预览脚手架用 `?dock` 切换 `windowKind`）：
    - 固定后显示“待办 3 / 服务 / 链接”。“服务”里有服务和 env 两组，“链接”里有 5 条。
    - 标题行有文件夹和收起按钮。
    - 选中“链接”后刷新页面，仍停在“链接”。
    - 没有服务、env 和链接的项目不显示标签栏。
  - 控制台没有错误。

未执行：
- 所有涉及 SQLite 的测试（会创建或迁移数据库，由用户运行）。
- 真实应用里的打开链接和复制文字。

## Implementation Log

**Impact analysis**：数据库升级到 schema 18，`projects` 多一列，现有数据不变。`Project` 对象结构不变，现有读取、列表和投影不受影响。保存链接会增加项目修订，所以链接对话框打开期间如果项目被改名、归档或改主目录，保存会提示冲突，需要重新打开。边缘面板卡片结构变化最大：原来竖向排列的四栏改成标签。

**Regression risks**
- 边缘面板是不抢焦点的浮动窗口，`navigator.clipboard.writeText` 可能因为窗口没有焦点而失败（会提示“没有复制成功”）。如果真实应用里失败，需要改为通过主进程的 Electron `clipboard` 复制。
- 链接对话框和改名用同一个项目修订：两处同时编辑时，后保存的一方会遇到冲突。
- 边缘面板的服务端口检查原来在卡片显示期间一直进行，现在只在“服务”标签打开时进行；标记上的红点不依赖端口检查，不受影响。
- 边缘面板的“待办”标签不再显示“待办”标题，总数移到了标签上。
- 预览（悬停）状态下标签可以切换，但点击卡片仍会固定，和原来一样。

**Test checklist（建议自测）**
1. 运行 `npm run test:task-schema`、`npm run test:core`、`npm run test:contracts`、`npm run test:desktop`（schema 断言已改为 18）。
2. `npm run start`（数据库升级到 schema 18），在项目概览底部添加 Jira 链接、一个不带 `https://` 的网址、一条文字，保存后检查显示和顺序。
3. 点击链接，确认用默认浏览器打开；点击文字，确认提示已复制并能粘贴。
4. 把项目固定到边缘，确认标签“待办 / 服务 / 链接”。在“链接”里点击链接和文字，重点确认复制能否成功。
5. 切到“链接”后收起，再打开同一个项目，确认仍停在“链接”。没有服务和链接的项目只显示待办。
6. 标题行的文件夹按钮能在 Finder 中打开主目录；把主目录改名后按钮变灰并提示不存在。
