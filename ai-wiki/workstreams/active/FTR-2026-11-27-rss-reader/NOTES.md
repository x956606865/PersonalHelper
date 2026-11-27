# FTR-2026-11-27-rss-reader 代码事实与查证笔记

## 已核对的现有实现事实

- **独立存储（`src/main/rss.ts`）**：
  - 数据库位于 `path.join(userData, 'rss.sqlite')`，独立于核心 Worker 的 `data/reipanel.sqlite`。
  - 现有表结构：
    - `feeds(id TEXT PRIMARY KEY, url TEXT UNIQUE NOT NULL, title TEXT NOT NULL, refreshed INTEGER NOT NULL, error TEXT)`
    - `articles(id TEXT PRIMARY KEY, feedId TEXT NOT NULL REFERENCES feeds(id) ON DELETE CASCADE, sourceKey TEXT NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL, link TEXT, published INTEGER, received INTEGER NOT NULL, read INTEGER NOT NULL DEFAULT 0, UNIQUE(feedId, sourceKey))`
  - 退出释放：`app.ts` 中 `closeRss = registerRss(...)`，已在 `QuitCoordinator` 的 `close` 回调中调用 `closeRss?.()`。
- **渲染层 CSP 约束（`src/renderer/index.html`）**：
  - 当前策略：`default-src 'self'; script-src 'self'; style-src 'self'; style-src-elem 'self' 'unsafe-inline'; img-src 'self' reipanel-asset: data:; connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'`。
  - 影响 1：任何元素的内联 `style="..."` 属性都会被 `style-src 'self'` 拦截，M2 富文本清洗必须移除 `style` 属性。
  - 影响 2：渲染进程无法直接请求 `https://` 远程图片（受 `img-src` 与 `connect-src 'none'` 双重限制），M2 配图需走主进程 `reipanel-asset://` 协议代理（`app.ts` 第 87、976 行已注册 `ATTACHMENT_SCHEME = 'reipanel-asset'`）。
- **现有桌面验收脚本（`scripts/rss-reader-smoke.mjs`）**：
  - 使用本机 `http://127.0.0.1:<port>` 启动测试 HTTP 服务，验证 `/encoding`、`/invalid`、`/ops`（RSS 2.0）与 `/atom`（Atom 1.0，`xml:base` + `xhtml` summary）。
  - 因此 `rss-net.ts` 的重定向防护应当允许“直连本机地址 -> 本机地址”，仅拦截“公网地址 -> 30x 跳转至回环/链路本地/私网地址”，既防公网恶意源 SSRF 探测，又不破坏本机 smoke 测试与自建 RSSHub。
- **UI 禁忌（根目录 `AGENTS.md`）**：
  - 全项目禁止任何方向的单边色条（含 `border-left`、内阴影、渐变或伪元素）。M2 设计 `blockquote` 引用块样式时不可模仿 `app.css` 旧 `.markdown blockquote` 的 `border-left`，应使用整块底色与完整四边圆角边框。

## Context7 第三方库查证记录（2026-11-27）

- **`@xmldom/xmldom`（项目版本 `0.9.12`，Context7 `/xmldom/xmldom`）**：
  - `new DOMParser({ onError })` 为 xmldom 扩展参数，可在遇到非 `warning` 错误时抛错阻断畸形 XML。
  - `new XMLSerializer().serializeToString(doc)` 用于 OPML 2.0 导出文档序列化。
- **`parse5`（项目版本 `8.1.1`，Context7 `/inikulin/parse5`）**：
  - `parseFragment(html)` 按 WHATWG HTML Living Standard 解析片段并返回 `DefaultTreeAdapterTypes.DocumentFragment`（含 `childNodes`、`tagName`、`attrs`）。
  - 直接遍历 AST 构建白名单安全结构比正则或字符串拼接更稳妥，可一次性完成相对 URL 补全、危险节点（`script/style/iframe/svg/form/template`）剔除及纯文本提取。
- **`electron`（项目版本 `44.9.0`，Context7 `/electron/electron` v44.9.3）**：
  - `dialog.showOpenDialog(window, { title, filters, properties: ['openFile'] })` 返回 `{ canceled, filePaths }`。
  - `dialog.showSaveDialog(window, { title, defaultPath, filters })` 返回 `{ canceled, filePath }`。
  - 传入父窗口 `BrowserWindow` 实例可将其挂载为 macOS 模态 sheet。
