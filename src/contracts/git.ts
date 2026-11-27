import { z } from 'zod';
import { revisionSchema, taskIdSchema } from './result';
import type { Result } from './result';
import { instantSchema } from './task-dates';

export const GIT_CONTRACT_VERSION = '0.1.0' as const;
export const GIT_CANDIDATE_LIMIT = 200;
/** A6: the last operation's output is kept up to this many UTF-8 bytes. */
export const GIT_OUTPUT_LIMIT_BYTES = 256 * 1024;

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
  branches(input: z.input<typeof gitRepositoryRefSchema>): Promise<Result<GitBranch[]>>;
  /** GIT-R5: commits on `source` missing from HEAD, newest first, at most 200. */
  candidates(input: z.input<typeof gitCandidatesSchema>): Promise<Result<GitCommit[]>>;
  fetch(input: z.input<typeof gitRepositoryRefSchema>): Promise<Result<GitOperationResult>>;
  pull(input: z.input<typeof gitPullSchema>): Promise<Result<GitOperationResult>>;
  push(input: z.input<typeof gitPushSchema>): Promise<Result<GitOperationResult>>;
  switchBranch(input: z.input<typeof gitSwitchSchema>): Promise<Result<GitOperationResult>>;
  /** GIT-R6: applied oldest first whatever the selection order. */
  cherryPick(input: z.input<typeof gitCherryPickSchema>): Promise<Result<GitOperationResult>>;
  continueOperation(input: z.input<typeof gitRepositoryRefSchema>): Promise<Result<GitOperationResult>>;
  abortOperation(input: z.input<typeof gitRepositoryRefSchema>): Promise<Result<GitOperationResult>>;
  skipOperation(input: z.input<typeof gitRepositoryRefSchema>): Promise<Result<GitOperationResult>>;
  lastOutput(input: z.input<typeof gitRepositoryRefSchema>): Promise<Result<GitOutput | null>>;
  subscribe(listener: (event: GitChanged) => void): () => void;
}
