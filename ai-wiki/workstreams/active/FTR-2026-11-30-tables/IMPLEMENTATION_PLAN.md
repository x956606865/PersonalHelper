# 多层级表格模块（Tables）实施计划

- Workstream ID：`FTR-2026-11-30-tables`
- 创建日期：2026-11-30
- 状态：M1–M4（已完成，待归档）

## 背景

日常整理账单订阅、物品比价、阅读观影清单或多级事项拆解时，传统待办列表缺少多维结构化字段，而 Notion 数据库又因「每行都是重型嵌套文档页」导致连续键盘录入和父子层级调整偏重。因此需要在 `reiPanel` 中提供一个**轻文档、强结构、快键盘、易扩展**的多层级表格模块，且代码架构必须清晰正交，以便后续频繁迭代需求时不产生历史包袱。

## 目标（Goals）

1. 新增一级导航模块「表格」（`tables`），支持左栏可折叠表目录、分组归类与可选关联项目（`projectId`）。
2. 实现基于**列类型注册表（Column Spec Registry）**与**纯函数命令归约器（Command Reducer）**的核心引擎，解耦列行为、层级树变换、视图投影与底层持久化。
3. 支持多层级父子行树（无限缩进、折叠/展开、防环校验、级联删除）与父行/底部自动汇总（Rollup：求和、均值、最值、完成率、已填计数）。
4. 支持多视图保存切换（`表格视图` + `看板视图`）、树感知的搜索与多条件筛选、多列排序、1～2 级分组折叠、右侧滑出详情抽屉（全字段纵向编辑 + 子项导航 + Markdown 备注）以及 CSV / Markdown 复制导出。
5. 采用 `userData/tables/` 独立原子 JSON 存储（`TablesStore` 抽象接口），零外部新增依赖、零 SQLite 数据库变更、零 DOM 内联样式（严格兼容 CSP）、零单边色条（严格符合 `AGENTS.md`）。

## 非目标（Non-goals）

- 首版不做跨表双向关联（Relation）与自定义表达式公式引擎（Formula），但通过列类型注册表预留平滑扩展口。
- 不修改任何现有 SQLite 数据库表或执行任何 DB 迁移。
- 不引入第三方 DataGrid 或拖拽/虚拟列表依赖库。

## 影响范围

### 新增

- `docs/modules/tables.md`：模块需求条目（`TABLE-R1`～`TABLE-R14`）。
- `src/contracts/tables.ts`、`src/contracts/tables-wire.ts`：Zod v4 数据契约、命令判别联合与 IPC 通道定义。
- `src/core/tables-rank.ts`：字典序 Fractional Indexing 排序键生成纯函数。
- `src/core/tables-columns.ts`：列类型注册表（归一化、比较、筛选操作符匹配、Rollup 汇总计算、文本格式化）。
- `src/core/tables-commands.ts`：纯函数状态归约器 `applyTableCommand` 与示例/空白表工厂。
- `src/core/tables-projection.ts`：纯函数视图投影管线（父子树构建、自底向上父级汇总、树感知搜索筛选、多级分组、看板分栏、CSV/Markdown 导出）。
- `src/main/tables-store.ts`、`src/main/tables-host.ts`：`TablesStore` 接口与基于 `json-file.ts` 的单表隔离原子存储及 IPC Host。
- `src/client/tables-client.ts`、`src/mocks/tables.ts`：渲染端类型安全 Client 与同构内存 Mock。
- `src/renderer/pages/tables.tsx`、`tables-toolbar.tsx`、`tables-grid.tsx`、`tables-cell.tsx`、`tables-board.tsx`、`tables-drawer.tsx`、`tables.css`：职责单一、低圈复杂度的前端组件拆分。
- `tests/tables-core.test.ts`、`tests/tables-store.test.ts`、`tests/tables-layout.test.tsx`：核心纯函数、持久化与 SSR 布局/CSP/禁单边色条单测。
- `scripts/tables-smoke.mjs`：打包版针对性 E2E 与真实界面截图验收脚本。

### 修改（最小化边界接入）

- `src/contracts/navigation.ts`、`src/main/navigation-settings.ts`：注册 `tables` 导航项。
- `src/contracts/desktop.ts`、`src/preload/index.ts`、`src/main/app.ts`：暴露 `window.reiPanel.tables` 并绑定 `verifySender` IPC 处理。
- `src/renderer/components/icon.tsx`、`src/renderer/app.tsx`：新增 `table` 图标与主导航路由挂载。
- `scripts/test-contracts.mjs`：纳入新增浏览器安全检查与单元测试。
- `ai-wiki/`：同步更新 `INDEX.md`、`project-capabilities.md`、`project-structure.md` 及本 Workstream 文档。

## 实施步骤（Implementation Steps）

### M1：契约定义与纯函数核心引擎（已完成）

1. 先编写 `tests/tables-core.test.ts`，覆盖 Fractional Rank、列类型归一化与汇总、父子行增删/缩进/升级/防环移动、树感知筛选与搜索、1～2 级分组、看板投影与 CSV/Markdown 导出。
2. 实现 `src/contracts/tables.ts`、`src/contracts/tables-wire.ts`、`src/core/tables-rank.ts`、`src/core/tables-columns.ts`、`src/core/tables-commands.ts`、`src/core/tables-projection.ts`，跑通单测与浏览器 bundle 检查。

### M2：可插拔持久化存储、IPC Host 与 Client/Mock（已完成）

1. 先编写 `tests/tables-store.test.ts`，覆盖首次示例表初始化、创建/重命名/复制/删除、串行命令写入、损坏文件隔离恢复以及 Client/Mock 往返校验。
2. 实现 `src/main/tables-store.ts`、`src/main/tables-host.ts`、`src/client/tables-client.ts`、`src/mocks/tables.ts`，并最小化接入 `navigation`、`desktop`、`preload` 与 `main/app.ts`。

### M3：模块化多层级表格、看板与右侧详情抽屉 UI（已完成）

1. 先编写 `tests/tables-layout.test.tsx`，校验树形行、分组头、详情抽屉 SSR 结构及零内联 `style` 属性、零单边色条 CSS 规则。
2. 实现拆分清晰的 `tables.tsx`、`tables-toolbar.tsx`、`tables-grid.tsx`、`tables-cell.tsx`、`tables-board.tsx`、`tables-drawer.tsx` 与 `tables.css`，接入 `app.tsx` 与 `icon.tsx`。

### M4：全量编译、桌面打包与针对性 E2E 截图验收（已完成）

1. 执行 `npm run typecheck`、`npm run test:contracts`、`npm run build`、`npm run package`。
2. 编写并运行 `scripts/tables-smoke.mjs`，在打包版 `Rei 工作台.app` 中实测多层级树操作、内联编辑、多级分组、看板切换、详情抽屉备注、重启持久化，输出浅色/深色多场景真实截图并逐张人工检视。
3. 回填 `WALKTHROUGH.md` 与 `ai-wiki/INDEX.md`。

## Progress Checklist

- [x] M1：契约定义与纯函数核心引擎（含 `tests/tables-core.test.ts`）
- [x] M2：原子 JSON 存储层、IPC Host 与 Client/Mock（含 `tests/tables-store.test.ts`）
- [x] M3：多层级表格、工具条、看板与右侧详情抽屉 UI（含 `tests/tables-layout.test.tsx`）
- [x] M4：打包版 E2E 验证与深浅色真实截图核验（含 `scripts/tables-smoke.mjs` 与 `WALKTHROUGH.md`）

## Validation

- `npm run typecheck`
- `npm run test:contracts`
- `npm run package`
- `node scripts/tables-smoke.mjs`（含真实截图输出与人工检视）

## 风险 & 回滚（Risks & Rollback）

- **需求频繁演进风险**：通过「列注册表 `COLUMN_SPECS` + 命令判别联合 `TableCommand` + 存储接口 `TablesStore`」三层隔离，后续增删列类型、增加新视图或切换底层存储均只需局部扩展单一模块。
- **CSP 拦截风险**：渲染端严禁任何 JSX `style={{ ... }}` 内联属性，动态列宽统一通过单 `<style>` 节点注入类名规则（`style-src-elem` 允许）。
- **回滚方式**：模块数据独立存放在 `userData/tables/`，回滚只需移除新增的 `tables*` 文件及 `app.tsx` / `app.ts` / `preload/index.ts` / `navigation.ts` 中的挂载点，不影响任何已有模块与数据库。

## Decision Log

- 2026-11-30：首版采用 `TablesStore` 接口配合单表一个原子 JSON 文件（`userData/tables/<id>.json`）落盘，不改动 SQLite，既严格遵守数据库变更约束，也让早期数据结构调整零迁移负担；未来若单表上升至十万行级只需替换 `TablesStore` 实现即可。
