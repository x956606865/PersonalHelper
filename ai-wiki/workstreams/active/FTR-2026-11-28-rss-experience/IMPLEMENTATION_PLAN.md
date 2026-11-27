# 通用 RSS 阅读器体验深化（M1–M3）

- Workstream ID：`FTR-2026-11-28-rss-experience`
- 创建日期：2026-11-28
- 状态：M1–M3 已完成，待归档

## 背景

上一阶段 Workstream（`FTR-2026-11-27-rss-reader`）已完成通用离线 RSS/Atom 阅读器的订阅分组、OPML 导入导出、4 路并发与自动刷新、全文搜索/收藏、跨网段重定向防护以及 `parse5` 安全富文本与受控配图阅读。但将其作为桌面日常主力阅读器连续使用时，仍存在三方面明显摩擦：

1. **阅读流连贯性与列表/侧栏交互不足**：当前 `src/renderer/pages/rss.tsx` 采用「列表与正文二选一卸载替换」的两栏模式，点开文章后看不到列表且返回会丢失滚动位置；侧栏对刷新失败（`feed.error`）的源缺少直观异常标记，不支持右键菜单管理订阅/分组，一级分组行与无分组行的前置槽位也未对齐；列表项缺少正文摘要预览与单条快捷操作。
2. **源格式覆盖与「摘要型订阅源」阅读割裂**：`src/main/rss-feed.ts` 仅支持输入精确的 RSS/Atom XML 地址，不支持直接粘贴博客主页自动发现订阅源，也不支持现代站点常用的 JSON Feed 1.1；遇到只输出两三句摘要的源时必须跳出到外部浏览器阅读。
3. **离线配图与后台刷新开销**：`reipanel-asset://rss-image` 每次打开文章都实时联网请求，断网时文字可读但配图加载失败；后台定时刷新尚未携带 `ETag` / `Last-Modified` 条件请求头，且高频聚合源缺少关键词静音自动已读能力。

根据用户确认，本轮按 **M1 → M2 → M3** 依次推进，**明确排除键盘快捷键功能**，继续聚焦桌面鼠标/触控阅读体验与离线可靠性。

## 目标（Goals）

1. **M1（阅读流与交互效率升级，不含快捷键）**：
   - 宽屏（窗口总宽 `>= 1240px`，即扣除左侧主导航后 RSS 工作区宽度 `>= 1000px`）支持「订阅源 · 文章列表 · 正文阅读」三栏分屏同屏阅读，窄屏（`< 1240px`）自动回退两栏并通过保活 + `scrollTop` 恢复保留列表滚动位置；阅读器工具栏补齐「上一篇 / 下一篇」切换按钮。
   - 侧栏统一一级条目（全部文章、分组行、未分组订阅源）前置图标槽位对齐，为刷新报错的订阅源/分组展示醒目异常状态图标，并基于原生 Popover API 补齐订阅源与分组的右键菜单及 `...` 操作菜单（含刷新、全部已读、编辑、复制地址、重命名分组、取消分组、移除）。
   - 文章列表项补充最多 2 行纯文本摘要预览，并提供单条快捷操作与右键菜单（切换已读/未读、收藏/取消收藏、打开原文）。
2. **M2（源兼容性与「摘要型订阅源」全文提取）**：
   - 支持 JSON Feed 1.1（`application/feed+json`）订阅解析与附件映射。
   - 添加订阅支持主页自动发现（Feed Autodiscovery）：输入博客/网站主页 HTML 地址时，自动扫描 `<head>` 内 `<link rel="alternate">` 探测并绑定真实 RSS / Atom / JSON Feed 地址。
   - 阅读页支持按需「提取全文 / 切回源内容」，并允许在订阅源设置中开启「默认提取原文全文」；主进程复用 `fetchSafe` 与 `parse5` 抽取 `<article>` / `<main>` 正文清洗为安全 `RssDoc` 并独立落盘缓存，不放宽渲染层 CSP。
3. **M3（真离线配图缓存、HTTP 条件刷新与静音词过滤）**：
   - 新增本地光栅配图磁盘缓存（`userData/rss-images/`，默认上限 200 MB、LRU 自动淘汰，支持在阅读设置中查看占用与一键清空），断网离线时仍可正常展示已缓存配图。
   - 订阅刷新支持 `ETag` / `Last-Modified` 条件请求与 `304 Not Modified` 快速跳过，减少后台定时刷新的带宽与重复解析写库。
   - 支持配置关键词静音列表（`muteKeywords`），新文章首次入库命中标题或正文关键词时自动标为已读。

## 非目标（Non-goals）

- **不实现键盘快捷键**：按用户明确指示，不做 `j/k/m/s` 等阅读快捷键绑定。
- **不做跨模块联动**：不做文章转 Todo 待办、不做项目文档摘录、不在看板或今日页新增卡片、不接入 AI 摘要或翻译。
- **不做数据库 schema 迁移**：保持 `rss.sqlite` 现有 `feeds` 与 `articles` 两张表结构完全不变，不执行任何 `ALTER TABLE`；扩展元数据、全文缓存、HTTP 协商头与图片缓存均存放在 `userData` 下的独立 JSON 文件与缓存目录。
- **不引入新第三方依赖**：完全复用已安装的 `parse5`（8.1.1）、`@xmldom/xmldom`（0.9.12）、`better-sqlite3`（13.0.3）、`zod`（4.6.7）及 Node 内置 `crypto` / `fs/promises`。
- **不引入内置 Webview 或放宽 CSP**：保持 `connect-src 'none'` 与 `style-src 'self'`。

## 影响范围

### 新增文件

- `src/main/rss-readability.ts`（M2）：基于 `parse5.parse` 的主页 `<link rel="alternate">` 自动发现与网页主要正文（`<article>` / `<main>` / 高密度文本块）提取纯函数。
- `src/main/rss-image-cache.ts`（M3）：`userData/rss-images/` 光栅图片磁盘缓存、LRU 容量控制、缓存统计与清理。
- `src/renderer/pages/rss-menus.tsx`（M1）：复用原生 Popover API 与 macOS `contextmenu` 防闪退处理的订阅源、分组与文章行菜单组件。
- `tests/rss-layout-alignment.test.tsx`（M1）：侧栏前置槽位对齐、异常标记与列表摘要渲染组件单测。
- `tests/rss-readability.test.ts`（M2）：JSON Feed 1.1、HTML Feed 自动发现及网页正文抽取单测。
- `tests/rss-image-cache.test.ts`（M3）：图片磁盘缓存读写、离线命中、容量淘汰与一键清空单测。

### 修改文件

- `docs/modules/rss.md`：在 M1、M2、M3 启动时依次补齐需求编号（`RSS-R41` 起）。
- `src/contracts/rss.ts`：扩展 `RssItem`（`snippet`、`link`）、`RssFeed` / `RssFeedMetaInput`（`fetchFullText`）、`RssArticle`（`fullDoc` / 全文状态）、分组管理（`renameFolder`）、全文抓取（`fetchFullArticle`）与图片缓存统计/清理、静音词配置类型。
- `src/preload/index.ts`：透传新增的 `rss:*` IPC 通道。
- `src/main/rss-settings.ts`：扩展 `rss-settings.json`（支持 `feeds[id].fetchFullText`、`muteKeywords`、`renameFolder` 批量更新），并维护轻量 HTTP 条件缓存（`rss-http-cache.json`）。
- `src/main/rss-net.ts`（M2/M3）：扩展 `fetchSafe` 支持条件请求头（`If-None-Match` / `If-Modified-Since`）、`304 Not Modified` 响应及响应头 `etag` / `lastModified` 提取。
- `src/main/rss-feed.ts`（M2）：新增 JSON Feed 1.1 解析与 HTML 主页订阅源自动发现。
- `src/main/rss.ts`：整合列表摘要生成、分组重命名/解散、M2 全文抽取与 `userData/rss-fulltext/` 缓存、M3 图片磁盘缓存接入、304 条件刷新及入库静音词自动已读。
- `src/renderer/pages/rss.tsx`、`src/renderer/pages/rss-dialogs.tsx`、`src/renderer/pages/rss.css`：M1 宽屏三栏分屏、上下篇导航、侧栏对齐/报错提示/右键菜单、列表摘要与单行操作；M2 全文提取切换与源默认开关；M3 静音词设置与图片缓存管理。
- `scripts/test-contracts.mjs`：挂入新增单测文件。
- `scripts/rss-reader-smoke.mjs`：随各阶段扩展针对性打包版 E2E 验证与多尺寸真实界面截图输出。
- `ai-wiki/`：同步更新 `INDEX.md`、`project-capabilities.md` 及本 workstream 进度与 `WALKTHROUGH.md`。

## 实施步骤（Implementation Steps）

### M1：阅读流与交互效率升级（已完成）

1. **补充需求条目**：在 `docs/modules/rss.md` 新增 M1 需求条目（三栏分屏与上下篇切换、侧栏异常可见性与分组/源右键管理、列表摘要与单条快捷操作）。
   - 验证：需求编号连续且无快捷键相关冗余条目。
2. **契约与后端分组/摘要能力（测试先行）**：
   - 在 `tests/rss-settings.test.ts` 与 `tests/rss-service.test.ts` 先补充 `renameFolder`（重命名分组、合并到已有分组、传空取消分组）及 `list()` 返回单行纯文本 `snippet` 与安全 `link` 的失败用例；
   - 更新 `src/contracts/rss.ts`、`src/preload/index.ts`、`src/main/rss-settings.ts` 与 `src/main/rss.ts` 使测试转绿。
   - 验证：`./node_modules/.bin/tsc --noEmit && node scripts/test-contracts.mjs` 通过。
3. **前端三栏分屏、侧栏对齐/异常提示/右键菜单与列表快捷操作（测试先行）**：
   - 新增 `tests/rss-layout-alignment.test.tsx`（校验侧栏分组行与未分组订阅源前置槽位结构一致、报错源渲染异常标记、列表项渲染摘要与快捷操作按钮且无内联违规样式）；
   - 实现 `src/renderer/pages/rss-menus.tsx`，升级 `rss.tsx`、`rss-dialogs.tsx`（含重命名分组弹框）与 `rss.css`：
     - 基于 `useSyncExternalStore` + `matchMedia('(min-width: 1120px)')` 切换宽屏三栏同屏与窄屏两栏保活（用 `hidden` 保持列表滚动位置）；
     - 阅读栏顶部增加「上一篇 / 下一篇」切换按钮；
     - 侧栏与文章列表全面支持右键菜单与行尾操作按钮，严格遵守 `AGENTS.md`（全项目禁任何单边色条，采用整项底色、字重与完整焦点轮廓）。
   - 验证：`./node_modules/.bin/tsc --noEmit && node scripts/test-contracts.mjs` 通过。
4. **M1 打包与针对性 E2E + 截图核验**：
   - 执行构建与打包，扩展 `scripts/rss-reader-smoke.mjs` 覆盖宽屏（`1360px`）三栏同屏阅读、上下篇切换、窄屏回退滚动保持、侧栏报错图标、订阅/分组右键菜单重命名与列表单行标未读/收藏，输出真实截图并逐张检视排版、对齐与焦点轮廓。
   - 更新本计划 M1 Progress Checklist。

### M2：源兼容性与「摘要型订阅源」全文提取（已完成）

1. **补充需求条目**：在 `docs/modules/rss.md` 新增 JSON Feed 1.1、主页自动发现与按需安全全文提取需求条目。
2. **JSON Feed、自动发现与网页正文提取纯函数（测试先行）**：
   - 编写 `tests/rss-readability.test.ts` 与扩展 `tests/rss-feed.test.ts`（覆盖 JSON Feed 1.0/1.1、HTML `<link rel="alternate">` 相对地址发现、`<article>`/`<main>` 正文抽取与导航/脚本噪音剔除）；
   - 实现 `src/main/rss-readability.ts` 并接入 `src/main/rss-feed.ts`。
   - 验证：`./node_modules/.bin/tsc --noEmit && node scripts/test-contracts.mjs` 通过。
3. **主进程全文缓存与阅读器交互接入**：
   - 在 `rss-settings.ts`、`rss.ts`、`contracts/rss.ts`、`preload/index.ts` 增加源级 `fetchFullText` 偏好、`rss.fetchFullArticle(id)` 与 `userData/rss-fulltext/<articleId>.json` 缓存读写（同步将全文配图纳入 `reipanel-asset://rss-image` 白名单，删除源/清理旧文时联动删除全文缓存文件）；
   - 在 `rss.tsx` 与 `rss-dialogs.tsx` 增加「提取全文 / 显示源内容」切换与订阅源「默认提取原文全文」开关。
   - 验证：补充 `tests/rss-service.test.ts` 集成单测并跑通 `test:contracts`。
4. **M2 打包与针对性 E2E + 截图核验**：
   - 在 `scripts/rss-reader-smoke.mjs` 本地测试服务新增主页自动发现路由、JSON Feed 路由与摘要文章原文页路由，实测添加博客主页自动成源、JSON Feed 阅读与一键提取全文（含全文内配图代理显示），输出并检视截图，回填 M2 进度。

### M3：真离线配图缓存、HTTP 条件刷新与静音词过滤（已完成）

1. **补充需求条目**：在 `docs/modules/rss.md` 新增本地配图磁盘缓存、HTTP 条件刷新（304）与关键词静音自动已读需求条目。
2. **配图磁盘缓存与条件请求层（测试先行）**：
   - 编写 `tests/rss-image-cache.test.ts` 并扩展 `tests/rss-net.test.ts`、`tests/rss-service.test.ts`（覆盖图片落盘命中、断网离线读取、超过容量上限按 LRU 淘汰、一键清空缓存、`ETag`/`Last-Modified` 命中 304 跳过解析、入库命中 `muteKeywords` 自动标已读且不改写既有文章状态）；
   - 实现 `src/main/rss-image-cache.ts`，扩展 `src/main/rss-net.ts`、`src/main/rss-settings.ts` 与 `src/main/rss.ts`。
   - 验证：`./node_modules/.bin/tsc --noEmit && node scripts/test-contracts.mjs` 通过。
3. **阅读设置界面扩展**：
   - 在 `src/renderer/pages/rss-dialogs.tsx`（「RSS 阅读设置」）增加「关键词静音过滤」编辑区与「离线图片缓存占用展示 + 清空缓存」操作按钮。
   - 验证：`./node_modules/.bin/tsc --noEmit && node scripts/test-contracts.mjs && node scripts/test-core.mjs` 通过。
4. **M3 打包、全链路 E2E + 截图验收与 WALKTHROUGH 收尾**：
   - 扩展 `scripts/rss-reader-smoke.mjs` 验证上游源关闭后已读过的文章配图仍可离线渲染、304 条件请求生效及静音词自动已读与设置界面展示，输出并逐项检查截图；
   - 更新 `ai-wiki/project-capabilities.md`、`ai-wiki/INDEX.md`，生成中文 `WALKTHROUGH.md`。

## Progress Checklist

### M1：阅读流与交互效率升级（已完成）
- [x] `docs/modules/rss.md` 补充 M1 需求条目（`RSS-R41`～`RSS-R43`）
- [x] 契约与后端支持 `renameFolder` 及列表项 `snippet` / `link` 字段（含单测）
- [x] 宽屏三栏分屏与窄屏滚动保活、阅读器「上一篇 / 下一篇」切换
- [x] 侧栏前置槽位对齐、刷新报错图标提示、订阅源/分组与文章行右键菜单及快捷操作（含组件单测）
- [x] M1 构建打包、针对性 E2E 测试与多视口界面截图检验通过

### M2：源兼容性与「摘要型订阅源」全文提取（已完成）
- [x] `docs/modules/rss.md` 补充 M2 需求条目（`RSS-R44`～`RSS-R46`）
- [x] JSON Feed 1.1 解析、HTML 主页自动发现与 `rss-readability.ts` 正文提取纯函数（含单测）
- [x] 主进程 `rss-fulltext` 缓存、全文配图白名单代理、源级 `fetchFullText` 偏好与前端「提取全文」交互
- [x] M2 构建打包、针对性 E2E 测试与全文提取界面截图检验通过

### M3：真离线配图缓存、HTTP 条件刷新与静音词过滤（已完成）
- [x] `docs/modules/rss.md` 补充 M3 需求条目（`RSS-R47`～`RSS-R49`）
- [x] `rss-image-cache.ts` 本地光栅图片磁盘缓存与 LRU 淘汰（含离线命中单测）
- [x] `rss-net.ts` / `rss.ts` 支持 `ETag` / `Last-Modified` 304 条件刷新与 `muteKeywords` 入库自动已读
- [x] 阅读设置弹框接入静音词管理与图片缓存统计/清空按钮
- [x] M3 构建打包、全链路 E2E 与截图验收通过，输出中文 `WALKTHROUGH.md` 并同步 `ai-wiki`

## Validation

- **阶段内自动化单测与类型检查**：
  - `./node_modules/.bin/tsc --noEmit`
  - `node scripts/test-contracts.mjs`（覆盖全部契约、组件静态结构及 `tests/rss-*.test.ts`）
  - `node scripts/test-core.mjs`
- **构建、桌面打包与针对性 E2E + 截图核验（本项目常驻授权）**：
  - `node scripts/build.mjs && node scripts/package.mjs`
  - `node scripts/rss-reader-smoke.mjs`（输出宽屏三栏、窄屏两栏、右键菜单、全文提取及阅读设置真实截图至 `docs/plans/assets/rss-reader/`，每次阶段完成后逐张检视截图确认无遮挡、无截断、焦点轮廓完整且无任何单边色条）

## 风险 & 回滚

- **宽屏三栏在中等窗口宽度下拥挤风险**：将三栏断点定为窗口宽 `>= 1240px`（侧栏 `200px`～`250px` + 列表 `290px`～`375px` + 正文自适应），低于 `1240px` 自动切回两栏并用 `hidden` + `scrollTop` 保持列表 DOM 与滚动位置。
- **网页全文抽取误伤或结构差异风险**：不同网站 HTML 结构差异大。设计上将全文提取结果独立保存在 `userData/rss-fulltext/`，绝不覆盖 `rss.sqlite` 中的源原始内容，用户可随时一键切回「源内容」。
- **图片缓存膨胀风险**：限制单图 `<= 10 MiB`（仅非 SVG 光栅图）且总目录上限 `200 MB`，每次写入后按文件 `mtime` 执行 LRU 清理，并提供手动清空按钮。
- **回滚方案**：全程零 SQLite 表结构变更、零新增 npm 依赖。若需回退任意阶段，还原对应 `src/contracts/rss.ts`、`src/main/rss*.ts`、`src/renderer/pages/rss*` 代码并删除 `userData/rss-fulltext` 或 `userData/rss-images` 缓存目录即可，历史订阅与文章数据 100% 无损兼容。

## Decision Log

- **2026-11-28**：创建 Workstream `FTR-2026-11-28-rss-experience`，按 M1（三栏分屏、上下篇、侧栏报错与右键菜单、列表摘要与快捷操作）→ M2（JSON Feed 1.1、主页自动发现、按需提取全文）→ M3（离线配图缓存、HTTP 304 条件刷新、关键词静音）分阶段推进。
- **2026-11-28**：根据用户明确指示，将键盘快捷键从 M1 范围中移除，保持界面与交互简洁实用。
- **2026-11-28**：经 Context7 核对 React `useSyncExternalStore`、`parse5` v8.1.1（完整文档 `parse` 与片段 `parseFragment`）及 `zod` v4.6.7 用法，确认全部能力均可在零新增依赖、零数据库 schema 变更的前提下实现。
- **2026-11-28**：用户确认全部三项待定方案并启动 M1：1）宽屏三栏同屏 + 窄窗自动回退两栏并保持列表滚动位置（核查既有桌面布局后将窗口断点细化为 `>= 1240px`，确保扣除左侧约 `210px` 应用主导航后 RSS 三栏总宽不少于 `1000px`，同时保持 `1120px` 窄窗两栏行为与既有 smoke 流程兼容，并搭配 `scrollTop` 引用在 `display: none` 切换时恢复滚动位置）；2）提取全文独立缓存于 `userData/rss-fulltext/` 并支持与源内容随时切换及源级默认开关；3）离线配图缓存上限 `200 MB`（LRU 淘汰 + 一键清空），静音词命中新入库文章自动标为已读。
