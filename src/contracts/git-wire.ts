import { z } from 'zod';
import { resultSchema, taskIdSchema, validate } from './result';
import type { Result } from './result';
import * as git from './git';

export const gitInputSchemas = {
  /** `projectId` opens the dialog at that project's home directory (PROJECT-R32). */
  'git.chooseRepository': z.strictObject({ projectId: taskIdSchema.optional() }),
  'git.register': git.registerGitRepositorySchema,
  'git.registerProjectDirectory': git.registerProjectDirectorySchema,
  'git.rename': git.renameGitRepositorySchema,
  'git.unregister': git.unregisterGitRepositorySchema,
  'git.list': git.listGitRepositoriesSchema,
  'git.status': git.gitRepositoryRefSchema,
  'git.changes': git.gitRepositoryRefSchema,
  'git.headCommitMessage': git.gitRepositoryRefSchema,
  'git.diff': git.gitDiffInputSchema,
  'git.readConflict': git.gitConflictPathSchema,
  'git.stashList': git.gitStashListInputSchema,
  'git.stashShow': git.gitStashShowInputSchema,
  'git.stashPush': git.gitStashPushSchema,
  'git.stashApply': git.gitStashIndexSchema,
  'git.stashPop': git.gitStashIndexSchema,
  'git.stashDrop': git.gitStashDropSchema,
  'git.branches': git.gitRepositoryRefSchema,
  'git.createBranch': git.gitCreateBranchSchema,
  'git.renameBranch': git.gitRenameBranchSchema,
  'git.deleteBranch': git.gitDeleteBranchSchema,
  'git.log': git.gitLogInputSchema,
  'git.commitDetail': git.gitCommitDetailInputSchema,
  'git.commitFileDiff': git.gitCommitFileDiffInputSchema,
  'git.candidates': git.gitCandidatesSchema,
  'git.fetch': git.gitRepositoryRefSchema,
  'git.pull': git.gitPullSchema,
  'git.push': git.gitPushSchema,
  'git.switchBranch': git.gitSwitchSchema,
  'git.stage': git.gitStageSchema,
  'git.unstage': git.gitStageSchema,
  'git.discard': git.gitDiscardSchema,
  'git.applyPatch': git.gitApplyPatchSchema,
  'git.resolveConflict': git.gitResolveConflictSchema,
  'git.commit': git.gitCommitInputSchema,
  'git.cherryPick': git.gitCherryPickSchema,
  'git.continueOperation': git.gitRepositoryRefSchema,
  'git.abortOperation': git.gitRepositoryRefSchema,
  'git.skipOperation': git.gitRepositoryRefSchema,
  'git.lastOutput': git.gitRepositoryRefSchema,
  'git.getLocalIgnore': git.gitRepositoryRefSchema,
  'git.setLocalIgnore': git.gitSetLocalIgnoreInputSchema,
} as const;
export type GitOperation = keyof typeof gitInputSchemas;
export const gitOperationNames = Object.keys(gitInputSchemas) as [GitOperation, ...GitOperation[]];
export const gitChannels = Object.fromEntries(gitOperationNames.map(name => [name, name.replace('git.', 'git:')])) as Record<GitOperation, string>;
export const GIT_CHANGED_CHANNEL = 'git:changed';

const operationResult = git.gitOperationResultSchema;
export const gitOutputSchemas = {
  'git.chooseRepository': git.gitSelectionSchema,
  'git.register': git.gitRepositorySchema,
  'git.registerProjectDirectory': git.gitRepositorySchema,
  'git.rename': git.gitRepositorySchema,
  'git.unregister': z.strictObject({ id: taskIdSchema, projectId: taskIdSchema }),
  'git.list': z.array(git.gitRepositorySchema),
  'git.status': git.gitStatusSchema,
  'git.changes': git.gitChangesSchema,
  'git.headCommitMessage': git.gitHeadMessageSchema,
  'git.diff': git.gitFileDiffSchema,
  'git.readConflict': git.gitConflictDetailSchema,
  'git.stashList': z.array(git.gitStashEntrySchema),
  'git.stashShow': git.gitStashPreviewSchema,
  'git.stashPush': operationResult,
  'git.stashApply': operationResult,
  'git.stashPop': operationResult,
  'git.stashDrop': operationResult,
  'git.branches': z.array(git.gitBranchSchema),
  'git.createBranch': operationResult,
  'git.renameBranch': operationResult,
  'git.deleteBranch': operationResult,
  'git.log': z.array(git.gitLogEntrySchema),
  'git.commitDetail': git.gitCommitDetailSchema,
  'git.commitFileDiff': git.gitFileDiffSchema,
  'git.candidates': z.array(git.gitCommitSchema).max(git.GIT_CANDIDATE_LIMIT),
  'git.fetch': operationResult,
  'git.pull': operationResult,
  'git.push': operationResult,
  'git.switchBranch': operationResult,
  'git.stage': operationResult,
  'git.unstage': operationResult,
  'git.discard': operationResult,
  'git.applyPatch': operationResult,
  'git.resolveConflict': operationResult,
  'git.commit': operationResult,
  'git.cherryPick': operationResult,
  'git.continueOperation': operationResult,
  'git.abortOperation': operationResult,
  'git.skipOperation': operationResult,
  'git.lastOutput': git.gitOutputSchema.nullable(),
  'git.getLocalIgnore': git.gitLocalIgnoreSchema,
  'git.setLocalIgnore': git.gitLocalIgnoreSchema,
} as const;
export type GitValue = z.infer<(typeof gitOutputSchemas)[GitOperation]>;

export function validateGitInput(operation: GitOperation, input: unknown): Result<unknown> {
  return validate(gitInputSchemas[operation] as z.ZodType<unknown>, input);
}

export function parseGitReply(operation: GitOperation, input: unknown, request?: unknown): Result<GitValue> | undefined {
  const parsed = resultSchema(gitOutputSchemas[operation] as z.ZodType<GitValue>).safeParse(input);
  if (!parsed.success) return undefined;
  const reply = parsed.data;
  if (request === undefined) return reply;
  const checked = gitInputSchemas[operation].safeParse(request);
  if (!checked.success) return undefined;
  const req = checked.data as Record<string, unknown>;
  const repositoryId = (req.repositoryId ?? req.id) as string | undefined;
  if (!reply.ok) {
    const error = reply.error as unknown as Record<string, unknown>;
    return error.repositoryId === undefined || repositoryId === undefined || operation === 'git.register' || operation === 'git.registerProjectDirectory' || error.repositoryId === repositoryId
      ? reply : undefined;
  }
  const value = reply.value as unknown;
  switch (operation) {
    case 'git.register': case 'git.registerProjectDirectory': {
      // An already registered repository is reported as an error, so a success is always the new id.
      const repo = value as git.GitRepository;
      return repo.id === req.id && repo.projectId === req.projectId && repo.revision === 1 ? reply : undefined;
    }
    case 'git.rename': {
      const repo = value as git.GitRepository;
      return repo.id === req.id && repo.name === req.name ? reply : undefined;
    }
    case 'git.unregister': return (value as { id: string }).id === req.id ? reply : undefined;
    case 'git.list': {
      const list = value as git.GitRepository[];
      return list.every(repo => repo.projectId === req.projectId) && new Set(list.map(repo => repo.id)).size === list.length ? reply : undefined;
    }
    case 'git.status': return (value as git.GitStatus).repositoryId === repositoryId ? reply : undefined;
    case 'git.changes': return (value as git.GitChanges).repositoryId === repositoryId ? reply : undefined;
    case 'git.getLocalIgnore': case 'git.setLocalIgnore':
      return (value as git.GitLocalIgnore).repositoryId === repositoryId ? reply : undefined;
    case 'git.fetch': case 'git.pull': case 'git.push': case 'git.switchBranch':
    case 'git.stage': case 'git.unstage': case 'git.discard': case 'git.applyPatch': case 'git.resolveConflict': case 'git.commit':
    case 'git.stashPush': case 'git.stashApply': case 'git.stashPop': case 'git.stashDrop':
    case 'git.createBranch': case 'git.renameBranch': case 'git.deleteBranch':
    case 'git.cherryPick': case 'git.continueOperation': case 'git.abortOperation': case 'git.skipOperation':
      return (value as git.GitOperationResult).status.repositoryId === repositoryId ? reply : undefined;
    default: return reply;
  }
}

const reads: readonly GitOperation[] = [
  'git.list', 'git.status', 'git.changes', 'git.headCommitMessage', 'git.diff', 'git.readConflict',
  'git.stashList', 'git.stashShow', 'git.log', 'git.commitDetail', 'git.commitFileDiff',
  'git.branches', 'git.candidates', 'git.lastOutput', 'git.getLocalIgnore', 'git.chooseRepository',
];
export const isGitMutation = (operation: GitOperation): boolean => !reads.includes(operation);
/** A lost reply after a git command may still have changed the repository: read status instead of repeating it. */
export function interruptedGit(operation: GitOperation): Result<never> {
  return isGitMutation(operation)
    ? { ok: false, error: { code: 'OUTCOME_UNKNOWN', writeOutcome: 'unknown', message: '无法确认 Git 操作结果，请重新读取仓库状态，不要自动重发。' } }
    : { ok: false, error: { code: 'CORE_UNAVAILABLE', writeOutcome: 'not_committed', message: 'Git 功能暂不可用。' } };
}

// Worker-only: main resolves the dialog selection to the repository root before registering, and reads a
// registration by id before running git in it. The Worker never runs git.
export const registerGitRootSchema = z.strictObject({ id: taskIdSchema, projectId: taskIdSchema,
  root: z.string().min(2).refine(root => root.startsWith('/') && !root.includes('\0')), name: git.gitNameSchema.optional() });
export const gitCoreInputSchemas = {
  'git.list': git.listGitRepositoriesSchema,
  'git.get': git.gitRepositoryRefSchema,
  'git.registerRoot': registerGitRootSchema,
  'git.rename': git.renameGitRepositorySchema,
  'git.unregister': git.unregisterGitRepositorySchema,
} as const;
export type GitCoreOperation = keyof typeof gitCoreInputSchemas;
export const gitCoreOperationSchema = z.enum(Object.keys(gitCoreInputSchemas) as [GitCoreOperation, ...GitCoreOperation[]]);
const gitCoreOutputSchemas = {
  'git.list': gitOutputSchemas['git.list'],
  'git.get': git.gitRepositorySchema,
  'git.registerRoot': git.gitRepositorySchema,
  'git.rename': gitOutputSchemas['git.rename'],
  'git.unregister': gitOutputSchemas['git.unregister'],
} as const;
export type GitCoreValue = z.infer<(typeof gitCoreOutputSchemas)[GitCoreOperation]>;
export function validateGitCoreInput(operation: GitCoreOperation, input: unknown): Result<unknown> {
  return validate(gitCoreInputSchemas[operation] as z.ZodType<unknown>, input);
}
export function parseGitCoreReply(operation: GitCoreOperation, input: unknown, request?: unknown): Result<GitCoreValue> | undefined {
  if (operation === 'git.list' || operation === 'git.rename' || operation === 'git.unregister')
    return parseGitReply(operation, input, request) as Result<GitCoreValue> | undefined;
  const parsed = resultSchema(gitCoreOutputSchemas[operation] as z.ZodType<GitCoreValue>).safeParse(input);
  if (!parsed.success) return undefined;
  const reply = parsed.data;
  if (request === undefined) return reply;
  const checked = gitCoreInputSchemas[operation].safeParse(request);
  if (!checked.success) return undefined;
  const req = checked.data as Record<string, unknown>;
  if (!reply.ok) {
    const error = reply.error as unknown as Record<string, unknown>;
    // Registering an existing root names the existing registration, which differs from the requested id.
    return operation === 'git.registerRoot' || error.repositoryId === undefined || error.repositoryId === req.repositoryId ? reply : undefined;
  }
  const repo = reply.value as git.GitRepository;
  return operation === 'git.get' ? (repo.id === req.repositoryId ? reply : undefined)
    : repo.id === req.id && repo.projectId === req.projectId && repo.root === req.root && repo.revision === 1 ? reply : undefined;
}
export function interruptedGitCore(operation: GitCoreOperation): Result<never> {
  return operation === 'git.list' || operation === 'git.get' ? interruptedGit('git.list') : interruptedGit('git.register');
}
