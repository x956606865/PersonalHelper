import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { chromium } from 'playwright-core';
import { alive, waitFor } from './terminal-stream-fixture.mjs';

const run = promisify(execFile);
const root = path.resolve('.cache/terminal-tests');
await mkdir(root, { recursive: true });
const profile = await mkdtemp(path.join(root, 'restore-'));
const bundle = path.resolve(`out/Rei 工作台-darwin-${process.arch}/Rei 工作台.app`);
const fixture = path.join(profile, 'Rei 工作台.app');
const pidFile = path.join(profile, 'app-pid');
const portFile = path.join(profile, 'DevToolsActivePort');
const mark = path.join(profile, 'commands-run');
const quote = value => "'" + value.replaceAll("'", "'\\''") + "'";
await writeFile(path.join(profile, 'navigation.json'), JSON.stringify(['today', 'terminal']));
await writeFile(path.join(profile, '.zshrc'), "PROMPT='%1~ %# '\nHISTFILE=/dev/null\n");

// Finder supplies no argv. Only the test copy's launcher supplies the isolated profile and
// loopback automation port. Its packaged JS, native bindings and Electron executable are unchanged.
await run('/bin/cp', ['-cR', bundle, fixture]);
const contents = path.join(fixture, 'Contents');
const executable = path.join(contents, 'MacOS/reiPanel');
await writeFile(path.join(contents, 'MacOS/layout-test-launch'), [
  '#!/bin/sh', 'export ZDOTDIR=' + quote(profile), 'echo $$ > ' + quote(pidFile),
  'exec ' + quote(executable) + ' ' + quote('--core-user-data=' + profile) + ' --use-mock-keychain --remote-debugging-address=127.0.0.1 --remote-debugging-port=0',
].join('\n') + '\n', { mode: 0o755 });
await run('/usr/libexec/PlistBuddy', ['-c', 'Set :CFBundleExecutable layout-test-launch', path.join(contents, 'Info.plist')]);
await run('/usr/libexec/PlistBuddy', ['-c', 'Set :CFBundleIdentifier dev.reipanel.layout-test.' + path.basename(profile), path.join(contents, 'Info.plist')]);
await run('/usr/bin/codesign', ['--force', '--sign', '-', fixture]);
let browser, page, pid;
async function openFromFinder() {
  await rm(portFile, { force: true });
  await run('/usr/bin/osascript', ['-e', 'on run argv', '-e', 'tell application "Finder" to open (POSIX file (item 1 of argv) as alias)', '-e', 'end run', fixture]);
  await waitFor(async () => Boolean((await readFile(portFile, 'utf8').catch(() => '')).split('\n')[1]));
  pid = Number(await readFile(pidFile, 'utf8'));
  const port = (await readFile(portFile, 'utf8')).split('\n')[0];
  browser = await chromium.connectOverCDP('http://127.0.0.1:' + port);
  await waitFor(() => {
    page = browser.contexts()[0].pages().find(p => p.url().endsWith('/renderer/index.html'));
    return Boolean(page);
  });
  page.setDefaultTimeout(10000);
  await page.getByRole('navigation', { name: '主导航' }).waitFor();
}
async function quit() {
  const stop = page.getByRole('button', { name: '停止并退出', exact: true });
  if (!await stop.isVisible()) {
    // AppKit sends the same normal quit request regardless of which app owns keyboard focus.
    await run('/usr/bin/osascript', ['-l', 'JavaScript', '-e', `ObjC.import('AppKit');
      if (!$.NSRunningApplication.runningApplicationWithProcessIdentifier(${pid}).terminate) throw Error('Quit request failed');`], { timeout: 30000 });
  }
  await stop.click();
  await waitFor(() => !alive(pid));
  pid = undefined;
}
const focused = () => page.locator('.terminal-pane[data-focused=true]');
const tabs = () => page.getByRole('tab');
async function command(text) {
  await focused().locator('textarea:focus').waitFor(); // Never focus the input on the test's behalf.
  await page.keyboard.type(' ' + text);
  await page.keyboard.press('Enter');
}
async function inspect(tag, directory) {
  await command(`printf '${tag} %s <%s>\\n' "$$" "$(pwd -P)"`);
  const rows = focused().locator('.xterm-rows > div');
  // A physical path can wrap over multiple screen rows in a narrow split.
  let pid;
  await waitFor(async () => {
    const match = (await rows.allTextContents()).join('').match(new RegExp(tag + ' (\\d+) <([^>]+)>'));
    if (!match) return false;
    assert.equal(match[2], directory);
    pid = Number(match[1]);
    return true;
  });
  return pid;
}
async function preference() {
  await page.getByRole('button', { name: '终端设置' }).click();
  return page.getByRole('checkbox', { name: '下次打开时恢复布局' });
}
const dirs = await Promise.all(['src/contracts', 'src/main', 'src/renderer'].map(dir => realpath(dir)));
const before = [], after = [];
async function testLayout() {
  await openFromFinder();
  await page.getByRole('navigation').getByRole('button', { name: '终端', exact: true }).click();
  const option = await preference();
  assert.equal(await option.isChecked(), false);
  await option.check();
  await page.getByRole('combobox', { name: '本机字体列表' }).locator('option', { hasText: 'Menlo' }).waitFor({ state: 'attached' });
  await page.screenshot({ path: path.join(profile, 'restore-setting.png'), animations: 'disabled' });
  await page.getByRole('button', { name: '完成' }).click();
  for (let i = 0; i < 3; i++) {
    if (i) await page.keyboard.press(i === 1 ? 'Meta+t' : 'Meta+d');
    await command('cd ' + quote(dirs[i]) + ' && echo ' + i + ' >> ' + quote(mark));
    before.push(await inspect('original' + i, dirs[i]));
  }
  const divider = () => page.getByRole('separator', { name: '调整窗格宽度' });
  await divider().press('ArrowRight');
  await divider().press('ArrowRight');
  await focused().click(); // Select the right pane before quitting.
  assert.equal(await divider().getAttribute('aria-valuenow'), '60');
  const tabIds = await tabs().evaluateAll(nodes => nodes.map(n => n.id));
  await quit();
  assert.ok(before.every(old => !alive(old)));
  await openFromFinder();
  assert.deepEqual(await tabs().evaluateAll(nodes => nodes.map(n => n.id)), tabIds);
  assert.equal(await tabs().nth(1).getAttribute('aria-selected'), 'true');
  assert.equal(await divider().getAttribute('aria-valuenow'), '60');
  assert.equal(await page.locator('.terminal-pane').count(), 3);
  after[2] = await inspect('restoredRight', dirs[2]); // First input after Finder reopen.
  await page.keyboard.press('Meta+Alt+ArrowLeft');
  after[1] = await inspect('restoredLeft', dirs[1]);
  await tabs().first().click();
  after[0] = await inspect('restoredTab', dirs[0]);
  await page.screenshot({ path: path.join(profile, 'restored-first-tab.png'), animations: 'disabled' });
  assert.equal(new Set([...before, ...after]).size, 6);
  assert.equal(await readFile(mark, 'utf8'), '0\n1\n2\n');
  await tabs().nth(1).click();
  await page.keyboard.press('Meta+Alt+ArrowRight');
  await page.screenshot({ path: path.join(profile, 'restored-panes.png'), animations: 'disabled' });
  console.log('Finder restore passed:', { dirs, before, after, ratio: '60:40', initialFocus: 'tab 2 / right', profile });
  await (await preference()).uncheck();
  await page.getByRole('button', { name: '完成' }).click();
  await quit();
  await openFromFinder();
  await page.getByRole('navigation').getByRole('button', { name: '终端', exact: true }).click();
  assert.equal(await tabs().count(), 1);
  await focused().locator('textarea:focus').waitFor();
  assert.equal(await (await preference()).isChecked(), false);
  await page.getByRole('button', { name: '完成' }).click();
  console.log('Disabled restore: one fresh tab.');
}

async function testTabNames() {
  const repo = await realpath('.');
  const editor = () => page.getByRole('textbox', { name: '标签名称' });
  async function rename(index, value, key = 'Enter') {
    await tabs().nth(index).dblclick();
    await editor().fill(value);
    await editor().press(key);
    await focused().locator('textarea:focus').waitFor();
  }
  async function checkNames(first, second) {
    assert.deepEqual(await tabs().allTextContents(), [first, second]);
  }
  await openFromFinder();
  await page.getByRole('navigation').getByRole('button', { name: '终端', exact: true }).click();
  await (await preference()).check();
  await page.getByRole('button', { name: '完成' }).click();
  await command('cd ' + quote(repo));
  const devPid = await inspect('devShell', repo);
  await rename(0, '开发');
  await page.getByRole('combobox', { name: '新标签起始目录' }).selectOption('current');
  const testPid = await inspect('testShell', repo);
  assert.notEqual(testPid, devPid);
  await rename(1, '测试');
  await rename(1, '丢弃草稿', 'Escape');
  await command("printf '\\033]0;repo-shell\\007'");
  await checkNames('开发', '测试');
  await rename(1, '');
  await checkNames('开发', 'repo-shell');
  await rename(1, '测试');

  await command("/usr/bin/vim -Nu NONE -i NONE -n -R --cmd 'set title' README.md");
  await focused().locator('.xterm-rows > div').filter({ hasText: /^# reiPanel\s*$/ }).waitFor();
  await checkNames('开发', '测试');
  await page.screenshot({ path: path.join(profile, 'tab-names-vim.png'), animations: 'disabled' });
  await page.keyboard.type(':q');
  await page.keyboard.press('Enter');
  await focused().locator('.xterm-rows > div').filter({ hasText: /^reiPanel [#%]/ }).last().waitFor();
  assert.equal(await inspect('afterVim', repo), testPid);
  await checkNames('开发', '测试');
  const ids = await tabs().evaluateAll(nodes => nodes.map(n => n.id));
  await quit();
  assert.ok(!alive(devPid) && !alive(testPid));
  await openFromFinder();
  await tabs().nth(1).waitFor();
  await checkNames('开发', '测试');
  assert.deepEqual(await tabs().evaluateAll(nodes => nodes.map(n => n.id)), ids);
  assert.equal(await tabs().nth(1).getAttribute('aria-selected'), 'true');
  const newPid = await inspect('afterFinder', repo); // No click or focus call after reopening.
  await page.screenshot({ path: path.join(profile, 'tab-names-restored.png'), animations: 'disabled' });
  console.log('Tab rename passed:', { repo, devPid, testPid, newPid, profile });
}

try {
  if (process.argv.includes('--rename')) await testTabNames();
  else await testLayout();
} finally {
  if (pid && alive(pid) && page && !page.isClosed()) await quit();
  if (!pid) await rm(fixture, { recursive: true });
}
