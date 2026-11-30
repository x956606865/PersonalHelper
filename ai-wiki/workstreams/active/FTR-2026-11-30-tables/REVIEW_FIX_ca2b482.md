# 评审问题根因与修复记录（`dd40645..ca2b482` 共 18 项）

对应评审报告：`docs/plans/2026-11-30-review-dd40645-ca2b482.md`（4 项 P1 + 14 项 P2）。本文档按根因类别梳理各 Bug 的触发现象、产生原因、修复思路与落地实现。

---

## 一、Git Stash 同步判定与批量清理（`#1, #3, #4, #5, #11`）

### 1. P1 `#1` & P2 `#5`：局部替换漏检被移除旧行、双侧相邻修改误算冲突

- **问题表现**
  - `#1`：Stash 将 `FEATURE=off` 改为 `FEATURE=on`；当工作区同时保留了 `FEATURE=on` 和未删掉的 `FEATURE=off`（且伴随相邻行改动）时，同步判定误报为 `synced`（已一致），导致批量清理删除仍有未生效改动的 Stash。
  - `#5`：Stash 仅修改中间行 `FEATURE`，工作区已包含该修改但同时修改了上下相邻两行时，对比面板误报冲突并把上下两行的后续修改标为应回退。
- **产生根因**
  1. 在 `src/core/git-merge.ts` 的 `evaluateThreeWayStashText` 中，区间聚类条件使用了 `bStart <= spanEnd`，将不重叠的相邻块合并到了同一切片；
  2. 旧版 `absorbedAdjacent` 仅用 `curSlice.slice(...)` 的单侧前/后缀匹配 `stashCore`，既未校验基线中被 Stash 替换的区间 `[tMin, tMax)` 是否已被 `curCluster` 完整覆盖并移除旧行，也只处理了单侧存在未触碰邻居的情形（忽略了 `leadUntouched > 0 && trailUntouched > 0` 的双侧修改）。
- **修复思路与方式**
  - **收紧聚类边界**：仅当下一编辑与当前活跃区间真实重叠（`bStart < spanEnd`）或在同一插入边界上做纯插入（`bStart === spanEnd && bEnd === spanEnd`）时才归入同一簇。
  - **基于基线覆盖不变量 + `stashSlice -> curSlice` 二次对齐**：
    1. 强制校验 `[tMin, tMax)` 内所有被 Stash 替换的基线行均被 `curCluster` 覆盖（杜绝原行留存未动）；
    2. 对 `stashSlice` 与 `curSlice` 计算紧凑行编辑 `sToCEdits`，要求所有差异仅落在前导 `[0, coreStart)` 或后置 `[coreEnd, end)` 邻居区间内，且新引入行不得包含被 Stash 明确删掉的旧行集合 `removedOnlySet`；
    3. 当核心区确实发生冲突但前后均有相邻行修改时，按 `leadUntouched` 与 `trailUntouched` 保留工作区两侧改动，仅将核心段替换为 `stashCore`。

### 2. P1 `#4`：双作用域 Stash 遗漏独立暂存快照 `^2`

- **问题表现**：同一文件先 `git add` 暂存版本 A、再在工作区写入版本 B 后执行 `git stash`。仅将 B 写回工作区时，列表与总览将其标为 `synced` 允许清理，导致 `stash^2` 中的版本 A 随清理丢失。
- **产生根因**：`src/main/git-runner.ts` 的 `stashList` 及 `stashShow` 文件列表汇总只以 `useIndexTree = false` 评估了工作树目标树，未对 `manifest.indexPaths` 中存在独立暂存差异的路径合并 `stash^2` 的评估状态。
- **修复思路与方式**：在 `createStashSyncEvaluator` 中抽离统一的 `evaluateManifest` 方法，对 `manifest.indexPaths` 内的文件同时评估工作树快照与 `^2` 暂存快照（并支持识别 `git stash apply --index` 后当前索引 `:0:<path>` 已恢复 `^2` 的情形），通过 `combineSync(wtEval, idxEval)` 合成单文件及整条 Stash 的同步状态，让列表、详情与清理完全同源。

### 3. P1 `#3`：批量清理确认框沿用过期的预览同步状态

- **问题表现**：打开「清理已一致」确认弹窗后，外部通过 `git restore` 还原了工作区文件，再点确认仍会直接删除该 Stash。
- **产生根因**：`stashDrop` 仅通过 `verifyStashTarget` 比对了 Stash 提交哈希未变，未在仓库串行写锁内复核当前工作区是否仍满足 `sync.state === 'synced'`。
- **修复思路与方式**：在 `stashDrop` 写锁内（批量 `targets` 或单条传入 `requireSynced: true` 时）重新创建 `StashSyncEvaluator` 逐条复核实时同步状态，一旦发现任一条目不再是 `synced` 立即中止并提示刷新，不执行任何 `git stash drop`。

### 4. P2 `#11`：缺失的 0 字节空文件在「对比当前」下误显示“已生效”

- **问题表现**：`git stash -u` 收起空的 `.gitkeep` 后，工作区已无该文件，左栏显示「待恢复」，右栏却因文本行差异为空而渲染“该文件的暂存改动已在当前工作区生效”。
- **产生根因**：0 字节文件的增删没有文本 hunk（`model.hunks.length === 0`），而 `src/renderer/pages/git-history.tsx` 在 `compareMode === 'current'` 下无条件传入了“已在当前工作区生效”的 `identicalTextHint`。
- **修复思路与方式**：在 `git-history.tsx` 与 `git-diff-view.tsx` 中结合 `preview.fileSyncState` 与 `diff.status`（`A` / `D`）区分文案与图标——仅当 `fileSyncState === 'synced'`（且双作用域文件整体也一致）时才显示已生效，否则明确提示“待恢复新增空文件（0 B）”或“待执行删除空文件（0 B）”。

---

## 二、多层级表格模块（`#2, #6–#10, #12–#18`）

### 1. P1 `#2`：单选/多选列转文本丢失可读标签，转回单选变空

- **问题表现**：将「状态」列从单选改为文本后，单元格变成选项 UUID，重启后仍为 UUID；再改回单选后单元格全部清空。
- **产生根因**：`src/core/tables-commands.ts` 在 `column.update` 切换类型时直接将旧原始存储值（选项 ID）传给了目标列的 `normalizeCellValue`。
- **修复思路与方式**：在 `src/core/tables-columns.ts` 新增纯函数 `convertColumnValues(fromCol, toCol, rows)`：转换前先借助 `fromCol.options` 提取人类可读的标签名与原色卡提示；转为文本时写入可读标签名，从文本转回单选/多选时按标签名大小写不敏感匹配或自动补建选项并回填选项 ID，实现无损往返。

### 2. P2 `#6`：数字/日期输入非法字符静默清空原值

- **问题表现**：将金额 `816` 编辑为 `816元` 回车后，原值被置为 `null` 删除，父行合计随之下降。
- **产生根因**：旧逻辑复用宽松清洗函数 `normalizeCellValue`，将解析失败统一返回 `null`，混淆了「用户主动清空」与「非空但格式非法」。
- **修复思路与方式**：在 `tables-columns.ts` 新增严格交互解析函数 `parseCellInput(column, raw)`：空串正常清空，非空但不符合数字或 `YYYY-MM-DD` 有效日历日期时返回 `VALIDATION_ERROR`，前端弹出错误提示并保留原单元格数值不变。

### 3. P2 `#10`：同级连续尾插在第 723 行发生排序键碰撞

- **问题表现**：连续在同级末尾追加行时，第 722 与 723 行生成了完全相同的 `rank`。
- **产生根因**：旧版 `rankBetween(left, null)` 对尾插同样采取与上界 `62` 折半中点策略，6 次尾插即触达 `'z'` 并增加 1 位字符，约 722 次即触碰硬编码的 `i < 120` 循环上限。
- **修复思路与方式**：在 `src/core/tables-rank.ts` 中对 `right === null` 尾插采用步进递增策略（末位未达 `'y'` 时直接 `+1`，每 60 次尾插才增长 1 位字符，1,200 次连续尾插仅 21 字符），移除 `120` 硬截断；同时在 `tables-commands.ts` 增加超长排序键自动同级重均衡兜底。

### 4. P2 `#7, #8, #9, #12, #18`：多级汇总、折叠分组与看板导出一致性

- **`#7`（三级费用漏算中间行）**：`src/core/tables-projection.ts` 原先仅截取叶子后代计算汇总；现改为汇总所有后代各自实际填写的数值（空父行不虚增计数，填写了数值的中间行计入一次），祖先与表尾口径一致。
- **`#8`（折叠父行清空分组汇总）**：预计算不受 `row.collapsed` 影响的 `matchedSubtreeByRoot` 供一级与二级分组汇总使用，使折叠操作只影响视图行展开显示，不改变分组统计。
- **`#9`（看板导出混入未展示子行）**：在 `TableProjection` 记录 `viewKind`，当处于 `board` 视图时，`exportTableAsCsv` 与 `exportTableAsMarkdown` 严格按当前看板分栏与卡片顺序导出可见卡片。
- **`#12` & `#18`（父行填写自身值后隐藏后代汇总、二级分组栏漏渲染汇总）**：在 `tables-cell.tsx` 为日期、文本、多选、链接补齐非空时的 `子项 <rollupText>` 副标签；在 `tables-grid.tsx` 二级分组栏渲染 `sub.summaries`。

### 5. P2 `#13, #14, #15, #16, #17`：网格键盘流、视口跟随与编辑器保焦

- **`#13`（输入完整短标签选错长前缀项）**：`SelectCellPicker` 对候选按「完全匹配 → 前缀匹配 → 子串匹配」排序，回车优先命中大小写不敏感完全匹配项。
- **`#14`（编辑态按 `Tab` 停在原地）**：为标题、标量与下拉三类内联编辑器接入 `onStepTab(±1)`，按 `Tab / ⇧Tab` 提交草稿后同步推进活动格（行尾/行首可跨行衔接）。
- **`#15`（方向键将活动格移出可视区或被冻结列遮挡）**：在 `TablesGrid` 监听 `activeCell`，计算 `.tbl-scroll-area` 扣除左侧 sticky 标题列宽、表头高与表尾高后的真实可视窗口并自动平滑修正 `scrollLeft / scrollTop`。
- **`#16`（点击另一行复选框后按空格切错行）**：复选框点击同步更新 `activeCell`，并在 `tables.tsx` 引入前置同步乐观更新（`ensureCommandIds` + `applyTableCommand`），消除连续点击与按键之间的异步状态窗口。
- **`#17`（输入框内单击定位光标中断编辑）**：在 `ScalarCellInput` 与 `TitleInlineInput` 阻止 `click / dblclick` 冒泡，并在外层 `<td>` 处于 `isEditing` 时直接短路聚焦逻辑，保证输入框内任意点击选区不会丢失焦点。
