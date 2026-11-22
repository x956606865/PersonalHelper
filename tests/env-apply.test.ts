import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile, writeFile, lstat, rename, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { envFixture, id, take } from './env-test-support';

test('prepare does not write; apply fully replaces, replay is read-only, and restore retains exact first bytes', async t => {
  const f = await envFixture(t), original = await readFile(f.sourcePath);
  const prepared = await f.prepare();
  assert.equal(prepared.ready, true);
  assert.deepEqual(await readFile(f.sourcePath), original);
  const committed = take(await f.core.commit({ operationId: id(10), preparationId: prepared.id }));
  assert.equal(committed.outcome, 'committed'); assert.equal(committed.changed, true);
  assert.equal(await readFile(f.sourcePath, 'utf8'), 'X=chosen\n');
  assert.equal((await lstat(f.sourcePath)).mode & 0o777, 0o640);
  const inode = (await lstat(f.sourcePath)).ino;
  assert.deepEqual(take(await f.core.commit({ operationId: id(10), preparationId: prepared.id })), committed);
  assert.equal((await lstat(f.sourcePath)).ino, inode);
  const mismatch = await f.core.commit({ operationId: id(10), preparationId: id(99) });
  assert.equal(!mismatch.ok && mismatch.error.code, 'ENV_OPERATION_MISMATCH');
  const restore = take(await f.core.prepareRestore({ targetId: id(2) }));
  take(await f.core.commit({ operationId: id(11), preparationId: restore.id }));
  assert.deepEqual(await readFile(f.sourcePath), original);
  assert.deepEqual(await readFile(path.join(f.data, 'env-originals', id(2), 'original')), original);
  assert.equal(take(await f.core.listConfigs({ targetId: id(2) }))[0]?.text, 'X=chosen\n');
});

test('no-op preserves inode, empty text writes zero bytes, and new targets use 0600 without inventing originals', async t => {
  const f = await envFixture(t, { text: null });
  const prepared = await f.prepare('');
  take(await f.core.commit({ operationId: id(10), preparationId: prepared.id }));
  assert.equal((await lstat(f.sourcePath)).size, 0);
  assert.equal((await lstat(f.sourcePath)).mode & 0o777, 0o600);
  const inode = (await lstat(f.sourcePath)).ino;
  const noop = await f.prepare('');
  assert.equal(take(await f.core.commit({ operationId: id(11), preparationId: noop.id })).changed, false);
  assert.equal((await lstat(f.sourcePath)).ino, inode);
  const restore = await f.core.prepareRestore({ targetId: id(2) });
  assert.equal(!restore.ok && restore.error.code, 'ENV_ORIGINAL_UNAVAILABLE');
});

test('merge choices and global ordered overwrite remove target-only keys and reject superseded preparations', async t => {
  const f = await envFixture(t);
  const a = take(await f.core.createConfig({ id: id(3), targetId: id(2), name: 'A', text: '# A\nX=1' }));
  const b = take(await f.core.createConfig({ id: id(4), targetId: id(2), name: 'B', text: '# B\nX=2' }));
  const request = { targetId: id(2), configs: [a, b].map(c => ({ id: c.id, revision: c.revision })), preferenceRevision: 1, choices: [] };
  const conflict = take(await f.core.prepareApply(request));
  assert.equal(conflict.ready, false); assert.equal(conflict.conflicts.length, 1);
  const chosen = take(await f.core.prepareApply({ ...request,
    choices: [{ key: 'X', ...conflict.conflicts[0]!.sources[0]! }] }));
  assert.equal(chosen.text, '# A\nX=1\n# B\n');
  assert.equal(!await f.core.commit({ operationId: id(10), preparationId: conflict.id }).then(r => r.ok), true);
  take(await f.core.setPreferences({ expectedRevision: 1, laterWins: true }));
  const stale = await f.core.commit({ operationId: id(11), preparationId: chosen.id });
  assert.equal(!stale.ok && stale.error.code, 'ENV_PREPARATION_STALE');
  const ordered = take(await f.core.prepareApply({ ...request, preferenceRevision: 2 }));
  take(await f.core.commit({ operationId: id(12), preparationId: ordered.id }));
  assert.equal(await readFile(f.sourcePath, 'utf8'), '# A\n# B\nX=2');
  const reverse = take(await f.core.prepareApply({ ...request, configs: [...request.configs].reverse(), preferenceRevision: 2 }));
  assert.equal(reverse.text, '# B\n# A\nX=1');
});

for (const change of ['config', 'external', 'parent', 'original'] as const)
test(`stale ${change} rejects before publication and preserves the current target`, async t => {
  const f = await envFixture(t), prepared = change === 'original'
    ? take(await f.core.prepareRestore({ targetId: id(2) })) : await f.prepare();
  if (change === 'config') {
    const config = take(await f.core.listConfigs({ targetId: id(2) }))[0]!;
    take(await f.core.updateConfig({ id: config.id, expectedRevision: config.revision, changes: { text: 'X=newer' } }));
  } else if (change === 'external') await writeFile(f.sourcePath, 'X=external');
  else if (change === 'original') await writeFile(path.join(f.data, 'env-originals', id(2), 'original'), 'corrupt');
  else {
    // Change only the target's parent, keeping its app-owned database in place.
    const subdir = path.join(f.dir, 'nested'); await mkdir(subdir);
    const nested = path.join(subdir, '.env'); await writeFile(nested, 'X=old');
    take(await f.core.registerFile({ id: id(20), projectId: id(1), sourcePath: nested }));
    const p = take(await f.core.prepareRestore({ targetId: id(20) }));
    await rename(subdir, `${subdir}-old`); await mkdir(subdir); await writeFile(nested, 'X=replacement');
    const rejected = await f.core.commit({ operationId: id(21), preparationId: p.id });
    assert.equal(rejected.ok, false); assert.equal(await readFile(nested, 'utf8'), 'X=replacement'); return;
  }
  const before = await readFile(f.sourcePath);
  assert.equal((await f.core.commit({ operationId: id(10), preparationId: prepared.id })).ok, false);
  assert.deepEqual(await readFile(f.sourcePath), before);
});

test('external overwrite consent binds one observation; unsupported single text remains exact', async t => {
  const f = await envFixture(t);
  const raw = 'shell syntax remains untouched\nX=$(literal)';
  await f.prepare(raw);
  await writeFile(f.sourcePath, 'OUTSIDE=1');
  const config = take(await f.core.listConfigs({ targetId: id(2) }))[0]!;
  const request = { targetId: id(2), configs: [{ id: config.id, revision: config.revision }], preferenceRevision: 1, choices: [] };
  const unapproved = take(await f.core.prepareApply(request));
  assert.equal(unapproved.requiresOverwrite, true); assert.equal(unapproved.ready, false);
  const approved = take(await f.core.prepareApply({ ...request, overwriteObservationRevision: unapproved.observationRevision }));
  assert.equal(approved.ready, true);
  take(await f.core.commit({ operationId: id(10), preparationId: approved.id }));
  assert.equal(await readFile(f.sourcePath, 'utf8'), raw);
});

test('presets persist config IDs and conflict sources across edits and restart', async t => {
  const f = await envFixture(t, { text: 'MODE=old\n' }), targetId = id(2);
  const second = take(await f.core.createConfig({ id: id(3), targetId, name: 'Other', text: 'MODE=other\n' }));
  const original = take(await f.core.listConfigs({ targetId }))[0]!;
  const preset = take(await f.core.savePreset({ id: id(8), targetId, name: 'Local', expectedRevision: null,
    configIds: [original.id, second.id], sources: [{ key: 'MODE', configId: original.id }] }));
  take(await f.core.updateConfig({ id: original.id, expectedRevision: original.revision,
    changes: { name: 'Renamed', text: 'MODE=updated\nADDED=yes\n' } }));
  await f.restart();
  assert.deepEqual(take(await f.core.listPresets({ targetId })), [preset]);
  const configs = take(await f.core.listConfigs({ targetId })).map(({ id, revision }) => ({ id, revision }));
  const prefs = take(await f.core.setPreferences({ laterWins: true, expectedRevision: 1 }));
  const input = { targetId, configs, preferenceRevision: prefs.revision, explicitConflicts: true as const };
  const conflict = take(await f.core.prepareApply({ ...input, choices: [] })).conflicts[0]!;
  const source = conflict.sources.find(s => s.configId === preset.sources[0]!.configId)!;
  const ready = take(await f.core.prepareApply({ ...input, choices: [{ key: conflict.key, ...source }] }));
  assert.equal(ready.text, 'MODE=updated\nADDED=yes\n');
  assert.equal(take(await f.core.commit({ preparationId: ready.id, operationId: id(9) })).outcome, 'committed');
  const stale = await f.core.deletePreset({ id: preset.id, targetId, expectedRevision: 2 });
  assert.equal(!stale.ok && stale.error.code, 'ENV_CONFLICT');
  take(await f.core.deletePreset({ id: preset.id, targetId, expectedRevision: preset.revision }));
  assert.deepEqual(take(await f.core.listPresets({ targetId })), []);
});
