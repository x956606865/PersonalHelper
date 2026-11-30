# Tables V2 技术笔记与约束核查（NOTES）

## 1. Context7 文档查证记录（2026-11-30）

- **React 19 拖放与指针事件**（Context7 `/reactjs/react.dev`）：
  - `draggable={true}` 配合 `onDragStart`、`onDragOver`（必须调用 `e.preventDefault()` 以允许放置）、`onDragEnd`、`onDrop` 为 React 标准拖放事件处理模型；同参考本仓库 `src/renderer/pages/dashboard.tsx` 的卡片拖放写法。
- **Playwright Electron 拖放自动化**（Context7 `/microsoft/playwright`）：
  - `locator.dragTo(target, { targetPosition })` 自动执行 hover -> mousedown -> mousemove -> mouseup；若页面依赖精细的 `dragover` 坐标判定（如行内上/中/下三段区分同级前插、设为子项、同级后插），需注意触发至少两次 `mousemove` 或指定 `targetPosition` 坐标以确保 `dragover` 稳定派发。
- **React 剪贴板粘贴与受控勾选**（Context7 `/reactjs/react.dev`）：
  - 容器 `onPaste` 事件提供 `e.clipboardData.getData('text/plain')`；在 `TablesGrid` 上监听 `onPaste` 时，若 `e.target` 为 `<input>` / `<textarea>` / `<select>` / `[contenteditable]`（如正在内联编辑单个单元格），必须直接放行给浏览器原生文本粘贴；仅在网格非编辑焦点态下调用 `e.preventDefault()` 执行多行列 TSV 区域粘贴。
  - 浮动右键菜单的滚动关闭监听需记录挂载时刻滚动基准 `(originLeft, originTop)`，仅当滚动偏移超过阈值（`> 12px`）时关闭，避免横向滚入视口后的排队 `scroll` 事件或 macOS 触控板惯性微动误关菜单。
- **Zod 4 `z.strictObject` 可选字段向后兼容**（Context7 `/websites/zod_dev`）：
  - 在已落盘 JSON 文档（`userData/tables/*.json`）上扩展新字段（如 `TableView.boardRowScope`、`TableColumn.formula`）时，在 `z.strictObject(...)` 内使用 `.optional()` 并在业务层以 `view.boardRowScope ?? 'root'` 读取默认值，可保证既有磁盘文件零迁移直接通过严格校验，同时拒绝未知脏字段。
- **同行无 `eval` 公式与树形父行汇总协同**：
  - 公式列在 `projectTableView` 入口统一求值注入投影行快照，从而零侵入复用既有的列排序、筛选、分组、父行/表尾 Rollup 与导出管线；
  - 当行内所有被 `{列名}` 引用的源单元格均为空（如仅作分类容器的父行）时，求值器必须返回 `null` 而非 `0`，以使父行自动让位展示子项 `汇总` 且避免稀释 `avg` 均值。

## 2. UI 与安全硬性红线

1. **严禁单边色条（`AGENTS.md`）**：
   - 行拖拽落点（`before` / `inside` / `after`）、列头拖拽目标与看板分栏高亮**严禁**使用 `border-top`、`border-bottom`、`border-left`、`border-right` 或单侧 `inset box-shadow`（如 `inset 0 2px 0`）绘制单边色条。
   - 统一使用：整项柔和底色（`color-mix`）+ 四边完整圆角轮廓（`box-shadow: inset 0 0 0 1.5px var(--primary)` 或外轮廓 `0 0 0 2px var(--primary)`）+ 标题格右侧清晰的圆角胶囊标签（`↑ 移至上方` / `↳ 设为子项` / `↓ 移至下方`）。
2. **CSP 零内联样式**：
   - `src/renderer/index.html` 强制 `style-src 'self'; style-src-elem 'self' 'unsafe-inline'`，严禁使用任何 JSX `style={{ ... }}` 属性。
3. **树形拖拽启用条件**：
   - 当表格视图激活了自定义列排序（`view.sorts.length > 0`）或多级分组（`view.groupBy.length > 0`）时，行显示顺序由排序/分组规则驱动而非 `rank` 顺序；此时隐藏或禁用行排序拖拽手柄并给出清晰 title 说明，避免用户拖完发现行按排序规则跳回原位。
