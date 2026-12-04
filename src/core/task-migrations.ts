import { createHash } from 'node:crypto';
import type Database from 'better-sqlite3';
import initialTasks from './schema/0001-tasks.sql';
import organization from './schema/0002-organization.sql';
import subtasks from './schema/0003-subtasks.sql';
import recurrence from './schema/0004-recurrence.sql';
import taskNotes from './schema/0005-task-notes.sql';
import projectResources from './schema/0006-project-resources.sql';
import calendarEvents from './schema/0007-calendar-events.sql';
import scheduleIndexes from './schema/0008-schedule-indexes.sql';
import holidays from './schema/0009-holidays.sql';
import calendarEventRecurrence from './schema/0010-calendar-event-recurrence.sql';
import todayOrdering from './schema/0011-today-ordering.sql';
import environments from './schema/0012-environments.sql';
import services from './schema/0013-services.sql';
import releases from './schema/0014-releases.sql';
import gitRepositories from './schema/0015-git-repositories.sql';
import projectDirectory from './schema/0016-project-directory.sql';
import serviceBackgroundEnv from './schema/0017-service-background-env.sql';
import projectLinks from './schema/0018-project-links.sql';
import envPresets from './schema/0019-env-presets.sql';
import projectKnowledge from './schema/0020-project-knowledge.sql';
import projectDocumentVersions from './schema/0021-project-document-versions.sql';

import serviceAutoStart from './schema/0022-service-autostart.sql';

import independentServices from './schema/0023-independent-services.sql';

import serviceTunnels from './schema/0024-service-tunnels.sql';

export const taskMigrations: readonly string[] = [initialTasks, organization, subtasks, recurrence, taskNotes, projectResources, calendarEvents, scheduleIndexes, holidays, calendarEventRecurrence, todayOrdering, environments, services, releases, gitRepositories, projectDirectory, serviceBackgroundEnv, projectLinks, envPresets, projectKnowledge, projectDocumentVersions, serviceAutoStart, independentServices, serviceTunnels];
const digest = (sql: string) => createHash('sha256').update(sql).digest('hex');

/** Initial DDL, its checksum, and the version marker commit together. Never resets existing data. */
export function migrateTaskDatabase(db: Database.Database, migrations = taskMigrations): void {
  db.transaction(() => {
    const current = Number(db.pragma('user_version', { simple: true }));
    if (current > migrations.length) throw new Error('DATABASE_VERSION_TOO_NEW');
    const tables = db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all() as { name: string }[];
    if (!tables.some((table) => table.name === 'schema_migrations')) {
      if (current !== 0 || tables.length !== 0) throw new Error('DATABASE_NOT_MANAGED');
      db.exec('CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, checksum TEXT NOT NULL) STRICT');
    }
    const applied = db.prepare('SELECT version, checksum FROM schema_migrations ORDER BY version').all() as { version: number; checksum: string }[];
    if (applied.length !== current) throw new Error('DATABASE_MIGRATION_HISTORY_MISMATCH');
    for (let i = 0; i < applied.length; i++) {
      const row = applied[i]!;
      if (row.version !== i + 1 || row.checksum !== digest(migrations[i]!)) throw new Error('DATABASE_MIGRATION_CHECKSUM_MISMATCH');
    }
    const record = db.prepare('INSERT INTO schema_migrations (version, checksum) VALUES (?, ?)');
    for (let i = current; i < migrations.length; i++) {
      db.exec(migrations[i]!);
      record.run(i + 1, digest(migrations[i]!));
      db.pragma(`user_version = ${i + 1}`);
    }
  }).immediate();
}
