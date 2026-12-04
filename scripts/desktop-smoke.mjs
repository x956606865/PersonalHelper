import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, readFile, writeFile, stat, rm } from 'node:fs/promises';
import path from 'node:path';
import electron from 'electron';
import { createHash } from 'node:crypto';
import { build } from 'esbuild';

const packaged = process.argv.includes('--packaged');
const nativeEnvSelection = process.argv.includes('--native-env-selection');
const pkg = JSON.parse(await readFile('package.json', 'utf8'));
const executable = packaged
  ? path.resolve(`out/${pkg.productName}-darwin-${process.arch}/${pkg.productName}.app/Contents/MacOS/reiPanel`) : electron;
await mkdir('.cache/desktop-tests', { recursive: true });
const userData = await mkdtemp(path.resolve(`.cache/desktop-tests/${packaged ? 'packaged' : 'development'}-`));
await build({ entryPoints: ['scripts/env-smoke-fixture.ts'], outfile: '.cache/env-desktop-fixture.cjs',
  bundle: true, platform: 'node', format: 'cjs', target: 'node24', loader: { '.sql': 'text' }, external: ['better-sqlite3'] });
await new Promise((resolve, reject) => {
  const child = spawn(electron, ['.cache/env-desktop-fixture.cjs', userData],
    { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, stdio: 'inherit' });
  child.once('error', reject);
  child.once('exit', code => code === 0 ? resolve() : reject(new Error(`Env fixture failed (${code}).`)));
});
if (nativeEnvSelection) console.log(`Native env selection fixture: ${userData}-env-target`);

function launch(run) {
  return new Promise((resolve, reject) => {
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    const child = spawn(executable, [...(packaged ? [] : ['.']), `--task-smoke=${run}`, `--core-user-data=${userData}`,
      ...(process.platform === 'darwin' ? ['--use-mock-keychain'] : []),
      ...(nativeEnvSelection && run === 1 ? ['--env-native-selection'] : [])],
      { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let log = '';
    child.stdout.on('data', (chunk) => { log = (log + chunk).slice(-24000); });
    child.stderr.on('data', (chunk) => { log = (log + chunk).slice(-24000); });
    const timer = setTimeout(() => child.kill('SIGKILL'), nativeEnvSelection && run === 1 ? 130_000 : 40_000);
    child.once('error', (error) => { clearTimeout(timer); reject(error); });
    child.once('exit', (code, signal) => {
      clearTimeout(timer);
      if (code !== 0) reject(new Error(`Desktop test failed (${code ?? signal}) in ${userData}:\n${log}`));
      else resolve(log);
    });
  });
}

const launches = [];
for (const run of [1, 2]) {
  const log = await launch(run);
  await writeFile(path.join(userData, `launch-${run}.log`), log);
  const report = JSON.parse(await readFile(path.join(userData, `task-smoke-${run}.json`), 'utf8'));
  assert.equal(report.passed, true, JSON.stringify(report));
  assert.equal(report.run, run);
  assert.equal(report.rendererAcknowledged, true);
  assert.equal(report.environment.packaged, packaged);
  assert.equal(report.environment.userData, userData);
  assert.equal(report.core.ok, true);
  assert.equal(report.core.value.schemaVersion, 24);
  assert.equal(report.core.value.databasePath, path.join(userData, 'data', 'reipanel.sqlite'));
  for (const role of ['driver', 'observer']) {
    assert.equal(report.reports[role].passed, true);
    assert.ok(report.reports[role].checks.length >= 3);
    for (const check of ['first original and exact BOM CRLF contents remain recoverable',
      'original, edited and imported configurations remain separate', 'global ordered overwrite preference persists',
      'known operation receipts remain committed after later file changes', 'persisted unknown receipt stays unknown and query-only'])
      assert.ok(report.reports[role].checks.includes('env: ' + check));
    if (run === 2) assert.ok(report.reports[role].checks.includes('env: saved environment state survives full process restart'));
    assert.ok(report.reports[role].checks.includes('today ordering: dates, completion, recurrence and attachment references are preserved'));
    if (run === 2) assert.ok(report.reports[role].checks.includes('today ordering: saved order and hidden restoration survive full process restart'));
    if (role === 'observer' && run === 1) {
      assert.ok(report.reports[role].checks.includes('today ordering: observer receives ordering event and reads the committed permutation'));
      assert.ok(report.reports[role].checks.includes('today ordering: observer stale revision is rejected'));
      assert.ok(report.reports[role].checks.includes('today ordering: recurrence undo still works after actual ordering writes'));
    }
    if (role === 'observer' && run === 2) {
      assert.ok(report.reports[role].checks.includes('today ordering: new membership rejects a stale complete permutation without changing the order'));
      assert.ok(report.reports[role].checks.includes('today ordering: archive membership conflict does not partially save'));
    }
    assert.ok(report.reports[role].checks.includes('calendar recurrence: rescheduled completed task retains exact mixed dates'));
    if (run === 2) assert.ok(report.reports[role].checks.includes('calendar recurrence: rescheduling sources survive restart'));
    assert.ok(report.reports[role].checks.some((check) => check.startsWith('calendar recurrence: ')));
    if (run === 2) assert.ok(report.reports[role].checks.includes('calendar recurrence: series, exception and scoped image survive restart'));
    assert.ok(report.reports[role].checks.includes('holidays: Today and Calendar expose identical global holiday days'));
    if (run === 2) assert.ok(report.reports[role].checks.includes('holidays: annual check metadata survives a full process restart'));
    assert.ok(report.reports[role].checks.includes('schedule: Calendar and Today read all three committed sources'));
    if (run === 2) assert.ok(report.reports[role].checks.includes('schedule: all three sources survive a full process restart'));
  }
  for (const type of ['task.changed', 'project.changed', 'calendar-event.changed', 'milestone.changed'])
    assert.ok(report.reports.observer.checks.includes(`schedule: observer receives ${type} across windows`));
  for (const check of ['observer refreshes ordinary completion on its actual UTC date',
    'project archive hides every Today group and default Calendar entry', 'Calendar includeArchived retains all three original sources',
    'project restoration refreshes Calendar and completion-day Today', 'observer undoes completion using the aggregate source identity and revision'])
    assert.ok(report.reports.observer.checks.includes('schedule: ' + check));
  assert.ok(report.reports.driver.checks.includes('schedule: driver refreshes after the other window undoes completion'));
  assert.ok(report.reports.observer.checks.includes('holidays: observer receives holiday and schedule invalidations across windows'));
  if (run === 1) {
    for (const check of ['lost successful commit reply carries the operation ID', 'query reconciles lost reply without resubmitting the write'])
      assert.ok(report.reports.driver.checks.includes('env: ' + check));
    for (const check of ['observer stale configuration revision is rejected', 'configuration and preference changes invalidate prepared writes',
      'observer stale global preference revision is rejected', 'external import adds a configuration and preserves first original'])
      assert.ok(report.reports.observer.checks.includes('env: ' + check));
  } else {
    for (const check of ['restart restore recognizes exact original as a no-op',
      'same client controller prepares restore over real IPC', 'same client controller queries its receipt over real IPC'])
      assert.ok(report.reports.driver.checks.includes('env: ' + check));
  }
  launches.push(report);
  if (run === 1) await rm(path.join(userData, 'smoke-fixtures', 'image.png'));
}
assert.ok((await stat(path.join(userData, 'data', 'reipanel.sqlite'))).size > 0);
const exported = await readFile(userData + '-attachment-export.png');
assert.equal(exported.length, 70);
assert.equal(createHash('sha256').update(exported).digest('hex'), '4ff6ab670a58c14270e034e2090d9a432caa263a14e0a25785386b0c12f880b5');
const projectExport = await readFile(userData + '-project-attachment-export.png');
assert.deepEqual(projectExport, exported);
const calendarExport = await readFile(userData + '-calendar-image-export.png');
assert.deepEqual(calendarExport, exported);
assert.deepEqual(await readFile(userData + '-recurrence-image-export.png'), exported);
await assert.rejects(stat(path.join(userData, 'assets', '90000000-0000-4000-8000-000000000040', 'content')), { code: 'ENOENT' });
assert.deepEqual(await readFile(path.join(userData, 'assets', '90000000-0000-4000-8000-000000000041', 'content')), exported);
await assert.rejects(stat(path.join(userData, 'assets', '94000000-0000-4000-8000-000000000002', 'content')), { code: 'ENOENT' });
assert.deepEqual(await readFile(path.join(userData, 'assets', '98300000-0000-4000-8000-000000000020', 'content')), exported);
const envOriginal = await readFile(path.join(userData, 'env-originals', '98400000-0000-4000-8000-000000000002', 'original'));
assert.deepEqual(envOriginal, Buffer.from('\uFEFF# First env\r\nX=original\r\nY=old\r\n'));
assert.deepEqual(await readFile(userData + '-env-target'), envOriginal);
assert.equal(await readFile(userData + '-env-unknown-target', 'utf8'), 'THIRD=external\n');
console.log(JSON.stringify({ envEvidence: { nativeSelection: nativeEnvSelection,
  originalByteLength: envOriginal.length, originalDigest: createHash('sha256').update(envOriginal).digest('hex'),
  unknownTargetPreserved: true, launches: launches.map(report => ({ run: report.run,
    checks: Object.fromEntries(Object.entries(report.reports).map(([role, result]) => [role, result.checks.filter(check => check.startsWith('env: '))])) })) },
  todayOrderingEvidence: launches.map((report) => ({ run: report.run,
  checks: Object.fromEntries(Object.entries(report.reports).map(([role, result]) => [role, result.checks.filter((check) => check.startsWith('today ordering: '))])) })), recurrenceEvidence: launches.map((report) => ({ run: report.run,
  checks: Object.fromEntries(Object.entries(report.reports).map(([role, result]) => [role, result.checks.filter((check) => check.startsWith('calendar recurrence: '))])) })), holidayEvidence: launches.map((report) => ({ run: report.run,
  checks: Object.fromEntries(Object.entries(report.reports).map(([role, result]) => [role, result.checks.filter((check) => check.startsWith('holidays: '))])) })),
  scheduleEvidence: launches.map((report) => ({ run: report.run,
  checks: Object.fromEntries(Object.entries(report.reports).map(([role, result]) => [role, result.checks.filter((check) => check.startsWith('schedule: '))])) })),
  calendarEvidence: { exportByteLength: calendarExport.length, deletedImageRemoved: true, unrelatedTaskImageRetained: true }, attachmentEvidence: { originalRemovedBetweenLaunches: true, exportByteLength: exported.length, projectExportByteLength: projectExport.length }, passed: true, packaged, windowsPerLaunch: 2, processLaunches: 2,
  checks: launches.map((report) => Object.fromEntries(Object.entries(report.reports).map(([role, result]) => [role, result.checks.length]))),
  environment: launches[0].environment, sqlite: launches[0].core.value.sqliteVersion, evidenceDirectory: userData }, null, 2));
