import assert from 'node:assert/strict';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { GitRunner } from '../src/main/git-runner';
import type { GitTarget } from '../src/main/git-runner';
import { readLoginEnvironment } from '../src/main/service-shell';
import type { GitOperationResult, GitStatus } from '../src/contracts/git';
import type { Result } from '../src/contracts/result';

const id = (n: number) => '5f000000-0000-4000-8000-' + String(n).padStart(12, '0');
const take = <T>(result: Result<T>): T => { if (!result.ok) assert.fail(JSON.stringify(result.error)); return result.value; };
const ready = (status: GitStatus) => { if (status.state !== 'ready') assert.fail(JSON.stringify(status)); return status; };
const kind = (result: GitOperationResult) => result.kind === 'rejected' ? `rejected:${result.reason}` : result.kind;

/** Throwaway repositories only: isolated HOME and global config, no system config, no network. */
function setup(t: TestContext) {
  const base = path.resolve('.cache/git-runner'); mkdirSync(base, { recursive: true });
  const directory = realpathSync(mkdtempSync(path.join(base, 'case-')));
  t.after(() => rmSync(directory, { force: true, recursive: true }));
  const home = path.join(directory, 'home'); mkdirSync(home);
  writeFileSync(path.join(home, '.gitconfig'), '[user]\n\tname = Tester\n\temail = t@example.com\n[init]\n\tdefaultBranch = main\n');
  const env = { HOME: home, PATH: '/usr/bin:/bin', GIT_CONFIG_GLOBAL: path.join(home, '.gitconfig'), GIT_CONFIG_NOSYSTEM: '1',
    // The cases live inside this checkout; never let git find it from a plain directory.
    GIT_CEILING_DIRECTORIES: directory };
  const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, ...args], { env: { ...env, LC_ALL: 'C' }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const commit = (cwd: string, file: string, text: string, message: string) => { writeFileSync(path.join(cwd, file), text); git(cwd, 'add', file); git(cwd, 'commit', '-qm', message); return git(cwd, 'rev-parse', 'HEAD'); };
  const remote = path.join(directory, 'remote.git'), work = path.join(directory, 'work'), other = path.join(directory, 'other');
  execFileSync('git', ['init', '-q', '--bare', remote], { env });
  execFileSync('git', ['clone', '-q', remote, work], { env, stdio: 'ignore' });
  commit(work, 'a.txt', 'one\n', 'init'); git(work, 'push', '-q', '-u', 'origin', 'main');
  execFileSync('git', ['clone', '-q', remote, other], { env, stdio: 'ignore' });
  const runner = new GitRunner({ environment: async () => env, now: () => '2026-10-21T10:00:00.000Z', timings: { remoteMs: 3000, killMs: 300 } });
  const target: GitTarget = { id: id(1), root: work };
  return { directory, env, git, commit, remote, work, other, runner, target };
}

test('AE1, A5: subdirectories resolve to the work tree root; moved or non-repository roots read as unavailable', async (t) => {
  const { directory, work, runner, target } = setup(t);
  mkdirSync(path.join(work, 'src/deep'), { recursive: true });
  assert.equal(take(await runner.resolveRoot(path.join(work, 'src/deep'))), work);
  const plain = path.join(directory, 'plain'); mkdirSync(plain);
  const missing = await runner.resolveRoot(plain);
  assert.ok(!missing.ok && missing.error.code === 'GIT_NOT_A_REPOSITORY');
  assert.equal(ready(await runner.status(target)).branch, 'main');
  assert.deepEqual(await runner.status({ id: id(2), root: plain }), { state: 'unavailable', repositoryId: id(2), reason: 'not-repository' });
  assert.deepEqual(await runner.status({ id: id(3), root: path.join(directory, 'gone') }), { state: 'unavailable', repositoryId: id(3), reason: 'missing' });
  assert.equal(kind(await runner.fetch({ id: id(2), root: plain })), 'rejected:unavailable');
  const branches = await runner.branches({ id: id(2), root: plain });
  assert.ok(!branches.ok && branches.error.code === 'GIT_NOT_A_REPOSITORY');
});

test('unrelated tracked and untracked work survives switch, pull, cherry-pick and push', async (t) => {
  const { git, commit, work, other, remote, runner, target } = setup(t);
  commit(other, 'pulled.txt', 'remote', 'main advances'); git(other, 'push', '-q');
  git(other, 'switch', '-qc', 'feature');
  const picked = commit(other, 'b.txt', 'feature', 'feat: b'); git(other, 'push', '-q', 'origin', 'feature');
  writeFileSync(path.join(work, 'a.txt'), 'draft');
  writeFileSync(path.join(work, 'new.txt'), 'untracked');
  assert.equal(kind(await runner.fetch(target)), 'done');
  const switched = await runner.switchBranch(target, 'origin/feature');
  assert.equal(kind(switched), 'done');
  assert.equal(ready(switched.status).upstream, 'origin/feature');
  assert.equal(kind(await runner.switchBranch(target, 'main')), 'done');
  assert.equal(kind(await runner.pull(target, 'ff-only')), 'done');
  assert.equal(kind(await runner.cherryPick(target, [picked], false)), 'done');
  assert.equal(kind(await runner.push(target, false)), 'done');
  assert.equal(git(remote, 'show', 'main:b.txt'), 'feature');
  assert.equal(git(remote, 'show', 'main:a.txt'), 'one');
  assert.equal(git(work, 'ls-files', 'new.txt'), '');
  assert.equal(readFileSync(path.join(work, 'a.txt'), 'utf8'), 'draft');
  assert.equal(readFileSync(path.join(work, 'new.txt'), 'utf8'), 'untracked');
});

test('Git refuses overlapping changes and reports the affected file', async (t) => {
  const { git, commit, work, other, runner, target } = setup(t);
  const before = git(work, 'rev-parse', 'HEAD');
  const picked = commit(other, 'a.txt', 'remote', 'overlap');
  git(other, 'push', '-q', 'origin', 'HEAD:feature', 'HEAD:main');
  await runner.fetch(target);
  writeFileSync(path.join(work, 'a.txt'), 'draft');
  for (const op of [() => runner.switchBranch(target, 'origin/feature'), () => runner.pull(target, 'ff-only'), () => runner.cherryPick(target, [picked], false)]) {
    const result = await op();
    assert.equal(kind(result), 'rejected:dirty');
    assert.match(JSON.stringify(runner.lastOutput(target.id)), /a\.txt/);
    assert.equal(git(work, 'rev-parse', 'HEAD'), before);
    assert.equal(ready(result.status).branch, 'main');
    assert.equal(readFileSync(path.join(work, 'a.txt'), 'utf8'), 'draft');
  }
});

test('staged edits keep their index state and Git protects an overlapping untracked file', async (t) => {
  const { git, commit, work, other, runner, target } = setup(t);
  commit(other, 'deploy.txt', 'v2', 'deploy'); git(other, 'push', '-q', 'origin', 'main', 'HEAD:safe');
  git(other, 'switch', '-qc', 'occupied');
  commit(other, 'notes.txt', 'incoming', 'add notes'); git(other, 'push', '-q', 'origin', 'occupied');
  writeFileSync(path.join(work, 'a.txt'), 'staged draft'); git(work, 'add', 'a.txt');
  writeFileSync(path.join(work, 'a.txt'), 'later edit');
  writeFileSync(path.join(work, 'notes.txt'), 'untracked draft');
  await runner.fetch(target);
  assert.equal(kind(await runner.switchBranch(target, 'origin/safe')), 'done');
  assert.equal(kind(await runner.switchBranch(target, 'main')), 'done');
  assert.equal(kind(await runner.pull(target, 'ff-only')), 'done');
  assert.equal(kind(await runner.push(target, false)), 'done');
  assert.equal(kind(await runner.switchBranch(target, 'origin/occupied')), 'rejected:dirty');
  assert.match(JSON.stringify(runner.lastOutput(target.id)), /notes\.txt/);
  assert.equal(git(work, 'show', ':a.txt'), 'staged draft');
  assert.equal(readFileSync(path.join(work, 'a.txt'), 'utf8'), 'later edit');
  assert.equal(readFileSync(path.join(work, 'notes.txt'), 'utf8'), 'untracked draft');
});

test('AE3, AE4: candidates hide applied patches; picks apply oldest first; conflicts abort, continue after outside resolution, or skip', async (t) => {
  const { git, commit, work, runner, target } = setup(t);
  git(work, 'switch', '-qc', 'source');
  const one = commit(work, 'one.txt', '1\n', 'feat: one');
  const two = commit(work, 'a.txt', 'source\n', 'feat: two touches a');
  const three = commit(work, 'three.txt', '3\n', 'feat: three');
  git(work, 'switch', '-q', 'main');
  git(work, 'cherry-pick', one);
  const listed = take(await runner.candidates(target, 'source'));
  assert.deepEqual(listed.map(item => item.subject), ['feat: three', 'feat: two touches a'], 'newest first, applied patch hidden');
  assert.deepEqual(take(await runner.candidates(target, 'source', 'THREE')).map(item => item.hash), [three]);
  assert.deepEqual(take(await runner.candidates(target, 'source', 'tester')).length, 2, 'author matches too');
  assert.equal((await runner.candidates(target, 'nope')).ok, false);

  // A clean pick in reverse selection order lands in commit order.
  const clean = git(work, 'rev-parse', 'HEAD');
  assert.equal(kind(await runner.cherryPick(target, [three, two], true)), 'done');
  assert.deepEqual(git(work, 'log', '--format=%s', '-2').split('\n'), ['feat: three', 'feat: two touches a']);
  assert.match(git(work, 'log', '-1', '--format=%B'), /cherry picked from commit/);
  git(work, 'reset', '-q', '--hard', clean);

  // Now the second pick conflicts.
  commit(work, 'a.txt', 'main\n', 'main touches a');
  const before = git(work, 'rev-parse', 'HEAD');
  const conflict = await runner.cherryPick(target, [three, two], false);
  assert.ok(conflict.kind === 'conflict');
  assert.deepEqual([conflict.operation, conflict.files, ready(conflict.status).inProgress], ['cherry-pick', ['a.txt'], 'cherry-pick']);
  assert.equal(kind(await runner.pull(target, 'ff-only')), 'rejected:operation-in-progress');
  assert.equal(kind(await runner.abortOperation(target)), 'done');
  assert.equal(git(work, 'rev-parse', 'HEAD'), before, 'abort returns to the HEAD before the pick');
  assert.equal(kind(await runner.abortOperation(target)), 'rejected:nothing-in-progress');

  await runner.cherryPick(target, [two, three], false);
  assert.equal(kind(await runner.continueOperation(target)), 'conflict', 'unresolved files keep it stopped');
  writeFileSync(path.join(work, 'a.txt'), 'resolved\n'); git(work, 'add', 'a.txt');
  const continued = await runner.continueOperation(target);
  assert.equal(kind(continued), 'done');
  assert.deepEqual(git(work, 'log', '--format=%s', '-3').split('\n'), ['feat: three', 'feat: two touches a', 'main touches a']);

  git(work, 'reset', '-q', '--hard', before);
  await runner.cherryPick(target, [two, three], false);
  assert.equal(kind(await runner.skipOperation(target)), 'done');
  assert.deepEqual(git(work, 'log', '--format=%s', '-2').split('\n'), ['feat: three', 'main touches a'], 'skip drops the conflicting commit');
  assert.equal(runner.lastOutput(target.id)?.command, 'git cherry-pick --skip');
});

test('AE5, AE6: pull fast-forwards, asks on divergence and rebases on request; push asks before setting an upstream', async (t) => {
  const { git, commit, work, other, runner, target } = setup(t);
  commit(other, 'b.txt', 'b\n', 'remote one'); git(other, 'push', '-q');
  assert.equal(kind(await runner.pull(target, 'ff-only')), 'done');
  assert.equal(git(work, 'log', '-1', '--format=%s'), 'remote one');
  commit(other, 'c.txt', 'c\n', 'remote two'); git(other, 'push', '-q');
  commit(work, 'd.txt', 'd\n', 'local');
  const diverged = await runner.pull(target, 'ff-only');
  assert.ok(diverged.kind === 'needs-choice' && diverged.choice === 'pull-strategy' && diverged.branch === 'origin/main');
  assert.equal(kind(await runner.push(target, false)), 'rejected:non-fast-forward');
  const rebased = await runner.pull(target, 'rebase');
  assert.equal(kind(rebased), 'done');
  assert.deepEqual([ready(rebased.status).ahead, ready(rebased.status).behind], [1, 0]);
  assert.equal(kind(await runner.push(target, false)), 'done');

  git(work, 'switch', '-qc', 'topic'); commit(work, 'e.txt', 'e\n', 'topic');
  const ask = await runner.push(target, false);
  assert.ok(ask.kind === 'needs-choice' && ask.choice === 'set-upstream' && ask.remote === 'origin' && ask.branch === 'topic');
  assert.equal(ready((await runner.push(target, true)).status).upstream, 'origin/topic');
  assert.equal(runner.lastOutput(target.id)?.command, 'git push --no-follow-tags --set-upstream origin HEAD');
  commit(work, 'f.txt', 'f\n', 'topic two');
  assert.equal(kind(await runner.push(target, false)), 'done');
  git(work, 'switch', '-q', '--detach');
  assert.equal(kind(await runner.push(target, false)), 'rejected:detached');
});

test('AE7, AE8, A3: auth failures and timeouts end promptly; writes queue per repository and drain on quit', async (t) => {
  const { git, work, runner, target } = setup(t);
  let delay = 0;
  const server = createServer((request, response) => {
    if (request.url?.startsWith('/hang/')) return; // never answers
    setTimeout(() => { response.writeHead(401, { 'WWW-Authenticate': 'Basic realm="x"' }); response.end(); }, delay);
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const port = (server.address() as AddressInfo).port;

  git(work, 'remote', 'set-url', 'origin', `http://127.0.0.1:${port}/auth/repo.git`);
  const started = Date.now();
  const auth = await runner.fetch(target);
  assert.ok(auth.kind === 'rejected' && auth.reason === 'auth' && /认证失败/.test(auth.message), JSON.stringify(auth));
  assert.ok(Date.now() - started < 2500, 'no prompt, no hang');
  assert.match(runner.lastOutput(target.id)!.output, /terminal prompts disabled|could not read Username/);

  delay = 400;
  const order: string[] = [];
  const first = runner.fetch(target).then(result => { order.push('fetch'); return result; });
  const second = runner.switchBranch(target, 'main').then(result => { order.push('switch'); return result; });
  assert.equal(await runner.drain(50), false, 'quit waits while a write runs');
  await Promise.all([first, second]);
  assert.deepEqual(order, ['fetch', 'switch']);
  assert.equal(await runner.drain(1000), true);

  git(work, 'remote', 'set-url', 'origin', `http://127.0.0.1:${port}/hang/repo.git`);
  const timeout = await runner.fetch(target);
  assert.equal(kind(timeout), 'rejected:timeout');
  assert.equal(ready(timeout.status).branch, 'main', 'status is re-read after the kill');
});

test('the login shell environment is read past anything .zshrc prints', async (t) => {
  const { directory } = setup(t);
  const home = path.join(directory, 'zhome'); mkdirSync(home);
  writeFileSync(path.join(home, '.zshrc'), 'echo "welcome noise"\nexport REIPANEL_GIT_PROBE="from zshrc"\n');
  const env = await readLoginEnvironment('/bin/zsh', { HOME: home, PATH: '/usr/bin:/bin', ELECTRON_RUN_AS_NODE: '1' });
  assert.equal(env.REIPANEL_GIT_PROBE, 'from zshrc');
  assert.equal(env.ELECTRON_RUN_AS_NODE, undefined);
  assert.equal(env.HOME, home);
});
