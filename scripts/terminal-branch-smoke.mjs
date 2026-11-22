import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';

export async function verifyPromptBranch(page, profile) {
  const root = await mkdtemp('/tmp/rei-worktrees-');
  const main = path.join(root, 'main');
  const tests = path.join(root, 'tests');
  const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' }).trim();
  try {
    git(root, 'init', '-q', '-b', 'main', main);
    git(main, '-c', 'user.name=Smoke', '-c', 'user.email=smoke@localhost', '-c', 'commit.gpgSign=false',
      'commit', '--allow-empty', '-qm', 'initial');
    git(main, 'worktree', 'add', '-q', '-b', 'test-base', tests);
    git(main, 'branch', 'feat-api-tests');

    await page.getByRole('navigation').getByRole('button', { name: '终端', exact: true }).click();
    const panes = page.getByRole('tabpanel').getByRole('region', { name: /窗格 \d$/ });
    const left = panes.nth(0), right = panes.nth(1);
    const editor = pane => pane.getByRole('textbox', { name: '命令编辑器' });
    const run = async (pane, command) => {
      await editor(pane).fill(command);
      await editor(pane).press('Enter');
    };
    const check = async (pane, cwd, branch) => {
      await pane.getByTitle('Git 分支 · ' + branch, { exact: true }).waitFor();
      assert.equal(await pane.locator('.entry-branch').innerText(), branch);
      assert.equal(git(cwd, 'branch', '--show-current'), branch);
    };
    await run(left, 'cd ' + main);
    await check(left, main, 'main');
    await page.keyboard.press('Meta+d');
    await check(right, main, 'main');
    await run(right, 'cd ../tests');
    await check(right, tests, 'test-base');
    await editor(right).fill('git switch feat-api-tests');
    await check(right, tests, 'test-base');
    await editor(right).press('Enter');
    await check(right, tests, 'feat-api-tests');
    await check(left, main, 'main');
    await run(right, 'git switch missing-branch');
    await right.getByLabel('退出 128', { exact: true }).waitFor();
    await check(right, tests, 'feat-api-tests');
    await check(left, main, 'main');
    await page.screenshot({ path: path.join(profile, 'prompt-git-branch.png') });

    await run(right, 'cd ..');
    await right.locator('.entry-directory').getByText(new RegExp(path.basename(root) + '$')).waitFor();
    assert.equal(await right.locator('.entry-branch').count(), 0);
    await check(left, main, 'main');
    await run(right, 'cd tests');
    await check(right, tests, 'feat-api-tests');
    console.log('Packaged prompt checks passed for independent worktrees, switch success/failure and leaving the repo.', { profile });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}
