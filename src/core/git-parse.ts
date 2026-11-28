import type {
  GitBranch,
  GitChangeEntry,
  GitChanges,
  GitCommit,
  GitCommitFileEntry,
  GitConflictCode,
  GitConflictEntry,
  GitFileStatus,
  GitLogEntry,
  GitRefDecoration,
  GitStashEntry,
  GitStatus,
} from '../contracts/git';
import { GIT_OUTPUT_LIMIT_BYTES } from '../contracts/git';

// KTD3: parsers for machine formats only (porcelain v2 with -z, for-each-ref and log with control separators).
// Commands run with LC_ALL=C, which is what classifyGitFailure expects.

/** Field separator and record separator used in every custom --format. */
export const GIT_FIELD = '\x1f';
export const GIT_RECORD = '\x1e';
export const GIT_BRANCH_FORMAT = ['%(refname)', '%(objectname:short)', '%(upstream:short)', '%(HEAD)', '%(committerdate:iso-strict)', '%(subject)'].join('%1f');
export const GIT_LOG_FORMAT = ['%H', '%h', '%an', '%aI', '%s'].join('%x1f') + '%x1e';
export const GIT_STASH_FORMAT = ['%gd', '%H', '%aI', '%gs'].join('%x1f') + '%x1e';
export const GIT_LOG_DETAILED_FORMAT = ['%H', '%h', '%P', '%an', '%ae', '%aI', '%D', '%s', '%b'].join('%x1f') + '%x1e';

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

function normalizeStatusLetter(code: string): GitFileStatus {
  if (code === 'A' || code === 'D' || code === 'R' || code === 'C' || code === 'U') return code;
  return 'M';
}

const CONFLICT_CODES = new Set<GitConflictCode>(['UU', 'AA', 'DD', 'AU', 'UA', 'DU', 'UD']);

/** GIT-R15: `git status --porcelain=v2 -z` into Merge Changes, Staged Changes and Working Tree Changes. */
export function parseGitChanges(raw: string, repositoryId: string): GitChanges {
  const tokens = raw.split('\0');
  const conflicted: GitConflictEntry[] = [];
  const staged: GitChangeEntry[] = [];
  const unstaged: GitChangeEntry[] = [];

  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]!;
    if (!token) continue;
    if (token.startsWith('1 ')) {
      const [, xy = '..', , mH = '000000', mI = '000000', mW = '000000', , , filePath = ''] = fields(token, 8);
      if (!filePath) continue;
      const x = xy[0] ?? '.';
      const y = xy[1] ?? '.';
      if (x !== '.') {
        staged.push({
          path: filePath,
          oldPath: null,
          status: normalizeStatusLetter(x),
          score: null,
          untracked: false,
          modeChanged: mH !== '000000' && mI !== '000000' && mH !== mI,
        });
      }
      if (y !== '.') {
        unstaged.push({
          path: filePath,
          oldPath: null,
          status: normalizeStatusLetter(y),
          score: null,
          untracked: false,
          modeChanged: mI !== '000000' && mW !== '000000' && mI !== mW,
        });
      }
    } else if (token.startsWith('2 ')) {
      const [, xy = '..', , mH = '000000', mI = '000000', mW = '000000', , , xscore = '', filePath = ''] = fields(token, 9);
      const origPath = tokens[++i] ?? '';
      if (!filePath) continue;
      const scoreMatch = /^[RC](\d+)$/.exec(xscore);
      const score = scoreMatch ? Math.min(100, Math.max(0, Number(scoreMatch[1]))) : null;
      const x = xy[0] ?? '.';
      const y = xy[1] ?? '.';
      if (x !== '.') {
        staged.push({
          path: filePath,
          oldPath: origPath || null,
          status: normalizeStatusLetter(x),
          score,
          untracked: false,
          modeChanged: mH !== '000000' && mI !== '000000' && mH !== mI,
        });
      }
      if (y !== '.') {
        unstaged.push({
          path: filePath,
          oldPath: null,
          status: normalizeStatusLetter(y),
          score: null,
          untracked: false,
          modeChanged: mI !== '000000' && mW !== '000000' && mW !== mI,
        });
      }
    } else if (token.startsWith('u ')) {
      const [, xy = 'UU', , m1 = '000000', m2 = '000000', m3 = '000000', mW = '000000', , , , filePath = ''] = fields(token, 10);
      if (!filePath) continue;
      const code: GitConflictCode = CONFLICT_CODES.has(xy as GitConflictCode) ? (xy as GitConflictCode) : 'UU';
      conflicted.push({
        path: filePath,
        code,
        baseMode: m1,
        oursMode: m2,
        theirsMode: m3,
        worktreeMode: mW,
      });
    } else if (token.startsWith('? ')) {
      const filePath = token.slice(2);
      if (filePath) {
        unstaged.push({
          path: filePath,
          oldPath: null,
          status: 'U',
          score: null,
          untracked: true,
          modeChanged: false,
        });
      }
    }
  }

  return { repositoryId, conflicted, staged, unstaged };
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

/** GIT-R30: parses `git stash list --format=GIT_STASH_FORMAT`. */
export function parseGitStashList(raw: string): GitStashEntry[] {
  const entries: GitStashEntry[] = [];
  for (const rawRec of raw.split(GIT_RECORD)) {
    const rec = rawRec.replace(/^\n/, '');
    if (!rec) continue;
    const [ref = '', hash = '', date = '', ...gsParts] = rec.split(GIT_FIELD);
    const gs = gsParts.join(GIT_FIELD).trim();
    const idxMatch = /^stash@\{(\d+)\}$/.exec(ref.trim());
    if (!idxMatch || !hash) continue;
    const index = Number(idxMatch[1]);
    let branch: string | null = null;
    let subject = gs;
    const onMatch = /^On ([^:]+): (.*)$/.exec(gs);
    const wipMatch = /^WIP on ([^:]+): (.*)$/.exec(gs);
    if (onMatch) {
      branch = onMatch[1]!;
      subject = onMatch[2]!;
    } else if (wipMatch) {
      branch = wipMatch[1]!;
      subject = `WIP: ${wipMatch[2]!}`;
    }
    entries.push({ index, ref: ref.trim(), hash, date, branch, subject });
  }
  return entries;
}

function parseRefDecorations(rawRefs: string): GitRefDecoration[] {
  if (!rawRefs.trim()) return [];
  const out: GitRefDecoration[] = [];
  for (const item of rawRefs.split(',')) {
    let token = item.trim();
    if (!token) continue;
    let isHead = false;
    if (token.startsWith('HEAD -> ')) {
      isHead = true;
      token = token.slice(8).trim();
    } else if (token === 'HEAD') {
      out.push({ kind: 'head', name: 'HEAD', isHead: true });
      continue;
    }
    if (token.startsWith('tag: ')) {
      const tagName = token.slice(5).trim().replace(/^refs\/tags\//, '');
      out.push({ kind: 'tag', name: tagName, isHead });
    } else if (token.startsWith('refs/tags/')) {
      out.push({ kind: 'tag', name: token.slice(10), isHead });
    } else if (token.startsWith('refs/heads/')) {
      out.push({ kind: 'branch', name: token.slice(11), isHead });
    } else if (token.startsWith('refs/remotes/')) {
      const remoteName = token.slice(13);
      if (!remoteName.endsWith('/HEAD')) out.push({ kind: 'remote', name: remoteName, isHead });
    } else if (/^(origin|upstream)\//.test(token)) {
      if (!token.endsWith('/HEAD')) out.push({ kind: 'remote', name: token, isHead });
    } else {
      out.push({ kind: 'branch', name: token, isHead });
    }
  }
  return out;
}

/** GIT-R32, R33: parses `git log --format=GIT_LOG_DETAILED_FORMAT` (and optional `--follow --name-only -z`). */
export function parseGitLogDetailed(raw: string): GitLogEntry[] {
  const entries: GitLogEntry[] = [];
  const hasNul = raw.includes('\0');
  for (const rawRec of raw.split(GIT_RECORD)) {
    let recordText = rawRec;
    if (hasNul) {
      const nulParts = rawRec.split('\0');
      recordText = nulParts.pop() ?? '';
      const trailingPaths = nulParts.map(p => p.replace(/^\n+/, '')).filter(Boolean);
      const prevEntry = entries.at(-1);
      if (prevEntry && trailingPaths[0]) {
        prevEntry.trackedPath = trailingPaths[0];
      }
    }
    const rec = recordText.replace(/^\n+/, '');
    if (!rec) continue;
    const [hash = '', shortHash = '', rawParents = '', author = '', authorEmail = '', date = '', rawRefs = '', subject = '', ...bodyParts] =
      rec.split(GIT_FIELD);
    if (!hash) continue;
    const parents = rawParents.trim() ? rawParents.trim().split(/\s+/) : [];
    entries.push({
      hash,
      shortHash,
      parents,
      isMerge: parents.length > 1,
      author,
      authorEmail,
      date,
      subject,
      body: bodyParts.join(GIT_FIELD).trim(),
      refs: parseRefDecorations(rawRefs),
    });
  }
  return entries;
}

/** GIT-R30, R32: parses `git diff / diff-tree --name-status -M -z` tokens into file change entries. */
export function parseGitCommitFiles(raw: string): GitCommitFileEntry[] {
  const tokens = raw.split('\0');
  const out: GitCommitFileEntry[] = [];
  let i = 0;
  while (i < tokens.length) {
    const statusToken = tokens[i++] ?? '';
    if (!statusToken) continue;
    const kindChar = statusToken[0]!;
    if (kindChar === 'R' || kindChar === 'C') {
      const oldPath = tokens[i++] ?? '';
      const newPath = tokens[i++] ?? '';
      if (!newPath) continue;
      const scoreNum = Number(statusToken.slice(1));
      const score = Number.isFinite(scoreNum) && statusToken.length > 1 ? Math.min(100, Math.max(0, scoreNum)) : null;
      out.push({
        path: newPath,
        oldPath: oldPath || null,
        status: kindChar,
        score,
      });
    } else {
      const filePath = tokens[i++] ?? '';
      if (!filePath) continue;
      out.push({
        path: filePath,
        oldPath: null,
        status: normalizeStatusLetter(kindChar),
        score: null,
      });
    }
  }
  return out;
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
