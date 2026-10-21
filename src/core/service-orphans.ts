// SERVICE-R28 / KTD6: a recorded run may be signalled only after its process group is proven to be ours.
// Runs are spawned detached, so the leader's PID equals the PGID.

export interface ProcessSnapshotRow { pid: number; pgid: number; started: string }
export interface RecordedRun { pid: number; pgid: number; startMarker: string }
export type RecordedRunState = 'orphaned' | 'gone' | 'reused';

/** Normalizes `ps -o lstart=` text (day-of-month is space padded) so markers compare exactly. */
export const normalizeStartMarker = (text: string): string => text.trim().replace(/\s+/g, ' ');

/** Parses `LC_ALL=C ps -A -o pid=,pgid=,lstart=`; rows that do not match are ignored. */
export function parseProcessSnapshot(output: string): ProcessSnapshotRow[] {
  const rows: ProcessSnapshotRow[] = [];
  for (const line of output.split('\n')) {
    const [, pid, pgid, started] = /^\s*(\d+)\s+(\d+)\s+(\S.*\S)\s*$/.exec(line) ?? [];
    if (pid && pgid && started) rows.push({ pid: Number(pid), pgid: Number(pgid), started: normalizeStartMarker(started) });
  }
  return rows;
}

/**
 * - Leader alive: ours only if its start time matches the record; otherwise the PID was reused.
 * - Leader gone but members remain: a non-empty group's ID cannot be reused, so the group is ours.
 * - No member left: the run has ended.
 */
export function classifyRecordedRun(run: RecordedRun, snapshot: readonly ProcessSnapshotRow[]): RecordedRunState {
  if (run.pid !== run.pgid) return 'gone';
  const leader = snapshot.find(row => row.pid === run.pgid);
  if (leader) return leader.pgid === run.pgid && leader.started === normalizeStartMarker(run.startMarker) ? 'orphaned' : 'reused';
  return snapshot.some(row => row.pgid === run.pgid) ? 'orphaned' : 'gone';
}
