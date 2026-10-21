import assert from 'node:assert/strict';
import test from 'node:test';
import { classifyRecordedRun, normalizeStartMarker, parseProcessSnapshot } from '../src/core/service-orphans';

const started = 'Tue Oct  7 10:58:00 2026';
const output = [
  '    1     1 Mon Oct  6 08:00:00 2026',
  '  500   500 Tue Oct  7 10:58:00 2026',
  '  501   500 Tue Oct  7 10:58:01 2026',
  '  700   650 Tue Oct  7 11:00:00 2026',
  'garbage line',
  '',
].join('\n');

test('ps output is parsed with normalized start markers', () => {
  const rows = parseProcessSnapshot(output);
  assert.equal(rows.length, 4);
  assert.deepEqual(rows[1], { pid: 500, pgid: 500, started: 'Tue Oct 7 10:58:00 2026' });
  assert.equal(normalizeStartMarker(started), 'Tue Oct 7 10:58:00 2026');
});

test('a recorded run is ours only when the leader start time matches or the leaderless group still has members', () => {
  const rows = parseProcessSnapshot(output);
  assert.equal(classifyRecordedRun({ pid: 500, pgid: 500, startMarker: started }, rows), 'orphaned');
  assert.equal(classifyRecordedRun({ pid: 500, pgid: 500, startMarker: 'Mon Oct  6 09:00:00 2026' }, rows), 'reused');
  // Leader 650 exited, but member 700 keeps the group alive.
  assert.equal(classifyRecordedRun({ pid: 650, pgid: 650, startMarker: started }, rows), 'orphaned');
  assert.equal(classifyRecordedRun({ pid: 800, pgid: 800, startMarker: started }, rows), 'gone');
  // Records that were not spawned as group leaders are never trusted.
  assert.equal(classifyRecordedRun({ pid: 501, pgid: 500, startMarker: started }, rows), 'gone');
});
