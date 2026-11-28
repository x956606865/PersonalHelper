import assert from 'node:assert/strict';
import test from 'node:test';
import { createGitClient } from '../src/client/git-client';
import { operateAndConfirm, runGitExample } from '../src/examples/git-client';
import { createMockGitWorkspace } from '../src/mocks/git';
import type { GitClient } from '../src/contracts/git';

const id = (n: number) => '5f200000-0000-4000-8000-' + String(n).padStart(12, '0');

test('the example runs the main path: register, diverged pull, conflicting pick, abort, continue and push', async () => {
  const report = await runGitExample(() => {});
  assert.deepEqual(report.registered, { name: 'panel', root: '/Users/me/work/panel' });
  assert.equal(report.duplicate, 'GIT_REPOSITORY_EXISTS');
  assert.deepEqual(report.candidates, ['fix: 登录超时', 'feat: 导出', 'chore: 依赖']);
  assert.deepEqual(report.steps, ['pull → 与 origin/main 已分叉，请选择 rebase 或 merge', 'pull --rebase → 完成：main，领先 1、落后 0',
    'cherry-pick → cherry-pick 冲突：src/export.ts', 'abort → 完成：main，领先 1、落后 0', 'cherry-pick → cherry-pick 冲突：src/export.ts',
    'continue → 完成：main，领先 4、落后 0', 'push → 完成：main，领先 0、落后 0']);
  assert.equal(report.lastCommand, 'git push --no-follow-tags origin HEAD:refs/heads/main');
});

test('a lost write reply is settled by reading status, and the write is not sent twice', async () => {
  const mock = createMockGitWorkspace({ getProject: () => ({ ok: true, value: {} }), directories: ['/r'],
    repositories: [{ root: '/r', branch: 'main', upstream: 'origin/main', behind: 1, localBranches: [{ name: 'main', upstream: 'origin/main' }] }] }).createClient();
  const selection = await mock.chooseRepository();
  assert.ok(selection.ok);
  assert.ok((await mock.register({ id: id(1), projectId: id(2), selectionId: selection.value.selectionId! })).ok);
  let pulls = 0;
  const client = createGitClient({ onChanged: () => () => {}, invoke: async (operation, input) => {
    const method = operation.slice('git.'.length) as keyof GitClient;
    const reply = await (mock[method] as (value: unknown) => Promise<unknown>)(input);
    if (operation === 'git.pull') { pulls++; throw new Error('reply lost after the pull ran'); }
    return reply;
  } });
  const settled = await operateAndConfirm(client, id(1), () => client.pull({ repositoryId: id(1) }));
  assert.equal(pulls, 1);
  assert.ok(settled.settledByRead && settled.result?.status.state === 'ready' && settled.result.status.behind === 0);
});
