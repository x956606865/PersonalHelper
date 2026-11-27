# FTR-2026-11-28-rss-experience 代码事实与查证笔记

## 已核对的现有实现事实

- **现有 RSS 存储与边界（`src/main/rss.ts`、`src/main/rss-settings.ts`）**：
  - `rss.sqlite` 仅含 `feeds` 与 `articles` 两张表；`articles.body` 对 M2 富文本文章以 `\u0000rss1:` + JSON 序列化存储，纯文本提取函数 `extractArticleSearchText(stored)` 已现成可用，可直接复用于生成列表单行摘要 `snippet`。
  - `userData/rss-settings.json` 通过 `src/main/json-file.ts` 原子写入并用 `zod` 校验，扩展可选字段（如 `feeds[id].fetchFullText`、`muteKeywords`）对既有配置文件天然向后兼容。
- **原生 Popover 上下文菜单模式（`src/renderer/pages/http-library.tsx`、`src/renderer/pages/http.css`）**：
  - 项目已在 HTTP 接口库验证过 HTML Popover API（`<div popover="auto" role="menu">` + `popoverTarget` + `showPopover({ source })`）搭配 macOS 右键 `contextmenu` 先于 `mouseup` 触发时的防轻触关闭（light-dismiss）处理。
  - 渲染层 CSP 为 `style-src 'self'; style-src-elem 'self' 'unsafe-inline'`：HTML 内联 `style="..."` 字符串会被拦截，但基于 CSS Anchor Positioning（`position-area: bottom span-right`）与打开瞬间 CSSOM `menu.style.left/top` 定位在打包版 Electron 44 中已实测通过（见 `scripts/http-library-context-menu-smoke.mjs`）。
- **UI 约束（根目录 `AGENTS.md` & `ai-wiki/conventions.md`）**：
  - 全项目严禁使用任何方向的单边色条（含选中态、焦点、引用块、异常提示），统一用整项底色、字重或完整四边边框/内缩轮廓（`outline-offset: -2px`）。
  - 横向滚动区域必须同时写 `overflow-x: auto; overflow-y: hidden`，避免入场动画闪烁竖向滚动条。
  - 侧栏一级行若混排带展开箭头的分组与无箭头的普通项，必须参考 `http-library.tsx` 的前置固定宽度槽位方案保持纵向对齐。

## Context7 第三方库查证记录（2026-11-28）

- **`parse5`（项目版本 `8.1.1`，Context7 `/inikulin/parse5` v8.1.1）**：
  - `parse(html)` 按 WHATWG HTML 标准解析完整 HTML 文档，自动补齐 `<html>`、`<head>`、`<body>` 节点树，适合 M2 主页自动发现（遍历 `<head>` 内 `<link rel="alternate">`）与网页全文提取（定位 `<body>` 内 `<article>` / `<main>`）。
  - `parseFragment(html)` 继续用于局部富文本片段清洗（`src/main/rss-html.ts`）。
- **`zod`（项目版本 `4.6.7`，Context7 `/colinhacks/zod` v4.6.7）**：
  - `z.record(z.string(), valueSchema).default({})` 与 `z.array(z.string()).default([])` 在缺省输入键时可安全回退默认值，适合无损扩展 `rss-settings.json` 与 `rss-http-cache.json`。
- **`react`（项目版本 `19.3.1`，Context7 `/reactjs/react.dev`）**：
  - `useSyncExternalStore(subscribe, getSnapshot)` 是订阅浏览器 `window.matchMedia('(min-width: 1120px)')` 响应式断点的官方推荐方式，可在窗口尺寸跨越三栏/两栏阈值时无闪烁同步布局状态。
