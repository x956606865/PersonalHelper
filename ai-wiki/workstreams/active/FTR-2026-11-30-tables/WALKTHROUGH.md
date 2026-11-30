# 多层级表格模块（Tables）完成说明（WALKTHROUGH）

- Workstream ID：`FTR-2026-11-30-tables`
- 完成日期：2026-11-30
- 状态：M1–M4（已完成，待归档）

## 1. 架构分层与防屎山设计

为支持后续对列类型、视图形态、公式/关联及底层存储的持续演进，首版按严格的单向依赖拆分为 4 层：

1. **契约与命令协议层**（`src/contracts/tables.ts`、`src/contracts/tables-wire.ts`）
   - 使用 Zod v4 定义 `TableDocument`、`TableColumn`、`TableView`、`TableRow` 与单一命令判别联合 `TableCommand`，前后端与内存 Mock 共用同一套入参/出参校验。
2. **零副作用核心纯函数层**（`src/core/tables-*.ts`）
   - `tables-rank.ts`：62 进制字典序 Fractional Indexing（保证尾位非 `'0'` 不变量），插入同级行、缩进/升级或移动父子层级时仅更新单行 `rank`。
   - `tables-columns.ts`：集中式列类型注册表 `COLUMN_SPECS`，统一收敛 `text` / `number` / `select` / `multiSelect` / `checkbox` / `date` / `url` 的值清洗、排序比较、筛选匹配、Rollup 汇总计算与文本导出，避免在 UI 组件散落分支判断。
   - `tables-commands.ts`：确定性纯归约器 `applyTableCommand(doc, cmd, now)`，内置父子移动环路检测、级联删除子行、删除列时同步清理单元格及视图引用。
   - `tables-projection.ts`：纯投影管线 `projectTableView(doc, view, search)`，自底向上计算父行子项自动汇总（求和/均值/最值/完成进度/计数），支持树感知检索筛选、1～2 级分组折叠、分栏看板投影与 CSV/Markdown 导出。
3. **可插拔持久化与 IPC 层**（`src/main/tables-store.ts`、`src/main/tables-host.ts`、`src/client/tables-client.ts`、`src/mocks/tables.ts`）
   - 通过 `TablesStore` 接口隔离落盘细节，首版采用 `FileTablesStore` 将索引与各表独立保存在 `userData/tables/`（复用 `json-file.ts` 临时文件原子 `rename`），不触碰任何 SQLite 表结构，后续数据结构演进零迁移包袱。
4. **单一职责渲染组件层**（`src/renderer/pages/tables*.tsx`、`tables.css`）
   - 按目录侧栏与视图壳（`tables.tsx`）、筛选排序分组与列管理（`tables-toolbar.tsx`）、多层级键盘网格（`tables-grid.tsx`）、类型化单元格编辑器（`tables-cell.tsx`）、分栏看板（`tables-board.tsx`）、右侧滑出详情抽屉（`tables-drawer.tsx`）拆分。
   - 动态列宽经受控 `<style>` 元素下发，零 DOM 内联 `style` 属性；选中行、焦点单元格与多级分组统一使用柔和底色与四边完整内轮廓，严禁单边色条。

## 2. 验证结果

- **类型检查**：`./node_modules/.bin/tsc --noEmit` 通过（0 error）。
- **契约、核心、存储与 SSR 布局单测**：`node scripts/test-contracts.mjs` 全部 **488 项测试通过**（含新增 `tests/tables-core.test.ts`、`tests/tables-store.test.ts`、`tests/tables-layout.test.tsx` 及 `dd40645..ca2b482` 评审回归用例）；Git 工作台集成单测 `tests/git-runner-workbench.test.ts` **38 项测试通过**。
- **桌面构建与打包**：`node scripts/build.mjs` 与 `node scripts/package.mjs` 成功生成 `out/Rei 工作台-darwin-arm64/Rei 工作台.app`。
- **打包版针对性 E2E 与真实界面截图自审**：运行 `node scripts/tables-smoke.mjs` 通过，输出并逐张核验 9 张真实截图：
  1. `01-tree-grid-light.png`：验证默认多层级父子行缩进、父行自动汇总（含父行自身日期与 `子项` 汇总单行并存 `#12`）、数字非法输入保留原值提示（`#6`）、四边圆角内轮廓焦点框及单行底部汇总栏。
  2. `02-side-peek-drawer-light.png`：验证右侧详情抽屉全属性表单、抽屉内新增子项实时联动及 Markdown 备注渲染。
  3. `03-multi-level-grouping-light.png`：验证「分类 → 状态」二级折叠分组头、横向滚动粘性定位、二级分组内汇总（`#18`）以及折叠父行后分组汇总保持不变（`#8`）。
  4. `04-board-view-light.png`：验证按单选列分栏的看板视图、子项角标、卡片快捷改状态及看板 Markdown 仅导出可见卡片（`#9`）。
  5. `05-columns-rollup-dialog-light.png`：验证字段增删改序、数字格式与父行汇总规则配置弹窗。
  6. `06-custom-table-dark.png`：验证深色模式下新建自定义表、行缩进嵌套、单元格内即时新建彩色标签、文字对比度与重启持久化。
  7. `07-review-type-change-preserved.png`：验证单选列切换为文本列保留可读标签名（而非选项 UUID），重启并切回单选后无损还原彩色胶囊（`#2`）。
  8. `08-git-dual-stash-fixed.png`：验证双作用域 Stash（含独立 `stash^2` 暂存快照）在仅恢复工作树时准确识别为冲突/待恢复而非已一致（`#4`），并引导查看「已暂存」作用域。
  9. `09-git-empty-gitkeep-fixed.png`：验证缺失的 0 字节空文件在「对比当前」模式下准确提示“待恢复新增空文件（0 B）”而非误报已生效（`#11`）。

> 评审报告 `docs/plans/2026-11-30-review-dd40645-ca2b482.md`（共 18 项：4 P1 + 14 P2）的逐项根因分析与修复方案详见同目录下的 `REVIEW_FIX_ca2b482.md`。

## 3. 回滚说明

若需下线或回滚本模块，移除新增的 `tables*` 相关文件，并还原 `src/contracts/navigation.ts`、`src/main/navigation-settings.ts`、`src/contracts/desktop.ts`、`src/preload/index.ts`、`src/main/app.ts`、`src/renderer/components/icon.tsx`、`src/renderer/app.tsx` 与 `scripts/test-contracts.mjs` 中的注册点即可；业务数据独立存放于 `userData/tables/`，对任务库与其他模块零侵入。
