import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const packaged = process.argv.includes('--packaged');
const mode = packaged ? 'packaged' : 'development';
const pkg = JSON.parse(await readFile('package.json', 'utf8'));
process.env.electron_config_cache ??= path.resolve('.cache/electron');
const executable = packaged
  ? path.resolve(`out/${pkg.productName}-darwin-${process.arch}/${pkg.productName}.app/Contents/MacOS/reiPanel`)
  : require('electron');
await mkdir('.spike-data', { recursive: true });
const userData = await mkdtemp(path.resolve(`.spike-data/${mode}-`));

function launch() {
  return new Promise((resolve, reject) => {
    const args = [...(packaged ? [] : ['.']), '--spike-smoke', `--spike-user-data=${userData}`, ...(process.platform === 'darwin' ? ['--use-mock-keychain'] : [])];
    const env = { ...process.env };
    // A parent editor may use Electron's Node mode; tests must launch the actual app.
    delete env.ELECTRON_RUN_AS_NODE;
    const child = spawn(executable, args, { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    child.stdout.on('data', (chunk) => { output = (output + chunk).slice(-16000); });
    child.stderr.on('data', (chunk) => { output = (output + chunk).slice(-16000); });
    const timer = setTimeout(() => { child.kill('SIGKILL'); }, 40_000);
    child.once('error', (error) => { clearTimeout(timer); reject(error); });
    child.once('exit', (code, signal) => {
      clearTimeout(timer);
      if (code !== 0) reject(new Error(`Electron failed (${code ?? signal}):\n${output}`));
      else resolve(output);
    });
  });
}

const launches = [];
for (let run = 1; run <= 2; run++) {
  const log = await launch();
  const result = JSON.parse(await readFile(path.join(userData, 'latest-report.json'), 'utf8'));
  await writeFile(path.join(userData, `launch-${run}.json`), JSON.stringify(result, null, 2));
  await writeFile(path.join(userData, `launch-${run}.log`), log);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.rendererAcknowledged, true);
  assert.equal(result.passed, true, JSON.stringify(result.report.checks));
  assert.equal(result.report.environment.packaged, packaged);
  assert.equal(result.report.environment.userData, userData);
  assert.equal(result.report.launchNumber, run);
  assert.ok(result.report.threadId > 0);
  assert.ok(result.report.nativeModules.length > 0, 'Native SQLite addon was not loaded.');
  launches.push(result.report);
}
assert.equal(launches[0].persistenceToken, launches[1].persistenceToken,
  'Persisted identity changed between separate Electron processes.');
console.log(JSON.stringify({
  mode, passed: true, launches: launches.map((report) => report.launchNumber),
  checksPerLaunch: launches[0].checks.length,
  versions: { ...launches[0].environment, sqlite: launches[0].sqliteVersion, betterSqlite3: launches[0].driverVersion },
  evidenceDirectory: userData,
}, null, 2));
