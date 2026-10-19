import type Database from 'better-sqlite3';

// Disposable diagnostic tables, deliberately separate from future domain schema.
export const spikeMigrations = [
  `CREATE TABLE spike_state (
     id INTEGER PRIMARY KEY CHECK (id = 1),
     token TEXT NOT NULL,
     launches INTEGER NOT NULL CHECK (launches > 0)
   ) STRICT;
   CREATE TABLE spike_parents (
     id TEXT PRIMARY KEY, label TEXT NOT NULL UNIQUE
   ) STRICT;`,
  `CREATE TABLE spike_children (
     id TEXT PRIMARY KEY,
     parent_id TEXT NOT NULL REFERENCES spike_parents(id),
     completed INTEGER NOT NULL DEFAULT 0 CHECK (completed IN (0, 1))
   ) STRICT;`,
] as const;

/** All pending SQL plus the version bump commit or roll back together. */
export function migrate(db: Database.Database, migrations: readonly string[] = spikeMigrations): void {
  const current = Number(db.pragma('user_version', { simple: true }));
  if (current > migrations.length) throw new Error('DATABASE_VERSION_TOO_NEW');
  db.transaction(() => {
    for (let i = current; i < migrations.length; i++) {
      db.exec(migrations[i]!);
      db.pragma(`user_version = ${i + 1}`);
    }
  })();
}
