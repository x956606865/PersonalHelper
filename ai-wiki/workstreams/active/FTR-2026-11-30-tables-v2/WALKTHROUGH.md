# 多层级表格二期增强（Tables V2）完成说明（WALKTHROUGH）

- Workstream ID：`FTR-2026-11-30-tables-v2`
- 完成日期：2026-11-30
- 覆盖阶段：M1（已完成） · M2（已完成） · M3（已完成） · M4（已完成）
- 对应需求条目：`TABLE-R15` ～ `TABLE-R28`（及 `TABLE-R3`、`TABLE-R6`、`TABLE-R7`、`TABLE-R12` 深化）

---

## 1. 概述（改了什么）

### 用户视角
在首版多层级表格（`TABLE-R1`～`TABLE-R14`）之上，完整补齐了高频日常整理所需的四大能力块与精细交互打磨：
1. **安全感、直觉拖拽与右键操作体系（M1 + 交互精修）**：
   - 支持每表独立 50 步有界撤销/重做（工具栏按钮与全局 `⌘Z` / `⇧⌘Z`）及含子行级联删除二次确认；
   - 支持多层级行拖拽（上方/下方 `3px` 层级缩进圆点落点线 + 中部拖入专属虚线子项落点槽位）、列头全高竖线拖拽换序、看板卡片跨栏拖拽，并配有零内联样式的 Web Animations API **FLIP 位移动画**与落定柔和脉冲；
   - 精简行内悬停按钮仅保留「详情」，新增任意单元格右键菜单、列标题右键快捷配置菜单、视图标签右键菜单（重命名/切换形态/复制/删除视图）、紧凑纯图标工具栏悬停提示、主从双栏「字段与汇总」管理窗、防越界多行文本浮层 + `780px` 宽屏长文编辑弹窗、空白处点击失焦以及数字列全列右轴对齐。
2. **数据导入、区域粘贴、批量处理与场景模板（M2）**：
   - 支持 RFC 4180 CSV / TSV 导入（自动列类型推断与「层级」列父子树还原）及网格 `⌘V` 二维多行多列区域粘贴（单步 `⌘Z` 撤销）；
   - 支持单行勾选、`Shift + 点击` 范围连选、表头全选与底部浮动批量操作栏（批量改值、缩进/升级、级联安全删除）；
   - 提供 6 类内置日常场景模板及「另存为模板」自定义模板持久化能力。
3. **看板层级粒度、星级评分、胶囊进度条与轻量公式（M3）**：
   - 看板视图支持「仅顶层 / 末级子项 / 平铺全部」三档卡片粒度一键切换，子项卡片自动携带父级面包屑并同步 Markdown / CSV 导出口径；
   - 新增 1～5 星直点评分列（`rating`）与 20 档量化圆角胶囊进度条格式（`progress`）；
   - 新增零 `eval` 的纯函数同行公式列（`formula`），支持 `{列名}` 四则运算、`round` / `min` / `max` / `abs` / `ifEmpty`、`daysUntil({日期列})` 与 `daysBetween`，支持父行空引用自动让位汇总与列改名自动改写公式引用。
4. **跨模块工作台联动与大表视口虚拟滚动（M4）**：
   - 「项目」详情页「概览」侧栏新增「关联表格」卡片，支持双向跳转与直接新建绑定当前项目的表格；
   - 行右键菜单与详情抽屉支持一键将条目（含父级标题前缀、关联 `projectId` 与行内截止日期）派发至「今日待办」；
   - 未分组大表（可见行 `>= 80`）自动启用基于 `useLayoutEffect` 与受控 `<style>` 高度占位行的视口虚拟滚动，大幅降低 DOM 节点数的同时保持固定表头、固定首列与表尾汇总对齐。

### 系统视角
全程延续 `contracts -> core -> main/client/mocks -> renderer` 四层防腐解耦架构，**零 SQLite 数据库 schema 变更**、**零外部新增 npm 依赖**、**零 DOM 内联 `style` 属性**（严格遵守 `style-src 'self'; style-src-elem 'self' 'unsafe-inline'`）、**零单边色条**（严格遵守 `AGENTS.md` 规范）。

---

## 2. 关键架构与设计决策（提炼自 Decision Log）

1. **确定性批量命令 `table.upserts` 消除乐观更新与落盘抖动**：CSV 追加与网格 `⌘V` 粘贴在客户端由 `tables-import.ts` 预生成新增列、新增选项与追加行的确定性 UUID，再交由纯函数 `applyTableCommand` 原子校验入栈，使渲染端乐观状态与主进程文件落盘 100% 一致且支持单步 `⌘Z` 撤销。
2. **零内联样式实现复杂动态坐标、列宽、动画与虚拟滚动**：
   - 动态列宽与虚拟滚动首尾占位行高度统一通过作用域 `<style>`（`.tbl-scope-<id>`）注入；
   - 右键上下文菜单坐标通过组件级 `<style>`（`#tbl-ctx-...`）配合 `useLayoutEffect` 视口防越界钳制下发；
   - 胶囊进度条采用 `.tbl-prog-0`～`.tbl-prog-20` 量化类名；行列与看板重排动画使用 `Element.prototype.animate`（WAAPI FLIP）。
3. **同行无 `eval` 公式与多层级汇总的自然协同**：公式在 `projectTableView` 入口统一求值注入投影快照；当行内所有被引用字段均为空时返回 `null` 而非 `0`，使父分类行自动让位展示子项 `汇总` 且不稀释 `avg` 均值。
4. **向后兼容的磁盘文件扩展**：`TableView.boardRowScope`、`TableColumn.formula` 等新属性在 `z.strictObject` 中定义为 `.optional()`，无需迁移既有 `userData/tables/*.json` 文件即可直接加载。

---

## 3. 主要改动范围

- **契约层**：`src/contracts/tables.ts`、`src/contracts/tables-wire.ts`
- **纯核心层**：
  - `src/core/tables-history.ts`（有界撤销/重做栈）
  - `src/core/tables-import.ts`（RFC 4180 CSV/TSV 解析、类型推断与区域粘贴构造）
  - `src/core/tables-templates.ts`（6 类内置场景模板与自定义模板快照/实例化）
  - `src/core/tables-formula.ts`（零 `eval` 词法与递归下降公式求值器）
  - `src/core/tables-columns.ts`、`src/core/tables-commands.ts`、`src/core/tables-projection.ts`
- **主进程 / 客户端 / Mock 层**：`src/main/tables-store.ts`、`src/main/tables-host.ts`、`src/client/tables-client.ts`、`src/mocks/tables.ts`
- **渲染层与跨模块联动**：
  - `src/renderer/pages/tables.tsx`、`tables-grid.tsx`、`tables-board.tsx`、`tables-toolbar.tsx`、`tables-cell.tsx`、`tables-drawer.tsx`、`tables-context-menu.tsx`、`tables-import-dialog.tsx`、`tables-motion.ts`、`tables.css`
  - `src/renderer/pages/projects.tsx`（项目概览「关联表格」双向联动卡片）
  - `src/renderer/components/icon.tsx`
- **测试与需求文档**：`docs/modules/tables.md`、`tests/tables-core.test.ts`、`tests/tables-store.test.ts`、`tests/tables-layout.test.tsx`、`scripts/tables-smoke.mjs`

---

## 4. 如何运行与验证

```bash
# 1. 全量 TypeScript 类型检查
./node_modules/.bin/tsc --noEmit

# 2. 全量契约、核心逻辑、文件存储与零内联样式 SSR 布局单测
node scripts/test-contracts.mjs

# 3. 编译并打包 macOS 桌面应用
node scripts/build.mjs
node scripts/package.mjs

# 4. 运行覆盖 M1～M4 全部特性的端到端冒烟与真实截图核验
node scripts/tables-smoke.mjs
```

---

## 5. 边界情况与已知限制

- **公式范围边界**：遵循轻量易用定位，公式列仅作用于同一行内字段四则运算、数值取整/极值及日期天数差，不支持跨表查询或图灵完备脚本。
- **分组态与自由拖拽/虚拟滚动边界**：当表格开启了 1～2 级多级分组时，行顺序由分组桶驱动，因此自由 `rank` 拖拽手柄与平铺行虚拟裁剪仅在未分组视图下启用。
- **行转今日待办单向派发**：通过「转今日待办」创建的待办任务独立归入「待办 / 今日」模块管理（遵循任务契约 `source: null` 普通手动任务模型），后续在任务模块勾选完成不会反向改动原表格单元格。

---

## 6. 回滚说明

- 本 Workstream 按 `M1`、`M2`、交互修复、`M3`、`M4` 分阶段独立提交，且未改动任何 SQLite 数据库表结构；如需回退任意阶段，按对应 commit 执行 `git revert` 即可。自定义模板独立存放在 `userData/tables/templates.json`，互不影响既有表格数据。

---

## 7. Release Checklist

- [x] `./node_modules/.bin/tsc --noEmit` 0 错误
- [x] `node scripts/test-contracts.mjs` 499 / 499 全部通过（含 CSP 零内联 `style` 属性扫描与 CSS 禁单边色条正则守卫）
- [x] `node scripts/build.mjs` 与 `node scripts/package.mjs` 构建打包通过
- [x] `node scripts/tables-smoke.mjs` 打包版 Electron 全链路 E2E 通过，32 张浅色/深色与交互态真实界面截图逐张人工审阅无遮挡、无截断、无单边色条、无 CSP 报错
