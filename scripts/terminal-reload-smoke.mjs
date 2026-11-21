import { alive, waitFor, streamingTerminal } from './terminal-stream-fixture.mjs';
import assert from 'node:assert/strict';
import path from 'node:path';

export async function verifyTerminalReload(app, page, profile) {
  const window = await app.browserWindow(page);
  const pressReload = force => window.evaluate((win, force) => {
    const modifiers = force ? ['meta', 'shift'] : ['meta'];
    for (const type of ['keyDown', 'keyUp']) win.webContents.sendInputEvent({ type, keyCode: 'R', modifiers });
  }, force);
  const prompt = page.getByRole('dialog', { name: '结束终端会话并刷新窗口？' });
  const cancel = prompt.getByRole('button', { name: '取消', exact: true });
  const confirm = prompt.getByRole('button', { name: '结束会话并刷新', exact: true });
  const nav = page.getByRole('navigation', { name: '主导航' });
  const terminal = nav.getByRole('button', { name: '终端', exact: true });
  const todo = nav.getByRole('button', { name: '待办', exact: true });
  const { pane, rows, send, tick, startJob } = streamingTerminal(page);
  let loads = 0;
  page.on('load', () => { loads++; });
  await nav.waitFor();
  // No terminal has been opened yet.
  await Promise.all([page.waitForEvent('load'), pressReload(false)]);
  const first = await startJob();
  const baseline = loads;
  for (const fromTodo of [false, true]) {
    for (const force of [false, true]) {
      const [, before] = await tick();
      if (fromTodo) await todo.click();
      await pressReload(force);
      await prompt.waitFor();
      assert.equal(await cancel.evaluate(button => button === document.activeElement), true);
      if (!force) await page.screenshot({ path: path.join(profile, fromTodo ? 'reload-todo.png' : 'reload-terminal.png'), animations: 'disabled' });
      if (force) await cancel.click();
      else await page.keyboard.press('Enter');
      await prompt.waitFor({ state: 'hidden' });
      assert.equal(loads, baseline);
      if (fromTodo) await terminal.click();
      assert.equal(await pane.getAttribute('data-session-id'), first.session);
      const token = (fromTodo ? 'todo' : 'terminal') + (force ? '-force' : '-reload');
      await send(token);
      await rows.filter({ hasText: new RegExp('^ack-' + first.job + '-' + token + '\\s*$') }).waitFor({ timeout: 2500 });
      const [job, after] = await tick();
      assert.equal(job, first.job);
      assert.ok(after > before && alive(first.shell));
      console.log('Cancelled', token, 'shell', first.shell, 'job', job, 'ticks', before, after);
    }
  }
  for (const force of [false, true]) {
    const old = force ? await startJob() : first;
    if (force) await todo.click();
    await pressReload(force);
    await prompt.waitFor();
    await Promise.all([page.waitForEvent('load'), confirm.click()]);
    await waitFor(() => !alive(old.shell) && !alive(old.job));
    console.log('Confirmed', force ? 'force reload from todo' : 'reload from terminal', 'stopped', old.shell, old.job);
  }
  assert.equal(loads, baseline + 2);
  console.log('Passed native macOS terminal reload guard.', profile);
}
