# MINI-2026-11-29-git-stash-sync-check：Stash 同步状态检测与剩余差异对比

## 目标（Goals）

- 在 Stashes 暂存列表中直观提示每条 Stash 的内容是否已经全部存在于当前工作区（`已一致` / `剩 N 项不同` / `冲突差异`），消除“还原过但记录还在、不敢删”的困扰。
- 支持一键弹出确认框安全清理全部 `已一致` 的 Stash（前置校验 `expectedHash`，按索引倒序安全删除）。
- 在所选 Stash 的变更文件列表中逐项标记 `已一致` / `冲突差异` 并支持 `只看差异` 快速过滤。
- 在右侧 Stash Diff 预览中支持切换 **「对比当前（剩余差异）」** 与 **「原始暂存」**：在「对比当前」视角下自动隐去已在当前工作区生效的改动以及工作区后续无关提交，仅高亮尚未落地的改动或同位置冲突差异。

## 背景与决策

- 采用基于 `stash@{n}^1`（创建基线）、当前工作区（Current）与 Stash 快照（含 `-u` 未跟踪树 `stash@{n}^3` 及纯暂存树 `stash@{n}^2`）的**三路补丁吸收检测**，避免把同文件其他位置的后续演进误判为未同步差异。
- `stashList` 仅在传入 `includeSync: true`（处于 Stashes 视图时）执行仓库级单次 `ls-files -s -z` + `status --porcelain=v2 -uall -z` 快照查表与三路比对（最多扫描栈顶 50 条），保持日常其他标签页刷新零额外开销；对未暂存文件通过 `git hash-object --path=<relPath> -- <absPath>`（不带 `-w`）在内存中对齐 `.gitattributes` / `core.autocrlf` 清洗结果而不污染 `.git/objects`。
- 需求见 [GIT-R38](../../docs/modules/git.md)。
- 严格遵循 `AGENTS.md`：全界面选中、提示条与状态胶囊均使用整块圆角底色或完整四边轮廓，严禁任何上下左右单边色条。

## 影响范围（Files/Modules）

- `docs/modules/git.md`：新增 GIT-R38。
- `src/contracts/git.ts`、`src/contracts/git-wire.ts`、`src/client/git-client.ts`、`src/mocks/git.ts`：扩展 `stashList`（`includeSync`）、`stashShow`（`compare: 'base' | 'current'`、文件级 `syncState`、汇总 `sync`）与 `stashDrop`（支持单条或 `targets` 批量原子倒序删除）。
- `src/core/git-merge.ts`：新增纯函数 `evaluateThreeWayStashText`（含 `xdl_change_compact` 双侧对齐与剩余差异文本合成）。
- `src/main/git-runner.ts`、`src/main/git-host.ts`：实现 Stash 同步状态评估、「对比当前」Diff 合成与批量安全清理。
- `src/renderer/pages/git.tsx`、`src/renderer/pages/git-history.tsx`、`src/renderer/pages/git-changes.tsx`、`src/renderer/pages/git-diff-view.tsx`、`src/renderer/pages/git.css`：实现列表同步胶囊、「清理已一致」确认流、文件级同步标识与「只看差异」开关、「对比当前 / 原始暂存」视角切换。

## 阶段进度（Milestones）

- **M1（已完成）**：契约定义、`evaluateThreeWayStashText` 三路核心算法与主进程 `stashList / stashShow / stashDrop` 实现及先行单测。
- **M2（已完成）**：前端 Stash 列表同步徽标、「清理已一致」确认弹窗、文件列表「只看差异」过滤与右侧「对比当前 / 原始暂存」切换。
- **M3（已完成）**：全量单元测试、组件测试、桌面打包与针对性 E2E 真实截图视觉核验。

## Checklist

- [x] M1：编写 `evaluateThreeWayStashText` 与 `GitRunner` Stash 同步检测/批量清理测试并实现通过
- [x] M2：完成 Stashes 侧栏、只读文件列表与右侧 Diff 视角切换 UI 及组件测试
- [x] M3：完成全量编译、桌面打包、Scenario 23 E2E 测试与真实截图审查

## Validation

- `./node_modules/.bin/tsc --noEmit`：0 错误。
- `node scripts/test-contracts.mjs`：477/477 通过（含 `evaluateThreeWayStashText` 相邻行吸收与冲突隔离测试）。
- `git-layout-alignment.test.tsx`：14/14 通过（含无单边色条 CSS 门禁与 Stash 同步胶囊/对比组件测试）。
- `git-host.test.ts`（4/4）与 `git-runner-workbench.test.ts`（23/23）：全部通过。
- `node scripts/build.mjs && node scripts/package.mjs && node scripts/git-workbench-smoke.mjs`：23 个打包版 E2E 场景全部通过，0 CSP 违规、0 页面错误，亲自审查 `39` / `40` / `41` 三张真实截图确认排版无挤压截断且无单边色条。

## Implementation Log

- **Impact analysis**：扩展 `git.stashList`（可选 `includeSync`）、`git.stashShow`（可选 `compare: 'base' | 'current'`、文件级 `syncState`、汇总 `sync`）与 `git.stashDrop`（可选 `targets` 批量清理），旧入参完全向后兼容。
- **Key fixes during E2E & visual review**：
  1. 修复 `RepoWorkbench` 切换 Stash 范围（`工作区 ↔ 已暂存`）或对比模式时的单帧旧预览闪现问题，按请求键绑定 `stashPreviewState.key`。
  2. 兼容 `git rm --cached` 后重新创建同名未跟踪文件推入 Stash（`#15`）时的三路旧基线 SHA 对齐。
  3. 视觉走查截图后将 Stash 列表条目升级为上下两行排版（首行备注全宽展示，次行承载同步状态胶囊与分支名），并在相邻行演进冲突时仅高亮 Stash 实际触碰的行。
