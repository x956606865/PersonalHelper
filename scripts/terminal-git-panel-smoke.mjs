import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { _electron } from 'playwright-core';
import { openTerminalTool } from './terminal-tool-picker.mjs';

if (process.platform !== 'darwin') throw new Error('Terminal Git panel smoke requires macOS.');

const shotsDir =
  process.env.REI_GIT_PANEL_SHOTS ||
  path.resolve('.cache/terminal-git-panel-shots');
await mkdir(shotsDir, { recursive: true });

const workRoot = path.resolve('.cache/terminal-git-smoke');
await mkdir(workRoot, { recursive: true });
const rawCase = await mkdtemp(path.join(workRoot, 'run-'));
const caseDir = await realpath(rawCase);

const profile = path.join(caseDir, 'profile');
const plainHome = path.join(caseDir, 'plain-home');
const bareOrigin = path.join(caseDir, 'origin.git');
const upstreamRepo = path.join(caseDir, 'upstream');
const deployRepo = path.join(caseDir, 'srv-payments-api');

await mkdir(profile, { recursive: true });
await mkdir(plainHome, { recursive: true });
await writeFile(path.join(profile, 'navigation.json'), JSON.stringify(['today', 'todo', 'terminal']));
await writeFile(path.join(profile, '.zshrc'), "PROMPT='%1~ %# '\nHISTFILE=/dev/null\n");

const gitEnv = {
  ...process.env,
  HOME: plainHome,
  LC_ALL: 'C',
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CEILING_DIRECTORIES: caseDir,
};
const authorEnv = {
  ...gitEnv,
  GIT_AUTHOR_NAME: 'Ops Release Bot',
  GIT_AUTHOR_EMAIL: 'ops@example.com',
  GIT_COMMITTER_NAME: 'Ops Release Bot',
  GIT_COMMITTER_EMAIL: 'ops@example.com',
};

function git(cwd, ...args) {
  return execFileSync('/usr/bin/git', ['-C', cwd, ...args], {
    encoding: 'utf8',
    env: authorEnv,
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

// 1. Prepare origin + v1 deployed baseline + 3 faulty commits pulled in one batch
git(caseDir, 'init', '--bare', '-b', 'main', bareOrigin);
git(caseDir, 'clone', bareOrigin, upstreamRepo);

await writeFile(path.join(upstreamRepo, 'app.ts'), 'export const gatewayVersion = "v1.0-stable";\n');
await writeFile(path.join(upstreamRepo, 'config.prod.json'), '{\n  "timeoutMs": 3000\n}\n');
git(upstreamRepo, 'add', '.');
git(upstreamRepo, 'commit', '-m', 'chore: stable production baseline v1.0');
const v1Sha = git(upstreamRepo, 'rev-parse', 'HEAD');
const v1Short = git(upstreamRepo, 'rev-parse', '--short', 'HEAD');
git(upstreamRepo, 'push', '-u', 'origin', 'main');

git(caseDir, 'clone', bareOrigin, deployRepo);

for (const [ver, msg] of [
  ['v1.1-alpha', 'feat: refactor order router'],
  ['v1.2-beta', 'feat: update webhook signature parser'],
  ['v1.3-broken', 'fix: faulty async retry loop'],
]) {
  await writeFile(path.join(upstreamRepo, 'app.ts'), `export const gatewayVersion = "${ver}";\n`);
  git(upstreamRepo, 'add', 'app.ts');
  git(upstreamRepo, 'commit', '-m', msg);
}
const v4Sha = git(upstreamRepo, 'rev-parse', 'HEAD');
const v4Short = git(upstreamRepo, 'rev-parse', '--short', 'HEAD');
git(upstreamRepo, 'push', 'origin', 'main');

// Simulate deployment script running `git pull` on the server (pulling 3 commits at once)
execFileSync('/usr/bin/git', ['-C', deployRepo, 'pull', '--ff-only'], {
  encoding: 'utf8',
  env: gitEnv,
});

const packaged = process.argv.includes('--packaged');
const executablePath = packaged
  ? path.resolve(`out/Rei 工作台-darwin-${process.arch}/Rei 工作台.app/Contents/MacOS/reiPanel`)
  : (await import('electron')).default;

let app;
try {
  app = await _electron.launch({
    executablePath,
    args: [...(packaged ? [] : ['.']), '--core-user-data=' + profile, '--use-mock-keychain'],
    env: {
      ...process.env,
      HOME: plainHome,
      ZDOTDIR: profile,
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CEILING_DIRECTORIES: caseDir,
    },
  });

  const page = await app.firstWindow();
  await page.setViewportSize({ width: 1280, height: 840 });

  const nav = page.getByRole('navigation', { name: '主导航' });
  await nav.getByRole('button', { name: '终端', exact: true }).click();
  await page.locator('.terminal-pane[data-state=running]:visible').first().waitFor();

  // Pin and open "Git 版本" from TerminalToolPicker
  const bar = page.getByRole('group', { name: '终端工具栏' });
  await bar.getByRole('button', { name: '终端工具', exact: true }).click();
  const picker = bar.getByRole('dialog', { name: '终端工具' });
  await picker.getByRole('button', { name: '固定Git 版本', exact: true }).click();
  await picker.getByRole('button', { name: 'Git 版本', exact: true }).click();

  const panel = page.getByRole('region', { name: 'Git 版本面板' });
  await panel.waitFor();
  await panel.getByText(/不在 Git 仓库中/).waitFor();
  await page.screenshot({ path: path.join(shotsDir, '01-non-repo-dir-picker.png'), animations: 'disabled' });

  // Point panel to the deployed repository
  const dirInput = panel.getByRole('textbox', { name: '仓库绝对路径' });
  await dirInput.fill(deployRepo);
  await panel.getByRole('button', { name: '定位仓库', exact: true }).click();

  await panel.getByText(v4Short).first().waitFor();
  await panel.getByText('落后当前 3 个提交').waitFor();
  assert.ok(await panel.getByText(v1Short).first().isVisible());
  await page.screenshot({ path: path.join(shotsDir, '02-after-pull-previous-target.png'), animations: 'disabled' });

  // #5 regression: While panel snapshot still shows "工作区干净" (dirtyCount === 0), save a new edit on disk WITHOUT refreshing!
  // Confirmation dialog must still display the checked preserveChanges toggle and preserve the edit across rollback!
  await writeFile(path.join(deployRepo, 'config.prod.json'), '{\n  "timeoutMs": 9500\n}\n');
  await writeFile(path.join(deployRepo, 'local-ops.env'), 'FEATURE_FLAG_CANARY=1\n');
  await panel.getByRole('button', { name: '回退到此指向', exact: true }).click();
  const cleanSnapDialog = page.getByRole('dialog', { name: '回退 Git 提交指向？' });
  await cleanSnapDialog.waitFor();
  const preserveCheck = cleanSnapDialog.getByRole('checkbox');
  assert.equal(await preserveCheck.isChecked(), true, '#5: preserveChanges checkbox must be visible & checked even on clean snapshot');
  await page.screenshot({ path: path.join(shotsDir, '03-rollback-confirm-clean-snapshot-preserve.png'), animations: 'disabled' });
  await cleanSnapDialog.getByRole('button', { name: '取消', exact: true }).click();

  // Refresh panel to also verify dirty file list display in confirmation dialog
  await panel.getByRole('button', { name: '刷新 Git 状态', exact: true }).click();
  await panel.getByText('2 处未提交修改').waitFor();

  // Open rollback confirmation dialog for previousTarget (v1)
  await panel.getByRole('button', { name: '回退到此指向', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '回退 Git 提交指向？' });
  await dialog.waitFor();
  await dialog.getByText(/config\.prod\.json/).waitFor();
  await dialog.getByText(/local-ops\.env/).waitFor();
  await page.screenshot({ path: path.join(shotsDir, '03b-rollback-confirm-dirty.png'), animations: 'disabled' });

  // Confirm rollback -> automatically stashes, resets to v1, and cleanly pops local changes
  const headCard = panel.getByRole('group', { name: '当前提交指向' });
  await dialog.getByRole('button', { name: '确认回退', exact: true }).click();
  await panel.getByText(/未提交的本地修改已自动无损恢复到工作区/).waitFor();
  await headCard.getByText(v1Short).waitFor();
  assert.equal(git(deployRepo, 'rev-parse', 'HEAD'), v1Sha);
  assert.equal(await readFile(path.join(deployRepo, 'app.ts'), 'utf8'), 'export const gatewayVersion = "v1.0-stable";\n');
  assert.equal(await readFile(path.join(deployRepo, 'config.prod.json'), 'utf8'), '{\n  "timeoutMs": 9500\n}\n');
  assert.equal(await readFile(path.join(deployRepo, 'local-ops.env'), 'utf8'), 'FEATURE_FLAG_CANARY=1\n');
  assert.equal(git(deployRepo, 'stash', 'list'), '');
  await page.screenshot({ path: path.join(shotsDir, '04-rolled-back-restored.png'), animations: 'disabled' });

  // Now simulate conflict scenario: clean up, pull back to v4, modify same line in app.ts, and rollback to v1
  git(deployRepo, 'checkout', '--', 'config.prod.json');
  await rm(path.join(deployRepo, 'local-ops.env'));
  execFileSync('/usr/bin/git', ['-C', deployRepo, 'pull', '--ff-only'], {
    encoding: 'utf8',
    env: gitEnv,
  });
  assert.equal(git(deployRepo, 'rev-parse', 'HEAD'), v4Sha);
  await writeFile(path.join(deployRepo, 'app.ts'), 'export const gatewayVersion = "hotfix-on-server";\n');

  await panel.getByRole('button', { name: '刷新 Git 状态', exact: true }).click();
  await headCard.getByText(v4Short).waitFor();
  await panel.getByText('1 处未提交修改').waitFor();
  await panel.getByRole('button', { name: '回退到此指向', exact: true }).click();
  await page.getByRole('dialog', { name: '回退 Git 提交指向？' }).getByRole('button', { name: '确认回退', exact: true }).click();

  await panel.getByText(/原修改已安全保留在 stash@\{0\}/).waitFor();
  await headCard.getByText(v1Short).waitFor();
  await headCard.getByText('工作区干净').waitFor();
  const appSource = await readFile(path.join(deployRepo, 'app.ts'), 'utf8');
  assert.equal(appSource, 'export const gatewayVersion = "v1.0-stable";\n');
  assert.ok(!appSource.includes('<<<<<<<'));
  assert.equal(existsSync(path.join(deployRepo, 'app.ts')), true);
  assert.match(git(deployRepo, 'stash', 'list'), /reipanel-rollback-to-/);
  await page.screenshot({ path: path.join(shotsDir, '05-conflict-kept-in-stash.png'), animations: 'disabled' });

  // Rolling back a directory to a file may erase ignored children. Restoring a
  // tracked sibling inside another ignored directory must leave its local files alone.
  await mkdir(path.join(deployRepo, 'build'));
  await writeFile(path.join(deployRepo, 'config'), 'legacy layout');
  await writeFile(path.join(deployRepo, 'build/asset.bin'), 'old asset');
  git(deployRepo, 'add', 'config', 'build/asset.bin');
  git(deployRepo, 'commit', '-m', 'legacy file layout');
  const legacyHead = git(deployRepo, 'rev-parse', 'HEAD');
  git(deployRepo, 'rm', 'config', 'build/asset.bin');
  await mkdir(path.join(deployRepo, 'config'));
  await writeFile(path.join(deployRepo, 'config/default'), 'current defaults');
  await writeFile(path.join(deployRepo, '.gitignore'), 'config/*.env\nbuild/\n');
  git(deployRepo, 'add', '.gitignore', 'config/default');
  git(deployRepo, 'commit', '-m', 'move local config to directory');
  const directoryHead = git(deployRepo, 'rev-parse', 'HEAD');
  const previousStash = git(deployRepo, 'stash', 'list');
  const localConfig = path.join(deployRepo, 'config/local.env');
  const localBuild = path.join(deployRepo, 'build/local.env');
  await mkdir(path.join(deployRepo, 'build'), { recursive: true });
  await writeFile(localConfig, 'local config');
  await writeFile(localBuild, 'local build');
  await panel.getByRole('button', { name: '刷新 Git 状态', exact: true }).click();
  await headCard.getByText(directoryHead.slice(0, 7)).waitFor();
  await panel.getByRole('button', { name: '回退到此指向', exact: true }).click();
  await dialog.getByRole('button', { name: '确认回退', exact: true }).click();
  await dialog.getByRole('alert').filter({ hasText: 'config/local.env' }).waitFor();
  assert.equal(git(deployRepo, 'rev-parse', 'HEAD'), directoryHead);
  assert.equal(git(deployRepo, 'stash', 'list'), previousStash);
  assert.equal(await readFile(localConfig, 'utf8'), 'local config');
  await page.screenshot({ path: path.join(shotsDir, '07-ignored-child-protected.png'), animations: 'disabled' });

  // Remove only the colliding fixture and retry the same user confirmation.
  await rm(localConfig);
  await dialog.getByRole('button', { name: '确认回退', exact: true }).click();
  await headCard.getByText(legacyHead.slice(0, 7)).waitFor();
  assert.equal(git(deployRepo, 'rev-parse', 'HEAD'), legacyHead);
  assert.equal(await readFile(localBuild, 'utf8'), 'local build');
  assert.equal(await readFile(path.join(deployRepo, 'build/asset.bin'), 'utf8'), 'old asset');

  // An unstaged directory also needs protection from the temporary checkout
  // of HEAD performed by stash, even though the final target uses a directory.
  await rm(path.join(deployRepo, 'config'));
  await mkdir(path.join(deployRepo, 'config'));
  await writeFile(path.join(deployRepo, '.git/info/exclude'), '*.env\n');
  await writeFile(localConfig, 'unstaged directory config');
  await panel.getByRole('button', { name: '回退到此指向', exact: true }).click();
  await dialog.getByRole('button', { name: '确认回退', exact: true }).click();
  await dialog.getByRole('alert').filter({ hasText: 'config/local.env' }).waitFor();
  assert.equal(git(deployRepo, 'rev-parse', 'HEAD'), legacyHead);
  assert.equal(git(deployRepo, 'stash', 'list'), previousStash);
  assert.equal(await readFile(localConfig, 'utf8'), 'unstaged directory config');
  await dialog.getByRole('button', { name: '取消', exact: true }).click();

  // Switch to dark mode + narrower viewport + "最近提交列表" tab + real keyboard Tab focus-visible ring check
  await page.evaluate(() => {
    document.documentElement.dataset.theme = 'dark';
    document.documentElement.style.colorScheme = 'dark';
  });
  await page.setViewportSize({ width: 960, height: 780 });
  await panel.getByRole('button', { name: '部署与变动轨迹', exact: true }).click();
  await page.keyboard.press('Tab');
  await page.screenshot({ path: path.join(shotsDir, '06-dark-narrow-commits-focus.png'), animations: 'disabled' });

  console.log('Terminal Git panel E2E smoke passed! Screenshots saved to:', shotsDir);
  const stopped = app.waitForEvent('close', { timeout: 20000 });
  await app.evaluate(({ app: electronApp }) => electronApp.quit()).catch(() => {});
  await Promise.race([
    stopped,
    page
      .getByRole('button', { name: '停止并退出', exact: true })
      .click()
      .catch(() => {}),
  ]);
  await stopped;
  app = undefined;
} finally {
  if (app) await app.close().catch(() => {});
  await rm(caseDir, { recursive: true, force: true }).catch(() => {});
}
