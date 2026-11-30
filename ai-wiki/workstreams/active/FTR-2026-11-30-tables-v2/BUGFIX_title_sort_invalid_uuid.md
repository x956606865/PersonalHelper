# 多层级表格「标题 / 层级」列头排序报错 `Invalid uuid` 根因分析与修复说明

- 关联 Workstream：`FTR-2026-11-30-tables-v2`
- 记录日期：2026-11-30
- 涉及文件：
  - `src/contracts/tables.ts`
  - `src/core/tables-commands.ts`
  - `src/renderer/pages/tables-grid.tsx`
  - `src/renderer/pages/tables-context-menu.tsx`
  - `tests/tables-core.test.ts`

## 1. Bug 现象介绍

在「表格」模块中：
- 点击任意自定义列（如「分类」「状态」「年度开销」「下次续费 / 节点」）的列头按钮，或在其列头右键菜单中选择「按此列升序 / 降序」，均可正常切换升序（`↑`）、降序（`↓`）与恢复手动顺序；
- 但当点击首列 **「标题 / 层级」** 的列头按钮（或在标题列头右键菜单中选择升序/降序）时，排序不会生效，界面右上角直接弹出契约校验错误提示：**`Invalid uuid`**。

## 2. 产生原因（Root Cause）

问题源于 **排序规则实体主键 `ViewSort.id` 与排序目标字段标识 `ViewSort.columnId` 的类型契约混淆**，且该混淆被自定义列的巧合结构掩盖：

1. **契约层定义（`src/contracts/tables.ts`）**：
   - `fieldTargetSchema = z.union([z.literal('title'), taskIdSchema])`：合法的列目标既可以是固定首列字面量 `'title'`，也可以是自定义列的 UUID；
   - `viewSortSchema = z.strictObject({ id: taskIdSchema, columnId: fieldTargetSchema, direction: sortDirectionSchema })`：每条排序规则自身的列表项主键 `id` **必须是合法 UUID**（`taskIdSchema = z.string().uuid()`），以便在工具栏「排序规则面板」中作为稳定的规则行唯一键增删改。
2. **工具栏排序面板与表头快捷排序的不一致实现**：
   - 工具栏 `SortBarPanel`（`tables-toolbar.tsx`）新增排序规则时，正确调用了 `{ id: newTableEntityId(), columnId: firstTarget, direction: 'asc' }`；
   - 然而网格表头点击排序（`tables-grid.tsx`）与表头右键菜单排序（`tables-context-menu.tsx`）在快捷构造 `ViewSort` 时，直接把列标识填进了规则主键 `id`：
     - 自定义列写了 `{ id: col.id, columnId: col.id, direction: 'asc' }` —— 因为自定义列的 `col.id` 恰好本身就是一个 UUID，所以侥幸通过了 `viewSortSchema` 的 `z.string().uuid()` 校验，掩盖了语义混用；
     - 首列「标题 / 层级」照搬同一模式写了 `{ id: 'title', columnId: 'title', direction: 'asc' }` —— 当命令进入 `applyTableCommand` 执行 `tableCommandSchema.safeParse(rawCommand)` 时，`id: 'title'` 立即触发 Zod 的 `Invalid uuid` 校验失败并中止归约。

## 3. 修复思路与当前修复方式

### 修复思路
1. **收拢单一纯函数入口，消除多处手拼 `ViewSort`**：表头左键三态循环（`无 -> asc -> desc -> 无`）与表头右键显式指定（`asc` / `desc` / `clear`）本质都是「针对某一 `FieldTarget` 计算下一组 `ViewSort[]`」，不应在多个 UI 组件中重复手写对象字面量。
2. **严格区分「规则实体 ID」与「目标列标识」**：新建 `ViewSort` 时一律通过 `newTableEntityId()` 生成合法 UUID；若当前视图已存在针对同一 `columnId` 的排序规则，则直接复用原有的 `existing.id`，既满足 `viewSortSchema` UUID 约束，又保证 React 渲染列表 key 与命令幂等稳定。

### 具体修改
1. **核心层抽取统一构造器（`src/core/tables-commands.ts`）**：
   - 新增并导出纯函数 `buildColumnSortList(currentSorts, target, mode)`，支持 `'cycle' | 'asc' | 'desc' | 'clear'` 四种模式：
     - 当需要生成排序项时，统一构造 `{ id: existing?.id ?? newTableEntityId(), columnId: target, direction }`；
     - 无论 `target` 是 `'title'` 还是自定义列 UUID，`ViewSort.id` 始终为合法 UUID。
2. **UI 层全面复用（`tables-grid.tsx` & `tables-context-menu.tsx`）**：
   - `tables-grid.tsx` 中「标题 / 层级」列头 `onClick` 与自定义列 `ColumnHeaderCell` 的 `onToggleSort` 统一改为调用 `buildColumnSortList(view.sorts, target, 'cycle')`；
   - `tables-context-menu.tsx` 中 `TableHeaderContextMenu` 的升序/降序/取消排序统一改为调用 `buildColumnSortList(view.sorts, target, dir ?? 'clear')`。
3. **测试防回归加固**：
   - 在 `tests/tables-core.test.ts` 新增回归单测：对 `'title'` 连续执行 `cycle`（`asc -> desc -> []`）与显式 `asc/desc`，并逐次送入 `applyTableCommand` 验证通过完整 Zod Schema 校验且正确完成多层级标题排序投影；
   - 在 `scripts/tables-smoke.mjs` 增加真实桌面端 E2E 用例：连续点击「标题 / 层级」表头验证 `ascending -> descending -> none` 状态切换且页面零 `Invalid uuid` 报错。
