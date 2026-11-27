# 通用 RSS 阅读器增强（M1–M2）

- Workstream ID：`FTR-2026-11-27-rss-reader`
- 创建日期：2026-11-27
- 状态：M1–M2 已完成，待归档

## 背景

通用离线 RSS/Atom 阅读器首版（`acbe255`、`e13b8bb`）已完成最小闭环：支持手动输入单个 URL 订阅、基于 `rss.sqlite` 离线缓存、按单源/未读筛选以及纯文本阅读。但在日常主力阅读场景下仍存在三方面短板：

1. **订阅迁移与日常效率不足**：只能逐条手动粘贴地址，缺少 OPML 导入/导出、订阅源重命名与分组整理；没有“一键全部标为已读”、文章收藏（星标）与本地搜索；刷新全部订阅由渲染端串行循环逐源调用，缺少主进程受控并发与启动/定时自动刷新。
2. **正文纯文本化损耗严重**：`src/main/rss-feed.ts` 的 `plainHtml()` 在入库阶段剥离了全部 HTML 结构，导致代码块、列表、标题层级、引用、表格、内嵌超链接与配图全部丢失，技术博客与图文源可读性受限。
3. **安全与缓存治理收尾**：代码审查报告（R-02、R-11）记录的公网订阅 30x 跨网段重定向探测防护及历史超期缓存自动清理尚未落地。

用户已确认按 **M1 → M2** 依次推进，**不包含 M3**（不做与 Todo 待办、项目文档、看板卡片及 AI 摘要的跨模块联动）。

## 目标（Goals）

1. **M1（高频订阅管理、后台刷新与安全收尾）**：
   - 支持 OPML 2.0 导入与导出（走主进程原生文件对话框，渲染端不传本机路径）。
   - 支持编辑订阅源显示名称与一级分组（文件夹），上游刷新不覆盖自定义名称；侧栏支持按分组浏览。
   - 将“全部/按组刷新”下沉至主进程受控并发执行（上限 4 路），并支持可配置的启动/定时自动刷新。
   - 支持一键“全部标为已读”（按当前视图范围）、文章“收藏（星标）”切换与筛选、本地标题与正文关键词搜索。
   - 补齐公网源跨网段 30x 重定向拦截（防 SSRF 探测本机回环/私网），并支持按保留天数自动清理已读且未收藏的超期旧文章。
2. **M2（应用内富文本与配图阅读体验）**：
   - 入库阶段保留经 `parse5` 白名单清洗后的安全富文本结构（段落、标题、列表、引用块、行内代码与代码块、表格、超链接、配图及 `<enclosure>` 附件信息），兼容既有纯文本缓存，且不影响 M1 全文检索准确性。
   - 阅读页采用 React 安全组件树渲染（不使用 `dangerouslySetInnerHTML`），内嵌链接经主进程校验后调用外部浏览器打开。
   - 在不放宽渲染进程 CSP（保持 `connect-src 'none'` 与 `img-src 'self' reipanel-asset: data:`）的前提下，通过 `reipanel-asset://rss-image/...` 受控代理加载文章配图，并提供“自动加载文章配图”开关。

## 非目标（Non-goals）

- **不做跨模块联动（原 M3 已明确排除）**：不做文章一键转 Todo 待办、不做摘录到项目文档/便利贴、不在看板（Dashboard）或今日页新增 RSS 卡片、不接入 AI 摘要/翻译。
- **不做数据库 schema 迁移**：不修改 `reipanel.sqlite`，也不对 `rss.sqlite` 执行任何 `ALTER TABLE` 或破坏性迁移；本地偏好、自定义源名称/分组与收藏标记统一保存在 `userData/rss-settings.json`（遵循 `conventions.md` 与全局数据库红线）。
- **不引入新第三方依赖**：复用项目已安装的 `@xmldom/xmldom`（0.9.12）、`parse5`（8.1.1）、`better-sqlite3`（13.0.3）与 `zod`（4.6.7）。
- **不做多端同步或第三方阅读器账号（Feedbin / FreshRSS / Inoreader）对接**。
- **不做内置网页浏览器（Webview 全文抓取）或音视频内嵌播放器**：`<enclosure>` 播客/附件仅展示信息并支持外部打开链接。

## 关键设计决定

1. **零数据库迁移存储分层**：
   - `rss.sqlite` 保持现有 `feeds(id, url, title, refreshed, error)` 与 `articles(id, feedId, sourceKey, title, body, link, published, received, read)` 表结构不变。
   - 新增 `src/main/rss-settings.ts`，复用 `src/main/json-file.ts`（临时文件原子替换 + `zod` 校验）读写 `userData/rss-settings.json`，记录：
     - `autoRefreshMinutes`（`0 | 15 | 30 | 60 | 180 | 360`，默认 `60`，`0` 表示仅手动）；
     - `retentionDays`（`0 | 30 | 90 | 180`，默认 `90`，仅清理已读且未收藏的超期缓存，`0` 表示不自动清理）；
     - `showImages`（布尔值，M2 配图自动显示开关，默认 `true`）；
     - `feeds: Record<feedId, { customTitle?: string; folder?: string }>`；
     - `starred: Record<articleId, number>`（记录收藏时间戳）。
   - 删除订阅源时，同步清理 `rss-settings.json` 中该源的元数据及其所属文章的收藏记录。
2. **跨网段重定向安全策略（R-02 收尾）**：
   - `downloadFeed`（及 M2 的图片代理）统一调用 `src/main/rss-net.ts` 的 `fetchSafe(url)`，设置 `redirect: 'manual'`，最多跟随 5 次 `301/302/303/307/308` 跳转。
   - 若初始请求地址本身是本机回环或内网地址（如 `scripts/rss-reader-smoke.mjs` 的 `127.0.0.1` 测试源，或用户本机自建 RSSHub），允许同属本机/内网访问；若初始请求地址为公网地址，则每跳校验目标协议（仅 `http:` / `https:`、禁带用户名密码）及 DNS 解析结果，严禁跳转至回环（`127.0.0.0/8`、`::1`）、未指定（`0.0.0.0`、`::`）、链路本地（`169.254.0.0/16`、`fe80::/10`）或私网（`10.0.0.0/8`、`172.16.0.0/12`、`192.168.0.0/16`、`fc00::/7`）地址。
3. **OPML 导入/导出的跨进程安全边界**：
   - 遵循 `conventions.md`，渲染端仅触发 `rss.importOpml()` / `rss.exportOpml()`，由主进程绑定当前主窗口调用 `dialog.showOpenDialog` / `dialog.showSaveDialog`（经 Context7 核对 Electron 44 `dialog` API）。
   - 使用 `@xmldom/xmldom` 解析 OPML `<body>` 下的 `<outline>`：存在有效 `xmlUrl` 的节点视为订阅源；外层不含 `xmlUrl` 但含子节点的 `<outline text|title="...">` 提取为一级 `folder` 分组名。已存在的规范化 URL 复用原订阅并补齐缺失的分组信息，新源后台并发拉取首包（单源拉取失败不阻断整体导入，记录在对应源的 `error` 字段以便界面查看和重试）。
4. **M2 富文本安全渲染与 CSP 兼容**：
   - 渲染层 `index.html` 的 CSP 严格限制了 `style-src 'self'`（禁内联 `style` 属性）、`connect-src 'none'`、`img-src 'self' reipanel-asset: data:`。
   - M2 在主进程用 `parse5.parseFragment` 将文章 HTML 清洗为白名单标签并解析相对链接（基于 Atom `xml:base` 或文章/源基准地址），剔除 `<script>`、`<style>`、`<iframe>`、`<svg>`、`<form>`、事件属性及 `style` 属性；通过 SQLite 自定义函数或纯文本提取保证搜索仅匹配可见正文文本。
   - 阅读器前端将安全结构映射为 React 元素渲染，外链点击统一走 `rss.openUrl(url)` 交主进程 `webUrl` 校验后 `shell.openExternal`。
   - 文章配图通过主进程 `reipanel-asset://rss-image/<articleId>?u=<encodedUrl>&token=<windowToken>`（仅允许该文章正文已登记的 `http/https` 图片 URL）代理读取，校验响应 `Content-Type` 为光栅图片（排除 `image/svg+xml`）、限制单图最大 10 MiB，并附带 `Content-Security-Policy: default-src 'none'; sandbox` 与 `X-Content-Type-Options: nosniff` 响应头。
5. **UI 视觉规范**：
   - 严格遵循根目录 `AGENTS.md`：侧栏选中项、分组头、筛选按钮、搜索框焦点及 M2 的 `blockquote` 引用块等**一律禁止使用任何单边色条**（包括 `border-left`、单侧内阴影或伪元素），统一采用整块底色、字重或完整四边边框/轮廓区分状态；横向滚动容器（如代码块、宽表格）同时声明 `overflow-x: auto; overflow-y: hidden` 避免入场动画闪烁竖向滚动条。

## 影响范围

### 新增文件

- `src/main/rss-net.ts`：HTTP/HTTPS URL 规范化、公网/私网地址分类、DNS 校验与手动重定向 `fetchSafe` 下载器。
- `src/main/rss-opml.ts`：OPML 2.0 XML 解析与序列化纯函数。
- `src/main/rss-settings.ts`：`userData/rss-settings.json` schema、读写、订阅元数据与收藏状态维护。
- `src/main/rss-html.ts`（M2）：基于 `parse5` 的富文本白名单清洗、相对链接/图片地址解析、纯文本摘要提取与结构化节点转换。
- `src/renderer/pages/rss-reader-body.tsx`（M2）：结构化富文本与受控配图 React 渲染组件。
- `tests/rss-net.test.ts`：跨网段重定向拦截、最大跳数、本机直连放行测试。
- `tests/rss-opml.test.ts`：OPML 导入（扁平/嵌套分组/非法地址忽略/重复去重）与导出往返测试。
- `tests/rss-feed.test.ts`：RSS 2.0 / RDF / Atom 1.0 解析、编码处理与 `<enclosure>` 提取测试。
- `tests/rss-html.test.ts`（M2）：HTML 白名单清洗、XSS 载荷剔除、`xml:base` 相对图片/链接解析、旧纯文本兼容测试。

### 修改文件

- `docs/modules/rss.md`：M1 与 M2 实施第一步分别补齐 `RSS-R33`～`RSS-R40` 需求条目。
- `src/contracts/rss.ts`：扩展订阅分组/自定义标题、收藏状态、列表查询参数（状态筛选、搜索词、分组/源范围）、批量操作、OPML 导入导出、阅读设置及富文本正文结构类型。
- `src/preload/index.ts`：透传新增的 `rss:*` IPC 方法。
- `src/main/rss-feed.ts`：接入 `rss-net.ts` 的安全下载器；M2 接入 `rss-html.ts` 保留安全富文本与附件信息。
- `src/main/rss.ts`：整合 `rss-settings.ts`、受控并发刷新池、定时自动刷新器、超期缓存清理、批量标为已读、收藏切换、全文检索、OPML 文件对话框及 M2 图片协议响应。
- `src/main/app.ts`：向 `registerRss` 传入获取触发窗口的校验返回以便挂载模态文件对话框；M2 在 `protocol.handle(ATTACHMENT_SCHEME, ...)` 中分发 `rss-image` 请求。
- `src/renderer/pages/rss.tsx`、`src/renderer/pages/rss.css`：M1 分组侧栏、搜索栏、收藏筛选、一键已读、编辑订阅/OPML/设置交互；M2 接入富文本与配图组件。
- `scripts/test-contracts.mjs`：将新增的 `tests/rss-*.test.ts` 纳入自动化单测执行列表。
- `ai-wiki/`：同步更新 `external-apis.md`、`project-capabilities.md`、`project-structure.md`、`INDEX.md` 及本 workstream 进度与 `WALKTHROUGH.md`。

## 实施步骤（Implementation Steps）

### M1：高频订阅管理、后台刷新与安全收尾（已完成）

1. **补充需求条目**：在 `docs/modules/rss.md` 写入 `RSS-R33`～`RSS-R37`（OPML 导入导出、自定义标题与分组、受控并发与自动刷新、全部已读/收藏/搜索、跨网段重定向拦截与缓存清理）。
   - 验证：条目编号连续且与本计划一致。
2. **安全网络层与 OPML 纯函数（测试先行）**：编写 `tests/rss-net.test.ts`、`tests/rss-opml.test.ts`、`tests/rss-feed.test.ts` 并挂入 `scripts/test-contracts.mjs`，确认先失败后实现 `src/main/rss-net.ts` 与 `src/main/rss-opml.ts`，并更新 `src/main/rss-feed.ts` 调用 `fetchSafe`。
   - 验证：`npm run typecheck && npm run test:contracts` 全绿。
3. **配置存储与跨进程契约扩展**：实现 `src/main/rss-settings.ts`（读写 `userData/rss-settings.json`），扩展 `src/contracts/rss.ts`、`src/preload/index.ts`、`src/main/rss.ts` 与 `src/main/app.ts`：
   - 支持订阅重命名与分组、删除源联动清理配置；
   - 支持按范围（全部 / 分组 / 单源）筛选、收藏筛选与关键词搜索；
   - 支持一键全部标为已读、单篇收藏切换；
   - 实现主进程 4 路并发刷新池、启动/定时自动刷新定时器（退出时清理）及超期已读非收藏文章自动清理；
   - 实现主进程原生文件对话框驱动的 OPML 导入与导出。
   - 验证：补充存储与并发刷新单测，`npm run typecheck && npm run test:contracts` 通过。
4. **M1 界面交互实现**：更新 `src/renderer/pages/rss.tsx` 与 `src/renderer/pages/rss.css`：
   - 侧栏支持分组折叠展示、未读计数汇总；
   - 列表头部增加搜索输入框、`全部 / 未读 / 收藏` 切换、一键“全部已读”、编辑当前订阅弹框；
   - 页面顶部增加“OPML 导入 / 导出”与“阅读设置（自动刷新间隔、缓存保留期）”入口；
   - 阅读页工具栏增加“收藏 / 取消收藏”按钮；
   - 核查 CSS 确保无任何单边色条且滚动区焦点轮廓完整显示。
   - 验证：`npm run typecheck && npm run test:contracts && npm run test:core` 通过。
5. **M1 进度回填与阶段确认**：勾选 M1 Progress Checklist，记录阶段实施结果，向用户汇报验证结果并确认进入 M2。

### M2：应用内富文本与配图阅读体验（已完成）

1. **补充需求条目**：在 `docs/modules/rss.md` 写入 `RSS-R38`～`RSS-R40`（安全富文本排版、外链与 `<enclosure>` 安全打开、CSP 兼容受控配图代理与开关）。
   - 验证：需求编号与代码注释引用一致。
2. **富文本白名单清洗与解析（测试先行）**：编写 `tests/rss-html.test.ts`（覆盖脚本/事件/`javascript:`/内联 `style` 剥离、`xml:base` 相对图片与链接转换、表格/代码块/列表/引用块结构、旧纯文本文章兼容、纯文本搜索提取），实现 `src/main/rss-html.ts` 并接入 `src/main/rss-feed.ts`（含 RSS `<enclosure>` 提取）。
   - 验证：`npm run typecheck && npm run test:contracts` 全绿。
3. **受控配图协议代理与外链安全打开**：
   - 在 `src/main/rss.ts` 与 `src/main/app.ts` 扩展 `reipanel-asset` 协议处理 `rss-image` 主机名请求：校验窗口 token、核对请求 URL 属于目标文章已提取的图片列表、复用 `fetchSafe` 拉取并限制非 SVG 图片类型与 10 MiB 大小上限；
   - 新增 `rss.openUrl` IPC 供正文内超链接与 `<enclosure>` 附件调用 `shell.openExternal`。
   - 验证：单测覆盖非法协议/未授权 URL/SVG 拦截与正常图片响应头，`npm run typecheck && npm run test:contracts` 通过。
4. **阅读器富文本视图与样式打磨**：实现 `src/renderer/pages/rss-reader-body.tsx` 并更新 `rss.tsx`、`rss.css`：
   - 渲染标题层级、段落、有序/无序列表、整块底色加全边框的 `blockquote`（禁单边色条）、带横向滚动防抖的代码块与表格、可点击外链（悬浮显示目标域名/地址）及 `<enclosure>` 附件卡片；
   - 配图支持按 `showImages` 设置自动渲染或显示“点击加载图片”占位按钮，加载失败显示静默降级提示。
   - 验证：`npm run typecheck && npm run test:contracts && npm run test:core` 通过。
5. **收尾文档与 WALKTHROUGH**：更新 `ai-wiki/` 相关文档，生成中文 `WALKTHROUGH.md`（汇总影响范围、回归风险、已执行测试及桌面/打包版自测清单）。

## Progress Checklist

### M1：高频订阅管理、后台刷新与安全收尾（已完成）

- [x] `docs/modules/rss.md` 补充 `RSS-R33`～`RSS-R37`
- [x] `rss-net.ts` 跨网段重定向防护、`rss-opml.ts` 解析序列化及对应单元测试
- [x] `rss-settings.ts` 本地 JSON 配置存储与契约/preload/主进程 IPC 扩展（分组、重命名、收藏、搜索、全部已读、并发与定时刷新、超期清理、OPML 对话框）
- [x] `rss.tsx` / `rss.css` 分组侧栏、搜索筛选、批量已读、收藏、编辑订阅与设置/OPML 界面
- [x] M1 `typecheck`、`test:contracts`、`test:core`（RSS 服务集成测试）验证通过并更新进度

#### M1 实施结果

- **影响范围（Impact analysis）**：
  - 需求：`docs/modules/rss.md` 新增 `RSS-R33`～`RSS-R37`。
  - 主进程与契约：新增 `src/main/rss-net.ts`（手动逐跳重定向与公网源防回环/内网探测）、`src/main/rss-opml.ts`（OPML 2.0 解析与导出）、`src/main/rss-settings.ts`（`userData/rss-settings.json` 原子读写与 4 路并发池）；重构 `src/main/rss.ts` 拆出可测试的 `createRssService`，接入并发刷新、启动/定时自动刷新、90 天已读非收藏清理、全文检索、收藏与批量已读；同步扩展 `src/contracts/rss.ts`、`src/preload/index.ts`、`src/main/app.ts`。`rss.sqlite` 表结构零变更。
  - 渲染层：新增 `src/renderer/pages/rss-dialogs.tsx`（添加订阅含自定义标题/分组、编辑订阅、阅读设置），升级 `src/renderer/pages/rss.tsx`、`src/renderer/pages/rss.css`（分组侧栏与折叠、收藏/未读筛选、搜索框、一键全部已读、OPML 导入导出），`src/renderer/components/icon.tsx` 新增 `star` 图标。
  - 测试：新增 `tests/rss-net.test.ts`、`tests/rss-opml.test.ts`、`tests/rss-feed.test.ts`、`tests/rss-settings.test.ts`、`tests/rss-service.test.ts`。
- **可能回归点（Regression risks）**：
  - `rss:list` 与 `rss:add` IPC 参数扩展为固定 4 参数和 2 参数，preload 对缺省参数自动补 `null`，保持旧渲染端调用签名（如 `scripts/rss-reader-smoke.mjs` 中的 `api.list(null, false, 60)`）完全兼容。
  - 启动自动刷新仅对距上次刷新或尝试已超过所选间隔（默认 60 分钟）的订阅发起请求，刚刷新的源重启应用不会产生多余网络请求，保持离线重开行为不变。
- **M1 自测清单（Test checklist）**：
  1. 在 RSS 页点击「导入 OPML」导入带文件夹的 `.opml` 文件，核对侧栏分组、未读汇总数及重复导入去重提示；点击「导出 OPML」验证文件生成。
  2. 选中某订阅源点击编辑图标，设置自定义显示名称与分组，点击「刷新」后确认自定义名称未被源标题覆盖。
  3. 测试顶部搜索框输入中英文标题或正文词、切换「全部 / 未读 / 收藏」筛选、在阅读页点击「收藏 / 取消收藏」，以及在分组或全部视图点击「全部标为已读」。
  4. 点击右上角齿轮「阅读设置」，切换自动刷新频率与缓存保留期并重开应用确认设置持久化。

### M2：应用内富文本与配图阅读体验（已完成）

- [x] `docs/modules/rss.md` 补充 `RSS-R38`～`RSS-R40`
- [x] `rss-html.ts` 富文本白名单清洗、相对地址解析、纯文本检索兼容及单元测试
- [x] `reipanel-asset://rss-image` 主进程受控图片代理与正文外链安全打开 IPC
- [x] `rss-reader-body.tsx` 与 `rss.css` 富文本排版、代码块/表格/引用块（无单边色条）与配图开关交互
- [x] M2 验证通过（含打包版 E2E Smoke 实测），输出中文 `WALKTHROUGH.md` 并同步 `ai-wiki/INDEX.md`

## Validation

- **可直接运行的自动化验证**（每步改动后执行）：
  - `npm run typecheck`
  - `npm run test:contracts`（含浏览器端 bundle 隔离检查及全部 `tests/rss-*.test.ts` 单测）
  - `npm run test:core`
- **需用户授权或手动执行的构建与桌面验收**（遵循全局安全规则，未获明确同意前不擅自执行全量 `build` / `package`）：
  - 经用户同意后可执行 `npm run build` 及更新后的 `node scripts/rss-reader-smoke.mjs` 做端到端回归；
  - 在 `WALKTHROUGH.md` 提供完整的手动验收清单（OPML 导入导出、分组重命名、搜索与收藏、断网阅读、富文本代码块/外链/配图展示）。

## 风险 & 回滚

- **公网/本机重定向误判风险**：若将所有本机地址一刀切拦截，会导致 `scripts/rss-reader-smoke.mjs`（使用 `127.0.0.1` 临时服务）或用户本机 RSSHub 无法订阅。设计上仅拦截“公网源 → 私网/回环地址”的跨网段降级跳转，直连本机源不受影响。
- **富文本升级后旧缓存兼容与搜索噪音**：M1 及首版已入库的 `articles.body` 为纯文本，M2 升级后需自动兼容纯文本段落渲染（无 HTML 标签时按段落切分），同时全文搜索通过剥离标签函数匹配可见文字，不因引入 HTML 标签产生误命中。
- **大量订阅同时刷新阻塞网络**：通过主进程固定 4 路并发池 + 单源 20 秒超时与 8 MiB 体积上限隔离，单个慢源或故障源不阻塞其余订阅刷新。
- **回滚方案**：本计划不改动任何 SQLite 表结构；新增偏好独立存放在 `userData/rss-settings.json`。如需回退，直接还原 `src/contracts/rss.ts`、`src/main/rss*.ts`、`src/renderer/pages/rss*` 即可，已有 `rss.sqlite` 数据完全兼容首版代码。

## Decision Log

- **2026-11-27**：创建 Workstream `FTR-2026-11-27-rss-reader`。根据用户指示，按 M1（订阅管理、OPML、自动刷新、搜索/收藏/批量已读、重定向安全）→ M2（富文本与配图阅读）依次推进，明确排除原提案中的 M3（跨模块转待办、项目文档摘录、看板卡片与 AI 摘要）。
- **2026-11-27**：为严格遵守“禁止擅自改动数据库 schema”规则及 `conventions.md` 约定，决定保持 `rss.sqlite` 现有两张表结构不变，将订阅自定义标题/分组、收藏标记与自动刷新/缓存保留期偏好存放在 `userData/rss-settings.json`。
- **2026-11-27**：用户确认三项待定细节并启动 M1：1）自定义标题/分组与收藏标记存 `userData/rss-settings.json`（零数据库 schema 变更）；2）默认开启启动检查 + 每 60 分钟自动刷新（可切换），缓存保留期默认 90 天（仅清理已读且未收藏超期旧文章）；3）M2 默认开启自动显示文章配图并保留设置开关。
