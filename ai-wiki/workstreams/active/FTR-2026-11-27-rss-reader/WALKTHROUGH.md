# 通用 RSS 阅读器增强完成说明（Walkthrough）

- Workstream ID：`FTR-2026-11-27-rss-reader`
- 关联需求：`docs/modules/rss.md`（`RSS-R1`、`RSS-R33`～`RSS-R40`）
- 完成日期：2026-11-27

## 概述

### 用户视角

通用 RSS 阅读器已从首版“单源手输 + 纯文本阅读”升级为可承担日常主力阅读的桌面离线阅读模块：

1. **订阅迁移与组织（M1）**：支持一键导入/导出带一级分组与自定义名称的 OPML 2.0 订阅文件；支持为任意订阅设置自定义显示名称与分组（上游刷新不会覆盖自定义名称），侧栏可按分组折叠浏览或筛选整组文章。
2. **日常效率与后台刷新（M1）**：支持在阅读设置中配置自动刷新频率（默认每 1 小时，支持仅手动 / 15 分钟 / 30 分钟 / 1 小时 / 3 小时 / 6 小时）与历史已读缓存保留期（默认 90 天，未读与收藏永久保留）；列表支持按「全部 / 未读 / 收藏」切换、中英文全文关键词搜索，以及按当前范围（全部 / 分组 / 单源）一键「全部标为已读」。
3. **富文本与受控配图阅读（M2）**：应用内阅读完整保留段落、标题层级、列表、整块底色引用块、多行代码块、表格、内嵌超链接、图片说明与 `<enclosure>` 附件入口；点击内嵌链接或附件经系统默认浏览器安全打开；文章配图默认通过主进程安全代理自动显示，也可在阅读设置中关闭以改为按需点击加载。

### 系统视角

1. **零数据库迁移分层**：`userData/rss.sqlite` 的 `feeds` 与 `articles` 两张表保持原 schema 不变；用户偏好、订阅元数据（`customTitle`、`folder`）与收藏时间戳存放在 `userData/rss-settings.json`（经 `json-file.ts` 临时文件原子写盘与 `zod` 校验）。
2. **结构化安全富文本存储**：`rss-html.ts` 在入库阶段通过 `parse5` 将源 HTML 清洗为类型化文档树（`RssDoc`）并序列化入 `articles.body`（带 `\u0000rss1:` 前缀，无前缀的旧版纯文本缓存自动平滑升级为段落节点）。渲染端 `rss-reader-body.tsx` 纯 React 组件映射渲染，彻底消除 `dangerouslySetInnerHTML` XSS 面，且全文检索自定义函数 `rss_match` 仅匹配提取出的纯文本 `doc.text`。
3. **跨网段重定向拦截与 CSP 兼容图片代理**：`rss-net.ts` 对所有请求采用 `redirect: 'manual'` 逐跳校验（最多 5 跳），公网订阅源严禁跳转或解析至本机回环、链路本地或私网地址；渲染进程保持 `connect-src 'none'` 不变，配图通过 `reipanel-asset://rss-image/<articleId>/<index>?token=<windowToken>` 按文章登记白名单代理拉取，强制校验光栅图片类型（拒绝 `image/svg+xml`）并附带 `Content-Security-Policy: default-src 'none'; sandbox` 响应头。

## 关键决策

1. **排除跨模块联动（原 M3）**：按用户决策聚焦阅读器自身体验闭环（M1 + M2），不做转 Todo 待办、项目文档摘录、看板卡片或 AI 摘要。
2. **本地偏好与扩展属性存 `userData/rss-settings.json`**：遵循数据库变更红线与 `conventions.md` 约定，避免任何 SQLite DDL 迁移，同时确保移除订阅源时级联清理对应源配置及文章收藏记录。
3. **公网防 SSRF 与本机开发源兼顾**：仅当初始订阅地址非字面量本机/内网主机时启用私网回环拦截，确保 `127.0.0.1` E2E 测试源及本机自建 RSSHub 正常可用。
4. **启动刷新按到期时间判断**：应用启动检查仅刷新 `now - max(refreshed, lastAttempt) >= interval` 的到期订阅，避免短时间内重启应用产生重复网络请求。
5. **遵守无单边色条规范（`AGENTS.md`）**：即使源文章 HTML 内含 `style="border-left:..."`，清洗器也会剥离 `style` 属性；`.rss-quote` 采用四边等宽圆角边框与柔和底色呈现。

## 改动范围

| 模块 | 主要文件 | 说明 |
|---|---|---|
| 需求文档 | `docs/modules/rss.md` | 新增 `RSS-R33`～`RSS-R40` 需求定义 |
| 跨进程契约与预加载 | `src/contracts/rss.ts`、`src/preload/index.ts` | 扩展订阅分组/自定义标题、收藏、检索、设置、OPML、富文本 `RssDoc` 与外链打开接口 |
| 网络安全与协议解析 | `src/main/rss-net.ts`、`src/main/rss-opml.ts`、`src/main/rss-html.ts`、`src/main/rss-feed.ts` | 逐跳重定向安全下载、OPML 2.0 导入导出、`parse5` 白名单富文本清洗与 `<enclosure>` 提取 |
| 存储、调度与图片代理 | `src/main/rss-settings.ts`、`src/main/rss.ts`、`src/main/app.ts` | `rss-settings.json` 持久化、4 路并发刷新池、启动/定时自动刷新、90 天超期已读清理、`reipanel-asset://rss-image` 协议分发 |
| 渲染层 UI | `src/renderer/pages/rss.tsx`、`src/renderer/pages/rss-dialogs.tsx`、`src/renderer/pages/rss-reader-body.tsx`、`src/renderer/pages/rss.css`、`src/renderer/components/icon.tsx` | 分组折叠侧栏、搜索与收藏筛选、一键全部已读、添加/编辑/设置弹窗、OPML 操作及富文本/配图阅读视图 |
| 测试与验收脚本 | `tests/rss-net.test.ts`、`tests/rss-opml.test.ts`、`tests/rss-html.test.ts`、`tests/rss-feed.test.ts`、`tests/rss-settings.test.ts`、`tests/rss-service.test.ts`、`scripts/rss-reader-smoke.mjs` | 单元、SQLite 服务集成与 macOS 打包版全链路 E2E 测试 |

## 如何运行 / 验证

以下命令均已在本轮实测通过：

```sh
# 1. TypeScript 全量类型检查
./node_modules/.bin/tsc --noEmit

# 2. 契约、浏览器隔离打包与 RSS 单元测试（共 400 项）
node scripts/test-contracts.mjs

# 3. Electron + better-sqlite3 RSS 服务集成测试
./node_modules/.bin/esbuild tests/rss-service.test.ts --bundle --platform=node --format=cjs --target=node24 --external:electron --external:better-sqlite3 --outfile=.cache/core-tests/rss-service.test.cjs
ELECTRON_RUN_AS_NODE=1 ./node_modules/.bin/electron --test .cache/core-tests/rss-service.test.cjs

# 4. 构建、打包 macOS 应用并运行全链路 E2E Smoke 验收
node scripts/build.mjs
node scripts/package.mjs
node scripts/rss-reader-smoke.mjs
```

## 边界情况 / 已知限制

- **OPML 分组层级**：嵌套多层的 OPML `<outline>` 文件夹在导入时按最外层一级分组名归并，保持侧栏扁平易读；单次导入上限为 500 个订阅源、文件体积上限 5 MiB。
- **配图格式与体积限制**：`reipanel-asset://rss-image` 仅代理 `http/https` 光栅图片（PNG / JPEG / GIF / WebP / AVIF / BMP / ICO），单图上限 10 MiB；出于安全考虑主动拒绝 `image/svg+xml` 与 `data:` 脚本载荷，文章离线且未命中内存会话缓存时配图显示静默降级占位，不影响正文离线阅读。
- **媒体附件（`<enclosure>`）**：播客音频或 PDF 附件提供外链按钮交系统默认浏览器处理，不在工作台内嵌音视频播放器。

## 回滚说明

本 Workstream 未修改 `reipanel.sqlite` 或 `rss.sqlite` 的表结构。若需回退：
1. 还原 `src/contracts/rss.ts`、`src/main/rss*.ts`、`src/main/app.ts`、`src/preload/index.ts` 与 `src/renderer/pages/rss*`。
2. `userData/rss-settings.json` 可保留或删除；已入库的富文本文章在旧版代码中会直接显示序列化字符串，重新点击一次刷新即可覆盖回纯文本。

## Release Checklist

- [x] `tsc --noEmit` 零错误通过
- [x] `node scripts/test-contracts.mjs` 400 项测试全部通过
- [x] `rss-service.test.ts` SQLite + 配置存储 + 图片代理安全策略测试通过
- [x] `node scripts/package.mjs` 打包与 ad-hoc 签名校验通过
- [x] `node scripts/rss-reader-smoke.mjs` 打包版 E2E 全场景通过（含离线重启零额外请求与 `blockquote` 四边等宽无单边色条断言）
- [x] 实测截图已输出并人工检视无排版或单边色条问题：`docs/plans/assets/rss-reader/`（`list.png`、`m1-grouped.png`、`m2-rich-article.png`、`article.png`）
- [x] `@xmldom/xmldom`、`parse5`、`entities` 许可证随 `dist/third-party/` 正常收集
