# Git 工作台体验升级技术笔记（NOTES）

## 已核对的代码事实

1. **全局图标悬浮提示互斥机制（`src/renderer/components/icon-button-hints.ts`）**：
   - 第 17 行：`if (!button || button.title || !(button.hasAttribute('aria-label') || button.hasAttribute('aria-labelledby')) || /[\p{L}\p{N}]/u.test(button.innerText)) return;`
   - 含义：纯图标按钮若同时写了 `title="..."`，全局 `.icon-button-hint` 顶层 Popover 会主动让位给系统原生 `title`，而在 Electron macOS 下原生 `title` 延迟极高且在动态透明度按钮上经常不显示。因此纯图标按钮必须**只写 `aria-label`、不写 `title`**。
2. **折叠抽屉间距贴边根因（`src/renderer/pages/git.css`）**：
   - 原 `.git-drawer-body` 为 `padding: 0 14px 14px`，导致展开后内部首个输入框直接顶住标题底边。重构为同级面板与子折叠区后，所有折叠内容区统一保留顶部呼吸间距（`padding-top: 10px`～`12px`）。
3. **`userData` JSON 设置文件规范（`src/main/json-file.ts`、`src/main/env-applied-store.ts`）**：
   - 项目统一使用 `readJsonFile(file, schema)` 与 `writeJsonFile(file, data)`（写临时文件再原子 `rename`），损坏或不存在时安全返回 `undefined`。本地忽略规则存入 `userData/git-local-ignore.json`。
4. **Context7 查证记录（`diff@9.0.0`）**：
   - 已通过 Context7 查询 `/kpdecker/jsdiff` `v9.0.0` 文档：`diffArrays<T>(oldArr, newArr, { comparator?: (left: T, right: T) => boolean })` 原生支持非字符串结构化 Token 数组比对，且自 v6.0.0 起保证 `left` 恒来自旧数组、`right` 恒来自新数组。
