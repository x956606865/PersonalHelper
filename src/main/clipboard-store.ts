import Database from 'better-sqlite3';
import { randomUUID } from 'node:crypto';
import type { ClipboardEntry, ClipboardPage, ClipKind, HistoryQuery } from '../contracts/shared-clipboard';

export type Clip = { kind: ClipKind; bytes: Buffer };

const retention = 30 * 24 * 60 * 60 * 1000;

export class ClipboardStore {
  private readonly db: Database.Database;
  readonly deviceId: string;

  constructor(file: string, private now = Date.now) {
    this.db = new Database(file);
    this.db.exec(`CREATE TABLE IF NOT EXISTS settings (id INTEGER PRIMARY KEY CHECK(id = 1), device_id TEXT NOT NULL, auto INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS observation (id INTEGER PRIMARY KEY CHECK(id = 1), digest TEXT);
      CREATE TABLE IF NOT EXISTS entries (id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, bytes BLOB NOT NULL,
        preview TEXT NOT NULL, device TEXT NOT NULL, local INTEGER NOT NULL, created INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS entries_created ON entries(created);`);
    this.prune();
    this.db.prepare('INSERT OR IGNORE INTO settings(id,device_id) VALUES (1,?)').run(randomUUID());
    this.deviceId = this.db.prepare<[], {device_id: string}>('SELECT device_id FROM settings').get()!.device_id;
  }

  get auto() { return this.db.prepare<[], number>('SELECT auto FROM settings').pluck().get() === 1; }
  setAuto(value: boolean) { this.db.prepare('UPDATE settings SET auto=?').run(Number(value)); }

  get digest(): string | null {
    return this.db.prepare<[], string>('SELECT digest FROM observation WHERE id=1').pluck().get() ?? null;
  }
  observe(digest: string | null) {
    this.db.prepare('INSERT OR REPLACE INTO observation(id,digest) VALUES (1,?)').run(digest);
  }

  add(clip: Clip, preview: string, device: string, local: boolean, digest: string) {
    this.db.transaction(() => {
      this.observe(digest);
      this.db.prepare('INSERT INTO entries(kind,bytes,preview,device,local,created) VALUES (?,?,?,?,?,?)')
        .run(clip.kind, clip.bytes, preview, device, Number(local), this.now());
    })();
  }

  prune() {
    return this.db.prepare('DELETE FROM entries WHERE created < ?').run(this.now() - retention).changes;
  }

  list(input: number | HistoryQuery): ClipboardPage {
    const { limit, before, kind, search } = typeof input === 'number' ? {limit: input} : input;
    const conditions = ['created >= ?'];
    const params: (string | number)[] = [this.now() - retention];
    if (before) { conditions.push('id < ?'); params.push(before); }
    if (kind) { conditions.push('kind = ?'); params.push(kind); }
    const keyword = search?.trim();
    if (keyword) {
      conditions.push("(instr(lower(device), lower(?)) > 0 OR (kind = 'text' AND instr(lower(CAST(bytes AS TEXT)), lower(?)) > 0))");
      params.push(keyword, keyword);
    }
    const rows = this.db.prepare<(string | number)[], Omit<ClipboardEntry,'local'> & {local:number}>(
      `SELECT id,kind,preview,device,local,created FROM entries WHERE ${conditions.join(' AND ')} ORDER BY id DESC LIMIT ?`
    ).all(...params, limit + 1);
    return { entries: rows.slice(0,limit).map(row => ({ ...row, local: Boolean(row.local) })), more: rows.length > limit };
  }
  get(id: number): Clip {
    const row = this.db.prepare<[number,number], Clip>('SELECT kind,bytes FROM entries WHERE id=? AND created>=?').get(id, this.now() - retention);
    if (!row) throw new Error('这条剪贴记录已移除或过期');
    return row;
  }
  remove(id: number) { this.db.prepare('DELETE FROM entries WHERE id=?').run(id); }
  clear() { this.db.exec('DELETE FROM entries'); }
  close() { this.db.close(); }
}
