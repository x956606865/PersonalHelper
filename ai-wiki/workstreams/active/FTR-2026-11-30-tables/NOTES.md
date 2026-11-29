# FTR-2026-11-30-tables 技术笔记与已核实事实

## 1. 架构分层（防腐化约定）

- **契约层（`src/contracts/tables.ts`、`tables-wire.ts`）**：只放纯数据结构、Zod v4 校验器（`zod` 4.6.7 中 `z.record(keySchema, valueSchema)` 须传双参数）和 `TableCommand` 判别联合，不含状态逻辑。
- **核心纯函数层（`src/core/tables-*.ts`）**：
  - `tables-rank.ts`：62 进制字典序中点算法，保证行插入、拖拽与升降级只改目标行 `rank`。
  - `tables-columns.ts`：唯一维护各列类型的默认值、值清洗、排序对比、筛选操作符、父行/分组汇总计算和纯文本导出格式，禁止在 UI 组件里散落列类型计算 `switch`。
  - `tables-commands.ts`：纯归约器 `applyTableCommand(doc, cmd, now)`，主进程存储与前端 Mock 共用同一份状态机。
  - `tables-projection.ts`：无副作用投影管线 `projectTableView(doc, view, search)`，一次性输出树形行（含深度、子项数、父级自动汇总字典）、可选 1～2 级分组区块、看板分栏与全表底部汇总。
- **持久化层（`src/main/tables-store.ts`）**：通过 `TablesStore` 接口隔离文件读写，底层复用 `src/main/json-file.ts` 的临时文件原子 `rename`。
- **渲染层（`src/renderer/pages/tables*.tsx`）**：按「页面骨架与侧栏 / 顶部筛选排序分组浮层 / 多层级网格与键盘导航 / 单元格编辑器 / 看板视图 / 右侧详情抽屉」拆分为 6 个小文件，单文件保持单一职责与低圈复杂度。

## 2. 已核对的平台与 UI 约束

- **CSP 策略**（`src/renderer/index.html`）：`style-src 'self'; style-src-elem 'self' 'unsafe-inline'`。DOM 元素上的 `style="..."` 属性会被浏览器拦截，动态列宽统一通过 `<style>` 元素注入 `#tbl-scope .tbl-col-<id> { width: ...px }`，树缩进统一使用预定义类名 `.tbl-depth-0` ～ `.tbl-depth-8`。
- **禁单边色条**（根目录 `AGENTS.md`）：选中行、当前表、当前视图、分组头、键盘焦点格及树形缩进均不得使用 `border-left` / `border-right` / `border-top` / `border-bottom` 或内阴影伪元素绘制单边色条；键盘焦点单元格使用完整四边内轮廓 `box-shadow: inset 0 0 0 1.5px var(--primary)`，选中态使用整项柔和底色。
- **横向滚动防竖向闪烁**（`ai-wiki/conventions.md`）：顶部视图胶囊栏等横向滚动容器须同时声明 `overflow-x: auto; overflow-y: hidden`。
