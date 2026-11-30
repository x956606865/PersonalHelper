# Tables V2 技术笔记与约束核查（NOTES）

## 1. Context7 文档查证记录（2026-11-30）

- **React 19 拖放与指针事件**（Context7 `/reactjs/react.dev`）：
  - `draggable={true}` 配合 `onDragStart`、`onDragOver`（必须调用 `e.preventDefault()` 以允许放置）、`onDragEnd`、`onDrop` 为 React 标准拖放事件处理模型；同参考本仓库 `src/renderer/pages/dashboard.tsx` 的卡片拖放写法。
- **Playwright Electron 拖放自动化**（Context7 `/microsoft/playwright`）：
  - `locator.dragTo(target, { targetPosition })` 自动执行 hover -> mousedown -> mousemove -> mouseup；若页面依赖精细的 `dragover` 坐标判定（如行内上/中/下三段区分同级前插、设为子项、同级后插），需注意触发至少两次 `mousemove` 或指定 `targetPosition` 坐标以确保 `dragover` 稳定派发。

## 2. UI 与安全硬性红线

1. **严禁单边色条（`AGENTS.md`）**：
   - 行拖拽落点（`before` / `inside` / `after`）、列头拖拽目标与看板分栏高亮**严禁**使用 `border-top`、`border-bottom`、`border-left`、`border-right` 或单侧 `inset box-shadow`（如 `inset 0 2px 0`）绘制单边色条。
   - 统一使用：整项柔和底色（`color-mix`）+ 四边完整圆角轮廓（`box-shadow: inset 0 0 0 1.5px var(--primary)` 或外轮廓 `0 0 0 2px var(--primary)`）+ 标题格右侧清晰的圆角胶囊标签（`↑ 移至上方` / `↳ 设为子项` / `↓ 移至下方`）。
2. **CSP 零内联样式**：
   - `src/renderer/index.html` 强制 `style-src 'self'; style-src-elem 'self' 'unsafe-inline'`，严禁使用任何 JSX `style={{ ... }}` 属性。
3. **树形拖拽启用条件**：
   - 当表格视图激活了自定义列排序（`view.sorts.length > 0`）或多级分组（`view.groupBy.length > 0`）时，行显示顺序由排序/分组规则驱动而非 `rank` 顺序；此时隐藏或禁用行排序拖拽手柄并给出清晰 title 说明，避免用户拖完发现行按排序规则跳回原位。
