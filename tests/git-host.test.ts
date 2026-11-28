import assert from 'node:assert/strict';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { TaskStore } from '../src/core/task-store';
import { GitHost } from '../src/main/git-host';
import { createGitClient } from '../src/client/git-client';
import { createMockGitWorkspace } from '../src/mocks/git';
import { GIT_CHANGED_CHANNEL } from '../src/contracts/git-wire';
import type { GitCoreOperation } from '../src/contracts/git-wire';
import type { GitClient, GitCommit, GitOperationResult, GitStatus } from '../src/contracts/git';
import type { Result } from '../src/contracts/result';

const id = (n: number) => '5f100000-0000-4000-8000-' + String(n).padStart(12, '0');
const take = <T>(result: Result<T>): T => { if (!result.ok) assert.fail(JSON.stringify(result.error)); return result.value; };
const code = (result: Result<unknown>) => result.ok ? 'ok' : result.error.code;

/** A work tree cloned from a local bare remote that has a `feature` branch two commits ahead of main. */
function setup(t: TestContext) {
  const base = path.resolve('.cache/git-host'); mkdirSync(base, { recursive: true });
  const directory = realpathSync(mkdtempSync(path.join(base, 'case-')));
  const home = path.join(directory, 'home'); mkdirSync(home);
  writeFileSync(path.join(home, '.gitconfig'), '[user]\n\tname = Tester\n\temail = t@example.com\n[init]\n\tdefaultBranch = main\n');
  const env = { HOME: home, PATH: '/usr/bin:/bin', GIT_CONFIG_GLOBAL: path.join(home, '.gitconfig'), GIT_CONFIG_NOSYSTEM: '1', GIT_CEILING_DIRECTORIES: directory };
  const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, ...args], { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const remote = path.join(directory, 'remote.git'), work = path.join(directory, 'work'), seed = path.join(directory, 'seed');
  execFileSync('git', ['init', '-q', '--bare', remote], { env });
  execFileSync('git', ['clone', '-q', remote, seed], { env, stdio: 'ignore' });
  writeFileSync(path.join(seed, 'a.txt'), 'a\n'); git(seed, 'add', '.'); git(seed, 'commit', '-qm', 'init'); git(seed, 'push', '-q', '-u', 'origin', 'main');
  git(seed, 'switch', '-qc', 'feature');
  for (const name of ['one', 'two']) { writeFileSync(path.join(seed, `${name}.txt`), `${name}\n`); git(seed, 'add', '.'); git(seed, 'commit', '-qm', `feat: ${name}`); }
  git(seed, 'push', '-q', 'origin', 'feature');
  execFileSync('git', ['clone', '-q', remote, work], { env, stdio: 'ignore' });
  mkdirSync(path.join(work, 'src')); mkdirSync(path.join(directory, 'plain'));

  const store = new TaskStore({ databasePath: path.join(directory, 'tasks.sqlite'), timeZone: () => 'UTC' });
  take(store.createProject({ id: id(1), name: '项目' }));
  const alive = new Set([1, 2]);
  const dialogs: (string | null)[] = [];
  const sent: { channel: string; payload: unknown }[] = [];
  const host = new GitHost({
    request: async (operation: GitCoreOperation, input) =>
      (store.git as unknown as Record<string, (value: unknown) => unknown>)[operation.slice('git.'.length)]!(input),
    chooseDirectory: async () => dialogs.shift() ?? null,
    isWindowAlive: windowId => alive.has(windowId),
    broadcast: (channel, payload) => sent.push({ channel, payload }),
    environment: async () => env,
    localIgnoreFile: path.join(directory, 'git-local-ignore.json'),
  });
  t.after(() => { host.close(); store.close(); rmSync(directory, { force: true, recursive: true }); });
  const client = (windowId: number): GitClient => createGitClient({ invoke: (operation, input) => host.request(windowId, operation, input), onChanged: () => () => {} });
  return { directory, work, git, store, host, client, dialogs, alive, sent };
}

test('selections are window bound and single use, resolve to the repository root, and raw paths never register', async (t) => {
  const { directory, work, client, dialogs, alive } = setup(t);
  const first = client(1), second = client(2);
  dialogs.push(null);
  assert.equal(take(await first.chooseRepository()).canceled, true);
  dialogs.push(path.join(directory, 'plain'));
  assert.equal(code(await first.chooseRepository()), 'GIT_NOT_A_REPOSITORY');
  dialogs.push(path.join(work, 'src'));
  const chosen = take(await first.chooseRepository());
  assert.equal(chosen.displayPath, work, 'AE1: the subdirectory registers its repository');
  assert.equal(code(await second.register({ id: id(10), projectId: id(1), selectionId: chosen.selectionId! })), 'SELECTION_EXPIRED');
  const repo = take(await first.register({ id: id(10), projectId: id(1), selectionId: chosen.selectionId! }));
  assert.deepEqual([repo.name, repo.root], ['work', work]);
  assert.equal(code(await first.register({ id: id(11), projectId: id(1), selectionId: chosen.selectionId! })), 'SELECTION_EXPIRED');
  dialogs.push(work);
  const again = await first.register({ id: id(11), projectId: id(1), selectionId: take(await first.chooseRepository()).selectionId! });
  assert.ok(!again.ok && again.error.code === 'GIT_REPOSITORY_EXISTS' && again.error.repositoryId === id(10));
  alive.delete(2);
  assert.equal(code(await second.status({ repositoryId: id(10) })), 'CORE_UNAVAILABLE');
});

test('writes announce the repository; unregistering forgets its output; a closing host takes no new work', async (t) => {
  const { work, client, dialogs, host, sent } = setup(t);
  const window = client(1);
  dialogs.push(work);
  const repo = take(await window.register({ id: id(10), projectId: id(1), selectionId: take(await window.chooseRepository()).selectionId! }));
  assert.equal(take(await window.fetch({ repositoryId: repo.id })).kind, 'done');
  assert.deepEqual(sent.at(-1), { channel: GIT_CHANGED_CHANNEL, payload: { type: 'git.changed', projectId: id(1), repositoryId: repo.id, reason: 'operation' } });
  assert.equal(take(await window.lastOutput({ repositoryId: repo.id }))?.command, 'git fetch');
  assert.equal(code(await window.status({ repositoryId: id(99) })), 'GIT_REPOSITORY_NOT_FOUND');
  take(await window.unregister({ id: repo.id, expectedRevision: 1 }));
  assert.equal(host.runner.lastOutput(repo.id), null);
  host.close();
  assert.equal(code(await window.list({ projectId: id(1) })), 'CORE_UNAVAILABLE');
  assert.equal(await host.runner.drain(100), true);
});

/** The same user flow against the real host and the Mock; repository-specific values are normalized away. */
async function scenario(client: GitClient, paths: { plain: string; sub: string }) {
  const statusOf = (status: GitStatus) => status.state === 'ready'
    ? { branch: status.branch, upstream: status.upstream, ahead: status.ahead, behind: status.behind, dirty: status.dirty, inProgress: status.inProgress } : status;
  const op = (result: Result<GitOperationResult>) => {
    const value = take(result);
    return { kind: value.kind, ...('reason' in value ? { reason: value.reason } : {}), ...('choice' in value ? { choice: value.choice, remote: value.remote, branch: value.branch } : {}),
      status: statusOf(value.status) };
  };
  const steps: unknown[] = [];
  steps.push(take(await client.chooseRepository()).canceled);
  steps.push(code(await client.chooseRepository()));
  const selection = take(await client.chooseRepository());
  const repo = take(await client.register({ id: id(10), projectId: id(1), selectionId: selection.selectionId! }));
  steps.push(repo.name, code(await client.register({ id: id(11), projectId: id(1), selectionId: selection.selectionId! })));
  steps.push(code(await client.register({ id: id(11), projectId: id(9), selectionId: id(12) })));
  const repositoryId = repo.id;
  steps.push(statusOf(take(await client.status({ repositoryId }))));
  steps.push(take(await client.branches({ repositoryId })).map(branch => `${branch.kind}:${branch.name}:${branch.current}:${branch.upstream}`));
  steps.push(code(await client.candidates({ repositoryId, source: 'nope' })));
  const candidates: GitCommit[] = take(await client.candidates({ repositoryId, source: 'origin/feature' }));
  steps.push(candidates.map(commit => commit.subject), take(await client.candidates({ repositoryId, source: 'origin/feature', query: 'ONE' })).map(commit => commit.subject));
  steps.push(op(await client.push({ repositoryId })));
  steps.push(op(await client.cherryPick({ repositoryId, commits: candidates.map(commit => commit.hash) })));
  steps.push(take(await client.candidates({ repositoryId, source: 'origin/feature' })).length);
  steps.push(op(await client.abortOperation({ repositoryId })));
  steps.push(op(await client.push({ repositoryId })));
  steps.push(op(await client.switchBranch({ repositoryId, branch: 'origin/feature' })));
  steps.push(op(await client.push({ repositoryId })));
  steps.push(op(await client.switchBranch({ repositoryId, branch: 'main' })));
  steps.push(take(await client.lastOutput({ repositoryId }))?.command);
  steps.push(take(await client.getLocalIgnore({ repositoryId })).rulesText);
  steps.push(take(await client.setLocalIgnore({ repositoryId, rulesText: '*.local.sh\nnotes/' })).rulesText);
  steps.push(take(await client.getLocalIgnore({ repositoryId })).rulesText);
  steps.push(take(await client.rename({ id: repositoryId, expectedRevision: 1, name: '面板' })).revision,
    code(await client.rename({ id: repositoryId, expectedRevision: 1, name: 'x' })));
  steps.push(take(await client.unregister({ id: repositoryId, expectedRevision: 2 })).id === repositoryId,
    code(await client.status({ repositoryId })),
    code(await client.getLocalIgnore({ repositoryId })));
  return steps;
}

test('Mock and real host give the same results for the same repository flow', async (t) => {
  const { directory, work, client, dialogs } = setup(t);
  dialogs.push(null, path.join(directory, 'plain'), path.join(work, 'src'));
  const expected = await scenario(client(1), { plain: path.join(directory, 'plain'), sub: path.join(work, 'src') });

  const root = '/mock/work';
  const commit = (n: number, subject: string): GitCommit => ({ hash: String(n).repeat(40), shortHash: String(n).repeat(7), author: 'Tester', date: '2026-10-21T10:00:00+08:00', subject });
  const mock = createMockGitWorkspace({ getProject: projectId => projectId === id(1) ? { ok: true, value: {} }
    : { ok: false, error: { code: 'PROJECT_NOT_FOUND', writeOutcome: 'not_committed', projectId, message: '项目不存在。' } },
    directories: [null, '/mock/plain', `${root}/src`],
    repositories: [{ root, branch: 'main', upstream: 'origin/main', localBranches: [{ name: 'main', upstream: 'origin/main' }],
      remoteBranches: ['origin/feature', 'origin/main'], candidates: { 'origin/feature': [commit(2, 'feat: two'), commit(1, 'feat: one')] } }] });
  assert.deepEqual(await scenario(mock.createClient(), { plain: '/mock/plain', sub: `${root}/src` }), expected);
});

test('R4-#8: GitHost stage({ all: true }) enforces persisted local-ignore rules at execution time', async (t) => {
  const { work, client, dialogs } = setup(t);
  const window = client(1);
  dialogs.push(work);
  const selection = take(await window.chooseRepository());
  const repo = take(await window.register({ id: id(20), projectId: id(1), selectionId: selection.selectionId! }));

  take(await window.setLocalIgnore({ repositoryId: repo.id, rulesText: '/private.local\n' }));
  writeFileSync(path.join(work, 'public.txt'), 'public\n');
  // Simulate background creation of `private.local` after rule was saved without UI status refresh
  writeFileSync(path.join(work, 'private.local'), 'secret\n');

  const stageRes = take(await window.stage({ repositoryId: repo.id, all: true }));
  assert.equal(stageRes.kind, 'done');

  const chg = take(await window.changes({ repositoryId: repo.id }));
  assert.deepEqual(
    chg.staged.map((s) => s.path),
    ['public.txt'],
    '#8: stage({ all: true }) must exclude persisted local-ignore matches at execution time',
  );
  assert.deepEqual(chg.unstaged.map((u) => u.path), ['private.local']);
});
