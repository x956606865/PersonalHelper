import assert from 'node:assert/strict';
import test from 'node:test';
import Database from 'better-sqlite3';
import { writeFile, rename, unlink } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import type { EnvChanged } from '../src/contracts/env';
import { envFixture, id, take } from './env-test-support';

async function until(check: () => boolean) {
  const end = Date.now() + 3000;
  while (!check() && Date.now() < end) await delay(10);
  assert.ok(check(), 'expected observation event');
}
test('directory hints share one watcher, observe all targets without a filename, and stop on close', async t => {
  const events: EnvChanged[] = [];
  let hints = () => {}, failed = () => {}, opened = 0, closed = 0;
  const f = await envFixture(t, { events, watch: (_dir, changed, error) => {
    opened++; hints = changed; failed = error; return { close: () => { closed++; } };
  } });
  const second = path.join(f.dir, 'second.env'); await writeFile(second, 'B=1');
  take(await f.core.registerFile({ id: id(3), projectId: id(1), sourcePath: second }));
  assert.equal(opened, 1);
  events.length = 0;
  await writeFile(f.sourcePath, 'A=2'); await writeFile(second, 'B=2'); hints(); hints();
  await until(() => new Set(events.filter(e => e.reason === 'observation').map(e => e.targetId)).size === 2);
  assert.equal(take(await f.core.observe({ targetId: id(2) })).text, 'A=2');
  failed();
  await until(() => closed === 1);
  await f.core.close();
  const count = events.length; hints(); await delay(70);
  assert.equal(events.length, count);
});

test('watcher failure is visible while manual and focus refresh still detect changes', async t => {
  const f = await envFixture(t, { watch: () => { throw new Error('unavailable'); } });
  assert.equal(take(await f.core.getTarget({ targetId: id(2) })).observationDegraded, true);
  await writeFile(f.sourcePath, 'EXTERNAL=2');
  const refreshed = take(await f.core.refresh());
  assert.equal(refreshed[0]?.externalChange, true);
  assert.equal(take(await f.core.observe({ targetId: id(2) })).text, 'EXTERNAL=2');
});

test('real directory observation sees atomic replacement, deletion, and an external write immediately after own apply', async t => {
  const events: EnvChanged[] = [];
  const f = await envFixture(t, { events });
  const staging = path.join(f.dir, 'editor-save'); await writeFile(staging, 'EDITOR=2');
  events.length = 0; await rename(staging, f.sourcePath);
  await until(() => events.some(e => e.reason === 'observation'));
  let observed = take(await f.core.observe({ targetId: id(2) }));
  const imported = take(await f.core.importObserved({ targetId: id(2), observationRevision: observed.target.observationRevision, configId: id(3) }));
  const edited = take(await f.core.updateConfig({ id: imported.id, expectedRevision: imported.revision, changes: { text: 'OWN=applied' } }));
  const prepared = take(await f.core.prepareApply({ targetId: id(2), configs: [{ id: edited.id, revision: edited.revision }],
    preferenceRevision: 1, choices: [] }));
  const applied = take(await f.core.commit({ operationId: id(10), preparationId: prepared.id }));
  assert.equal(applied.outcome, 'committed'); assert.equal(applied.changed, true);
  events.length = 0; await writeFile(f.sourcePath, 'IMMEDIATE=external');
  await until(() => events.some(e => e.reason === 'observation'));
  observed = take(await f.core.observe({ targetId: id(2) }));
  assert.equal(observed.text, 'IMMEDIATE=external'); assert.equal(observed.target.externalChange, true);
  events.length = 0; await unlink(f.sourcePath);
  await until(() => events.some(e => e.reason === 'observation'));
  assert.equal(take(await f.core.observe({ targetId: id(2) })).target.observed.state, 'missing');
});


test('restart after device renumbering preserves the registered target and distinguishes real edits', async t => {
  const f = await envFixture(t, { text: 'MODE=first\n' });
  const record = take(f.store.env.getRecord(id(2)));
  const oldDevice = record.parentIdentity.split(':')[0] + ':';
  const db = new Database(f.databasePath);
  function simulateRenumbering() {
    db.prepare(`UPDATE env_targets SET parent_identity=replace(parent_identity,?,?),
      location_key=replace(location_key,?,?), original_staging_json=replace(original_staging_json,?,?),
      accepted_json=replace(accepted_json,?,?), observed_json='{"state":"unavailable","reason":"path_changed"}'
      WHERE id=?`).run(oldDevice, '99999:', oldDevice, '99999:', oldDevice, '99999:', oldDevice, '99999:', id(2));
  }
  t.after(() => db.close());
  simulateRenumbering();
  await f.restart();
  const target = take(await f.core.getTarget({ targetId: id(2) }));
  assert.equal(target.observed.state, 'present');
  assert.equal(target.externalChange, false);
  simulateRenumbering();
  await writeFile(f.sourcePath, 'MODE=outside\n');
  await f.restart();
  const changed = take(await f.core.getTarget({ targetId: id(2) }));
  assert.equal(changed.externalChange, true);
  take(await f.core.ignoreObserved({ targetId: id(2), observationRevision: changed.observationRevision }));
  const apply = { targetId: id(2), configs: [{ id: id(2), revision: 1 }], preferenceRevision: 1, choices: [] };
  assert.equal(take(await f.core.prepareApply(apply)).requiresOverwrite, true);
  const ready = take(await f.core.prepareApply({ ...apply, overwriteObservationRevision: changed.observationRevision }));
  assert.equal(take(await f.core.commit({ operationId: id(10), preparationId: ready.id })).outcome, 'committed');
  assert.equal(take(await f.core.observe({ targetId: id(2) })).text, 'MODE=first\n');
  assert.equal(take(await f.core.registerFile({ id: id(3), projectId: id(1), sourcePath: f.sourcePath })).id, id(2));
});
