import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { appendFile, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { waitFor } from './terminal-stream-fixture.mjs';

const run = promisify(execFile);
export const apple = async (script, ...args) => (await run('/usr/bin/osascript', ['-e', script, ...args])).stdout.trim();

export async function dragFromFinder(windowId, items, target) {
  await apple(`on run argv
    tell application "Finder"
      set index of Finder window id (item 1 of argv as integer) to 1
      activate
      set picked to {}
      repeat with p in rest of argv
        set end of picked to (POSIX file (contents of p) as alias)
      end repeat
      set selection to picked
    end tell
  end run`, windowId, ...items);
  await run('/usr/bin/swift', ['scripts/terminal-finder-drag.swift', items[0], String(target.x), String(target.y)]);
}

export async function verifyTerminalDrop(app, page, profile) {
  const root = await mkdtemp('/private/tmp/rei-drop-');
  const files = ["甲 设'计.txt", "乙 测'试.txt"].map(name => path.join(root, name));
  const directory = path.join(root, "项目 目'录");
  await mkdir(directory);
  for (const file of files) await writeFile(file, '');
  const receipt = path.join(profile, 'argv');
  const cwd = path.join(profile, 'cwd');
  const quote = s => "'" + s.replaceAll("'", "'\\''") + "'";
  await appendFile(path.join(profile, '.zshrc'), [
    "takefiles() { printf '%s\\0' \"$@\" > " + quote(receipt) + "; printf 'argc=%s\\n' \"$#\"; printf '%s\\n' \"$@\"; }",
    'chpwd() { pwd -P > ' + quote(cwd) + '; }',
  ].join('\n') + '\n');
  const window = await app.browserWindow(page);
  const bounds = await app.evaluate(({ screen }) => screen.getPrimaryDisplay().workArea);
  await window.evaluate((w, area) => w.setBounds({
    x: area.x + Math.max(0, area.width - 1280), y: area.y + 40,
    width: Math.min(area.width, 1280), height: Math.min(area.height - 40, 820),
  }), bounds);
  // Keep the drop destination exposed when Finder activates its windows.
  await window.evaluate(w => { w.setAlwaysOnTop(true); w.focus(); });
  async function pressReturnAfterDrop() {
    assert.ok(await window.evaluate(w => w.isFocused()), 'Drop must give the terminal window keyboard focus');
    await apple('tell application "System Events" to key code 36');
  }
  await page.getByRole('navigation').getByRole('button', { name: '终端', exact: true }).click();
  const panes = page.locator('.terminal-pane:visible');
  await panes.first().getByRole('textbox',{name:'命令编辑器'}).waitFor();
  await page.keyboard.press('Meta+d');
  const left = panes.first(), right = panes.nth(1);
  await right.getByRole('textbox',{name:'命令编辑器'}).waitFor();
  await page.keyboard.type('takefiles ');
  await left.click();
  await page.keyboard.type("printf 'left-%s\\n' dra");
  const box = await right.boundingBox();
  const content = await window.evaluate(w => w.getContentBounds());
  const target = { x: Math.round(content.x + box.x + box.width * .7), y: Math.round(content.y + box.y + box.height * .6) };
  const windowId = await apple(`on run argv
    tell application "Finder"
      set win to make new Finder window to (POSIX file (item 1 of argv) as alias)
      set current view of win to list view
      set bounds of win to {30, 80, 590, 480}
      activate
      return id of win as text
    end tell
  end run`, root);
  try {
    const rows = right.locator('.xterm-rows > div');
    // zsh echoes quoted paths over several rows when the pane is narrow.
    await dragFromFinder(windowId, files, target);
    await right.locator('textarea:focus').waitFor();
    await waitFor(async () => (await right.getByRole('textbox',{name:'命令编辑器'}).inputValue()).includes('试.txt'));
    await assert.rejects(readFile(receipt), { code: 'ENOENT' });
    await pressReturnAfterDrop();
    await waitFor(async () => Boolean(await readFile(receipt).catch(() => null)));
    const args = (await readFile(receipt, 'utf8')).split('\0');
    assert.equal(args.pop(), '');
    assert.deepEqual(args.sort(), [...files].sort());
    await rows.filter({ hasText: /^argc=2\s*$/ }).waitFor();
    await page.keyboard.type('cd ');
    await dragFromFinder(windowId, [directory], target);
    await waitFor(async () => (await right.getByRole('textbox',{name:'命令编辑器'}).inputValue()).includes('录'));
    await assert.rejects(readFile(cwd), { code: 'ENOENT' });
    await pressReturnAfterDrop();
    await waitFor(async () => (await readFile(cwd, 'utf8').catch(() => '')).trimEnd() === directory);
    await page.keyboard.type('pwd -P');
    await page.keyboard.press('Enter');
    await rows.filter({ hasText: directory }).last().waitFor();
    await left.click();
    await page.keyboard.type('ft');
    await page.keyboard.press('Enter');
    await left.locator('.xterm-rows > div').filter({ hasText: /^left-draft\s*$/ }).waitFor();
    await page.screenshot({ path: path.join(profile, 'finder-drop.png'), animations: 'disabled' });
    console.log('Finder drop passed:', { files, directory, profile });
  } finally {
    await apple('on run argv\ntell application "Finder" to close Finder window id (item 1 of argv as integer)\nend run', windowId);
  }
}
