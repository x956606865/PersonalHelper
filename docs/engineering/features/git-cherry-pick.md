# F-G03 从其他分支 cherry-pick

更新日期：2026-10-21。

## 1. 交付状态与入口

| 项目 | 内容 |
| --- | --- |
| 文档／核心状态 | 核心可联调：候选提交、顺序应用、冲突时中止／继续／跳过、`-x` 开关、IPC 与 Mock 已实现 |
| UI 状态 | 提交选择与冲突处理界面未实现 |
| 契约／版本 | [Git 0.1.0](../../../src/contracts/git.ts)，应用 0.0.17 |
| 对应需求 | [GIT-R5—R9、R12](../../modules/git.md) |
| 核心代码 | [GitRunner](../../../src/main/git-runner.ts)、[解析器](../../../src/core/git-parse.ts) |
| 公共类型／入口 | `GitCommit`、`GitOperationResult`；`window.reiPanel.git` |
| Mock／示例 | [Git Mock](../../../src/mocks/git.ts)、[客户端流程](../../../src/examples/git-client.ts) |
| 分工／最近验证 | Claude 交付核心与示例；2026-10-21 验证见[交付报告](../git-core.md) |

## 2. 功能目的与范围

选择来源分支（本地或远端），列出来源有而当前分支没有的提交，勾选若干个后按提交顺序应用到当前分支（GIT-R5、R6）。冲突时停下，由用户在外部编辑器解决后继续，或中止、跳过（GIT-R7）。reiPanel 不提供冲突编辑器。

同一组操作（继续／中止／跳过）也用于 pull 选择 rebase 或 merge 后出现的冲突（A2）。

## 3. 数据对象与字段

**`GitCommit`**：`{ hash, shortHash, author, date, subject }`。`hash` 为完整 40 位（SHA-256 仓库为 64 位）小写十六进制；`date` 为作者时间（ISO，带时区）；`author` 为作者名。

结果使用 [F-G02](git-sync.md) 中的 `GitOperationResult`；冲突时为 `{ kind: 'conflict', operation, files, status }`。

## 4. 查询能力

`candidates({ repositoryId, source, query? })` → `GitCommit[]`

- 执行 `git log --cherry-pick --right-only --no-merges -n 200 HEAD...<source>`：内容已在当前分支中的提交自动隐藏，合并提交不列出（A4）。
- 新的在前，最多 200 个。
- `query` 不区分大小写，匹配提交信息**或**作者，在这 200 个中筛选。
- 来源分支不存在、当前分支还没有提交：`VALIDATION_ERROR`（`field: 'source'`）。仓库不可用：`GIT_NOT_A_REPOSITORY`。

候选列表依赖本地已有的远端分支；需要最新的远端提交时先 `fetch`。

## 5. 操作能力

| 项目 | `cherryPick` | `continueOperation` | `abortOperation` | `skipOperation` |
| --- | --- | --- | --- | --- |
| 输入 | `{repositoryId, commits, recordOrigin?}` | `{repositoryId}` | 同左 | 同左 |
| 执行的命令 | `git cherry-pick [-x] <按顺序的提交…>` | `git <进行中操作> --continue` | `… --abort` | `… --skip` |
| 前置 | 可用；无进行中操作 | 有进行中操作 | 同左 | 同左；merge 不能跳过 |
| 成功 | 全部应用：`done` | 剩余全部完成：`done` | 回到操作前：`done` | 丢弃当前提交并继续：`done` |
| 停下 | 某个提交冲突：`conflict`，`files` 为冲突文件 | 仍有未解决的冲突或下一个提交冲突：`conflict` | — | 下一个提交冲突：`conflict` |
| 拒绝 | Git 因本地改动拒绝时为 `dirty`，已有操作进行中时为 `operation-in-progress`；提交不存在或已在当前分支：`git-failed` | 没有进行中操作：`nothing-in-progress` | 同左 | 同左；merge：`git-failed` |

- `commits`：1—200 个不重复的完整哈希，顺序不限。核心用 `git rev-list --topo-order --reverse` 求出顺序：父提交总在子提交之前，同一秒内的提交也不会乱序（GIT-R6）。
- 只要有一个提交找不到或已在当前分支中，整次拒绝，什么都不应用。
- `recordOrigin: true` 加 `-x`，提交信息末尾追加 “(cherry picked from commit …)”（GIT-R8），默认关闭。
- “继续”使用默认提交信息，不打开编辑器。用户必须在外部**解决并暂存**冲突文件（`git add`，多数编辑器的“标记为已解决”就是暂存）；未暂存时再次返回 `conflict`。
- 进行中状态从 git 目录读取，应用重启后仍可继续或中止；在终端里开始的 cherry-pick／rebase／merge 也能在这里处理。

## 6. 状态与 UI 对应行为

| 当前状态 | 触发 | 结果 | UI 行为 |
| --- | --- | --- | --- |
| `inProgress: none` | 选择来源 | 候选列表 | 支持搜索和多选；`-x` 开关默认关闭 |
| 已勾选 | `cherryPick` | `done` 或 `conflict` | 冲突时显示 `files` 与三个按钮 |
| `inProgress: cherry-pick`／`rebase` | 按钮 | 继续、中止、跳过 | “继续”旁提示：请先在编辑器解决并暂存 |
| `inProgress: merge` | 按钮 | 继续、中止 | 不显示“跳过” |
| `conflict` 且 `files` 为空 | — | — | 当前提交变为空（内容已存在），通常选择“跳过” |
| 冲突中 | fetch／pull／push／切换／再次 cherry-pick | `operation-in-progress` | 先处理进行中的操作 |

## 7. 事件与流

每次操作结束发出 `git.changed`（`reason: 'operation'`）。无进度流。

## 8. 错误与恢复

同 F-G02：失败基本是 `rejected` 结果。错误码：`VALIDATION_ERROR`（哈希不完整、大写、重复、超过 200 个；来源分支名不合法或不存在）、`GIT_REPOSITORY_NOT_FOUND`、`GIT_NOT_A_REPOSITORY`（候选）、`OUTCOME_UNKNOWN`（读 `status` 核对，不重发；git 可能已停在冲突中）、`CORE_UNAVAILABLE`。

## 9. 调用示例与 Mock 场景

```ts
const list = await git.candidates({ repositoryId, source: 'origin/release', query });
const picked = await git.cherryPick({ repositoryId, commits: selectedHashes, recordOrigin });
if (picked.ok && picked.value.kind === 'conflict') {
  showConflict(picked.value.files);   // 用户在编辑器解决并暂存后：
  await git.continueOperation({ repositoryId });   // 或 abortOperation / skipOperation
}
```

| 场景 | 夹具（`git.repositories` 中的一项） | 结果 |
| --- | --- | --- |
| 正常应用 | `candidates: { 'origin/x': [新, 旧] }` | 任意顺序勾选都按旧→新应用，`ahead` 增加，候选消失 |
| 冲突 | `conflicts: { [hash]: ['a.txt'] }` | 停在该提交；`abort` 恢复；`continue` 视为已在外部解决；`skip` 丢弃 |

Mock 的“继续”总是成功，不能证明外部解决是否完整。

## 10. 跨模块影响

无。

## 11. 验证与验收

| 用例 | 需求 | 结果 |
| --- | --- | --- |
| 已 cherry-pick 过的提交隐藏；新的在前；按信息或作者搜索；来源不存在 | AE3、GIT-R5 | 通过：`tests/git-runner.test.ts` |
| 倒序勾选仍按顺序应用；`-x` 写入来源说明 | AE3、GIT-R6、R8 | 通过：同上 |
| 第 2 个提交冲突时返回冲突文件；中止回到原 HEAD；未暂存时继续仍冲突；暂存后继续完成；跳过丢弃该提交 | AE4、GIT-R7 | 通过：同上 |
| 冲突中拒绝其他写操作 | GIT-R9 | 通过：同上 |
| 真实应用中的完整界面流程 | — | 未验证（UI 未实现） |

## 12. 已知限制与变更记录

- 候选只看最近 200 个，搜索也只在这 200 个中进行。
- 来源分支上的合并提交不能 cherry-pick。
- 跨多条分支线勾选时，顺序按拓扑关系而不是严格的时间戳。

| 日期／版本 | 变化 | 对 UI 的影响 |
| --- | --- | --- |
| 2026-10-21 / Git 0.1.0 | 首次交付 | 新接口 |
