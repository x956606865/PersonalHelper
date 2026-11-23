import assert from 'node:assert/strict';
import { appendFile, mkdtemp, mkdir, realpath, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { homedir } from 'node:os';
import { verifyTerminalScrollback } from './terminal-scrollback-smoke.mjs';
import { verifyEditorArrows } from './terminal-arrows-smoke.mjs';
import { verifyTerminalKeyboard } from './terminal-keyboard-smoke.mjs';
import { verifyPaneMaximize } from './terminal-maximize-smoke.mjs';
import { saveCommands, recallCommands, editSavedCommands, recallEditedCommand, saveMultipleParameters, recallMultipleParameters } from './terminal-saved-commands-smoke.mjs';
import { verifyDraftSyntax } from './terminal-syntax-smoke.mjs';
import { verifyPromptBranch } from './terminal-branch-smoke.mjs';
import { verifyTerminalReload } from './terminal-reload-smoke.mjs';
import { verifyTerminalNotifications } from './terminal-notifications-smoke.mjs';
import { verifyTerminalQuit } from './terminal-quit-smoke.mjs';
import { verifyTerminalDrop } from './terminal-drop-smoke.mjs';
import { verifyKeywordHistory, verifyCompletionMenu, verifyHistorySuggestion, verifyEditorShellKeys, verifyTerminalEditor } from './terminal-editor-smoke.mjs';
import { verifyTerminalBlocks } from './terminal-blocks-smoke.mjs';
import { verifyBlockReedit } from './terminal-reedit-smoke.mjs';
import { verifyBlockFilter } from './terminal-filter-smoke.mjs';
import { verifyDiagnosticLinks } from './terminal-diagnostic-smoke.mjs';
import { verifyTerminalLinks } from './terminal-links-smoke.mjs';
import { _electron } from 'playwright-core';

if (process.platform !== 'darwin') throw new Error('Terminal smoke requires macOS.');
const root = path.resolve('.cache/terminal-tests');
await mkdir(root, { recursive: true });
const profile = await mkdtemp(path.join(root, 'profile-'));
await writeFile(path.join(profile, 'navigation.json'), JSON.stringify(['today', 'todo', 'terminal']));
const shellKeys = process.argv.includes('--editor-shell-keys');
const completionMenu = process.argv.includes('--completion-menu');
const historySuggestion = process.argv.includes('--history-suggestion');
const editorArrows = process.argv.includes('--editor-arrows');
const quietPrompt = process.argv.includes('--quiet-prompt');
const powerlevel = quietPrompt && process.argv.includes('--powerlevel10k');
const keywordHistory = process.argv.includes('--keyword-history');
const syntax = process.argv.includes('--draft-syntax');
const multiParameters = process.argv.includes('--saved-command-multi');
const editorFixture = multiParameters || syntax || keywordHistory || shellKeys || completionMenu || historySuggestion || editorArrows;
const userShell = editorFixture && process.argv.includes('--user-zsh');
await writeFile(path.join(profile, '.zshrc'), editorFixture ? [
  "PROMPT='%1~ %# '", 'HISTFILE=$ZDOTDIR/history', 'HISTSIZE=1000', 'SAVEHIST=1000',
  ...(editorArrows ? [
    'for i in {1..400}; do [[ -e "$ZDOTDIR/startup-ready" ]] && break; sleep 0.05; done',
    'if [[ -e "$ZDOTDIR/startup-question" ]]; then print startup-question; read -r reply; print -r -- "$reply" > "$ZDOTDIR/startup-answer"; fi',
  ] : []),
  'autoload -Uz compinit', 'compinit -D', "zstyle ':completion:*' menu select",
  'rei_build() { print -r -- "$@" }', "compdef '_values target build-debug build-release' rei_build",
].join('\n') : "PROMPT='%1~ %# '\nHISTFILE=/dev/null\n");
if (quietPrompt) await appendFile(path.join(profile,'.zshrc'),[
  '', 'print "Shell environment ready"',
  ...(powerlevel ? [
    'autoload -Uz is-at-least add-zsh-hook',
    'source "${ZSH_CUSTOM:-$HOME/.oh-my-zsh/custom}/themes/powerlevel10k/powerlevel10k.zsh-theme" || exit 1',
    '[[ ! -f ~/.p10k.zsh ]] || source ~/.p10k.zsh',
  ] : ["theme_repaint() { PROMPT=$'THEME_LEFT\\nTHEME_ARROW '; RPROMPT='THEME_RIGHT' }",'precmd_functions+=(theme_repaint)']),
  '',
].join('\n'));
if (userShell && shellKeys) await writeFile(path.join(profile, 'editor-setup.zsh'), [
  'fc -p "$REI_EDITOR_FIXTURE/history"',
  'rei_build() { print -r -- "$@" }', "compdef '_values target build-debug build-release' rei_build",
].join('\n'));
if (editorArrows) await writeFile(path.join(profile,'history'), 'ls -al\nlsof -i:3000\nprint unrelated\n');
if (shellKeys) await writeFile(path.join(profile, 'history'), 'print -r -- archived-debug >> history-result\nprint -r -- archived-release >> history-result\n');
const editCommands = process.argv.includes('--edit-saved-commands');
const savedCommands = multiParameters || editCommands || process.argv.includes('--saved-commands');
if (savedCommands) await appendFile(path.join(profile, '.zshrc'), [
  '',
  `record_saved_run() { builtin printf '%s\\0' "$1" >> "$ZDOTDIR/saved-runs"; }`,
  'preexec_functions+=(record_saved_run)', '',
].join('\n'));
const keyboardOnly = process.argv.includes('--keyboard-only');
const packaged = process.argv.includes('--packaged');
const executablePath = packaged
  ? path.resolve(`out/Rei 工作台-darwin-${process.arch}/Rei 工作台.app/Contents/MacOS/reiPanel`)
  : (await import('electron')).default;
const diagnosticLinks = process.argv.includes('--diagnostic-links');
// Cursor creates a Unix socket under user-data; keep its absolute path short.
const portableEditor = diagnosticLinks ? await mkdtemp('/private/tmp/rei-diag-editor-') : undefined;
const launch = () => _electron.launch({
  executablePath, args: [...(packaged ? [] : ['.']), '--core-user-data=' + profile, '--use-mock-keychain'],
  env: { ...process.env, ...(diagnosticLinks && { VSCODE_PORTABLE: portableEditor }), ...(!keyboardOnly && !userShell && { ZDOTDIR: profile }), ...((editorFixture || quietPrompt) && { REI_EDITOR_FIXTURE: profile }), ...(quietPrompt && {XDG_CACHE_HOME:path.join(profile,"cache")}) },
});
let app = await launch();
let page = await app.firstWindow();
async function verifyTerminal() {
  const nav = page.getByRole('navigation', { name: '主导航' });
  await nav.getByRole('button', { name: '终端', exact: true }).click();
  const tabs = page.locator('.terminal-page [role=tab]');
  const focused = page.locator('.terminal-pane[data-focused=true]:visible');
  const screen = focused.locator('.xterm-rows');
  const typeCommand = async text => {
    await page.keyboard.insertText(text);
    await page.keyboard.press('Enter');
  };
  const read = async pattern => {
    await screen.filter({ hasText: pattern }).waitFor();
    return (await screen.textContent()).match(pattern);
  };
  await page.locator('.terminal-pane[data-state=running]:visible').first().waitFor();
  await focused.getByRole('textbox',{name:'命令编辑器'}).focus();
  await typeCommand("export PANEL_SLOT=A; printf 'shell-%s=%d\\n' \"$PANEL_SLOT\" $$");
  const [, firstPid] = await read(/shell-A=(\d+)/);
  await page.keyboard.press('Meta+t');
  await tabs.nth(1).waitFor();
  await page.locator('.terminal-pane[data-state=running]:visible').first().waitFor();
  await typeCommand("export PANEL_SLOT=B; printf 'shell-%s=%d\\n' \"$PANEL_SLOT\" $$; for n in 1 2 3 4; do sleep 1; echo tick-$n; done");
  const [, secondPid] = await read(/shell-B=(\d+)/);
  assert.notEqual(firstPid, secondPid);
  await page.getByRole('button', { name: '终端设置', exact: true }).click();
  const fonts = page.getByRole('combobox', { name: '本机字体列表' });
  await fonts.selectOption({ label: 'Menlo' });
  await page.getByRole('button', { name: '完成', exact: true }).click();
  const usesMenlo = () => page.waitForFunction(() => {
    const rows = document.querySelector('.terminal-pane[data-focused=true] .xterm-rows');
    return rows && getComputedStyle(rows).fontFamily.split(',')[0] === 'Menlo';
  });
  await usesMenlo();
  await tabs.first().click();
  await usesMenlo();
  await page.keyboard.type('echo ');
  await page.keyboard.insertText('草稿保留');
  assert.equal(await focused.getByRole('textbox',{name:'命令编辑器'}).inputValue(), 'echo 草稿保留');
  await nav.getByRole('button', { name: '待办', exact: true }).click();
  // The four-second foreground job must finish while the module is hidden.
  await new Promise(resolve => setTimeout(resolve, 4500));
  await nav.getByRole('button', { name: '终端', exact: true }).click();
  assert.equal(await focused.getByRole('textbox',{name:'命令编辑器'}).inputValue(), 'echo 草稿保留');
  await page.keyboard.press('Enter');
  await typeCommand("printf 'still-%s=%d\\n' \"$PANEL_SLOT\" $$");
  assert.equal((await read(/still-A=(\d+)/))[1], firstPid);
  await tabs.nth(1).click();
  await read(/tick-4/);
  await typeCommand("printf 'still-%s=%d\\n' \"$PANEL_SLOT\" $$");
  assert.equal((await read(/still-B=(\d+)/))[1], secondPid);
  await app.evaluate(({ app }) => app.quit());
  const quitPrompt = page.getByRole('dialog', { name: '停止运行中的进程并退出？' });
  const quitMessage = await quitPrompt.innerText();
  assert.ok(quitMessage.includes(firstPid) && quitMessage.includes(secondPid));
  await quitPrompt.getByRole('button', { name: '取消' }).click();
  await typeCommand("printf 'kept-%d\\n' $$");
  assert.equal((await read(/kept-(\d+)/))[1], secondPid);
  await page.keyboard.press('Meta+w');
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: '取消' }).click();
  assert.equal(await tabs.count(), 2);
  await page.keyboard.press('Meta+w');
  await dialog.getByRole('button', { name: /关闭|结束/ }).last().click();
  await tabs.nth(1).waitFor({ state: 'detached' });
  assert.throws(() => process.kill(Number(secondPid), 0), { code: 'ESRCH' });
  const button = name => page.getByRole('button', { name, exact: true });
  const panes = page.locator('.terminal-pane:visible');
  const source = await realpath(path.resolve('src'));
  const checkDirectory = async (tag, expected) => {
    await focused.and(page.locator('[data-state=running]')).waitFor();
    await focused.getByRole('textbox',{name:'命令编辑器'}).focus();
    await typeCommand("printf '%s ' " + tag + '; pwd -P');
    await screen.filter({ hasText: tag + ' ' + expected }).waitFor();
  };
  await typeCommand("cd '" + source.replaceAll("'", "'\\''") + "'");
  await checkDirectory('before-split', source);
  await button('左右分屏').click();
  await focused.getByRole('textbox',{name:'命令编辑器'}).focus();
  await focused.and(page.locator('[data-state=running]')).waitFor();
  await checkDirectory('inherited', source);
  await typeCommand('cd renderer');
  await checkDirectory('right-directory', path.join(source, 'renderer'));
  await panes.first().click();
  await checkDirectory('left-unchanged', source);
  await typeCommand('cd main');
  await checkDirectory('left-directory', path.join(source, 'main'));
  await panes.nth(1).click();
  await checkDirectory('right-unchanged', path.join(source, 'renderer'));
  await page.screenshot({ path: path.join(profile, 'split-directories.png') });

  const startLocation = page.getByRole('combobox', { name: '新标签起始目录' });
  await startLocation.selectOption('current');
  await checkDirectory('new-tab-current', path.join(source, 'renderer'));
  await page.keyboard.press('Meta+t');
  await checkDirectory('shortcut-current', path.join(source, 'renderer'));
  await startLocation.selectOption('home');
  await checkDirectory('new-tab-home', await realpath(homedir()));
  await tabs.first().click();
  await typeCommand("printf 'right-%d\\n' $$; printf 'find-%s\\n' here here");
  const [, splitPid] = await read(/right-(\d+)/);
  assert.notEqual(splitPid, firstPid);
  await page.keyboard.press('Meta+f');
  const search = page.getByRole('textbox', { name: '搜索终端输出' });
  await search.fill('find-here');
  const count = page.getByLabel('匹配项', { exact: true });
  await count.filter({ hasText: /\/2$/ }).waitFor();
  const firstMatch = await count.textContent();
  await page.keyboard.press('Enter');
  assert.notEqual(await count.textContent(), firstMatch);
  await page.keyboard.press('Shift+Enter');
  assert.equal(await count.textContent(), firstMatch);
  await page.screenshot({ path: path.join(profile, 'split-search.png') });
  await page.keyboard.press('Escape');
  assert.equal(await search.isVisible(), false);
  const divider = page.getByRole('separator').first();
  const before = await panes.first().boundingBox();
  const grip = await divider.boundingBox();
  assert.ok(before && grip);
  await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
  await page.mouse.down();
  await page.mouse.move(grip.x + grip.width / 2 + 90, grip.y + grip.height / 2, { steps: 6 });
  await page.mouse.up();
  assert.ok((await panes.first().boundingBox()).width > before.width + 40);
  await button('上下分屏').click();
  await focused.and(page.locator('[data-state=running]')).waitFor();
  assert.equal(await panes.count(), 3);
  await page.keyboard.press('Meta+w');
  await dialog.getByRole('button', { name: /关闭|结束/ }).last().click();
  await panes.nth(2).waitFor({ state: 'detached' });
  await panes.first().click();
  await typeCommand("printf 'original-%d\\n' $$");
  assert.equal((await read(/original-(\d+)/))[1], firstPid);
  await typeCommand("vim -Nu NONE -i NONE -n -c \"call setline(1, 'VIM-' . 'READY')\"");
  await read(/VIM-READY/);
  await page.keyboard.type('A-ready');
  await page.keyboard.press('Escape');
  await read(/VIM-READY-ready/);
  await page.keyboard.type(':q!');
  await page.keyboard.press('Enter');
  await typeCommand("printf 'editor-closed-%d\\n' $$");
  assert.equal((await read(/editor-closed-(\d+)/))[1], firstPid);
  await typeCommand('exit');
  await page.getByText(/已退出/).first().waitFor();
  console.log('Passed: independent shells, background output, retained draft, quit cancellation, scoped close, split resizing, search and natural exit.');
}

async function quit() {
  if (!page.isClosed()) {
    const stopped = app.waitForEvent('close', { timeout: 20000 });
    await app.evaluate(({ app }) => app.quit()).catch(() => {});
    await Promise.race([stopped, page.getByRole('button', { name: '停止并退出', exact: true }).click()
      .catch(error => { if (!page.isClosed()) throw error; })]);
    await stopped;
  }
}

try {
  page.setDefaultTimeout(12000);
  if (keyboardOnly) await verifyTerminalKeyboard(app, page, profile);
  else if (savedCommands) {
    const previous = multiParameters ? await saveMultipleParameters(page, profile) : await saveCommands(page, profile);
    if (editCommands) await editSavedCommands(page, profile);
    await quit();
    app = await launch();
    page = await app.firstWindow();
    page.setDefaultTimeout(12000);
    if (multiParameters) await recallMultipleParameters(page, profile);
    else if (editCommands) await recallEditedCommand(page, profile);
    else await recallCommands(page, profile, previous);
  }
  else if (quietPrompt) await (await import('./terminal-prompt-smoke.mjs')).verifyQuietPrompt(page,profile,powerlevel);
  else if (syntax) await verifyDraftSyntax(app, page, profile);
  else if (process.argv.includes('--git-branch')) await verifyPromptBranch(app, page, profile);
  else if (process.argv.includes('--maximize')) await verifyPaneMaximize(page, profile);
  else if (process.argv.includes('--notifications')) await verifyTerminalNotifications(app, page, profile);
  else if (keywordHistory) await verifyKeywordHistory(page, profile);
  else if (historySuggestion) await verifyHistorySuggestion(page, profile);
  else if (completionMenu) await verifyCompletionMenu(page, profile);
  else if (editorArrows) await verifyEditorArrows(page, profile, userShell);
  else if (shellKeys) await verifyEditorShellKeys(page, profile, userShell);
  else if (process.argv.includes('--editor')) await verifyTerminalEditor(app, page, profile);
  else if (process.argv.includes('--blocks')) await verifyTerminalBlocks(page, profile);
  else if (process.argv.includes('--reedit')) await verifyBlockReedit(page, profile);
  else if (process.argv.includes('--filter')) await verifyBlockFilter(page, profile);
  else if (diagnosticLinks) await verifyDiagnosticLinks(app, page, profile, portableEditor);
  else if (process.argv.includes('--web-links')) await verifyTerminalLinks(app, page, profile);
  else if (process.argv.includes('--finder-drop')) await verifyTerminalDrop(app, page, profile);
  else if (process.argv.includes('--quit')) await verifyTerminalQuit(app, page, profile, process.argv.includes('--close-window'));
  else if (process.argv.includes('--reload')) await verifyTerminalReload(app, page, profile);
  else if (process.argv.includes('--scrollback')) await verifyTerminalScrollback(page, profile);
  else await verifyTerminal();
} catch (error) {
  if (!page.isClosed()) {
    const pane = page.locator('.xterm-rows:visible').first();
    await page.screenshot({ path: path.join(profile, 'failure.png') });
    console.error({ profile, screen: (await pane.textContent({ timeout: 1000 }).catch(() => ''))?.trim().slice(-620), focus: await page.evaluate(() => document.activeElement?.className) });
  }
  throw error;
} finally {
  await quit();
}
