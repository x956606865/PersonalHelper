import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { _electron } from 'playwright-core';
import { openTerminalTool } from './terminal-tool-picker.mjs';

if (process.platform !== 'darwin') throw new Error('PM2 bridge smoke requires macOS.');

const shotsDir = path.resolve('.cache/terminal-pm2-bridge-shots');
await mkdir(shotsDir, { recursive: true });

// Keep path short so Unix domain socket rpc.sock stays well under 104 bytes.
const caseDir = await mkdtemp('/tmp/rei-pm2-e2e-');
const pm2Home = path.join(caseDir, 'pm2');
const profile = path.join(caseDir, 'profile');
await mkdir(profile, { recursive: true });
await writeFile(path.join(profile, 'navigation.json'), JSON.stringify(['today', 'todo', 'terminal']));
await writeFile(
  path.join(profile, '.zshrc'),
  `export PM2_HOME="${pm2Home}"\nPROMPT='%1~ %# '\nHISTFILE=/dev/null\n`
);

const serviceFile = path.join(caseDir, 'demo-api.cjs');
await writeFile(
  serviceFile,
  `console.log('PM2 bridge stdout ready');
console.error('PM2 bridge stderr warning');
setInterval(() => {}, 2000);
`
);

const pm2Bin = path.join(process.env.HOME || '', '.local/bin/pm2');
const hasLocalPm2 = existsSync(pm2Bin);

const packaged = process.argv.includes('--packaged');
const executablePath = packaged
  ? path.resolve(`out/Rei 工作台-darwin-${process.arch}/Rei 工作台.app/Contents/MacOS/reiPanel`)
  : (await import('electron')).default;

let app;
try {
  if (!hasLocalPm2) {
    console.log('Local ~/.local/bin/pm2 not found; skipping live PM2 daemon E2E.');
    process.exit(0);
  }

  app = await _electron.launch({
    executablePath,
    args: [...(packaged ? [] : ['.']), '--core-user-data=' + profile, '--use-mock-keychain'],
    env: {
      ...process.env,
      ZDOTDIR: profile,
      PM2_HOME: pm2Home,
    },
  });

  const page = await app.firstWindow();
  await page.setViewportSize({ width: 1200, height: 800 });

  await page.getByRole('navigation', { name: '主导航' }).getByRole('button', { name: '终端', exact: true }).click();
  await page.locator('.terminal-pane[data-state=running]:visible').first().waitFor();

  await openTerminalTool(page, 'PM2 进程');
  const panel = page.getByRole('region', { name: 'PM2 进程面板' });
  await panel.getByText('PM2 守护进程未运行。').waitFor();
  assert.equal(existsSync(path.join(pm2Home, 'pm2.pid')), false, 'inactive check must not spawn daemon');

  // Start service via real pm2 in isolated PM2_HOME
  execFileSync(pm2Bin, ['start', serviceFile, '--name', 'bridge-api'], {
    env: { ...process.env, PM2_HOME: pm2Home },
    stdio: 'ignore',
  });

  const t0 = performance.now();
  await panel.getByRole('button', { name: '刷新 PM2', exact: true }).click();
  const row = panel.getByRole('row').filter({ hasText: 'bridge-api' });
  await row.getByRole('cell', { name: '运行中' }).waitFor();
  const firstListMs = Math.round(performance.now() - t0);
  await page.screenshot({ path: path.join(shotsDir, '01-pm2-bridge-list.png'), animations: 'disabled' });

  // Click service to read logs via persistent RPC + direct disk tail
  const t1 = performance.now();
  await row.getByRole('button', { name: '查看 bridge-api 日志' }).click();
  const logBox = panel.getByLabel('进程日志');
  await logBox.filter({ hasText: 'PM2 bridge stdout ready' }).waitFor();
  await logBox.filter({ hasText: 'PM2 bridge stderr warning' }).waitFor();
  const openLogsMs = Math.round(performance.now() - t1);

  // Switch channels (out / err) -> should resolve in milliseconds over live bridge
  const t2 = performance.now();
  await panel.getByRole('button', { name: '标准输出', exact: true }).click();
  await logBox.filter({ hasText: 'PM2 bridge stdout ready' }).waitFor();
  assert.doesNotMatch(await logBox.innerText(), /stderr warning/);

  await panel.getByRole('button', { name: '错误日志', exact: true }).click();
  await logBox.filter({ hasText: 'PM2 bridge stderr warning' }).waitFor();
  assert.doesNotMatch(await logBox.innerText(), /stdout ready/);
  const switchChannelsMs = Math.round(performance.now() - t2);
  await page.screenshot({ path: path.join(shotsDir, '02-pm2-bridge-logs.png'), animations: 'disabled' });

  // Restart via persistent RPC
  await panel.getByRole('button', { name: '重启', exact: true }).click();
  await page.getByRole('dialog', { name: '重启 PM2 进程？' }).getByRole('button', { name: '确认重启', exact: true }).click();
  await panel.getByText('#0 · 运行中 · 重启 1 次').waitFor();

  console.log('PM2 persistent bridge E2E passed!', { firstListMs, openLogsMs, switchChannelsMs, shotsDir });

  const stopped = app.waitForEvent('close', { timeout: 20000 });
  await app.evaluate(({ app: electronApp }) => electronApp.quit()).catch(() => {});
  await Promise.race([
    stopped,
    page.getByRole('button', { name: '停止并退出', exact: true }).click().catch(() => {}),
  ]);
  await stopped;
  app = undefined;
} finally {
  if (app) await app.close().catch(() => {});
  if (hasLocalPm2 && existsSync(path.join(pm2Home, 'pm2.pid'))) {
    try {
      execFileSync(pm2Bin, ['kill'], { env: { ...process.env, PM2_HOME: pm2Home }, stdio: 'ignore' });
    } catch { /* Ignore cleanup error. */ }
  }
  await rm(caseDir, { recursive: true, force: true }).catch(() => {});
}
