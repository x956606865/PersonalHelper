import type { GitBranch, GitCommit, GitStatus } from '../contracts/git';
import { GIT_OUTPUT_LIMIT_BYTES } from '../contracts/git';

// KTD3: parsers for machine formats only (porcelain v2 with -z, for-each-ref and log with control separators).
// Commands run with LC_ALL=C, which is what classifyGitFailure expects.

/** Field separator and record separator used in every custom --format. */
export const GIT_FIELD = '\x1f';
export const GIT_RECORD = '\x1e';
export const GIT_BRANCH_FORMAT = ['%(refname)', '%(objectname:short)', '%(upstream:short)', '%(HEAD)', '%(committerdate:iso-strict)', '%(subject)'].join('%1f');
export const GIT_LOG_FORMAT = ['%H', '%h', '%an', '%aI', '%s'].join('%x1f') + '%x1e';

/** Splits on the first `count` spaces; the remainder (a path) may itself contain spaces. */
function fields(line: string, count: number): string[] {
  const parts: string[] = [];
  let rest = line;
  for (let i = 0; i < count; i++) {
    const space = rest.indexOf(' ');
    if (space < 0) break;
    parts.push(rest.slice(0, space)); rest = rest.slice(space + 1);
  }
  parts.push(rest);
  return parts;
}

/** `git status --porcelain=v2 --branch -z`. In-progress operations are detected from the git dir, not here. */
export function parseGitStatus(raw: string, repositoryId: string, inProgress: Extract<GitStatus, { state: 'ready' }>['inProgress']):
  Extract<GitStatus, { state: 'ready' }> {
  const tokens = raw.split('\0');
  let branch: string | null = null, head: string | null = null, upstream: string | null = null;
  let ahead: number | null = null, behind: number | null = null, dirty = false, untracked = 0;
  const conflicted: string[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]!;
    if (token.startsWith('# branch.oid ')) { const oid = token.slice(13); head = oid === '(initial)' ? null : oid.slice(0, 7); }
    else if (token.startsWith('# branch.head ')) { const name = token.slice(14); branch = name === '(detached)' ? null : name; }
    else if (token.startsWith('# branch.upstream ')) upstream = token.slice(18);
    else if (token.startsWith('# branch.ab ')) {
      const match = /^\+(\d+) -(\d+)$/.exec(token.slice(12));
      if (match) { ahead = Number(match[1]); behind = Number(match[2]); }
    }
    else if (token.startsWith('1 ')) dirty = true;
    // Renames and copies are followed by a separate token holding the original path.
    else if (token.startsWith('2 ')) { dirty = true; i++; }
    else if (token.startsWith('u ')) { dirty = true; conflicted.push(fields(token, 10)[10]!); }
    else if (token.startsWith('? ')) untracked++;
  }
  return { state: 'ready', repositoryId, branch, head, upstream, ahead, behind, dirty, untracked, conflicted, inProgress };
}

/** `git for-each-ref --format=GIT_BRANCH_FORMAT refs/heads refs/remotes`; symbolic `origin/HEAD` entries are dropped. */
export function parseGitBranches(raw: string): GitBranch[] {
  const branches: GitBranch[] = [];
  for (const line of raw.split('\n')) {
    if (!line) continue;
    const [ref = '', commit = '', upstream = '', head = '', date = '', ...subject] = line.split(GIT_FIELD);
    const local = ref.startsWith('refs/heads/'), remote = ref.startsWith('refs/remotes/');
    if ((!local && !remote) || (remote && ref.endsWith('/HEAD'))) continue;
    branches.push({ name: ref.slice(local ? 11 : 13), kind: local ? 'local' : 'remote', current: head === '*',
      upstream: upstream || null, commit, subject: subject.join(GIT_FIELD), date: date || null });
  }
  return branches;
}

/** `git log --format=GIT_LOG_FORMAT`. */
export function parseGitCommits(raw: string): GitCommit[] {
  return raw.split(GIT_RECORD).map(record => record.replace(/^\n/, '')).filter(Boolean).map(record => {
    const [hash = '', shortHash = '', author = '', date = '', ...subject] = record.split(GIT_FIELD);
    return { hash, shortHash, author, date, subject: subject.join(GIT_FIELD) };
  });
}

export type GitFailure = 'not-repository' | 'conflict' | 'dirty' | 'diverged' | 'non-fast-forward' | 'no-upstream'
  | 'auth' | 'network' | 'nothing-in-progress' | 'git-failed';
// Checked in order: the first match wins (an SSH key refusal also says the remote could not be read).
const FAILURES: [GitFailure, RegExp][] = [
  ['not-repository', /not a git repository/i],
  ['dirty', /would be overwritten by|Please commit your changes or stash them|You have unstaged changes|cannot (?:pull|rebase|cherry-pick)[^\n]*(?:unstaged|uncommitted|local) changes/i],
  ['conflict', /^CONFLICT \(|could not apply|after resolving the conflicts|Automatic merge failed/m],
  ['diverged', /Not possible to fast-forward|Diverging branches can't be fast-forwarded/],
  ['non-fast-forward', /! \[rejected\][^\n]*\((?:non-fast-forward|fetch first)\)|Updates were rejected because/],
  ['no-upstream', /has no upstream branch|There is no tracking information for the current branch/],
  ['auth', /Authentication failed|could not read (?:Username|Password)|terminal prompts disabled|Permission denied \(publickey|Host key verification failed|Invalid username or password|Access denied/i],
  ['network', /Could not resolve host|Failed to connect|Couldn't connect to server|Connection (?:timed out|refused|reset)|Could not read from remote repository|unable to access/i],
  ['nothing-in-progress', /no cherry-pick or revert in progress|No rebase in progress|There is no merge to abort|no cherry-pick in progress|There is no merge in progress/i],
];
export function classifyGitFailure(output: string): GitFailure {
  return FAILURES.find(([, pattern]) => pattern.test(output))?.[0] ?? 'git-failed';
}

/** A6: keeps the end of long output, where git puts its conclusion. */
export function limitGitOutput(output: string, limitBytes = GIT_OUTPUT_LIMIT_BYTES): { output: string; truncated: boolean } {
  const bytes = new TextEncoder().encode(output);
  if (bytes.byteLength <= limitBytes) return { output, truncated: false };
  const tail = new TextDecoder().decode(bytes.slice(bytes.byteLength - limitBytes)).replace(/^�+/, '');
  return { output: tail, truncated: true };
}
