import { z } from 'zod';

const shaSchema = z.string().trim().regex(/^[0-9a-f]{7,40}$/i, '提交哈希格式无效。');
const absolutePathSchema = z
  .string()
  .trim()
  .min(1)
  .max(4096)
  .refine(value => value.startsWith('/') && !value.includes('\0'), '请输入目标主机上的绝对路径。');

export const terminalGitRequestSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('inspect'),
    cwd: absolutePathSchema.optional(),
  }),
  z.object({
    kind: z.literal('rollback'),
    repoRoot: absolutePathSchema,
    expectedHead: shaSchema,
    targetSha: shaSchema,
    preserveChanges: z.boolean(),
  }),
]);

export type TerminalGitRequest = z.infer<typeof terminalGitRequestSchema>;

export interface TerminalGitCommit {
  sha: string;
  shortSha: string;
  subject: string;
  timestamp: number;
  selector?: string;
  reason?: string;
}

export interface TerminalGitPreviousTarget {
  commit: TerminalGitCommit;
  triggerAction: string;
  commitsBehind: number;
  commitsAhead: number;
}

export type StashRollbackOutcome = 'none' | 'discarded' | 'restored' | 'kept_in_stash';

export type TerminalGitView =
  | { kind: 'missingGit'; cwd: string }
  | { kind: 'missingDirectory'; cwd: string }
  | { kind: 'notRepository'; cwd: string }
  | { kind: 'emptyRepository'; repoRoot: string; branch: string }
  | {
      kind: 'repository';
      repoRoot: string;
      cwd: string;
      branch: string;
      detached: boolean;
      operationState?: string;
      head: TerminalGitCommit;
      dirtyCount: number;
      untrackedCount: number;
      dirtyFiles: string[];
      previousTarget?: TerminalGitPreviousTarget;
      reflog: TerminalGitCommit[];
      commits: TerminalGitCommit[];
    }
  | {
      kind: 'rolledBack';
      targetSha: string;
      shortSha: string;
      stashOutcome: StashRollbackOutcome;
      stashRef?: string;
    };
