import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { DashboardLayout } from '../src/contracts/dashboard';
import { readDashboardLayout, writeDashboardLayout } from '../src/main/dashboard-store';

const id = (n: number) => 'da5b0000-0000-4000-8000-' + String(n).padStart(12, '0');
/** A board made up on read gets a fresh id each time; compare everything else. */
const withoutIds = (layout: DashboardLayout) => layout.boards.map(({ id: _id, ...board }) => board);

test('boards survive a write/read round trip in order; older and damaged files still open', async (t) => {
  const root = path.resolve('.cache/dashboard-store'); mkdirSync(root, { recursive: true });
  const work = mkdtempSync(path.join(root, 'case-'));
  t.after(() => rmSync(work, { force: true, recursive: true }));
  const file = path.join(work, 'dashboard.json');
  const layout: DashboardLayout = { boards: [
    { id: id(20), name: '工作', cards: [
      { id: id(2), type: 'project-services', size: 'm', interactive: true, projectId: id(9) },
      { id: id(1), type: 'today-tasks', size: 'l', interactive: false },
    ] },
    { id: id(21), name: '本机', cards: [] },
  ] };

  // DASH-R4: no file yet is one empty board, so the page always has a tab to show.
  assert.deepEqual(withoutIds(await readDashboardLayout(file)), [{ name: '看板', cards: [] }]);
  await writeDashboardLayout(file, layout);
  assert.deepEqual(await readDashboardLayout(file), layout);

  // DASH-R15: the single-board file from before becomes the first board; its old sizes map to the nearest of the three.
  writeFileSync(file, JSON.stringify({ version: 1, cards: [{ id: id(1), type: 'today-tasks', size: '4x2', interactive: true }] }));
  assert.deepEqual(withoutIds(await readDashboardLayout(file)), [{ name: '看板', cards: [{ id: id(1), type: 'today-tasks', size: 'l', interactive: true }] }]);

  // A damaged preference file must not stop the app; it reads as one empty board.
  for (const damaged of ['{not json', JSON.stringify({ version: 3, boards: [] }), JSON.stringify({ version: 2, boards: [] }),
    JSON.stringify({ version: 1, cards: [{ id: id(1), type: 'today-tasks', size: '9x9', interactive: true }] })]) {
    writeFileSync(file, damaged);
    assert.deepEqual(withoutIds(await readDashboardLayout(file)), [{ name: '看板', cards: [] }], damaged);
  }
});
