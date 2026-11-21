import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { alive, streamingTerminal, waitFor } from './terminal-stream-fixture.mjs';

const run = promisify(execFile);

async function startHttpService(app, page, profile) {
  await writeFile(path.join(profile, 'health.cjs'), `
    const server = require('node:http').createServer((_req, res) => res.end(String(process.pid)));
    server.listen(0, '127.0.0.1', () => require('node:fs').writeFileSync('http-port', String(server.address().port)));
  `);
  // Supply only the fixture directory selection. Creation, launch and shutdown use the real services host.
  await app.evaluate(({ dialog }, directory) => {
    const original = dialog.showOpenDialog;
    dialog.showOpenDialog = async () => {
      dialog.showOpenDialog = original;
      return { canceled: false, filePaths: [directory] };
    };
  }, profile);
  const startCommand = "exec '" + process.execPath.replaceAll("'", "'\\''") + "' health.cjs";
  const service = await page.evaluate(async startCommand => {
    const api = window.reiPanel;
    const take = result => { if (!result.ok) throw new Error(JSON.stringify(result.error)); return result.value; };
    const project = take(await api.projects.create({ id: crypto.randomUUID(), name: '退出验收' }));
    const directory = take(await api.services.chooseDirectory({ projectId: project.id }));
    const definition = take(await api.services.create({ id: crypto.randomUUID(), projectId: project.id,
      name: '本地 HTTP 服务', directorySelectionId: directory.selectionId, startCommand, stopCommand: null, ports: [], actions: [] }));
    return take(await api.services.start({ serviceId: definition.id }));
  }, startCommand);
  const filename = path.join(profile, 'http-port');
  await waitFor(async () => Number(await readFile(filename, 'utf8').catch(() => 0)) > 0);
  const url = 'http://127.0.0.1:' + await readFile(filename, 'utf8');
  const health = async () => {
    const response = await fetch(url, { signal: AbortSignal.timeout(2000) });
    assert.equal(response.status, 200);
    return Number(await response.text());
  };
  const pid = await health();
  assert.equal(service.run.pid, pid);
  return { pid, health, url };
}

export async function verifyTerminalQuit(app, page, profile, closeWindow) {
  await page.getByRole('navigation', { name: '主导航' }).waitFor();
  const service = await startHttpService(app, page, profile);
  const { startJob, tick, pane, send, rows } = streamingTerminal(page);
  const { shell, job, session } = await startJob();
  const appProcess = app.process();
  const appPid = appProcess.pid;
  const requestQuit = closeWindow
    ? () => run('/usr/bin/osascript', ['-e', `tell application "System Events" to tell (first application process whose unix id is ${appPid}) to perform action "AXPress" of (first button of window "Rei 工作台" whose subrole is "AXCloseButton")`], { timeout: 30000 })
    : () => run('/usr/bin/osascript', ['-l', 'JavaScript', '-e', `
      ObjC.import('ApplicationServices');
      for (const down of [true, false]) {
        const event = $.CGEventCreateKeyboardEvent(null, 12, down); // ANSI Q
        $.CGEventSetFlags(event, $.kCGEventFlagMaskCommand);
        $.CGEventPostToPid(${appPid}, event);
      }`]);
  const prompt = page.getByRole('dialog', { name: '停止运行中的进程并退出？' });
  const entry = closeWindow ? 'red-close' : 'cmd-q';
  for (const key of ['Enter', 'Escape']) {
    const [, before] = await tick();
    await requestQuit();
    await prompt.waitFor();
    const text = await prompt.innerText();
    assert.ok(text.includes(String(shell)) && text.includes('本地 HTTP 服务'));
    assert.ok(await prompt.getByRole('button', { name: '取消' }).evaluate(button => button === document.activeElement));
    if (key === 'Enter') await page.screenshot({ path: path.join(profile, 'quit-' + entry + '.png'), animations: 'disabled' });
    await page.keyboard.press(key);
    await prompt.waitFor({ state: 'hidden' });
    assert.equal(await pane.getAttribute('data-session-id'), session);
    const token = entry + '-' + key;
    await send(token);
    await rows.filter({ hasText: new RegExp('^ack-' + job + '-' + token + '\\s*$') }).waitFor();
    await waitFor(async () => (await tick())[1] > before);
    const [current, after] = await tick();
    assert.equal(current, job);
    assert.ok(alive(shell));
    assert.equal(await service.health(), service.pid);
    console.log(entry, key, { shell, job, service: service.pid, before, after });
  }
  await requestQuit();
  await prompt.waitFor();
  const exited = app.waitForEvent('close', { timeout: 20000 });
  await prompt.getByRole('button', { name: '停止并退出' }).click();
  await exited;
  await waitFor(() => [appPid, shell, job, service.pid].every(pid => !alive(pid)));
  assert.equal(appProcess.exitCode, 0);
  await assert.rejects(service.health, error => error.cause?.code === 'ECONNREFUSED');
  console.log('Confirmed', entry, 'app and all workload PIDs exited; HTTP refused.', profile);
}
