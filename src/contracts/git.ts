import { z } from 'zod';
import { revisionSchema, taskIdSchema } from './result';
import type { Result } from './result';
import { instantSchema } from './task-dates';

export const GIT_CONTRACT_VERSION = '0.1.0' as const;
export const GIT_CANDIDATE_LIMIT = 200;
/** A6: the last operation's output is kept up to this many UTF-8 bytes. */
export const GIT_OUTPUT_LIMIT_BYTES = 256 * 1024;
/** GIT-R23: text snapshots larger than 1 MiB return metadata instead of loading full text. */
export const GIT_DIFF_MAX_BYTES = 1024 * 1024;

export const gitNameSchema = z.string().trim().min(1).max(80);
/**
 * Branch names as git refnames, minus anything that could read as an option or a revision expression.
 * Remote branches are written `origin/name`.
 */
export const gitBranchNameSchema = z.string().min(1).max(250)
  .refine(name => !name.startsWith('-') && !name.startsWith('/') && !name.endsWith('/') && !name.endsWith('.')
    && !name.endsWith('.lock') && !name.includes('..') && !name.includes('@{') && !name.includes('//')
    && !/[\x00-\x20\x7f~^:?*[\\]/.test(name), '不是有效的分支名。');
export const gitCommitHashSchema = z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/, '需要完整的提交哈希。');

/** GIT-R20: repository-relative file path; forbids traversal, leading slashes, empty segments and .git internals. */
export function isSafeGitRelPath(value: string): boolean {
  if (!value || value.length > 4096 || value.includes('\0') || value.startsWith('/') || value.startsWith('\\')) return false;
  if (value.split('/').some(seg => seg === '')) return false;
  const parts = value.split(/[\\/]/);
  if (parts.some(seg => seg === '.' || seg === '..' || /^\.git$/i.test(seg))) return false;
  return true;
}
export const gitRelPathSchema = z.string().min(1).max(4096).refine(isSafeGitRelPath, '不是有效的仓库内相对路径。');

export const gitRepositorySchema = z.strictObject({
  id: taskIdSchema, projectId: taskIdSchema, name: gitNameSchema,
  /** The repository's top-level directory, for display; never accepted as input. */
  root: z.string().min(1), revision: revisionSchema,
});
export type GitRepository = z.infer<typeof gitRepositorySchema>;

export const gitInProgressSchema = z.enum(['none', 'cherry-pick', 'rebase', 'merge']);
export const gitStatusSchema = z.discriminatedUnion('state', [
  /** A5: the directory is gone or no longer a repository; the registration is kept. */
  z.strictObject({ state: z.literal('unavailable'), repositoryId: taskIdSchema, reason: z.enum(['missing', 'not-repository']) }),
  z.strictObject({ state: z.literal('ready'), repositoryId: taskIdSchema,
    /** Null when HEAD is detached. */
    branch: z.string().nullable(), head: z.string().nullable(), upstream: z.string().nullable(),
    ahead: z.number().int().nonnegative().nullable(), behind: z.number().int().nonnegative().nullable(),
    /** GIT-R9: tracked changes (staged or not); untracked files are counted separately and never block. */
    dirty: z.boolean(), untracked: z.number().int().nonnegative(), conflicted: z.array(z.string()),
    inProgress: gitInProgressSchema }),
]);
export type GitStatus = z.infer<typeof gitStatusSchema>;

export const gitBranchSchema = z.strictObject({
  name: z.string(), kind: z.enum(['local', 'remote']), current: z.boolean(), upstream: z.string().nullable(),
  commit: z.string(), subject: z.string(), date: z.string().nullable(),
});
export type GitBranch = z.infer<typeof gitBranchSchema>;
export const gitCommitSchema = z.strictObject({
  hash: gitCommitHashSchema, shortHash: z.string(), author: z.string(), date: z.string(), subject: z.string(),
});
export type GitCommit = z.infer<typeof gitCommitSchema>;

export const gitOutputSchema = z.strictObject({
  /** Shown as typed in a terminal, e.g. `git pull --ff-only`. */
  command: z.string(), output: z.string(), truncated: z.boolean(), exitCode: z.number().int().nullable(), at: instantSchema,
});
export type GitOutput = z.infer<typeof gitOutputSchema>;

export const gitRejectionSchema = z.enum([
  'dirty', 'auth', 'network', 'non-fast-forward', 'detached', 'nothing-in-progress', 'operation-in-progress',
  'timeout', 'unavailable', 'git-failed',
]);
export type GitRejection = z.infer<typeof gitRejectionSchema>;
/** Shared by the real runner and the Mock so both say the same thing for the same reason. */
export const GIT_REJECTION_MESSAGES: Record<GitRejection, string> = {
  'dirty': 'Git 因本地改动拒绝了这次操作，请查看命令输出。',
  'auth': '认证失败。请在终端配置 SSH key 或凭据助手后重试。',
  'network': '无法连接远端仓库，请检查网络。',
  'non-fast-forward': '远端有本地没有的提交，请先 pull。',
  'detached': '当前不在任何分支上（分离头指针）。',
  'nothing-in-progress': '当前没有进行中的操作。',
  'operation-in-progress': '仓库中有进行中的 cherry-pick、rebase 或合并，请先完成或中止。',
  'timeout': 'Git 操作超时，已终止。请重新读取仓库状态。',
  'unavailable': '仓库目录不存在或已不是 Git 仓库。',
  'git-failed': 'Git 操作失败，请查看输出。',
};
/** Every write ends in one of these; `status` is re-read after the command. */
export const gitOperationResultSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('done'), status: gitStatusSchema }),
  /** GIT-R10, R11: the user picks for this one call, then repeats it with the choice. */
  z.strictObject({ kind: z.literal('needs-choice'), choice: z.enum(['pull-strategy', 'set-upstream']), status: gitStatusSchema,
    remote: z.string().nullable(), branch: z.string().nullable() }),
  /** GIT-R7 / A2: stopped by git; continue, abort or (cherry-pick, rebase) skip. */
  z.strictObject({ kind: z.literal('conflict'), operation: z.enum(['cherry-pick', 'rebase', 'merge']), files: z.array(z.string()), status: gitStatusSchema }),
  z.strictObject({ kind: z.literal('rejected'), reason: gitRejectionSchema, message: z.string(), status: gitStatusSchema }),
]);
export type GitOperationResult = z.infer<typeof gitOperationResultSchema>;

export const gitChangedSchema = z.strictObject({
  type: z.literal('git.changed'), projectId: taskIdSchema, repositoryId: taskIdSchema,
  reason: z.enum(['registered', 'renamed', 'unregistered', 'operation']),
});
export type GitChanged = z.infer<typeof gitChangedSchema>;

export const gitSelectionSchema = z.strictObject({
  canceled: z.boolean(), selectionId: taskIdSchema.nullable(), displayPath: z.string().nullable(),
}).refine(value => value.canceled ? value.selectionId === null && value.displayPath === null
  : value.selectionId !== null && value.displayPath !== null);
export type GitSelection = z.infer<typeof gitSelectionSchema>;

const repositoryRef = { repositoryId: taskIdSchema };
export const registerGitRepositorySchema = z.strictObject({ id: taskIdSchema, projectId: taskIdSchema, selectionId: taskIdSchema, name: gitNameSchema.optional() });
/** PROJECT-R33: registers the repository containing the project's home directory, resolved by main. */
export const registerProjectDirectorySchema = z.strictObject({ id: taskIdSchema, projectId: taskIdSchema });
export const renameGitRepositorySchema = z.strictObject({ id: taskIdSchema, expectedRevision: revisionSchema, name: gitNameSchema });
export const unregisterGitRepositorySchema = z.strictObject({ id: taskIdSchema, expectedRevision: revisionSchema });
export const listGitRepositoriesSchema = z.strictObject({ projectId: taskIdSchema });
export const gitRepositoryRefSchema = z.strictObject(repositoryRef);
export const gitCandidatesSchema = z.strictObject({ ...repositoryRef, source: gitBranchNameSchema, query: z.string().max(200).optional() });
export const gitPullSchema = z.strictObject({ ...repositoryRef, strategy: z.enum(['ff-only', 'rebase', 'merge']).default('ff-only') });
export const gitPushSchema = z.strictObject({ ...repositoryRef, setUpstream: z.boolean().default(false) });
export const gitSwitchSchema = z.strictObject({ ...repositoryRef, branch: gitBranchNameSchema });
export const gitCherryPickSchema = z.strictObject({ ...repositoryRef,
  commits: z.array(gitCommitHashSchema).min(1).max(GIT_CANDIDATE_LIMIT)
    .refine(commits => new Set(commits).size === commits.length, '提交不能重复。'),
  /** GIT-R8: adds "(cherry picked from commit …)". */
  recordOrigin: z.boolean().default(false) });

// M1: Source Control changes, staging, discarding and committing
export const gitFileStatusSchema = z.enum(['M', 'A', 'D', 'R', 'C', 'U']);
export type GitFileStatus = z.infer<typeof gitFileStatusSchema>;

export const gitConflictCodeSchema = z.enum(['UU', 'AA', 'DD', 'AU', 'UA', 'DU', 'UD']);
export type GitConflictCode = z.infer<typeof gitConflictCodeSchema>;

export const gitChangeEntrySchema = z.strictObject({
  path: z.string().min(1),
  oldPath: z.string().min(1).nullable(),
  status: gitFileStatusSchema,
  score: z.number().int().min(0).max(100).nullable(),
  untracked: z.boolean(),
  modeChanged: z.boolean(),
});
export type GitChangeEntry = z.infer<typeof gitChangeEntrySchema>;

export const gitConflictEntrySchema = z.strictObject({
  path: z.string().min(1),
  code: gitConflictCodeSchema,
  baseMode: z.string(),
  oursMode: z.string(),
  theirsMode: z.string(),
  worktreeMode: z.string(),
});
export type GitConflictEntry = z.infer<typeof gitConflictEntrySchema>;

export const gitChangesSchema = z.strictObject({
  repositoryId: taskIdSchema,
  conflicted: z.array(gitConflictEntrySchema),
  staged: z.array(gitChangeEntrySchema),
  unstaged: z.array(gitChangeEntrySchema),
  ignoreCase: z.boolean().optional(),
});
export type GitChanges = z.infer<typeof gitChangesSchema>;

export const gitHeadMessageSchema = z.strictObject({
  headMessage: z.string().nullable(),
  mergeMessage: z.string().nullable(),
});
export type GitHeadMessage = z.infer<typeof gitHeadMessageSchema>;

export const gitStageSchema = z.strictObject({
  ...repositoryRef,
  paths: z.array(gitRelPathSchema).min(1).max(50_000).optional(),
  all: z.boolean().default(false),
  excludeConflicted: z.boolean().optional(),
  allowConflicted: z.boolean().optional(),
  respectLocalIgnore: z.boolean().optional(),
}).refine(value => value.all ? value.paths === undefined : (value.paths !== undefined && value.paths.length > 0), '请指定要操作的文件或选择全部。');

export const gitDiscardSchema = z.strictObject({
  ...repositoryRef,
  paths: z.array(gitRelPathSchema).min(1).max(50_000).optional(),
  all: z.boolean().default(false),
  includeUntracked: z.boolean().default(true),
  expectedSnapshots: z.record(z.string(), z.string().min(1).max(256)).optional(),
  targetKinds: z.record(z.string(), z.enum(['tracked', 'untracked'])).optional(),
}).refine(value => value.all ? value.paths === undefined : (value.paths !== undefined && value.paths.length > 0), '请指定要放弃更改的文件或选择全部。');

export const gitCommitInputSchema = z.strictObject({
  ...repositoryRef,
  message: z.string().trim().min(1, '请输入提交说明。').max(64_000),
  amend: z.boolean().default(false),
  allowEmpty: z.boolean().default(false),
});

// M2: File Diff contracts
export const gitDiffScopeSchema = z.enum(['unstaged', 'staged']);
export type GitDiffScope = z.infer<typeof gitDiffScopeSchema>;

export const gitDiffInputSchema = z.strictObject({
  ...repositoryRef,
  path: gitRelPathSchema,
  scope: gitDiffScopeSchema.default('unstaged'),
});

export const gitFileDiffSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('text'),
    oldPath: z.string(),
    newPath: z.string(),
    oldText: z.string(),
    newText: z.string(),
    status: gitFileStatusSchema,
    modeChanged: z.boolean(),
    oldMode: z.string().nullable(),
    newMode: z.string().nullable(),
    worktreeToken: z.string().min(1).optional(),
    cleanFiltered: z.boolean().optional(),
  }),
  z.strictObject({
    kind: z.literal('binary'),
    oldPath: z.string(),
    newPath: z.string(),
    oldSize: z.number().int().nonnegative(),
    newSize: z.number().int().nonnegative(),
    status: gitFileStatusSchema,
    modeChanged: z.boolean(),
  }),
  z.strictObject({
    kind: z.literal('too-large'),
    oldPath: z.string(),
    newPath: z.string(),
    oldSize: z.number().int().nonnegative(),
    newSize: z.number().int().nonnegative(),
    status: gitFileStatusSchema,
    modeChanged: z.boolean(),
  }),
]);
export type GitFileDiff = z.infer<typeof gitFileDiffSchema>;

// M3: Interactive hunk & selected-lines patch application
export const gitPatchTargetSchema = z.enum(['stage', 'unstage', 'discard']);
export type GitPatchTarget = z.infer<typeof gitPatchTargetSchema>;

export const gitApplyPatchSchema = z.strictObject({
  ...repositoryRef,
  patch: z.string().min(1).max(GIT_DIFF_MAX_BYTES * 2),
  target: gitPatchTargetSchema,
  expectedSnapshotToken: z.string().min(1).max(256).optional(),
});

// M4: 3-Way Merge Conflict contracts
export const gitConflictPathSchema = z.strictObject({
  ...repositoryRef,
  path: gitRelPathSchema,
});

export const gitConflictDetailSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('text'),
    path: z.string(),
    code: gitConflictCodeSchema,
    oursLabel: z.string(),
    theirsLabel: z.string(),
    baseText: z.string().nullable(),
    oursText: z.string().nullable(),
    theirsText: z.string().nullable(),
    worktreeText: z.string().nullable(),
    snapshotToken: z.string().min(1).optional(),
  }),
  z.strictObject({
    kind: z.literal('binary'),
    path: z.string(),
    code: gitConflictCodeSchema,
    oursSize: z.number().int().nonnegative(),
    theirsSize: z.number().int().nonnegative(),
    worktreeSize: z.number().int().nonnegative(),
    snapshotToken: z.string().min(1).optional(),
  }),
  z.strictObject({
    kind: z.literal('too-large'),
    path: z.string(),
    code: gitConflictCodeSchema,
    oursSize: z.number().int().nonnegative(),
    theirsSize: z.number().int().nonnegative(),
    worktreeSize: z.number().int().nonnegative(),
    snapshotToken: z.string().min(1).optional(),
  }),
]);
export type GitConflictDetail = z.infer<typeof gitConflictDetailSchema>;

export const gitResolveStrategySchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('content'), content: z.string().max(GIT_DIFF_MAX_BYTES * 2) }),
  z.strictObject({ kind: z.literal('ours') }),
  z.strictObject({ kind: z.literal('theirs') }),
  z.strictObject({ kind: z.literal('remove') }),
]);
export type GitResolveStrategy = z.infer<typeof gitResolveStrategySchema>;

export const gitResolveConflictSchema = z.strictObject({
  ...repositoryRef,
  path: gitRelPathSchema,
  strategy: gitResolveStrategySchema,
  expectedSnapshotToken: z.string().min(1).max(256).optional(),
});

// M5: Stash, Branch management, Commit History & File Timeline contracts
export const gitStashFileSyncSchema = z.enum(['synced', 'pending', 'conflict']);
export type GitStashFileSync = z.infer<typeof gitStashFileSyncSchema>;

export const gitStashSyncStateSchema = z.enum(['synced', 'partial', 'pending', 'conflict']);
export type GitStashSyncState = z.infer<typeof gitStashSyncStateSchema>;

export const gitStashSyncSummarySchema = z.strictObject({
  state: gitStashSyncStateSchema,
  totalFiles: z.number().int().nonnegative(),
  syncedFiles: z.number().int().nonnegative(),
  pendingFiles: z.number().int().nonnegative(),
  conflictFiles: z.number().int().nonnegative(),
});
export type GitStashSyncSummary = z.infer<typeof gitStashSyncSummarySchema>;

export const gitStashEntrySchema = z.strictObject({
  index: z.number().int().nonnegative(),
  ref: z.string(),
  hash: gitCommitHashSchema,
  date: z.string(),
  branch: z.string().nullable(),
  subject: z.string(),
  sync: gitStashSyncSummarySchema.optional(),
});
export type GitStashEntry = z.infer<typeof gitStashEntrySchema>;

export const gitStashListInputSchema = z.strictObject({
  ...repositoryRef,
  includeSync: z.boolean().optional(),
});

export const gitStashPushSchema = z.strictObject({
  ...repositoryRef,
  message: z.string().trim().max(500).optional(),
  includeUntracked: z.boolean().default(true),
  keepIndex: z.boolean().default(false),
});

export const gitStashIndexSchema = z.strictObject({
  ...repositoryRef,
  index: z.number().int().min(0).max(500),
  expectedHash: gitCommitHashSchema.optional(),
  reinstateIndex: z.boolean().optional(),
});

export const gitStashDropTargetSchema = z.strictObject({
  index: z.number().int().min(0).max(500),
  expectedHash: gitCommitHashSchema,
});
export type GitStashDropTarget = z.infer<typeof gitStashDropTargetSchema>;

export const gitStashDropSchema = z.strictObject({
  ...repositoryRef,
  index: z.number().int().min(0).max(500).optional(),
  expectedHash: gitCommitHashSchema.optional(),
  requireSynced: z.boolean().optional(),
  targets: z.array(gitStashDropTargetSchema).min(1).max(500).optional(),
}).refine(
  value => (value.targets !== undefined && value.targets.length > 0) ? value.index === undefined : value.index !== undefined,
  '请指定要删除的 Stash 索引或批量清理目标。',
);

export const gitCommitFileEntrySchema = z.strictObject({
  path: z.string().min(1),
  oldPath: z.string().min(1).nullable(),
  status: gitFileStatusSchema,
  score: z.number().int().min(0).max(100).nullable(),
  syncState: gitStashFileSyncSchema.optional(),
});
export type GitCommitFileEntry = z.infer<typeof gitCommitFileEntrySchema>;

export const gitStashCompareModeSchema = z.enum(['base', 'current']);
export type GitStashCompareMode = z.infer<typeof gitStashCompareModeSchema>;

export const gitStashShowInputSchema = z.strictObject({
  ...repositoryRef,
  index: z.number().int().min(0).max(500),
  path: gitRelPathSchema.optional(),
  scope: z.enum(['worktree', 'index']).default('worktree'),
  compare: gitStashCompareModeSchema.default('base'),
});

export const gitStashPreviewSchema = z.strictObject({
  index: z.number().int().nonnegative(),
  files: z.array(gitCommitFileEntrySchema),
  indexPaths: z.array(z.string()).optional(),
  sync: gitStashSyncSummarySchema.optional(),
  fileSyncState: gitStashFileSyncSchema.optional(),
  diff: gitFileDiffSchema.nullable(),
});
export type GitStashPreview = z.infer<typeof gitStashPreviewSchema>;

export const gitCreateBranchSchema = z.strictObject({
  ...repositoryRef,
  name: gitBranchNameSchema,
  startPoint: z.union([gitBranchNameSchema, gitCommitHashSchema]).optional(),
  checkout: z.boolean().default(true),
});

export const gitRenameBranchSchema = z.strictObject({
  ...repositoryRef,
  oldName: gitBranchNameSchema,
  newName: gitBranchNameSchema,
});

export const gitDeleteBranchSchema = z.strictObject({
  ...repositoryRef,
  name: gitBranchNameSchema,
  force: z.boolean().default(false),
});

export const gitRefDecorationSchema = z.strictObject({
  kind: z.enum(['head', 'branch', 'remote', 'tag']),
  name: z.string(),
  isHead: z.boolean(),
});
export type GitRefDecoration = z.infer<typeof gitRefDecorationSchema>;

export const gitLogEntrySchema = z.strictObject({
  hash: gitCommitHashSchema,
  shortHash: z.string(),
  parents: z.array(gitCommitHashSchema),
  isMerge: z.boolean(),
  author: z.string(),
  authorEmail: z.string(),
  date: z.string(),
  subject: z.string(),
  body: z.string(),
  refs: z.array(gitRefDecorationSchema),
  trackedPath: z.string().min(1).optional(),
});
export type GitLogEntry = z.infer<typeof gitLogEntrySchema>;

export const gitLogInputSchema = z.strictObject({
  ...repositoryRef,
  limit: z.number().int().min(1).max(300).default(80),
  query: z.string().max(200).optional(),
  branchOrAll: z.union([z.literal('HEAD'), z.literal('all'), gitBranchNameSchema]).default('HEAD'),
  path: gitRelPathSchema.optional(),
});

export const gitCommitDetailInputSchema = z.strictObject({
  ...repositoryRef,
  hash: gitCommitHashSchema,
});

export const gitCommitDetailSchema = z.strictObject({
  commit: gitLogEntrySchema,
  files: z.array(gitCommitFileEntrySchema),
});
export type GitCommitDetail = z.infer<typeof gitCommitDetailSchema>;

export const gitCommitFileDiffInputSchema = z.strictObject({
  ...repositoryRef,
  hash: gitCommitHashSchema,
  path: gitRelPathSchema,
});

export const gitLocalIgnoreSchema = z.strictObject({
  repositoryId: taskIdSchema,
  rulesText: z.string().max(32_768),
});
export type GitLocalIgnore = z.infer<typeof gitLocalIgnoreSchema>;

export const gitSetLocalIgnoreInputSchema = z.strictObject({
  ...repositoryRef,
  rulesText: z.string().max(32_768),
});

export interface GitClient {
  chooseRepository(input?: { projectId?: string }): Promise<Result<GitSelection>>;
  register(input: z.input<typeof registerGitRepositorySchema>): Promise<Result<GitRepository>>;
  /**
   * PROJECT-R33: registers the repository holding the project's home directory. `GIT_NOT_A_REPOSITORY` when the project has
   * no directory, it is gone, or it is not inside a work tree; `GIT_REPOSITORY_EXISTS` when that repository is already registered.
   */
  registerProjectDirectory(input: z.input<typeof registerProjectDirectorySchema>): Promise<Result<GitRepository>>;
  rename(input: z.input<typeof renameGitRepositorySchema>): Promise<Result<GitRepository>>;
  /** Removes the registration only; nothing on disk is touched. */
  unregister(input: z.input<typeof unregisterGitRepositorySchema>): Promise<Result<{ id: string; projectId: string }>>;
  list(input: z.input<typeof listGitRepositoriesSchema>): Promise<Result<GitRepository[]>>;
  status(input: z.input<typeof gitRepositoryRefSchema>): Promise<Result<GitStatus>>;
  changes(input: z.input<typeof gitRepositoryRefSchema>): Promise<Result<GitChanges>>;
  headCommitMessage(input: z.input<typeof gitRepositoryRefSchema>): Promise<Result<GitHeadMessage>>;
  diff(input: z.input<typeof gitDiffInputSchema>): Promise<Result<GitFileDiff>>;
  readConflict(input: z.input<typeof gitConflictPathSchema>): Promise<Result<GitConflictDetail>>;
  stashList(input: z.input<typeof gitStashListInputSchema>): Promise<Result<GitStashEntry[]>>;
  stashShow(input: z.input<typeof gitStashShowInputSchema>): Promise<Result<GitStashPreview>>;
  stashPush(input: z.input<typeof gitStashPushSchema>): Promise<Result<GitOperationResult>>;
  stashApply(input: z.input<typeof gitStashIndexSchema>): Promise<Result<GitOperationResult>>;
  stashPop(input: z.input<typeof gitStashIndexSchema>): Promise<Result<GitOperationResult>>;
  stashDrop(input: z.input<typeof gitStashDropSchema>): Promise<Result<GitOperationResult>>;
  branches(input: z.input<typeof gitRepositoryRefSchema>): Promise<Result<GitBranch[]>>;
  createBranch(input: z.input<typeof gitCreateBranchSchema>): Promise<Result<GitOperationResult>>;
  renameBranch(input: z.input<typeof gitRenameBranchSchema>): Promise<Result<GitOperationResult>>;
  deleteBranch(input: z.input<typeof gitDeleteBranchSchema>): Promise<Result<GitOperationResult>>;
  log(input: z.input<typeof gitLogInputSchema>): Promise<Result<GitLogEntry[]>>;
  commitDetail(input: z.input<typeof gitCommitDetailInputSchema>): Promise<Result<GitCommitDetail>>;
  commitFileDiff(input: z.input<typeof gitCommitFileDiffInputSchema>): Promise<Result<GitFileDiff>>;
  /** GIT-R5: commits on `source` missing from HEAD, newest first, at most 200. */
  candidates(input: z.input<typeof gitCandidatesSchema>): Promise<Result<GitCommit[]>>;
  fetch(input: z.input<typeof gitRepositoryRefSchema>): Promise<Result<GitOperationResult>>;
  pull(input: z.input<typeof gitPullSchema>): Promise<Result<GitOperationResult>>;
  push(input: z.input<typeof gitPushSchema>): Promise<Result<GitOperationResult>>;
  switchBranch(input: z.input<typeof gitSwitchSchema>): Promise<Result<GitOperationResult>>;
  stage(input: z.input<typeof gitStageSchema>): Promise<Result<GitOperationResult>>;
  unstage(input: z.input<typeof gitStageSchema>): Promise<Result<GitOperationResult>>;
  discard(input: z.input<typeof gitDiscardSchema>): Promise<Result<GitOperationResult>>;
  applyPatch(input: z.input<typeof gitApplyPatchSchema>): Promise<Result<GitOperationResult>>;
  resolveConflict(input: z.input<typeof gitResolveConflictSchema>): Promise<Result<GitOperationResult>>;
  commit(input: z.input<typeof gitCommitInputSchema>): Promise<Result<GitOperationResult>>;
  /** GIT-R6: applied oldest first whatever the selection order. */
  cherryPick(input: z.input<typeof gitCherryPickSchema>): Promise<Result<GitOperationResult>>;
  continueOperation(input: z.input<typeof gitRepositoryRefSchema>): Promise<Result<GitOperationResult>>;
  abortOperation(input: z.input<typeof gitRepositoryRefSchema>): Promise<Result<GitOperationResult>>;
  skipOperation(input: z.input<typeof gitRepositoryRefSchema>): Promise<Result<GitOperationResult>>;
  lastOutput(input: z.input<typeof gitRepositoryRefSchema>): Promise<Result<GitOutput | null>>;
  getLocalIgnore(input: z.input<typeof gitRepositoryRefSchema>): Promise<Result<GitLocalIgnore>>;
  setLocalIgnore(input: z.input<typeof gitSetLocalIgnoreInputSchema>): Promise<Result<GitLocalIgnore>>;
  subscribe(listener: (event: GitChanged) => void): () => void;
}
