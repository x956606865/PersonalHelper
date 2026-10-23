import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { readDockPins, writeDockPins } from '../src/main/dock-store';

const id = (n: number) => '5ef30000-0000-4000-8000-' + String(n).padStart(12, '0');

test('pins survive a write/read round trip in order, and a missing or damaged file reads as no pins', async (t) => {
  const root = path.resolve('.cache/dock-store'); mkdirSync(root, { recursive: true });
  const work = mkdtempSync(path.join(root, 'case-'));
  t.after(() => rmSync(work, { force: true, recursive: true }));
  const file = path.join(work, 'project-dock.json');

  assert.deepEqual(await readDockPins(file), []);
  await writeDockPins(file, [id(2), id(1)]);
  assert.deepEqual(await readDockPins(file), [id(2), id(1)]);
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { version: 1, projectIds: [id(2), id(1)] });

  // PROJECT-R35: a damaged preference file must not stop the app; it reads as empty.
  for (const damaged of ['{not json', JSON.stringify({ version: 2, projectIds: [] }), JSON.stringify({ version: 1, projectIds: ['x'] })]) {
    writeFileSync(file, damaged);
    assert.deepEqual(await readDockPins(file), [], damaged);
  }
});
