import assert from 'node:assert/strict';
import test from 'node:test';
import Database from 'better-sqlite3';
import { migrateTaskDatabase, taskMigrations } from '../src/core/task-migrations';
import { ScheduleStore } from '../src/core/schedule-store';
import { HolidayStore } from '../src/core/holiday-store';
import type { ResourcePorts } from '../src/core/project-resource-ports';

const id = (n: number) => `96000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const date = '2026-10-19', now = `${date}T09:00:00.000Z`;

test('migration eight preserves schema-seven source data and checksums, remains writable and is idempotent', () => {
  const db = new Database(':memory:'); db.pragma('foreign_keys = ON');
  try {
    migrateTaskDatabase(db, taskMigrations.slice(0, 7));
    db.prepare('INSERT INTO projects(id,name,created_at,updated_at) VALUES(?,?,?,?)').run(id(1), '项目', now, now);
    db.prepare(`INSERT INTO tasks(id,title,due_kind,due_date,created_at,updated_at) VALUES(?,'任务','date',?,?,?)`)
      .run(id(10), date, now, now);
    db.prepare(`INSERT INTO calendar_events(id,title,markdown,time_kind,start_date,end_date,created_at,updated_at)
      VALUES(?,'日程','保留正文','all-day',?,?,?,?)`).run(id(20), date, date, now, now);
    db.prepare(`INSERT INTO milestones(id,project_id,title,target_date,created_at,updated_at) VALUES(?,?,'目标',?,?,?)`)
      .run(id(30), id(1), date, now, now);
    const history = db.prepare('SELECT * FROM schema_migrations ORDER BY version').all();
    const tables = ['tasks', 'projects', 'calendar_events', 'milestones'];
    const original = tables.map((table) => db.prepare(`SELECT * FROM ${table}`).all());
    migrateTaskDatabase(db, taskMigrations.slice(0, 8));
    assert.equal(db.pragma('user_version', { simple: true }), 8);
    assert.deepEqual(db.prepare('SELECT * FROM schema_migrations WHERE version <= 7 ORDER BY version').all(), history);
    assert.deepEqual(tables.map((table) => db.prepare(`SELECT * FROM ${table}`).all()), original);
    const migrated = db.prepare('SELECT * FROM schema_migrations ORDER BY version').all();
    migrateTaskDatabase(db, taskMigrations.slice(0, 8)); assert.deepEqual(db.prepare('SELECT * FROM schema_migrations ORDER BY version').all(), migrated);
    db.prepare('UPDATE tasks SET due_date=?,revision=revision+1 WHERE id=?').run('2026-10-20', id(10));
    assert.deepEqual(db.prepare('SELECT due_date,revision FROM tasks WHERE id=?').get(id(10)), { due_date: '2026-10-20', revision: 2 });
    assert.throws(() => migrateTaskDatabase(db, [...taskMigrations.slice(0, 7), taskMigrations[7]! + '\n-- changed']), /CHECKSUM/);
  } finally { db.close(); }
});

test('actual bounded source queries use the date, overlap and completion indexes', () => {
  const db = new Database(':memory:'); migrateTaskDatabase(db);
  try {
    const plans: string[][] = [];
    const observed = { prepare(sql: string) {
      const statement = db.prepare(sql);
      return { all(params: object) {
        plans.push((db.prepare('EXPLAIN QUERY PLAN ' + sql).all(params) as { detail: string }[]).map((row) => row.detail));
        return statement.all(params);
      }, get(...params: string[]) { return statement.get(...params); } };
    } } as Database.Database;
    const ports: ResourcePorts = { db, now: () => now,
      findProject: () => { throw new Error('Unused'); }, findTask: () => { throw new Error('Unused'); },
      read: (work) => db.transaction(work)(), transaction: () => { throw new Error('No writes'); } };
    const schedule = new ScheduleStore({ ...ports, db: observed }, new HolidayStore(ports));
    assert.equal(schedule.calendar({ startDate: date, endDate: date, timeZone: 'UTC' }).ok, true);
    for (const name of ['tasks_schedule_planned_date', 'tasks_schedule_due_date', 'tasks_schedule_planned_instant', 'tasks_schedule_due_instant'])
      assert.ok(plans[0]!.some((line) => line.includes(name)), name);
    for (const name of ['calendar_events_schedule_all_day', 'calendar_events_schedule_timed'])
      assert.ok(plans[1]!.some((line) => line.includes(name)), name);
    assert.ok(plans[2]!.some((line) => line.includes('milestones_schedule_target')));
    plans.length = 0;
    assert.equal(schedule.today({ date, timeZone: 'UTC' }).ok, true);
    assert.ok(plans[0]!.some((line) => line.includes('tasks_schedule_completed')));
  } finally { db.close(); }
});
