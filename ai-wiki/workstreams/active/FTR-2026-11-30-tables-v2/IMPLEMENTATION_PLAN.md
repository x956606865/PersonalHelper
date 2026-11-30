# 多层级表格二期增强（Tables V2）实施计划

- Workstream ID：`FTR-2026-11-30-tables-v2`
- 创建日期：2026-11-30
- 当前进度：M1（已完成） · M2（已完成） · M3（已完成） · M4（已完成）

## 背景（为什么要做）

首版多层级表格（`FTR-2026-11-30-tables`，`TABLE-R1`～`TABLE-R14`）已完成了核心四层解耦骨架、多层级父子行树、Rollup 自动汇总、多级分组、看板视图与右侧详情抽屉。要让模块真正胜任高频、长周期的日常信息整理，还需要补齐四块关键体验：
1. **操作安全感与鼠标直觉手感**：撤销/重做（`⌘Z` / `⇧⌘Z`）、含子行级联删除保护、行与层级/看板卡片/列头直接拖拽排序、选项标签精细管理；
2. **数据迁入与批量整理效率**：CSV 导入、`⌘V` TSV/多行区域粘贴、多行连选与浮动批量操作栏、日常场景模板库与另存为模板；
3. **视图粒度与轻量进阶列**：看板层级粒度切换（顶层/末级子项/平铺）、星级评分列（`rating`）、胶囊进度条展示、同行四则运算与日期差轻量公式列（`formula`）；
4. **工作台联动与规模化性能**：「项目」详情页关联表格入口、表格行一键派发「今日待办」、大表视口虚拟滚动。

## 目标（Goals）

1. 在不破坏现有四层架构（`contracts -> core -> store/host -> renderer`）的前提下，分 `M1`～`M4` 四个可独立交付、独立验收的阶段演进。
2. 全程遵守零外部新增重型依赖、零 SQLite 数据库结构变更、零 DOM 内联 `style` 属性（CSP 兼容）、零单边色条（`AGENTS.md` 视觉规范，拖拽落点统一采用整项柔和底色 + 四边完整圆角轮廓 + 圆角提示胶囊）。
3. 每一阶段均遵循「测试优先」：先补核心/SSR 失败单测再实现至全绿，完成后执行打包与针对性 E2E 真实界面截图自审。

## 非目标（Non-goals）

- 不做跨表双向关联（Relation）或图灵完备的复杂脚本公式引擎（公式列严格收敛于同行数值四则运算 `+ - * /` 与日期剩余天数差）。
- 不修改任何现有 SQLite 表 schema 或执行任何数据库迁移。
- 不引入第三方重型表格或拖拽库。

## 影响范围

### M1 范围（安全感、拖拽手感与选项精细管理）
- `docs/modules/tables.md`：补充 `TABLE-R15`～`TABLE-R17` 需求条目。
- `src/contracts/tables.ts`、`src/contracts/tables-wire.ts`：
  - 扩展 `column.move` 支持可选目标位置 `beforeColumnId?: string | null`（保留 `direction` 兼容按钮微调）；
  - 新增 `TableHistoryState`（`canUndo` / `canRedo`）及跨进程操作 `tables.undo`、`tables.redo`、`tables.history`。
- `src/core/tables-history.ts`（新增）：纯内存有界历史栈 `TableHistoryStack`（默认单表上限 50 步），供主进程 `FileTablesStore` 与内存 `Mock` 共用，避免双份逻辑。
- `src/core/tables-commands.ts`：
  - `column.move` 支持拖拽直达目标列位置；
  - `column.update` 更新单选/多选 `options` 时同步清理已删除选项在行单元格与视图筛选中的残留 ID。
- `src/main/tables-store.ts`、`src/main/tables-host.ts`、`src/client/tables-client.ts`、`src/mocks/tables.ts`：接入 `undo` / `redo` / `history` 原子回写与索引计数同步。
- `src/renderer/components/icon.tsx`：新增 `redo` 图标（与现有 `undo` / `grip` 配套）。
- `src/renderer/pages/tables.tsx`、`tables-toolbar.tsx`、`tables-grid.tsx`、`tables-board.tsx`、`tables-drawer.tsx`、`tables.css`：
  - 工具栏提供「撤销 / 重做」按钮并支持全局快捷键 `⌘Z` / `⇧⌘Z`（输入框内焦点保留原生文本撤销，非输入焦点执行表级撤销/重做）；
  - 删除含子行的父行时弹出明确确认对话框（列出级联删除子行数量），单叶行删除支持即时撤销提示；
  - 表格视图支持行首拖拽手柄上下调序与拖入目标行成为子项（在未开启列排序与分组的自由层级态下启用，落点指示采用整行底色 + 四边圆角内轮廓 + `↑ 上方 / ↳ 设为子项 / ↓ 下方` 胶囊，严禁单边色条）；
  - 表格表头支持拖拽调整列顺序；看板卡片支持跨分栏拖拽修改单选状态及同栏上下调序；
  - 「字段与汇总」弹窗为单选/多选列提供展开式选项管理器（新增、改名、切换 8 色调色板、上下调序、删除选项）。
- `tests/tables-core.test.ts`、`tests/tables-store.test.ts`、`tests/tables-layout.test.tsx`、`scripts/tables-smoke.mjs`：新增 M1 单测与打包版 E2E 拖拽/撤销/选项编辑截图核验。

### M2 范围（数据导入、区域粘贴、批量操作与场景模板）
- `docs/modules/tables.md`：补充 `TABLE-R20`～`TABLE-R22` 需求条目。
- `src/contracts/tables.ts`、`src/contracts/tables-wire.ts`：扩展 6 类内置模板枚举、自定义模板类型与操作（`tables.listTemplates` / `saveTemplate` / `deleteTemplate`）、`CreateTableInput`（`customTemplateId` / `csvImport`）以及原子批量命令（`table.upserts`、`row.batchUpdateCells`、`row.batchHierarchy`、`row.batchDelete`）。
- `src/core/tables-import.ts`（新增）：无外部依赖 RFC 4180 CSV / TSV 解析器、列类型推断、单选/多选选项自动补齐、「层级」列树还原与确定性 `table.upserts` 命令构造器。
- `src/core/tables-templates.ts`（新增）：6 类内置场景模板与自定义模板提取/实例化纯函数。
- `src/main/tables-store.ts`、`src/main/tables-host.ts`、`src/client/tables-client.ts`、`src/mocks/tables.ts`：`userData/tables/templates.json` 原子存储与 CSV/模板建表。
- `src/renderer/pages/tables*.tsx`、`tables.css`：工具栏「导入 CSV」弹窗、网格 `⌘V` 区域粘贴、多行连选（含 `Shift` 范围选）+ 底部浮动批量操作栏、6 类内置模板 + 自定义模板卡片选择器与「另存为模板」弹窗。

### M3 范围（看板层级粒度、星级评分列、胶囊进度条与轻量公式列）
- `docs/modules/tables.md`：补充 `TABLE-R23`～`TABLE-R25` 需求条目，同步扩展 `TABLE-R3` 列类型清单。
- `src/contracts/tables.ts`：
  - 新增看板卡片层级粒度枚举 `boardRowScopes = ['root', 'leaf', 'all']`（`TableView.boardRowScope` 可选以完全向后兼容既有 JSON 表文件，缺省等价 `'root'`）；
  - 扩展 `columnTypes` 增加 `'rating'`（1～5 星评分）与 `'formula'`（同行轻量公式）；
  - 扩展 `numberFormats` 增加 `'progress'`（0～100% 胶囊进度条展示，供 `number` 与数值型 `formula` 列共用）；
  - 扩展 `TableColumn`、`column.add`、`column.update` 支持可选 `formula?: string`。
- `src/core/tables-formula.ts`（新增）：零 `eval` / 零 `new Function` 的纯函数词法扫描与递归下降求值器，支持 `{列名}` 引用、`+ - * /` 与括号优先级、`round` / `min` / `max` / `abs` / `ifEmpty`、`daysUntil({日期列})` 与 `daysBetween({开始日期}, {结束日期})`、全空引用自动返回 `null`（不污染父行 `汇总` 与 `avg`）、除零安全返回 `null`、跨公式列循环依赖检测以及重命名列时的公式引用自动同步。
- `src/core/tables-columns.ts`、`src/core/tables-commands.ts`、`src/core/tables-projection.ts`、`src/core/tables-import.ts`：
  - 注册 `rating` 与 `formula` 列规格、星级格式化与 `avg` Rollup、投影前置同行公式求值、`ancestorPath` 与 `boardRowScope` 三档看板卡片筛选及 Markdown/CSV 同步导出。
- `src/renderer/pages/tables-toolbar.tsx`、`tables-board.tsx`、`tables-cell.tsx`、`tables-grid.tsx`、`tables-context-menu.tsx`、`tables.css`：
  - 看板工具栏提供「仅顶层 / 末级子项 / 平铺全部」分段切换，子项卡片展示父级路径面包屑；
  - 单元格提供 1～5 星直点评分与数字键 `1`～`5` 快捷打分、零内联样式 20 档圆角胶囊进度条（`progress` 格式与父行复选进度胶囊）；
  - 「字段与汇总」检视器、表头右键菜单与公式单元格提供公式表达式编辑、一键插入 `{字段}` 胶囊与实时语法校验提示。

### M4 范围（跨模块工作台联动与大表视口虚拟滚动）
- `docs/modules/tables.md`：补充 `TABLE-R26`～`TABLE-R28` 需求条目。
- `src/core/tables-commands.ts`、`src/core/tables-projection.ts`：
  - 新增纯函数 `buildTaskPayloadFromTableRow(doc, row, todayIso)`：提取父子上下文标题、继承表格关联 `projectId`、设置 `planned` 为今日日期并自动映射首个有效 `date` 列为截止日期 `due`；
  - 新增纯函数 `computeVirtualRowWindow`：在大表（默认 `>= 80` 可见行）下按 `scrollTop` 与视口高度计算可视区间 `[startIndex, endIndex)` 及上下占位高度 `topSpacerPx` / `bottomSpacerPx`。
- `src/renderer/pages/projects.tsx`：在项目详情「概览」右侧栏新增「关联表格」卡片（展示绑定当前 `projectId` 的表格清单与行数、一键跳转对应表格、快速新建绑定该项目的表格）。
- `src/renderer/pages/tables-grid.tsx`、`tables-context-menu.tsx`、`tables-drawer.tsx`、`tables.tsx`、`tables.css`：
  - 行右键菜单与右侧详情抽屉提供「转今日待办 / 加入今日待办」动作，调用 `api.tasks.create` 写入任务模块；
  - `TablesGrid` 接入基于 `useLayoutEffect` 视口测量与受控 `<style>` 上下占位 `<tr class="tbl-virtual-spacer">` 的零内联样式视口虚拟滚动，保持 sticky 表头、sticky 首列与 sticky 表尾汇总对齐。

---

## 实施步骤（Implementation Steps）

### M1：安全感、拖拽排序与选项精细管理（已完成）

1. **需求与失败单测先行**
   - 在 `docs/modules/tables.md` 补充 `TABLE-R15`（表级撤销/重做与级联删除保护）、`TABLE-R16`（多层级行、看板卡片与列头拖拽排序）、`TABLE-R17`（单选/多选选项精细管理）。
   - 在 `tests/tables-core.test.ts`、`tests/tables-store.test.ts`、`tests/tables-layout.test.tsx` 编写覆盖 `TableHistoryStack`、`FileTablesStore.undo/redo`、`column.move(beforeColumnId)`、删除选项自动清洗单元格与筛选、拖拽手柄 SSR 渲染及无单边色条 CSS 守卫的测试。
2. **契约、历史栈与命令层实现**
   - 新增 `src/core/tables-history.ts`，扩展 `src/contracts/tables.ts`、`src/contracts/tables-wire.ts`、`src/core/tables-commands.ts`，并在 `FileTablesStore`、`TablesHost`、`tables-client.ts`、`mocks/tables.ts` 贯通 `undo` / `redo` / `history`。
3. **前端交互组件实现**
   - 在 `tables.tsx` 与 `tables-toolbar.tsx` 接入 `⌘Z` / `⇧⌘Z` 与撤销/重做按钮，以及含子行父节点的级联删除确认弹窗；
   - 在 `ColumnsManagerDialog` 增加单选/多选选项展开编辑器（改名、8 色切换、上下移动、删除）；
   - 在 `tables-grid.tsx` 增加行拖拽手柄（按目标行纵坐标上/中/下三区判别「移至上方 / 设为子项 / 移至下方」）与列头拖拽换序；
   - 在 `tables-board.tsx` 增加看板卡片跨分栏与栏内顺序拖拽。
4. **全量编译、打包与针对性 E2E 截图验收**
   - 运行 `tsc --noEmit`、`node scripts/test-contracts.mjs`、`node scripts/build.mjs`、`node scripts/package.mjs` 与更新后的 `node scripts/tables-smoke.mjs`，亲自核验新增真实界面截图。

#### M1 实施结果
- **改动影响面**：新增 `src/core/tables-history.ts`；扩展 `tables.ts` / `tables-wire.ts`（`tables.undo`、`tables.redo`、`tables.history`、`column.move.beforeColumnId`、`row.move.cellsPatch`）、`tables-commands.ts`（`countDescendantRows` 与选项删除引用清洗）、`tables-store.ts` / `tables-host.ts` / `tables-client.ts` / `mocks/tables.ts` 及前端 `tables*.tsx`、`tables.css`、`icon.tsx`。无数据库变更，无外部新增依赖。
- **回归风险点与缓解**：前端通过 `mutationQueueRef` 串行衔接乐观 `apply` 与异步 `undo/redo`，消除快速点击竞态；`⌘Z` 监听自动避让 `<input>` / `<textarea>` / `<select>` / `[contenteditable]` 原生撤销；开启列排序或多级分组时自动隐藏自由行拖拽手柄，避免排序规则与拖拽预期冲突。
- **验证记录**：`tsc --noEmit` 0 错误；`node scripts/test-contracts.mjs` **490/490 通过**；打包版 `node scripts/tables-smoke.mjs` 全量跑通并逐张检视 `10-m1-options-manager.png`、`11-m1-grid-drag-and-undo.png`、`12-m1-board-card-drag.png`、`13-m1-cascade-delete-guard.png`、`14-m1-drag-before-line.png`（行上方带层级圆点的 3px 粗落点线）、`15-m1-drag-child-preview.png`（子项真实落点缩进预览槽位）、`16-m1-col-drag-vertical-line.png`（列顶端圆点 + 全高 3px 竖向落点线 + FLIP 滑入动效）与 `17-m1-cell-row-context-menu.png`（标题格仅保留「详情」按钮 + 任意单元格右键分区展示单元格操作与整行层级操作）。

### M2：CSV 导入、区域粘贴、多行批量操作与场景模板（已完成）

1. **需求细化与失败单测先行**
   - 在 `docs/modules/tables.md` 补充 `TABLE-R20`～`TABLE-R22`，在 `tests/tables-core.test.ts`、`tests/tables-store.test.ts`、`tests/tables-layout.test.tsx` 先补齐 CSV/TSV 解析与类型推断、确定性 `table.upserts` 粘贴与追加、批量改值/缩进/升级/删除、6 类内置模板与自定义模板持久化及 UI SSR 的失败单测。
2. **契约、导入引擎、场景模板与批量归约实现**
   - 新增 `src/core/tables-import.ts` 与 `src/core/tables-templates.ts`，扩展 `tables.ts` / `tables-wire.ts` / `tables-commands.ts` 支持 `table.upserts`、`row.batchUpdateCells`、`row.batchHierarchy`、`row.batchDelete`，并在 `FileTablesStore` / `TablesHost` / `tables-client` / `mocks` 打通 `templates.json` 与 CSV 建表。
3. **前端批量交互、导入弹窗与模板库 UI 实现**
   - 实现「导入 CSV」弹窗、网格 `⌘V` 区域粘贴、多行连选（含 `Shift` 范围选择与表头全选）+ 底部浮动批量操作栏、6 类内置场景模板卡片与「另存为模板」弹窗。
4. **全量构建、打包与 M2 端到端真实截图验收**
   - 跑通 `tsc --noEmit`、`node scripts/test-contracts.mjs`、`node scripts/build.mjs`、`node scripts/package.mjs` 与扩展后的 `node scripts/tables-smoke.mjs`，逐张核验 M2 新增截图。

#### M2 实施结果
- **改动影响面**：新增 `src/core/tables-import.ts`（RFC 4180 CSV/TSV 状态机解析、列类型推断、单选/多选选项自动补齐、层级列树结构还原与确定性 `table.upserts` 构造）、`src/core/tables-templates.ts`（6 类内置日常模板与自定义模板快照/重映射实例化）、`src/renderer/pages/tables-import-dialog.tsx`（`ImportCsvDialog` 与 `SaveTemplateDialog`）；扩展 `tables.ts` / `tables-wire.ts` / `tables-commands.ts` / `tables-store.ts` / `tables-host.ts` / `tables-client.ts` / `mocks/tables.ts` / `tables-grid.tsx` / `tables-toolbar.tsx` / `tables.tsx` / `tables.css`。零数据库变更，零外部新增依赖。
- **回归风险点与缓解**：① `⌘V` 粘贴监听自动避让 `<input>` / `<textarea>` / `<select>` / `[contenteditable]` 原生编辑；② `Shift + 点击` 连选在调度 `setCheckedRowIds` 前提前捕获不可变锚点 `anchorId`，避免 React 19 批处理期间 `ref` 覆盖导致区间退化；③ 批量删除自动调用 `countBatchDeleteImpact` 检测未勾选后代子行并弹出确认提示，且所有批量写入/粘贴/CSV 追加均支持单步 `⌘Z` 撤销。
- **验证记录**：`tsc --noEmit` 0 错误；`node scripts/test-contracts.mjs` **493/493 通过**；打包版 `node scripts/tables-smoke.mjs` 全量通过并逐张核验 `20-m2-multi-select-batch-bar.png`、`21-m2-csv-import-dialog.png`、`22-m2-template-gallery-dialog.png`（0 CSP 违规，0 单边色条）。

### M3：看板层级粒度、评分列、进度条与轻量公式列（已完成）

1. **需求细化与失败单测先行**
   - 在 `docs/modules/tables.md` 补充 `TABLE-R23`～`TABLE-R25`，在 `tests/tables-core.test.ts` 与 `tests/tables-layout.test.tsx` 先补齐 `boardRowScope`（`root` / `leaf` / `all`）看板过滤与导出、`rating` 1～5 星校验与均值汇总、`progress` 胶囊进度条渲染及 `tables-formula.ts` 四则/日期差/空值透传/防环/改名同步的失败单测。
2. **契约、安全公式求值器与核心投影实现**
   - 新增 `src/core/tables-formula.ts`，扩展 `tables.ts`、`tables-columns.ts`、`tables-commands.ts`、`tables-projection.ts`、`tables-import.ts`，在投影入口统一完成同行公式求值并接入排序、筛选、分组、父行/表尾 Rollup 及看板三档粒度。
3. **前端看板粒度、星级评分、胶囊进度条与公式编辑 UI 实现**
   - 在看板工具栏与卡片中接入粒度切换及父路径面包屑；实现零内联样式的交互式 5 星评分组件与 20 档量化胶囊进度条；在字段检视器、列头右键菜单与公式格弹窗接入公式编辑与一键插入字段胶囊。
4. **全量编译、打包与 M3 端到端真实截图验收**
   - 运行 `tsc --noEmit`、`node scripts/test-contracts.mjs`、`node scripts/build.mjs`、`node scripts/package.mjs` 与扩展后的 `node scripts/tables-smoke.mjs`，亲自核验 M3 新增截图。

#### M3 实施结果
- **改动影响面**：新增 `src/core/tables-formula.ts`（纯词法扫描与递归下降求值器，零 `eval` / 零 `new Function`，支持 `{列名}`、`+ - * / ()`、`round` / `min` / `max` / `abs` / `ifEmpty`、`daysUntil` / `daysBetween`、循环依赖阻断与列改名引用同步）；扩展 `src/contracts/tables.ts`（`rating` / `formula` 列类型、`progress` 数字格式、可选 `boardRowScope` 与 `formula`）、`src/core/tables-columns.ts`、`src/core/tables-commands.ts`、`src/core/tables-projection.ts`、`src/core/tables-import.ts` 及前端 `tables-cell.tsx`、`tables-grid.tsx`、`tables-drawer.tsx`、`tables-toolbar.tsx`、`tables-board.tsx`、`tables-context-menu.tsx`、`tables.css`。零数据库变更，零外部新增依赖。
- **回归风险点与缓解**：① `TableView.boardRowScope` 与 `TableColumn.formula` 在 `z.strictObject` 中均设为 `.optional()`，老版本已落盘 JSON 文件无需任何迁移即可直接解析；② 看板 `leaf` 与 `all` 粒度使用独立的非折叠树前序遍历（`walkAllUncollapsed`），避免表格视图折叠父行导致看板子项卡片消失；③ 公式行内引用全为空时返回 `null`，保证父行自动让位展示子项 `汇总` 而不被 `0` 覆盖或稀释 `avg`；④ 工具栏右侧操作区统一收拢进 `.tbl-toolbar-right` 并收敛搜索框宽度，确保看板增加粒度分段开关后仍稳定单行展示且导出浮层永不被左侧目录遮挡。
- **验证记录**：`tsc --noEmit` 0 错误；`node scripts/test-contracts.mjs` **498/498 通过**；打包版 `node scripts/tables-smoke.mjs` 全量跑通并逐张核验 `18-m1-export-dropdown-menu.png`、`27-m3-rating-progress-formula-grid.png`、`28-m3-formula-column-inspector.png`、`29-m3-board-leaf-scope.png`（0 CSP 违规，0 单边色条）。

### M4：跨模块工作台联动与大表虚拟滚动（已完成）

1. **需求细化与失败单测先行**
   - 在 `docs/modules/tables.md` 补充 `TABLE-R26`～`TABLE-R28`，在 `tests/tables-core.test.ts` 与 `tests/tables-layout.test.tsx` 先补齐 `buildTaskPayloadFromTableRow`、`computeVirtualRowWindow` 精确高度守恒及 208 行大表 SSR 视口裁剪（零内联 `style`）的失败单测。
2. **项目详情关联表格卡片与表格行一键转今日待办**
   - 在 `projects.tsx` 概览侧栏接入 `ProjectTablesCard`（列表跳转 + 快速新建绑定项目的表格）；在单元格/行右键菜单与详情抽屉接入 `api.tasks.create` 一键转今日待办。
3. **大表视口虚拟滚动与全量收官截图验收**
   - 在 `TablesGrid` 实现 `>= 80` 行自动启用的 `<style>` 高度占位虚拟滚动，跑通全量单测、打包与 M4 端到端截图总验，并输出 `WALKTHROUGH.md`。

#### M4 实施结果
- **改动影响面**：扩展 `docs/modules/tables.md`（`TABLE-R26`～`TABLE-R28`）、`src/core/tables-commands.ts`（`buildTaskPayloadFromTableRow`）、`src/core/tables-projection.ts`（`computeVirtualRowWindow`）、`src/renderer/pages/projects.tsx`（`ProjectTablesCard` 双向跳转与快速新建项目关联表）、`src/renderer/pages/tables-context-menu.tsx`、`src/renderer/pages/tables-drawer.tsx`、`src/renderer/pages/tables.tsx`、`src/renderer/pages/tables-grid.tsx`、`src/renderer/pages/tables-toolbar.tsx`、`src/renderer/pages/tables.css`；新增 `WALKTHROUGH.md` 并更新 `ai-wiki/INDEX.md`。零数据库变更，零外部新增依赖。
- **回归风险点与缓解**：① Blink 在 `border-collapse: separate` 原生 `<table>` 中会折叠空 `<td colspan>` 的大像素高度，通过在占位单元格内放置块级 `.tbl-virtual-spacer-box` 并由作用域 `<style>` 精确注入高度彻底解决，保持 100% 零 DOM 内联 `style`；② 为 `.tbl-scroll-area` 设置 `overflow-anchor: none`，消除浏览器默认滚动锚定在底部占位行高度重算时引发的滚动位置跳变；③ 同步收敛工具栏搜索框宽度与占位符文案（`搜索标题或字段…`），确保表格与看板工具栏均无半字截断或折行。
- **验证记录**：`tsc --noEmit` 0 错误；`node scripts/test-contracts.mjs` **499/499 通过**；打包版 `node scripts/tables-smoke.mjs` 全量跑通并逐张检视 `30-m4-row-sent-to-today.png`、`31-m4-virtual-scroll-grid.png`、`32-m4-project-linked-tables.png`（0 CSP 违规，0 单边色条）。

---

## Progress Checklist

### M1（已完成）
- [x] 补充 `docs/modules/tables.md` 的 `TABLE-R15`～`TABLE-R17` 条目与 M1 单测用例
- [x] 实现 `TableHistoryStack`、`tables.undo/redo/history` 及 `column.move` / 选项删除清洗逻辑
- [x] 实现撤销/重做工具栏与快捷键、父行级联删除确认弹窗、单选/多选选项精细编辑器
- [x] 实现网格行三级落点拖拽（上方/子项/下方）、列头拖拽换序与看板卡片跨栏拖拽
- [x] 完成打包版 E2E 验证并人工检视真实界面截图

### M2（已完成）
- [x] CSV 导入与网格 `⌘V` TSV 区域粘贴
- [x] 多行连选与浮动批量操作栏
- [x] 内置日常场景模板与另存为模板

### M3（已完成）
- [x] 看板层级粒度切换（顶层 / 末级子项 / 平铺全部）与导出同步
- [x] 星级评分列（`rating`）与零内联样式胶囊进度条（`progress`）渲染
- [x] 轻量同行四则运算与日期差公式列（`formula`）及公式配置器

### M4（已完成）
- [x] 项目详情页「关联表格」卡片（列表跳转与快速新建项目关联表）
- [x] 表格行右键菜单与详情抽屉一键派发「今日待办」
- [x] `TablesGrid` 零内联样式大表视口虚拟滚动与收官 E2E 截图总验

---

## Validation

- `./node_modules/.bin/tsc --noEmit`
- `node scripts/test-contracts.mjs`
- `node scripts/build.mjs`
- `node scripts/package.mjs`
- `node scripts/tables-smoke.mjs`（输出并逐张检视真实截图，确保无文字截断、无遮挡、无 CSP 报错、无单边色条）

## 风险 & 回滚（Risks & Rollback）

- **拖拽视觉规范风险**：常规表格拖拽常使用上下 `border-top/bottom` 指示线，但这违反本项目 `AGENTS.md`「全项目严禁上下左右四边单边色条」的铁律。本计划统一使用整行/整列柔和底色 + 四边完整圆角内轮廓 + 明确文字胶囊（如 `↑ 移至上方`、`↳ 设为子项`、`↓ 移至下方`），并在 `tests/tables-layout.test.tsx` 中用正则守卫验证。
- **输入框原生撤销冲突风险**：全局监听 `⌘Z` 时若焦点位于 `<input>` / `<textarea>` / `[contenteditable]` 内，必须放行给浏览器原生文本编辑撤销，仅在表格网格/看板/页面非文本输入焦点下触发表级 `undo` / `redo`。
- **回滚策略**：每个阶段独立推进、独立验收；若某阶段需回退，直接按对应阶段 commit 还原，数据文件结构保持向后兼容。

## Decision Log

- 2026-11-30：经与用户确认，新建 `FTR-2026-11-30-tables-v2` 按 `M1 -> M4` 逐阶段实现并验收；其中 M3 的公式列保持克制，仅支持同行数值四则运算与日期差，避免引入重型表达式引擎。
- 2026-11-30：根据用户交互反馈对 M1 行拖拽落点指示做专项增强——拖到目标行上方/下方时，在真实落点行缝处渲染带层级缩进圆点的圆角粗指示线（`3px` 实心条 + 首端圆点，清晰对齐目标 `depth`）；拖到目标行中部设为子项时，除高亮父行外，在目标父行子树的实际末尾位置渲染缩进至 `depth + 1` 的专属虚线子项预览槽位（展示被拖行标题与最终出现位置）。
- 2026-11-30：继续统一列拖拽指示与重排动效——① 列头拖动时在目标列左/右缝渲染顶部带圆点、自 `<thead>` 贯通 `<tbody>` 与 `<tfoot>` 的全高 `3px` 竖向指示线；② 在 `TablesGrid` 与 `TablesBoard` 引入基于 `useLayoutEffect` + Web Animations API（`Element.prototype.animate`，零内联 `style` 属性，完全兼容 CSP）的 **FLIP 位移动画**（`220ms cubic-bezier(0.22, 1, 0.36, 1)`）与 **落定柔和呼吸脉冲**（`.is-just-moved` `680ms`），使行换序/升降级、列换序及看板卡片跨栏移动均具备丝滑推开让位与落点追踪反馈（自动遵循 `prefers-reduced-motion: reduce`）。
- 2026-11-30：按用户反馈精简行内快捷栏并新增全单元格右键菜单（`TABLE-R18`）——标题格悬停区仅保留「详情」按钮，移除行内「添加子行 / 缩进 / 升级 / 删除」图标堆叠；在任意行的任意单元格右键，弹出零内联样式（经 `<style>` 坐标下发 + 视口边界自动翻转钳制）的上下文菜单，同时包含「当前单元格专属操作」与「整行层级操作（含详情、新建同级/子行、缩进/升级、展开折叠、删除）」。
- 2026-11-30：继续收拢工具栏导出入口并下放列配置到表头右键菜单（`TABLE-R12` 更新 + `TABLE-R19`）——① 将工具栏原本并排的「复制 MD」「CSV」收拢为统一的「导出」下拉菜单（含复制 Markdown、导出 `.csv` 文件与复制 CSV 文本）；② 支持在任意列标题 `<th>` 右键直接修改列名、字段类型、数字格式、父行/底部汇总方式、唤起单选/多选选项与配色管理、升/降序排序、按列分组、在左/右侧插入新列（扩展 `column.add.beforeColumnId` 原子插入）、左右移列、隐藏/恢复隐藏列及删除列。
- 2026-11-30：启动 M2（`TABLE-R20`～`TABLE-R22`）——① 为避免渲染端乐观 `applyTableCommand` 与主进程 `FileTablesStore.apply` 在批量粘贴/CSV 追加时各自生成不同随机 UUID 导致状态抖动，设计确定性原子命令 `table.upserts`：在客户端由 `tables-import.ts` 预计算新增列、新增单选/多选选项、更新行与追加行的确定性 ID，再由纯函数 `applyTableCommand` 统一校验防环、赋 `rank` 并单步入历史栈；② CSV 导入在渲染端经 `<input type="file">` 读取文本后校验传入（上限 2 MB，不向主进程传递任何本机路径）；③ 自定义模板独立持久化于 `userData/tables/templates.json`，不触碰 SQLite 数据库。
- 2026-11-30：完成 M2 后的 6 项交互打磨与标题列排序 Bug 修复——① 移除视图栏独立「删除此视图」按钮，新增视图标签右键菜单（重命名、表格/看板类型互转、`view.duplicate` 复制视图、删除视图）；② 工具栏「筛选 / 排序 / 多级分组」精简为纯图标 + `data-hint` 悬停提示（保留「字段与汇总」文字），并将「字段与汇总」重构为清爽的左列目录 + 右侧单字段精细检视器双栏布局；③ 修复点击「标题 / 层级」列头把 `'title'` 误填进 `ViewSort.id` 导致 `Invalid uuid` 校验报错的问题，收拢为 `buildColumnSortList` 纯函数（详见 `BUGFIX_title_sort_invalid_uuid.md`）；④ 文本列（`text`）升级为自动防右侧越界的多行 `<textarea>` 浮层 + 一键展开 780px 宽屏长文阅读/撰写弹窗（`LongTextEditorDialog`），同时优化详情抽屉多行标题与备注沉浸编辑；⑤ 增加点击空白区域或非编辑态 `Escape` 取消单元格选中框；⑥ 统一数字列叶子数值、父行自动汇总（`汇总 ¥...`）与表尾汇总的右侧数字轴线对齐。
- 2026-11-30：启动 M3（`TABLE-R23`～`TABLE-R25`）——① `TableView.boardRowScope` 采用可选枚举 `'root' | 'leaf' | 'all'`（缺省等价 `'root'`），无需迁移既有 JSON 文件即可平滑兼容；`leaf` 与 `all` 模式按树前序收集全部匹配条目而不受表格视图折叠态影响，并为子项卡片附带父级面包屑；② 胶囊进度条严格遵守 CSP 零内联 `style` 与禁单边色条规范，采用 20 档量化 CSS 类（`.tbl-prog-0`～`.tbl-prog-20`）绘制完整四边圆角胶囊轨道；③ `tables-formula.ts` 采用纯递归下降解析器（零 `eval`），当行内所有被引用字段均为空时返回 `null` 以确保父行自动显示子项 `汇总` 且不稀释 `avg` 均值，并在列重命名时自动同步改写公式中的 `{列名}` 引用。
- 2026-11-30：启动 M4（`TABLE-R26`～`TABLE-R28`）——① 项目联动采用最小侵入方案：在 `projects.tsx` 概览右侧栏增加 `ProjectTablesCard` 实时过滤 `projectId` 匹配的表格并复用 `NameDialog` 新建关联表格，不改动 SQLite schema；② 行转今日待办复用 `api.tasks.create` 标准契约（自动带入父级标题前缀、表格关联 `projectId`、今日 `planned` 日期及首个有效日期列作为 `due`）；③ `TablesGrid` 虚拟滚动在可见未分组行数 `>= 80` 时启用，经受控 `<style>` 为首尾 `.tbl-virtual-spacer` 注入精确像素高度，既遵守 CSP 零 DOM 内联 `style` 约束，又保证原生 `<table>` 的 sticky 表头、sticky 首列与 sticky 表尾列宽严丝合缝。
