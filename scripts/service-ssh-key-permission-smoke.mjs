import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { _electron } from 'playwright-core';
import electron from 'electron';

const root = await mkdtemp(path.join(os.tmpdir(), 'rei-ssh-key-perm-'));
const shots = path.resolve(process.env.REI_TEST_SCREENSHOTS ?? 'docs/plans/assets/service-ssh-key-permission');
const profile = path.join(root, 'profile');
const workDir = path.join(root, 'solidcore-backend', 'tunnel');
const keyFile = path.join(workDir, 'blueprint.pem');
const countFile = path.join(root, 'config-tunnel-runs.log');
const packaged = process.argv.includes('--packaged');

let app;
let page;

async function launch() {
  const args = ['--core-user-data=' + profile, '--use-mock-keychain'];
  app = await _electron.launch({
    executablePath: packaged
      ? path.resolve('out/Rei 工作台-darwin-' + process.arch + '/Rei 工作台.app/Contents/MacOS/reiPanel')
      : electron,
    args: packaged ? args : ['.', ...args],
  });
  page = await app.firstWindow();
  const win = await app.browserWindow(page);
  await win.evaluate(w => { w.setContentSize(1180, 820); w.focus(); });
  page.setDefaultTimeout(15000);
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
  await page.waitForFunction(() => Boolean(window.reiPanel?.services));
}

async function closeApp() {
  if (!app) return;
  await app.evaluate(({ dialog }) => { dialog.showMessageBox = async () => ({ response: 0 }); }).catch(() => {});
  await app.close();
  app = undefined;
  page = undefined;
}

async function until(check, ms = 15000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await check()) return;
    await delay(150);
  }
  throw new Error('Condition timed out: ' + check);
}

try {
  await mkdir(profile, { recursive: true });
  await mkdir(workDir, { recursive: true });
  await mkdir(shots, { recursive: true });
  await writeFile(path.join(profile, 'navigation.json'), JSON.stringify(['services', 'projects', 'today']));
  await writeFile(keyFile, '-----BEGIN OPENSSH PRIVATE KEY-----\ntest-key\n-----END OPENSSH PRIVATE KEY-----\n');
  await chmod(keyFile, 0o644);

  await launch();
  await app.evaluate(({ dialog }, dir) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [dir] });
  }, workDir);

  const ids = await page.evaluate(async ({ pemPath, runsPath }) => {
    const api = window.reiPanel;
    const take = r => { if (!r.ok) throw new Error(JSON.stringify(r.error)); return r.value; };
    const structured = take(await api.services.create({
      id: crypto.randomUUID(),
      projectId: null,
      name: '生产库 SSH 隧道',
      autoStart: true,
      directorySelectionId: null,
      startCommand: 'ssh -NTv',
      stopCommand: null,
      ports: [15432],
      actions: [],
      tunnel: {
        host: '54.234.38.61',
        user: 'ec2-user',
        identity: pemPath,
        localPort: 15432,
        targetHost: '127.0.0.1',
        targetPort: 5432,
      },
    }));

    const sel = take(await api.services.chooseDirectory({}));
    const scriptCmd = [
      `echo attempt >> "${runsPath}"`,
      'echo "debug1: Trying private key: ' + pemPath + '" >&2',
      'echo "@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@" >&2',
      'echo "@         WARNING: UNPROTECTED PRIVATE KEY FILE!          @" >&2',
      'echo "@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@" >&2',
      `echo "Permissions 0644 for '${pemPath}' are too open." >&2`,
      `echo 'Load key "${pemPath}": bad permissions' >&2`,
      'exit 255',
    ].join('; ');
    const configBased = take(await api.services.create({
      id: crypto.randomUUID(),
      projectId: null,
      name: '配置别名 SSH 隧道',
      autoStart: true,
      directorySelectionId: sel.selectionId,
      startCommand: scriptCmd,
      stopCommand: null,
      ports: [15433],
      actions: [],
    }));
    return { structuredId: structured.id, configBasedId: configBased.id };
  }, { pemPath: keyFile, runsPath: countFile });

  // Simulate restarting the app after key permissions became 0644
  await closeApp();
  await launch();

  await page.getByRole('button', { name: '后台服务', exact: true }).click();
  const side = page.getByRole('complementary', { name: '本地服务列表' });

  // 1. Inspect structured SSH tunnel pre-spawn permission block
  await side.getByRole('button', { name: /生产库 SSH 隧道/ }).click();
  await page.getByText('SSH 私钥文件权限异常，已停止启动。').waitFor();
  await page.locator('.log-view').getByText(/ERROR: 私钥权限 0644 过宽/).waitFor();
  assert.equal(await page.getByRole('button', { name: '取消自动重启', exact: true }).count(), 0);
  const dtHeight = await page.locator('.service-props dt').filter({ hasText: '本地转发端口' }).evaluate(el => el.getBoundingClientRect().height);
  assert.ok(dtHeight <= 28, `expected 本地转发端口 label to stay single-line, got height ${dtHeight}`);
  await page.screenshot({ path: path.join(shots, 'ssh-key-precheck-failed.png'), animations: 'disabled' });

  // 2. Inspect config/script SSH tunnel stderr circuit-breaker
  await side.getByRole('button', { name: /配置别名 SSH 隧道/ }).click();
  await until(async () => {
    const rt = await page.evaluate(async id => {
      const list = await window.reiPanel.services.getRuntime({ projectId: null });
      return list.ok ? list.value.find(x => x.serviceId === id) : null;
    }, ids.configBasedId);
    return Boolean(rt?.recoveryMessage?.includes('已停止自动重启'));
  });
  await page.getByRole('main').getByRole('status').filter({ hasText: /私钥权限 0644 过宽.*已停止自动重启/ }).waitFor();
  assert.equal(await page.getByRole('button', { name: '取消自动重启', exact: true }).count(), 0);

  // Wait past the 5s first retry delay to prove neither service enters a restart loop
  await delay(6200);
  const runsContent = await readFile(countFile, 'utf8');
  assert.equal(runsContent.trim().split('\n').length, 1, 'config-based SSH tunnel must not auto-restart');
  const afterWait = await page.evaluate(async ({ sId, cId }) => {
    const list = await window.reiPanel.services.getRuntime({ projectId: null });
    if (!list.ok) throw new Error(list.error.message);
    return {
      structured: list.value.find(x => x.serviceId === sId),
      configBased: list.value.find(x => x.serviceId === cId),
    };
  }, { sId: ids.structuredId, cId: ids.configBasedId });
  assert.equal(afterWait.structured.run.state, 'start_failed');
  assert.equal(afterWait.structured.retryPending, undefined);
  assert.equal(afterWait.configBased.run.state, 'exited');
  assert.equal(afterWait.configBased.retryPending, undefined);

  await page.screenshot({ path: path.join(shots, 'ssh-key-stderr-halted.png'), animations: 'disabled' });

  // 3. Check UI rules: no single-sided border, no horizontal overflow, and toast within viewport
  const layoutAudit = await page.evaluate(() => {
    const docOverflow = document.documentElement.scrollWidth > document.documentElement.clientWidth;
    const toastOverflow = Array.from(document.querySelectorAll('.toast')).some(
      el => el.getBoundingClientRect().right > window.innerWidth - 4,
    );
    const singleSideBorders = [];
    for (const el of document.querySelectorAll('.notice, .target-btn, .log-line, .card')) {
      const cs = getComputedStyle(el);
      const widths = [cs.borderTopWidth, cs.borderRightWidth, cs.borderBottomWidth, cs.borderLeftWidth].map(parseFloat);
      const nonZero = widths.filter(w => w > 0);
      if (nonZero.length === 1) {
        singleSideBorders.push({ className: el.className, widths });
      }
    }
    return { docOverflow, toastOverflow, singleSideBorders };
  });
  assert.equal(layoutAudit.docOverflow, false, 'page must not overflow horizontally');
  assert.equal(layoutAudit.toastOverflow, false, 'toast must not overflow viewport right edge');
  assert.deepEqual(layoutAudit.singleSideBorders, [], 'UI elements must not use single-sided borders');

  console.log('Verified SSH tunnel pre-spawn permission check, stderr permission circuit-breaker, zero restart loop, and UI layout constraints.');
} finally {
  await closeApp();
  await rm(root, { recursive: true, force: true });
}
