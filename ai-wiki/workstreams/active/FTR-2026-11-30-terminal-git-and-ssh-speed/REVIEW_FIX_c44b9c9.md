# `ca2b482..c44b9c9` 代码审查 22 项问题根因与修复总结

针对 `docs/plans/2026-12-01-review-ca2b482-c44b9c9.md` 报告中识别出的 21 项新增可复现问题（5 项 P1、16 项 P2）以及 1 项基线既有 P1（共 **22 项**），已完成测试先行复现、最小化定点修复、桌面打包与全场景 E2E 真实截图验收。

---

## 一、终端 Git 回退、SSH 常驻通道与 Git 工作台（8 项）

### 1. `#1`（P1）：暂存区独有的修改会随回退备份一起消失
- **产生原因**：`src/main/terminal-git.ts` 在 `git stash apply --index` 因暂存区改动与目标提交冲突而失败后，直接回退执行了普通 `git stash apply`；若此时工作区本身与 `HEAD` 一致，普通 `apply` 会零差异成功并触发 `git stash drop`，导致仅存在于 `stash^2` 暂存索引中的内容彻底丢失。
- **修复方式**：在 `git stash push -u` 前通过 `git diff --cached --quiet` 记录 `has_staged`；当存在独立暂存改动时，严格要求 `git stash apply --index` 成功才允许 `drop`，失败则回滚到干净的 `$resolved_target` 并将完整 Stash 保留在 `stash@{0}`（返回 `kept_in_stash`）。

### 2. `#2`（P1）：勾选保留修改仍会覆盖或清理 `.gitignore` 本地私有配置
- **产生原因**：
  1. `git stash push -u` 不包含 `.gitignore` 忽略文件；若旧版本目标提交曾跟踪同名 `local.env`，`git reset --hard "$resolved_target"` 会直接覆盖磁盘上的真实配置；
  2. `stash apply` 冲突后的兜底清理使用了 `git clean -fdq`，当旧版本 `.gitignore` 缺少某条忽略规则（如 `private.conf`）时，`clean` 会将其误判为普通未跟踪文件直接删除。
- **修复方式**：
  1. 回退前通过 `git diff-index --cached --diff-filter=D --name-only "$resolved_target"` 精准找出仅在目标提交中受跟踪的路径（不遍历 `node_modules`），逐级检查磁盘上是否存在被 `git check-ignore` 命中的同名文件或父路径，命中则立即中止回退并提示具体路径；
  2. 移除 `git clean -fdq`，冲突清理时仅针对本次 `$after_stash^3` 及 `$after_stash`/`$after_stash^2` 新增且不在 `$resolved_target` 树中的路径做定向清理，绝不触碰本地忽略文件。

### 3. `#5`（P1）：面板快照干净后外部保存的修改被当作放弃处理
- **产生原因**：`src/renderer/pages/terminal-git.tsx` 在 `view.dirtyCount === 0` 时隐藏了保留修改复选框，并在提交请求时硬编码 `preserveChanges: false`，导致打开面板后才落盘的修改被 `git reset --hard` 直接抹除。
- **修复方式**：在确认弹窗（`TerminalGitConfirmDialogBody`）中始终展示默认勾选的「保留未提交的本地修改」开关，并将用户实际的 `preserveChanges` 选择透传给后端，由后端按执行瞬间的真实工作区状态自动暂存保护。

### 4. `#13`（P2）：仅含暂存区改动的 Stash 在 `stash apply --index` 后列表与详情状态矛盾
- **产生原因**：`src/main/git-runner.ts` 的 `evaluateManifest` 对 `manifest.indexOnlyMap` 条目调用了 `useIndexTree = false` 的工作区评估，而右侧详情选中态使用了 `useIndexTree = true` 对比 `:0:<path>`，导致列表仍显示「待同步」、详情显示「已一致」。
- **修复方式**：在 `evaluateManifest` 中识别纯索引条目（`manifest.indexOnlyMap.has(f.path) && !manifest.untrackedSet.has(f.path)`），统一以 `useIndexTree = true` 对比当前暂存索引，消除状态分叉并减少重复评估。

### 5. `#15`（P2）：容器终端窗格退出后常驻执行进程残留
- **产生原因**：Docker 容器窗格仅设置了 `session.containerShell` 与 `session.agentTarget`（`session.remote` 为空），`TerminalHost.track` 在 `onExit` 时未调用 `session.agentTarget.closePersistent()`。
- **修复方式**：在 `src/main/terminal-host.ts` 的会话退出清理中，当该容器 `agentTarget` 不再被其他存活会话共享时立即调用 `closePersistent()` 回收常驻子进程。

### 6. `#16`（P2）：PM2 标准输出与错误输出指向同一文件时「全部日志」重复两遍
- **产生原因**：`src/main/terminal-pm2.ts` 在 `channel === 'all'` 时无条件拼接 `outPath` 与 `errPath` 的尾部行，当进程使用合并日志文件时内容翻倍。
- **修复方式**：新增 `isSameLogFile(outPath, errPath)`（比对规范化路径及 `statSync` 的 `dev`/`ino`），指向同一文件时仅读取一次。

### 7. `#17`（P2）：常驻 SSH 管道中排队短超时采样误杀正在限时内执行的慢命令
- **产生原因**：`src/main/terminal-remote-shell.ts` 的 `execPersistent` 在入队瞬间即启动 `setTimeout` 且超时后直接调用 `closePersistent()`，导致排在 10 秒 Git 回退后面的 8 秒性能采样先超时并关闭整个管道。
- **修复方式**：重构为单飞串行调度队列（`persistentInflight` + `persistentQueue`），仅在当前请求真正写入 `stdin` 开始执行时才启动自身的 `timeoutMs` 计时器；若单次执行确实挂死超时，仅重置卡死的子进程并继续在新通道上调度后续排队请求。

### 8. 既有 P1：Git 工作台侧栏单条丢弃缺少 `requireSynced` 执行前复核
- **产生原因**：`src/renderer/pages/git-history.tsx` 在 `dropTarget.sync?.state === 'synced'` 时向用户展示「全部改动均已在当前工作区生效」的安全提示，但 `src/renderer/pages/git.tsx` 调用 `stashDrop` 时未携带 `requireSynced: true`。
- **修复方式**：当确认框按 `synced` 语义提示时，向 `api.git.stashDrop` 传入 `requireSynced: true`，确保确认前若工作区或暂存区发生回退，后端原子拦截删除。

---

## 二、多层级表格数据、公式、导入导出与存储（8 项）

### 9. `#6`（P2）：含逗号的单选标签经文本互转后被截断合并
- **产生原因**：`src/core/tables-columns.ts` 在转换为 `select` 时对首个标签执行了 `.split(/[,，]/)[0]`，导致 `Portland, OR` 与 `Portland, ME` 均被截断为 `Portland`。
- **修复方式**：转单选时直接保留 `first.text.trim()` 完整标签，仅在文本转多选（`multiSelect`）时按分隔符拆分。

### 10. `#7`（P2）：`ifEmpty` 公式结果受前置运算项顺序影响
- **产生原因**：`src/core/tables-formula.ts` 共用外层可变布尔值 `sawFilledRef`；在 `{单价}+ifEmpty({运费},5)` 中，`{单价}` 先将 `sawFilledRef` 置为 `true`，导致 `ifEmpty` 内 `sawFilledRef !== beforeFilled` 恒为 `false`，误返兜底值 `5`。
- **修复方式**：在求值 `ifEmpty` 第一个参数前保存并局部清零 `sawRef`/`sawFilledRef`，仅依据首参自身的引用填充结果判空后再合并回外层状态。

### 11. `#8`（P2）：超过 5,000 行的 CSV 被静默截断并报告导入成功
- **产生原因**：`src/core/tables-import.ts` 在读满 `MAX_IMPORT_ROWS` 后直接 `break` 丢弃后续行，未向界面或调用方报告超限。
- **修复方式**：新增 `inspectDelimitedText` 完整统计超出的非空数据行数（`overflowRowCount`）与 2 MB 字符超限标记；在 `createTableFromCsv`、`buildCsvAppendCommand` 与 `ImportCsvDialog` 预览中明确提示总行数与超出数量并阻止残缺导入。

### 12. `#9`（P2）：列类型推断仅采样前 120 行导致后续混合编号丢失
- **产生原因**：`inferColumnFromSamples` 仅校验 `nonEmpty.slice(0, 120)`，前 120 行为纯数字、第 121 行为 `A-315` 时被误判为数字列，导致 `A-315` 在入库时被转为 `null`。
- **修复方式**：对全列非空值执行类型匹配校验，遇到数字与字母混合编码时保留为 `text` 列。

### 13. `#10`（P2）：CSV 导出将父行动态汇总值写成单元格实值，重导后总计翻倍
- **产生原因**：`src/core/tables-projection.ts` 的 `exportTableAsCsv` 在父行自身无值时回退写入了 `item.rollups[col.id]`，再次导入时汇总值变成父行自填金额并与子项重复累加。
- **修复方式**：当子行随同导出时（多层级表格视图及包含子项的看板视图），仅导出 `doc.rows` 中实际存储的单元格值，保持空父格为空字符串，使导出再导入完全幂等。

### 14. `#11`（P2）：二维粘贴将格式错误的非空文本静默清空原值并计入成功数
- **产生原因**：`buildGridPasteCommand` 直接调用 `coerceTextIntoColumn`，把解析失败（如金额列粘贴 `"816元"` 返回 `null`）与主动粘贴空串清空混为一谈。
- **修复方式**：新增 `parsePastedCell` 严格区分空白清空与非空解析失败；解析失败时跳过覆盖以保留原值、累计 `skippedInvalidCount` 与错误样例，并在界面以错误提示告知跳过项（同时保留剪贴板空单元格主动清空能力）。

### 15. `#12`（P2）：超过 1,000 行的表格另存为模板时界面承诺行数与实际保存不符
- **产生原因**：`tableCustomTemplateSchema` 为防止单文件 `templates.json` 膨胀将模板示例行上限设为 `1,000`，但 `SaveTemplateDialog` 固定显示「保留当前 N 行」。
- **修复方式**：导出 `MAX_TEMPLATE_SAMPLE_ROWS = 1000` 与 `formatSaveTemplateRowLabel(rowCount)`，当源表超过 1,000 行时明确标注「同时保留前 1,000 行数据作为模板示例行（当前共 X 行）」。

### 16. `#14`（P2）：修改表名或绑定项目后执行行撤销会连带回退表格元数据
- **产生原因**：`updateMeta` 在历史栈外直接更新 `name`/`projectId`，随后执行 `undo`/`redo` 恢复旧版文档快照时覆盖了最新元数据。
- **修复方式**：在 `FileTablesStore`（`src/main/tables-store.ts`）与 `MockTablesStore`（`src/mocks/tables.ts`）的 `undo`/`redo` 中保留当前表格的 `name`、`icon`、`group` 与 `projectId`。

---

## 三、多层级表格菜单、长文编辑、虚拟滚动与看板交互（6 项）

### 17. `#3`（P1）：列头改名框按删除键清空活动单元格或删除整行，行菜单回车误触复选框
- **产生原因**：右键菜单挂载在 `TablesGrid` 容器内，除 `Escape` 与上下方向键外未调用 `e.stopPropagation()`，导致 `Backspace`、`⌘Backspace`、`Enter` 冒泡触发底层网格快捷键。
- **修复方式**：在 `TableCellContextMenu`、`TableHeaderContextMenu`、`TableViewContextMenu` 根节点统一调用 `e.stopPropagation()`，同时在 `TablesGrid.handleGridKeyDown` 入口显式忽略菜单开启态及来自 `INPUT`/`TEXTAREA`/`SELECT`/`[role="menu"]` 的按键事件。

### 18. `#4`（P1）：长文编辑器超限保存失败后弹窗立即关闭且草稿丢失
- **产生原因**：`tables.tsx` 在调用 `dispatchCommand` 后无条件执行 `setLongTextModal(null)`，超过 4,000 字校验失败时编辑器已卸载。
- **修复方式**：在 `LongTextEditorDialog`（`src/renderer/pages/tables-drawer.tsx`）内实时显示字数上限（单元格 `4,000` / 备注 `24,000` / 标题 `300`）与 `role="alert"` 超限提示，超限时阻止提交并保留草稿；同时让 `executeCommand`/`dispatchCommand` 返回布尔执行结果，仅在写入成功时关闭弹窗。

### 19. `#18`（P2）：「末级子项」看板对不同父行的同栏卡片显示无法兑现的调序落点线
- **产生原因**：`row.move` 为保护树结构不跨父重挂，无法改变不同父行子项之间的树前序相对位置，但 `TablesBoard` 对同栏任意卡片均渲染了前后调序指示线。
- **修复方式**：新增 `resolveBoardCardHoverTarget`（`src/renderer/pages/tables-board.tsx`），仅在同父兄弟卡片间显示前后调序线并按同父列表计算 `after` 落点；跨分栏悬停异父卡片时改为高亮目标分栏（表达状态切换），同分栏悬停异父卡片时不显示虚假落点线。

### 20. `#19`（P2）：按 `Escape` 取消单元格焦点后按 `⌘V` 仍覆盖首行标题
- **产生原因**：`src/renderer/pages/tables-grid.tsx` 的 `onPaste` 在 `activeCell` 为空时回退到了 `visibleRowsInOrder[0]`。
- **修复方式**：移除首行回退逻辑，仅在存在 `activeCell` 时响应网格二维粘贴。

### 21. `#20`（P2）：虚拟滚动卸载正在编辑的行后返回时丢失未提交草稿
- **产生原因**：大表滚动超过可视窗口时，正在编辑的 `<tr>` 被切片卸载，重挂载时编辑器重新从旧 `row.cells` 初始化，且内联 `<input>` 卸载会触发被动 `blur`。
- **修复方式**：在 `TablesGrid` 中通过 `editingDraftsRef` 按 `rowId:columnId` 实时暂存编辑草稿并透传 `initialDraft`/`onDraftChange` 给 `TitleInlineInput` 与 `CellInlineEditor`，同时在 `onBlur` 中增加 `e.currentTarget.isConnected` 卸载保护。

### 22. `#21`（P2）：折叠中间分组后 `Shift` 连选仍把折叠组内的隐藏行一并选中
- **产生原因**：`tables.tsx` 的 `handleToggleCheckRow` 使用了未剔除折叠分组的 `projection.flatRows` 计算连选区间。
- **修复方式**：抽出 `applyRowCheckToggle` 并从 `TablesGrid` 直接传入已剔除折叠分组的 `visibleRowIds`，使连选、全选与二维粘贴严格共用同一份可见行序列。

---

## 四、验证记录

1. **类型与契约/单测**：
   - `./node_modules/.bin/tsc --noEmit` 零错误通过；
   - `node scripts/test-contracts.mjs` **503 / 503** 全部通过（含新增 `#1, #2, #4, #5, #6, #7, #8, #9, #10, #11, #12, #14, #16, #17, #18, #21` 回归断言）；
   - `terminal-host.test.ts`（`#15`）与 `git-runner-workbench.test.ts`（`#13` 及侧栏单条 `requireSynced`）全部通过。
2. **桌面打包与针对性 E2E 真实截图核验**：
   - `npm run package` 成功生成 `out/Rei 工作台-darwin-arm64`；
   - `node scripts/terminal-git-panel-smoke.mjs --packaged` 通过（覆盖 `#5` 干净快照下默认保留外部修改及冲突保 Stash）；
   - `node scripts/terminal-pm2-bridge-smoke.mjs --packaged` 通过（首屏进程读取 47ms，日志读取 72ms）；
   - `node scripts/review-c44b9c9-smoke.mjs` 通过（覆盖 `#3, #4, #8, #12, #13, #18, #19, #20, #21` 及侧栏单条 Stash 丢弃守卫，全程 0 CSP 违规），并逐张核验全部 13 张真实截图无遮挡、无文字异常截断、焦点清晰且无任何单边色条。
