import assert from 'node:assert/strict';
import test from 'node:test';
import { writeFile, readFile, unlink, symlink } from 'node:fs/promises';
import path from 'node:path';
import { envFixture, id, take } from './env-test-support';

test('import pins the latest observation, adds exactly one config and preserves first bytes through restart', async t => {
  const f = await envFixture(t), original = await readFile(f.sourcePath);
  const initial = take(await f.core.listConfigs({ targetId: id(2) }));
  await writeFile(f.sourcePath, 'V=2');
  const v2 = take(await f.core.observe({ targetId: id(2) }));
  await writeFile(f.sourcePath, 'V=3');
  const stale = await f.core.importObserved({ targetId: id(2), observationRevision: v2.target.observationRevision, configId: id(3) });
  assert.equal(!stale.ok && stale.error.code, 'ENV_OBSERVATION_STALE');
  const v3 = take(await f.core.observe({ targetId: id(2) }));
  const request = { targetId: id(2), observationRevision: v3.target.observationRevision, configId: id(3) };
  const imported = take(await f.core.importObserved(request));
  assert.equal(imported.text, 'V=3');
  assert.deepEqual(take(await f.core.listConfigs({ targetId: id(2) })).filter(c => c.id !== id(3)), initial);
  assert.deepEqual(await readFile(path.join(f.data, 'env-originals', id(2), 'original')), original);
  assert.equal(take(await f.core.getTarget({ targetId: id(2) })).externalChange, false);
  await writeFile(f.sourcePath, 'V=4');
  await f.restart();
  assert.deepEqual(take(await f.core.importObserved(request)), imported);
  const mismatch = await f.core.importObserved({ ...request, observationRevision: request.observationRevision + 1 });
  assert.equal(!mismatch.ok && mismatch.error.code, 'ENV_OPERATION_MISMATCH');
  take(await f.core.deleteConfig({ id: imported.id, expectedRevision: 1 }));
  const deleted = await f.core.importObserved(request);
  assert.equal(!deleted.ok && deleted.error.code, 'ENV_NOT_FOUND');
  const reused = await f.core.createConfig({ id: imported.id, targetId: id(2), name: 'Replacement', text: 'OTHER=1' });
  assert.equal(!reused.ok && reused.error.code, 'ENV_ALREADY_EXISTS');
  assert.equal(take(await f.core.listConfigs({ targetId: id(2) })).length, 1);
});

test('ignore is revision-bound and idempotent, and never approves an overwrite', async t => {
  const f = await envFixture(t);
  await writeFile(f.sourcePath, 'EXTERNAL=1');
  const observed = take(await f.core.observe({ targetId: id(2) }));
  const request = { targetId: id(2), observationRevision: observed.target.observationRevision };
  const ignored = take(await f.core.ignoreObserved(request));
  assert.equal(ignored.externalChange, true);
  assert.equal(ignored.ignoredObservationRevision, request.observationRevision);
  assert.deepEqual(take(await f.core.ignoreObserved(request)), ignored);
  assert.equal(take(await f.core.prepareRestore({ targetId: id(2) })).ready, false);
  await writeFile(f.sourcePath, 'EXTERNAL=2');
  const stale = await f.core.ignoreObserved(request);
  assert.equal(!stale.ok && stale.error.code, 'ENV_OBSERVATION_STALE');
  const current = take(await f.core.observe({ targetId: id(2) })).target;
  assert.notEqual(current.observationRevision, current.ignoredObservationRevision);
});

for (const state of ['missing', 'unavailable'] as const)
test(`${state} is not imported as an empty configuration`, async t => {
  const f = await envFixture(t);
  await unlink(f.sourcePath);
  if (state === 'unavailable') await symlink(path.join(f.dir, 'absent'), f.sourcePath);
  const observed = take(await f.core.observe({ targetId: id(2) }));
  assert.equal(observed.target.observed.state, state);
  const result = await f.core.importObserved({ targetId: id(2), observationRevision: observed.target.observationRevision, configId: id(3) });
  assert.equal(!result.ok && result.error.code, 'FILE_UNAVAILABLE');
  assert.equal(take(await f.core.listConfigs({ targetId: id(2) })).length, 1);
});
