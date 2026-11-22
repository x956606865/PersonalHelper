import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';

function answerDirectorySheet(app, directory) {
  execFileSync('/usr/bin/swift', ['scripts/terminal-directory-sheet.swift', String(app.process().pid),
    ...(directory ? [directory] : [])], {timeout:30000});
}

export async function verifyPromptBranch(app, page, profile) {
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
    const targetBranch = "feat/api's-v2";
    git(main, 'branch', targetBranch);
    git(main, 'update-ref', 'refs/remotes/origin/remote-only', 'HEAD');
    const draft = 'echo preserve-me';
    await editor(right).fill(draft);
    await editor(right).press('ArrowLeft');
    const branchButton = right.getByTitle('Git 分支 · feat-api-tests', { exact: true });
    await branchButton.click();
    const picker = right.getByRole('dialog', {name:'切换本地分支'});
    const lookup = picker.getByRole('textbox');
    await picker.getByRole('button', {name:'main',exact:true}).waitFor();
    assert.equal(await picker.getByRole('button', {name:/remote-only/}).count(), 0);
    await lookup.fill('no-such-branch');
    await picker.getByText('无匹配分支').waitFor();
    await lookup.press('Escape');
    assert.equal(await editor(right).inputValue(), draft);
    await branchButton.click();
    await lookup.fill('API');
    const choice = picker.getByRole('button', {name:targetBranch,exact:true});
    await choice.waitFor();
    assert.equal(await picker.getByRole('button').count(), 2);
    await page.screenshot({path:path.join(profile, 'prompt-branch-picker.png')});
    await choice.click();
    await check(right, tests, targetBranch);
    await check(left, main, 'main');
    assert.equal(await editor(right).inputValue(), draft);
    assert.equal(await editor(right).evaluate(el => el.selectionStart), draft.length - 1);

    const targetDir = path.join(root, "team's folder");
    await mkdir(targetDir);
    const directoryButton = right.getByRole('button', {name:/^选择工作目录/});
    const blocks = await right.locator('.command-frame').count();
    await directoryButton.click();
    answerDirectorySheet(app);
    await editor(right).and(page.locator(':focus')).waitFor();
    assert.equal(await right.locator('.command-frame').count(), blocks);
    assert.equal(await editor(right).inputValue(), draft);
    await directoryButton.click();
    answerDirectorySheet(app, targetDir);
    await directoryButton.filter({hasText:"team's folder"}).waitFor();
    assert.equal(await right.locator('.entry-branch').count(), 0);
    assert.equal(await editor(right).inputValue(), draft);
    assert.equal(await right.locator('.command-frame').count(), blocks + 1);
    await check(left, main, 'main');
    await page.screenshot({path:path.join(profile, 'prompt-directory-changed.png')});
    console.log('Packaged prompt checks passed for independent worktrees, switch success/failure and leaving the repo.', { profile });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}
