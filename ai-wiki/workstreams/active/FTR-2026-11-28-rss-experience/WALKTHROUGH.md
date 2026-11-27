# 通用 RSS 阅读器体验深化（M1–M3）验收说明

- Workstream ID：`FTR-2026-11-28-rss-experience`
- 完成日期：2026-11-28
- 关联需求：`docs/modules/rss.md`（`RSS-R41`～`RSS-R49`）

## 概述

### 用户视角
1. **M1 阅读流与列表/侧栏交互效率**：
   - 桌面宽屏（窗口宽度 `>= 1240px`）自动启用「订阅源 · 文章列表 · 正文阅读」三栏分屏同屏浏览，窄窗口自动回退两栏切换并保持文章列表滚动位置；阅读器工具栏提供「上一篇 / 下一篇」顺序翻篇（按用户要求不引入任何键盘快捷键）。
   - 侧栏「全部文章」、分组文件夹与未分组订阅源实现左侧图标与右侧未读计数的双边对齐；当订阅源刷新报错时在侧栏及折叠后的所属分组上显示醒目红色告警图标；支持右键上下文菜单与 `...` 操作菜单管理订阅源和分组（含重命名分组、合并分组与取消分组）。
   - 文章列表增加最多 2 行纯文本摘要预览，并提供单行快捷按钮与右键菜单（切换已读/未读、收藏/取消收藏、打开原文），无需点进正文即可整理列表。
2. **M2 源兼容与按需全文提取**：
   - 支持直接订阅 JSON Feed 1.0 / 1.1（`application/feed+json`）及媒体附件解析。
   - 「添加订阅」支持粘贴博客或网站主页地址，自动发现 `<head>` 内 `<link rel="alternate">` 订阅地址并去重绑定。
   - 阅读页顶部支持一键「提取全文」并在「显示全文 / 显示源内容」间即时切换，同时允许在新增或编辑订阅时勾选「默认提取原文全文」。
3. **M3 真离线配图缓存、HTTP 条件刷新与静音词过滤**：
   - 文章与全文提取中的光栅配图自动缓存至本地磁盘（上限 `200 MB`、按最近访问时间 LRU 自动淘汰），完全断网重启应用后依然可正常显示已缓存配图；阅读设置支持查看缓存统计与一键清空。
   - 刷新请求自动携带 `If-None-Match`（`ETag`）与 `If-Modified-Since`（`Last-Modified`），命中 `304 Not Modified` 时跳过解析与写库。
   - 阅读设置支持配置「关键词静音过滤」，新入库文章命中标题或正文关键词时自动标为已读（保留搜索可见性且不覆盖存量文章状态）。

### 系统视角
- **零数据库迁移、零新增依赖**：`rss.sqlite` 表结构未做任何修改；扩展配置保存在 `userData/rss-settings.json`，HTTP 条件校验头保存在 `userData/rss-http-cache.json`，提取的网页全文缓存在 `userData/rss-fulltext/<articleId>.json`，光栅图片单文件原子缓存在 `userData/rss-images/<sha256>.img`。
- **严格安全与 CSP 边界**：主页自动发现与网页全文抽取均继承初始订阅源的 `allowLocal` 网段边界（公网源严禁经自动发现或原文链接探测本机回环/私网地址）；渲染进程 CSP 维持 `connect-src 'none'; style-src 'self'` 不变；全界面严格遵守 `AGENTS.md`（无任何单边色条）。

## 关键决策

1. **排除键盘快捷键**：根据用户明确指示，专注打磨鼠标/触控三栏分屏、上下篇按钮、右键菜单与行内快捷操作，不绑定阅读快捷键。
2. **三栏分屏断点定为窗口宽 `>= 1240px`**：扣除工作台左侧约 `210px` 主导航栏后，确保 RSS 三栏总宽不少于 `1000px`、阅读栏工具条保持单行不折行；窄窗（如 `1120px`）回退两栏并通过 `hidden` 保活与 `scrollTop` 引用精确恢复列表滚动位置。
3. **独立全文缓存与随时回退**：网页提取正文落盘于 `userData/rss-fulltext/`，不覆盖 `articles.body`，并将提取到的图片合并纳入 `reipanel-asset://rss-image` 白名单索引，移除订阅或清理过期文章时联动删除对应全文文件。
4. **单文件原子光栅图片缓存与静音词仅作用于首次入库**：`rss-image-cache.ts` 将校验后的 MIME 与图片字节封装为单个 `.img` 文件原子替换并通过单调递增 `mtime` 实现确定性 LRU 淘汰；`muteKeywords` 仅在 `INSERT` 新文章时计算初始 `read` 值，`ON CONFLICT DO UPDATE` 不修改 `read` 列，确保不覆盖用户手动状态。

## 改动范围

- **需求与文档**：`docs/modules/rss.md`（新增 `RSS-R41`～`RSS-R49`）、`ai-wiki/` 索引与能力文档。
- **跨进程契约与预加载**：`src/contracts/rss.ts`、`src/preload/index.ts`。
- **主进程核心模块**：
  - `src/main/rss-readability.ts`（新增）：基于 `parse5.parse` 的主页 `<link rel="alternate">` 自动发现与网页主体正文去噪抽取。
  - `src/main/rss-image-cache.ts`（新增）：`userData/rss-images/` 光栅图片磁盘缓存、200 MB LRU 淘汰、统计与清空。
  - `src/main/rss-feed.ts`、`src/main/rss-html.ts`、`src/main/rss-net.ts`、`src/main/rss-settings.ts`、`src/main/rss.ts`：JSON Feed 1.1、条件请求 `304`、静音词过滤、分组重命名、列表纯文本摘要生成、全文缓存与离线图片缓存集成。
- **渲染层界面**：
  - `src/renderer/pages/rss-menus.tsx`（新增）：原生 Popover 右键菜单、双侧对齐的订阅侧栏与带摘要/快捷操作的文章列表行。
  - `src/renderer/pages/rss.tsx`、`src/renderer/pages/rss-dialogs.tsx`、`src/renderer/pages/rss.css`：宽屏三栏/窄屏两栏自适应、上下篇与全文提取工具栏、重命名分组弹框及阅读设置缓存/静音词面板。
- **测试与桌面验收脚本**：
  - 新增 `tests/rss-layout-alignment.test.tsx`、`tests/rss-readability.test.ts`、`tests/rss-image-cache.test.ts`，扩展 `tests/rss-net.test.ts`、`tests/rss-settings.test.ts`、`tests/rss-service.test.ts`、`scripts/test-contracts.mjs` 与 `scripts/rss-reader-smoke.mjs`。

## 如何运行与验证

```bash
# 1. 类型检查与契约/纯函数/组件结构单测（共 409 项）
./node_modules/.bin/tsc --noEmit && node scripts/test-contracts.mjs

# 2. RSS 服务 SQLite 集成单测（Electron Node ABI）
./node_modules/.bin/esbuild tests/rss-service.test.ts --bundle --platform=node --format=cjs --target=node24 --external:electron --external:better-sqlite3 --outfile=.cache/core-tests/rss-service.test.cjs && ELECTRON_RUN_AS_NODE=1 ./node_modules/.bin/electron --test .cache/core-tests/rss-service.test.cjs

# 3. 全量构建、macOS 桌面打包与针对性 E2E + 截图验收
node scripts/build.mjs && node scripts/package.mjs && node scripts/rss-reader-smoke.mjs
```

### 已核验的真实界面截图（位于 `docs/plans/assets/rss-reader/`）
- `m1-split-three-pane.png`：`1380x820` 宽屏三栏同屏阅读、单行阅读工具栏、整项底色选中态（四边 `0px` 边框）与行内快捷按钮。
- `m1-context-menu.png`：侧栏分组右键原生 Popover 菜单定位与阴影排版。
- `m1-sidebar-error.png`：上游 503 时侧栏折叠分组上的红色异常告警图标与顶部错误提示。
- `m1-grouped.png`：侧栏左侧图标列与右侧未读计数列像素级对齐，以及命中静音词新文章自动已读效果。
- `m2-fulltext-reader.png`：经主页自动发现订阅的 JSON Feed 1.1 文章一键提取网页全文与全文内配图受控代理展示。
- `m3-settings-cache-mute.png`：阅读设置中的关键词静音过滤与离线图片缓存统计/清空面板。
- `list.png`、`article.png`：窄窗两栏列表摘要排版及完全断网重启后从本地磁盘缓存加载配图的阅读视图。

## 边界情况与已知限制

- **动态客户端渲染站点全文提取**：`rss-readability.ts` 基于服务端返回的静态 HTML 提取正文，不执行网页 JavaScript；若目标站点正文完全由前端脚本异步渲染且无静态正文标签，会给出明确错误提示引导点击「打开原文」。
- **单图体积超限**：单张超过 `10 MiB` 或 `image/svg+xml` 矢量脚本图仍按安全策略拦截，不进入磁盘图片缓存。

## 回滚说明

本工作流未修改任何 SQLite 数据库 schema，也未新增第三方依赖。如需回退，直接还原 `src/contracts/rss.ts`、`src/preload/index.ts`、`src/main/rss*.ts`、`src/renderer/pages/rss*` 即可；`userData` 下的 `rss-http-cache.json`、`rss-fulltext/` 与 `rss-images/` 可直接清理，既有 `rss.sqlite` 与 `rss-settings.json` 数据完全兼容。

## Release Checklist

- [x] `./node_modules/.bin/tsc --noEmit` 零报错通过
- [x] `node scripts/test-contracts.mjs`（含浏览器端 bundle 隔离检查与 409 项单测）全部通过
- [x] `rss-service.test.ts` Electron SQLite 集成测试通过
- [x] `node scripts/build.mjs && node scripts/package.mjs` 构建与签名打包成功
- [x] `node scripts/rss-reader-smoke.mjs` 打包版全链路 E2E 通过，8 张真实截图已人工逐项核验无遮挡、无截断、无单边色条
