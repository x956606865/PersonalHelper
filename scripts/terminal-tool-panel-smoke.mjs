import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { _electron } from 'playwright-core';

if (process.platform !== 'darwin') throw new Error('Terminal tool panel smoke requires macOS.');

const root = await mkdtemp('/private/tmp/rei-tool-panel-');
const profile = path.join(root, 'profile');
const shots = process.env.REI_TEST_SCREENSHOTS ?? path.resolve('.cache/terminal-tool-panel-shots');
await mkdir(profile, { recursive: true });
await mkdir(shots, { recursive: true });
await writeFile(path.join(profile, 'navigation.json'), JSON.stringify(['today', 'todo', 'terminal']));
await writeFile(path.join(profile, '.zshrc'), "PROMPT='%1~ %# '\nHISTFILE=/dev/null\n");

const executablePath = (await import('electron')).default;
let app;
let page;

function boxesOverlap(a, b) {
  return a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
}

try {
  app = await _electron.launch({
    executablePath,
    args: ['.', '--core-user-data=' + profile, '--use-mock-keychain'],
    env: { ...process.env, ZDOTDIR: profile },
  });
  page = await app.firstWindow();
  page.setDefaultTimeout(15000);
  await page.emulateMedia({ reducedMotion: 'reduce' });

  const win = await app.browserWindow(page);
  await win.evaluate(w => w.setSize(1280, 820));
  await page.waitForFunction(() => window.innerWidth === 1280);

  // Seed two custom ops buttons matching the user's workspace setup.
  await page.evaluate(() => {
    const tag = '\0parameter:';
    localStorage.setItem(
      'reipanel.terminal.savedCommand.123',
      tag + JSON.stringify({ command: 'echo 123', actionTarget: 'current', parameters: [] }),
    );
    localStorage.setItem(
      'reipanel.terminal.savedCommand.qa-be',
      tag + JSON.stringify({ command: 'echo qa-be', actionTarget: 'current', parameters: [] }),
    );
    localStorage.setItem('reipanel.terminal.pinnedTools', JSON.stringify(['pm2', 'nginx', 'ssh']));
    window.dispatchEvent(new Event('terminal-saved-commands-changed'));
    window.dispatchEvent(new Event('terminal-pins-changed'));
  });

  await page.getByRole('navigation', { name: '主导航' }).getByRole('button', { name: '终端', exact: true }).click();
  await page.locator('.terminal-pane[data-state=running]:visible').first().waitFor();

  const bar = page.getByRole('group', { name: '终端工具栏' });
  const trigger = bar.getByRole('button', { name: '终端工具', exact: true });
  const picker = bar.getByRole('dialog', { name: '终端工具', exact: true });
  const hint = page.locator('.icon-button-hint');

  // 1. Wide window: pinned tools must render icon + text (data-compact="false").
  const pinnedButtons = bar.locator('.terminal-pinned-tool');
  assert.equal(await pinnedButtons.count(), 3);
  await page.waitForFunction(() => {
    const btns = Array.from(document.querySelectorAll('.terminal-pinned-tool'));
    return btns.length === 3 && btns.every(b => b.getAttribute('data-compact') === 'false');
  });
  const expandedTexts = await pinnedButtons.evaluateAll(nodes => nodes.map(el => el.textContent?.trim()));
  assert.deepEqual(expandedTexts, ['PM2 进程', 'Nginx 管理', 'SSH 主机']);
  await page.locator('.terminal-bar').screenshot({ path: path.join(shots, 'bar-wide-expanded.png') });

  // 2. Open tool panel: verify 3-column tile grid, non-overlapping tile icons/actions, and bounding box within viewport.
  await trigger.click();
  await picker.waitFor({ state: 'visible' });

  const gridCols = await picker
    .locator('.terminal-tool-grid')
    .first()
    .evaluate(el => getComputedStyle(el).gridTemplateColumns.split(' ').length);
  assert.equal(gridCols, 3, 'tool panel grid should have 3 columns');

  const anchorBox = await trigger.boundingBox();
  const menuBox = await picker.boundingBox();
  assert.ok(
    anchorBox && menuBox && menuBox.x >= 0 && menuBox.y >= anchorBox.y + anchorBox.height && menuBox.x + menuBox.width <= 1280,
    JSON.stringify({ anchorBox, menuBox }),
  );

  // Check zero overlap between edit icon, glyph, and pin icon inside custom action tile.
  const qaTile = picker.locator('.terminal-tool-tile').filter({ hasText: 'qa-be' });
  const editBox = await qaTile.locator('.terminal-tool-edit').boundingBox();
  const glyphBox = await qaTile.locator('.terminal-tool-glyph').boundingBox();
  const pinBox = await qaTile.locator('.terminal-pin').boundingBox();
  assert.ok(editBox && glyphBox && pinBox);
  assert.equal(boxesOverlap(editBox, glyphBox), false, 'edit button must not overlap center glyph');
  assert.equal(boxesOverlap(pinBox, glyphBox), false, 'pin button must not overlap center glyph');
  assert.equal(boxesOverlap(editBox, pinBox), false, 'edit and pin buttons must not overlap');

  // Toggle pin inside panel and confirm popover stays open.
  await picker.getByRole('button', { name: '固定Git 版本', exact: true }).click();
  assert.equal(await picker.isVisible(), true);
  assert.equal(await picker.getByRole('button', { name: '取消固定Git 版本', exact: true }).getAttribute('aria-pressed'), 'true');

  // Hover disabled tile ("定时任务") to verify fast hover hint renders on top of popover.
  const disabledTile = picker.locator('.terminal-tool-tile').filter({ hasText: '定时任务' });
  const hoverStart = Date.now();
  await disabledTile.hover();
  await hint.filter({ hasText: '仅 SSH 窗格可用' }).waitFor({ state: 'visible', timeout: 1000 });
  const disabledHintElapsed = Date.now() - hoverStart;
  assert.ok(disabledHintElapsed < 400, `disabled tile hint took too long: ${disabledHintElapsed}ms`);

  await page.screenshot({
    path: path.join(shots, 'panel-wide-light.png'),
    clip: {
      x: Math.max(0, Math.floor(menuBox.x - 160)),
      y: 0,
      width: Math.min(1280, Math.ceil(menuBox.width + 240)),
      height: Math.min(820, Math.ceil(menuBox.y + menuBox.height + 28)),
    },
  });

  // 3. Dark mode screenshot of the tool panel.
  await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'));
  await page.mouse.move(10, 10);
  await page.screenshot({
    path: path.join(shots, 'panel-wide-dark.png'),
    clip: {
      x: Math.max(0, Math.floor(menuBox.x - 160)),
      y: 0,
      width: Math.min(1280, Math.ceil(menuBox.width + 240)),
      height: Math.min(820, Math.ceil(menuBox.y + menuBox.height + 28)),
    },
  });
  await page.evaluate(() => document.documentElement.removeAttribute('data-theme'));

  // Dismiss panel with Escape.
  await page.keyboard.press('Escape');
  await picker.waitFor({ state: 'hidden' });

  // 4. Shrink window to minimum width (960) & add tabs so pinned tools run out of space -> degrade to icon-only + fast hover.
  await page.getByRole('button', { name: '新建终端', exact: true }).click();
  await page.getByRole('button', { name: '新建终端', exact: true }).click();
  await page.getByRole('button', { name: '新建终端', exact: true }).click();
  await win.evaluate(w => w.setSize(960, 760));
  await page.waitForFunction(() => window.innerWidth === 960);

  await page.waitForFunction(() => {
    const btns = Array.from(document.querySelectorAll('.terminal-pinned-tool'));
    return btns.length === 4 && btns.every(b => b.getAttribute('data-compact') === 'true');
  });
  const compactTexts = await pinnedButtons.evaluateAll(nodes => nodes.map(el => el.textContent?.trim()));
  assert.deepEqual(compactTexts, ['', '', '', ''], 'compact pinned tools should hide label text');

  // Hover first compact icon and verify snappy tooltip appears quickly.
  const firstPinned = pinnedButtons.first();
  const compactHoverStart = Date.now();
  await firstPinned.hover();
  await hint.filter({ hasText: 'PM2 进程' }).waitFor({ state: 'visible', timeout: 1000 });
  const compactHintElapsed = Date.now() - compactHoverStart;
  assert.ok(compactHintElapsed < 400, `compact icon hint took too long: ${compactHintElapsed}ms`);

  // Capture compact bar + visible hover tooltip!
  await page.screenshot({
    path: path.join(shots, 'bar-compact-hover.png'),
    clip: { x: 84, y: 0, width: 876, height: 110 },
  });

  // Move to adjacent compact icon to verify warm instant switch.
  const warmStart = Date.now();
  await pinnedButtons.nth(1).hover();
  await hint.filter({ hasText: 'Nginx 管理' }).waitFor({ state: 'visible', timeout: 1000 });
  const warmElapsed = Date.now() - warmStart;
  assert.ok(warmElapsed < 300, `warm switch hint took too long: ${warmElapsed}ms`);

  // 5. Widen window again -> pinned tools recover to icon + label automatically!
  await page.mouse.move(10, 10);
  await win.evaluate(w => w.setSize(1380, 820));
  await page.waitForFunction(() => window.innerWidth === 1380);
  await page.waitForFunction(() => {
    const btns = Array.from(document.querySelectorAll('.terminal-pinned-tool'));
    return btns.length === 4 && btns.every(b => b.getAttribute('data-compact') === 'false');
  });
  await page.locator('.terminal-bar').screenshot({ path: path.join(shots, 'bar-restored-expanded.png') });

  console.log(
    JSON.stringify({
      ok: true,
      shots,
      timingsMs: {
        disabledHintElapsed,
        compactHintElapsed,
        warmElapsed,
      },
    }),
  );
} finally {
  try {
    if (app) {
      const closing = app.close();
      if (page) {
        await page.getByRole('button', { name: '停止并退出', exact: true }).click({ timeout: 2000 }).catch(() => {});
      }
      await closing;
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}
