import assert from 'node:assert/strict';
import test from 'node:test';
import { classifyGitFailure, limitGitOutput, parseGitBranches, parseGitCommits, parseGitStatus } from '../src/core/git-parse';
import { gitBranchNameSchema, gitCherryPickSchema, gitStatusSchema } from '../src/contracts/git';
import { interruptedGit, parseGitReply, validateGitInput } from '../src/contracts/git-wire';
import { taskErrorSchema } from '../src/contracts/result';

// Samples captured from git 2.54 (Apple Git-157) in throwaway repositories with LC_ALL=C.
const id = (n: number) => `5ed00000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const z = (...tokens: string[]) => tokens.join('\0') + '\0';
const OID = '2886efb20994708867a4a49059f717bd2842cbdf';

test('porcelain v2 status reads branch, upstream, divergence, tracked changes, renames, untracked and conflicts', () => {
  assert.deepEqual(parseGitStatus(z(`# branch.oid ${OID}`, '# branch.head main', '# branch.upstream origin/main', '# branch.ab +0 -0'), id(1), 'none'), {
    state: 'ready', repositoryId: id(1), branch: 'main', head: '2886efb', upstream: 'origin/main', ahead: 0, behind: 0,
    dirty: false, untracked: 0, conflicted: [], inProgress: 'none' });
  const renamed = parseGitStatus(z(`# branch.oid ${OID}`, '# branch.head main', '# branch.upstream origin/main', '# branch.ab +0 -0',
    '2 RM N... 100644 100644 100644 d00491fd7e5bb6fa28c517a0bb32b8b506539d4d d00491fd7e5bb6fa28c517a0bb32b8b506539d4d R100 h.txt', 'f.txt',
    '? untracked.txt', '? f.txt'), id(1), 'none');
  // The rename's original path ("f.txt") must not be read as another entry.
  assert.deepEqual([renamed.dirty, renamed.untracked], [true, 2]);
  const conflict = parseGitStatus(z('# branch.oid e65048d223f609f8da7fa9def476fd8d6f429c50', '# branch.head main', '# branch.upstream origin/main', '# branch.ab +1 -0',
    'u UU N... 100644 100644 100644 100644 d00491fd7e5bb6fa28c517a0bb32b8b506539d4d aaa82622c6052767f5e8adf94f255813207ea697 1191247b6d9a206f6ba3d8ac79e26d041dd86941 dir with space/f.txt'),
  id(1), 'cherry-pick');
  assert.deepEqual([conflict.ahead, conflict.conflicted, conflict.inProgress, conflict.dirty], [1, ['dir with space/f.txt'], 'cherry-pick', true]);
  const fresh = parseGitStatus(z('# branch.oid (initial)', '# branch.head (detached)', '? a'), id(1), 'none');
  assert.deepEqual([fresh.branch, fresh.head, fresh.upstream, fresh.ahead, fresh.dirty, fresh.untracked], [null, null, null, null, false, 1]);
  assert.equal(gitStatusSchema.safeParse(fresh).success, true);
});

test('branches and candidate commits parse from the control-separated formats', () => {
  const branches = parseGitBranches([
    'refs/heads/feature\x1f68cccab\x1f\x1f \x1f2026-10-21T19:25:28+08:00\x1ffeat: g file',
    'refs/heads/main\x1f2886efb\x1forigin/main\x1f*\x1f2026-10-21T19:25:28+08:00\x1ffirst',
    'refs/remotes/origin/HEAD\x1f2886efb\x1f\x1f \x1f2026-10-21T19:25:28+08:00\x1ffirst',
    'refs/remotes/origin/main\x1f2886efb\x1f\x1f \x1f2026-10-21T19:25:28+08:00\x1ffirst', ''].join('\n'));
  assert.deepEqual(branches.map(branch => [branch.name, branch.kind, branch.current, branch.upstream]),
    [['feature', 'local', false, null], ['main', 'local', true, 'origin/main'], ['origin/main', 'remote', false, null]]);
  const commits = parseGitCommits('68cccab430f69ab88304d9fb611618740010c904\x1f68cccab\x1fT\x1f2026-10-21T19:25:28+08:00\x1ffeat: g file\x1e\n'
    + 'da9747e063b7e2b3ab3b3e69325d8d690e086619\x1fda9747e\x1fT\x1f2026-10-21T19:25:28+08:00\x1ffeat: two\x1e\n');
  assert.deepEqual(commits.map(commit => [commit.shortHash, commit.subject]), [['68cccab', 'feat: g file'], ['da9747e', 'feat: two']]);
});

test('failures are classified from real git messages, with SSH refusals counted as auth rather than network', () => {
  const cases: [string, string][] = [
    ['CONFLICT (content): Merge conflict in f.txt\nerror: could not apply da9747e... feat: two\nhint: After resolving the conflicts, mark them with', 'conflict'],
    ["hint: Diverging branches can't be fast-forwarded, you need to either:\nfatal: Not possible to fast-forward, aborting.", 'diverged'],
    [' ! [rejected]        main -> main (non-fast-forward)\nerror: failed to push some refs to \'x\'', 'non-fast-forward'],
    [' ! [rejected]        main -> main (fetch first)', 'non-fast-forward'],
    ['fatal: The current branch topic has no upstream branch.', 'no-upstream'],
    ['error: Your local changes to the following files would be overwritten by checkout:\n\tf.txt\nPlease commit your changes or stash them before you switch branches.', 'dirty'],
    ['fatal: not a git repository (or any of the parent directories): .git', 'not-repository'],
    ["fatal: could not read Username for 'https://github.com': terminal prompts disabled", 'auth'],
    ['git@github.com: Permission denied (publickey).\nfatal: Could not read from remote repository.', 'auth'],
    ["remote: Invalid username or password.\nfatal: Authentication failed for 'https://example.com/x.git/'", 'auth'],
    ["fatal: unable to access 'https://127.0.0.1:9/x.git/': Failed to connect to 127.0.0.1 port 9 after 0 ms: Couldn't connect to server", 'network'],
    ['ssh: Could not resolve hostname nowhere: nodename nor servname provided', 'network'],
    ['error: no cherry-pick or revert in progress\nfatal: cherry-pick failed', 'nothing-in-progress'],
    ['fatal: something unexpected', 'git-failed'],
  ];
  for (const [output, expected] of cases) assert.equal(classifyGitFailure(output), expected, output);
  const long = 'x'.repeat(300 * 1024) + 'TAIL';
  const limited = limitGitOutput(long);
  assert.ok(limited.truncated && limited.output.endsWith('TAIL') && limited.output.length <= 256 * 1024);
  assert.deepEqual(limitGitOutput('short'), { output: 'short', truncated: false });
});

test('inputs refuse option-like or expression branch names and malformed commits; replies stay tied to their repository', () => {
  for (const name of ['feature/x', 'origin/main', 'release-1.2', '修复/登录']) assert.equal(gitBranchNameSchema.safeParse(name).success, true, name);
  for (const name of ['-f', '--force', 'a..b', 'x~1', 'x^', 'HEAD@{1}', 'a b', 'x:y', 'a/', '/a', 'x.lock', 'a//b', '']) assert.equal(gitBranchNameSchema.safeParse(name).success, false, name);
  const hash = 'da9747e063b7e2b3ab3b3e69325d8d690e086619';
  assert.equal(gitCherryPickSchema.safeParse({ repositoryId: id(1), commits: [hash] }).data?.recordOrigin, false);
  for (const commits of [[], [hash, hash], ['da9747e'], [hash.toUpperCase()]])
    assert.equal(validateGitInput('git.cherryPick', { repositoryId: id(1), commits }).ok, false, JSON.stringify(commits));
  assert.equal(validateGitInput('git.register', { id: id(1), projectId: id(2), path: '/tmp' }).ok, false, 'paths come only from the native dialog');
  assert.equal(validateGitInput('git.pull', { repositoryId: id(1) }).ok, true);

  const status = { state: 'ready', repositoryId: id(1), branch: 'main', head: 'abc1234', upstream: null, ahead: null, behind: null,
    dirty: false, untracked: 0, conflicted: [], inProgress: 'none' };
  assert.ok(parseGitReply('git.pull', { ok: true, value: { kind: 'done', status } }, { repositoryId: id(1) }));
  assert.equal(parseGitReply('git.pull', { ok: true, value: { kind: 'done', status: { ...status, repositoryId: id(9) } } }, { repositoryId: id(1) }), undefined);
  assert.ok(parseGitReply('git.push', { ok: true, value: { kind: 'needs-choice', choice: 'set-upstream', status, remote: 'origin', branch: 'topic' } }, { repositoryId: id(1) }));
  const missing = { code: 'GIT_REPOSITORY_NOT_FOUND', writeOutcome: 'not_committed', message: 'x', repositoryId: id(1) };
  assert.equal(taskErrorSchema.safeParse(missing).success, true);
  assert.equal(parseGitReply('git.status', { ok: false, error: { ...missing, repositoryId: id(9) } }, { repositoryId: id(1) }), undefined);
  const lost = interruptedGit('git.cherryPick');
  assert.ok(!lost.ok && lost.error.code === 'OUTCOME_UNKNOWN');
  const read = interruptedGit('git.status');
  assert.ok(!read.ok && read.error.code === 'CORE_UNAVAILABLE');
});
