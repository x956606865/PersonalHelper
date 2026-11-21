import assert from 'node:assert/strict';
import path from 'node:path';

export async function verifyTerminalKeyboard(app, page, profile) {
  const window = await app.browserWindow(page);
  const press = key => page.keyboard.press(key);
  const panes = page.locator('.terminal-pane:visible');
  const focused = page.locator('.terminal-pane[data-focused=true][data-state=running]:visible');
  const input = focused.locator('textarea:focus');
  const rows = focused.locator('.xterm-rows > div');
  const command = async text => {
    await input.waitFor();
    await page.keyboard.type(' ' + text);
    await press('Enter');
  };
  const slot = async name => {
    await command("export SLOT=" + name + "; printf 'shell %s: %d\\n' \"$SLOT\" $$");
    await rows.filter({ hasText: 'shell ' + name + ':' }).waitFor({timeout: 90000});
    return focused.getAttribute('data-session-id');
  };
  const move = async (key, id) => {
    await press('Meta+Alt+' + key);
    await page.locator('.terminal-pane[data-session-id="' + id + '"] textarea:focus').waitFor();
  };
  const font = async (key, size) => {
    await press(key);
    await page.waitForFunction(expected => [...document.querySelectorAll('.terminal-pane:not([hidden]) .xterm-rows')]
      .every(row => getComputedStyle(row).fontSize === expected + 'px'), size);
  };
  const grid = async tag => {
    await command(tag + "=\"$(stty size)\"; echo " + tag + ' "$' + tag + '"');
    const line = rows.filter({ hasText: new RegExp('^' + tag + ' \\d+ \\d+') }).last();
    await line.waitFor();
    return (await line.textContent()).trim().split(/\s+/).slice(1).map(Number);
  };

  await page.getByRole('navigation', { name: '主导航' }).waitFor();
  await press('Meta+8');
  const left = await slot('left');
  await command('false');
  await focused.locator('.block-status').filter({ hasText: '退出 1' }).waitFor();
  const selected = focused.getByRole('combobox', { name: '选择命令块' }).locator('option:checked');
  assert.equal((await selected.innerText()).trim(), 'false');
  await command("printf 'theme-%s\\n' output");
  const themedLine = rows.filter({ hasText: /^theme-output\s*$/ });
  await themedLine.waitFor();
  await focused.getByRole('button', {name: '折叠块输出', exact: true}).press('Enter');
  await themedLine.waitFor({state: 'detached'});
  await focused.getByRole('button', {name: '展开块输出', exact: true}).press('Enter');
  await themedLine.waitFor();
  await press('Meta+d');
  const upper = await slot('upper');
  await press('Meta+Shift+d');
  const lower = await slot('lower');
  assert.equal(new Set([left, upper, lower]).size, 3);
  assert.equal(await panes.count(), 3);
  const bounds = await Promise.all([left, upper, lower].map(id =>
    page.locator('.terminal-pane[data-session-id="' + id + '"]').boundingBox()));
  assert.ok(bounds[0].x < bounds[1].x && bounds[1].x === bounds[2].x && bounds[1].y < bounds[2].y);
  await move('ArrowUp', upper);
  await move('ArrowLeft', left);
  await move('ArrowRight', upper);
  await move('ArrowDown', lower);
  await move('ArrowDown', lower); // At the outside edge, stay put.
  await page.keyboard.type(' printf "draft-%s\\n" "$SLOT"');
  await move('ArrowLeft', left);
  await move('ArrowRight', upper);
  await move('ArrowDown', lower);
  await press('Enter');
  await rows.filter({ hasText: /^draft-lower\s*$/ }).waitFor();

  const original = await grid('original');
  await font('Meta+Shift+Equal', 15);
  await font('Meta+Equal', 16);
  assert.equal(await window.evaluate(win => win.webContents.getZoomFactor()), 1);
  const enlarged = await grid('enlarged');
  assert.ok(enlarged[0] < original[0] && enlarged[1] < original[1]);
  await font('Meta+-', 15);
  await font('Meta+0', 14);
  assert.deepEqual(await grid('restored'), original);
  assert.equal(await window.evaluate(win => win.webContents.getZoomFactor()), 1);
  await move('ArrowLeft', left);
  await command("clear; printf 'Left shell - PID %s\\n' $$; git --version");
  await rows.filter({ hasText: /^git version / }).waitFor();
  await move('ArrowRight', upper);
  await command("clear; printf 'Upper shell - PID %s\\n' $$; node --version");
  await rows.filter({ hasText: /^v[0-9]+\./ }).waitFor();
  await move('ArrowDown', lower);
  await command("clear; printf 'Lower shell - PID %s\\n' $$");
  await command("printf '14 px: %s\\n16 px: %s\\nreset: %s\\n' \"$original\" \"$enlarged\" \"$restored\"");
  await rows.filter({ hasText: 'reset: ' + original.join(' ') }).waitFor();
  await page.screenshot({ path: path.join(profile, 'keyboard-panes.png') });
  console.log('Passed keyboard-only: two splits, four directions, edge focus, retained draft, terminal font 14→15→16→15→14, PTY grid', original, enlarged, original, 'screenshot', profile);
}
