import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { DashboardLayout } from '../src/contracts/dashboard';
import { readDashboardLayout, writeDashboardLayout } from '../src/main/dashboard-store';

const id = (n: number) => 'da5b0000-0000-4000-8000-' + String(n).padStart(12, '0');

test('a layout survives a write/read round trip in order, and a missing or damaged file reads as an empty board', async (t) => {
  const root = path.resolve('.cache/dashboard-store'); mkdirSync(root, { recursive: true });
  const work = mkdtempSync(path.join(root, 'case-'));
  t.after(() => rmSync(work, { force: true, recursive: true }));
  const file = path.join(work, 'dashboard.json');
  const layout: DashboardLayout = { cards: [
    { id: id(2), type: 'project-services', size: 'm', interactive: true, projectId: id(9) },
    { id: id(1), type: 'today-tasks', size: 'l', interactive: false },
  ] };

  assert.deepEqual(await readDashboardLayout(file), { cards: [] });
  await writeDashboardLayout(file, layout);
  assert.deepEqual(await readDashboardLayout(file), layout);

  // Sizes from before DASH-R3 settled on three still load, mapped to the nearest one.
  writeFileSync(file, JSON.stringify({ version: 1, cards: [{ id: id(1), type: 'today-tasks', size: '4x2', interactive: true }] }));
  assert.deepEqual(await readDashboardLayout(file), { cards: [{ id: id(1), type: 'today-tasks', size: 'l', interactive: true }] });

  // DASH-R4: a damaged preference file must not stop the app; it reads as empty.
  for (const damaged of ['{not json', JSON.stringify({ version: 2, cards: [] }),
    JSON.stringify({ version: 1, cards: [{ id: id(1), type: 'today-tasks', size: '9x9', interactive: true }] })]) {
    writeFileSync(file, damaged);
    assert.deepEqual(await readDashboardLayout(file), { cards: [] }, damaged);
  }
});
