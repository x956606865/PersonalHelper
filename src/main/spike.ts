import { windowsRelease } from './windows-release';
import { app, BrowserWindow, ipcMain } from 'electron';
import type { IpcMainInvokeEvent } from 'electron';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { Worker } from 'node:worker_threads';
import { diagnosticChannels } from '../contracts/diagnostics';
import type { DiagnosticResult, CoreReport, WorkerMessage } from '../contracts/diagnostics';

app.setName('reiPanel Storage Spike');
const smoke = process.argv.includes('--spike-smoke');
const directoryArgument = process.argv.find((arg) => arg.startsWith('--spike-user-data='));
const userData = directoryArgument
  ? directoryArgument.slice('--spike-user-data='.length)
  : app.isPackaged
    ? path.join(app.getPath('appData'), 'reiPanel Storage Spike')
    : path.join(app.getAppPath(), '.spike-data', 'development');
if (!path.isAbsolute(userData)) throw new Error('Spike user data must be an absolute path.');
app.setPath('userData', userData);

let window: BrowserWindow | undefined;
let worker: Worker | undefined;
let workerExited: Promise<void> | undefined;
let closing = false;
let exitCode = 0;
let coreFailure: string | undefined;
const htmlPath = path.join(__dirname, '../renderer/spike.html');
const trustedURL = pathToFileURL(htmlPath).href;

function verifySender(event: IpcMainInvokeEvent, args: unknown[]): void {
  if (closing || args.length !== 0 || !window || event.sender !== window.webContents
      || event.senderFrame !== window.webContents.mainFrame || event.senderFrame.url !== trustedURL) {
    throw new Error('Invalid diagnostic request.');
  }
}

// Private one-shot worker protocol: reject malformed messages before exposing data.
function isCoreReport(value: unknown): value is CoreReport {
  if (!value || typeof value !== 'object') return false;
  const r = value as Record<string, unknown>;
  return ['sqliteVersion', 'driverVersion', 'databasePath', 'journalMode', 'persistenceToken']
    .every((key) => typeof r[key] === 'string')
    && ['threadId', 'schemaVersion', 'launchNumber'].every((key) => Number.isInteger(r[key]))
    && Array.isArray(r.nativeModules) && r.nativeModules.every((v) => typeof v === 'string')
    && Array.isArray(r.checks) && r.checks.length > 0 && r.checks.every((v) =>
      v && typeof v.name === 'string' && typeof v.passed === 'boolean' && typeof v.detail === 'string');
}

function startCore(): Promise<DiagnosticResult> {
  worker = new Worker(path.join(__dirname, '../core/worker.cjs'), {
    workerData: { databasePath: path.join(userData, 'data', 'spike.sqlite') },
  });
  workerExited = new Promise((resolve) => worker!.once('exit', () => resolve()));
  return new Promise((resolve) => {
    const fail = (message: string) => {
      coreFailure = message;
      clearTimeout(timeout);
      resolve({ ok: false, error: { code: 'CORE_UNAVAILABLE', message } });
    };
    const timeout = setTimeout(() => fail('Core initialization timed out.'), 15_000);
    worker!.on('error', (error) => fail(error.message));
    worker!.on('exit', (code) => {
      if (!closing) fail(`Core worker exited unexpectedly (${code}).`);
    });
    worker!.on('message', (message: WorkerMessage) => {
      if (message?.kind === 'failed' && typeof message.message === 'string') return fail(message.message);
      if (message?.kind !== 'report' || !isCoreReport(message.report)) return fail('Invalid core response.');
      clearTimeout(timeout);
      resolve({
        ok: true,
        report: {
          ...message.report,
          checkedAt: new Date().toISOString(),
          environment: {
            electron: process.versions.electron, node: process.versions.node,
            chrome: process.versions.chrome, platform: process.platform,
            arch: process.arch, packaged: app.isPackaged, userData: app.getPath('userData'),
          },
        },
      });
    });
  });
}

app.on('before-quit', (event) => {
  event.preventDefault();
  if (closing) return;
  closing = true;
  void (async () => {
    if (worker && workerExited) {
      worker.postMessage({ kind: 'close' });
      let timer: NodeJS.Timeout | undefined;
      const clean = await Promise.race([
        workerExited.then(() => true),
        new Promise<false>((resolve) => { timer = setTimeout(() => resolve(false), 4000); }),
      ]);
      clearTimeout(timer);
      if (!clean) {
        console.error('Core shutdown timed out; terminating the diagnostic worker.');
        exitCode = 1;
        await worker.terminate();
      }
    }
    app.exit(exitCode);
  })().catch((error) => { console.error(error); app.exit(1); });
});

if (!app.requestSingleInstanceLock()) {
  app.exit(1);
} else {
  app.on('second-instance', () => { window?.show(); window?.focus(); });
  void app.whenReady().then(async () => {
    await mkdir(userData, { recursive: true });
    const result = startCore();
    ipcMain.handle(diagnosticChannels.read, async (event, ...args: unknown[]) => {
      verifySender(event, args);
      const initial = await result;
      return coreFailure ? { ok: false, error: { code: 'CORE_UNAVAILABLE', message: coreFailure } } : initial;
    });
    let saved = false;
    ipcMain.handle(diagnosticChannels.rendered, async (event, ...args: unknown[]) => {
      verifySender(event, args);
      if (saved) return;
      saved = true;
      const outcome = await result;
      const passed = outcome.ok && outcome.report.checks.every((check) => check.passed) && !coreFailure;
      await writeFile(path.join(userData, 'latest-report.json'), JSON.stringify({
        ...outcome, rendererAcknowledged: true, passed,
      }, null, 2));
      if (smoke) {
        exitCode = passed ? 0 : 1;
        setImmediate(() => app.quit());
      }
    });
    window = new BrowserWindow({
      width: 1000, height: 820, minWidth: 700, minHeight: 500,
      title: app.getName(), show: !smoke, backgroundColor: '#f5f6f8',
      webPreferences: {
      devTools: !windowsRelease,
        preload: path.join(__dirname, '../preload/spike.cjs'),
        contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true,
      },
    });
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    window.webContents.on('will-navigate', (event, url) => { if (url !== trustedURL) event.preventDefault(); });
    window.webContents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    window.webContents.on('render-process-gone', (_event, details) => {
      console.error('Diagnostic renderer stopped:', details.reason);
      exitCode = 1;
      app.quit();
    });
    window.on('close', (event) => { event.preventDefault(); app.quit(); });
    await window.loadFile(htmlPath);
    if (smoke) setTimeout(() => {
      console.error('Smoke test did not receive a React render acknowledgement.');
      exitCode = 1;
      app.quit();
    }, 25_000).unref();
  }).catch((error) => { console.error(error); exitCode = 1; app.quit(); });
}
