import Database from 'better-sqlite3';
import { clipboard, ClipboardItem, nativeImage } from 'electron';
import { wallPanelSchema, type Wall, type WallPanel, type WallPin } from '../contracts/pinboard';

const fields = 'id, created, text, preview, x, y, layer, panel';

export class Pinboard {
  private database?: Database.Database;
  constructor(private file: string) {}

  private get db() {
    if (!this.database) {
      const db = new Database(this.file);
      db.transaction(() => {
        db.exec('CREATE TABLE IF NOT EXISTS pins (id INTEGER PRIMARY KEY, created INTEGER NOT NULL, text TEXT, preview TEXT, png BLOB)');
        if (db.pragma('user_version', { simple: true }) === 0) {
          db.exec(`CREATE TABLE walls (id INTEGER PRIMARY KEY, name TEXT NOT NULL);
            INSERT INTO walls (id, name) VALUES (1, '我的便利贴');
            ALTER TABLE pins ADD COLUMN wall_id INTEGER REFERENCES walls(id);
            UPDATE pins SET wall_id = 1;
            CREATE INDEX pins_by_wall ON pins(wall_id);
            PRAGMA user_version = 1;`);
        }
        if (db.pragma('user_version', { simple: true }) === 1) {
          db.exec(`ALTER TABLE pins ADD COLUMN x REAL;
            ALTER TABLE pins ADD COLUMN y REAL;
            ALTER TABLE pins ADD COLUMN layer INTEGER NOT NULL DEFAULT 0;
            PRAGMA user_version = 2;`);
        }
        if (db.pragma('user_version', { simple: true }) === 2) {
          db.exec('ALTER TABLE pins ADD COLUMN panel TEXT; PRAGMA user_version = 3;');
        }
      })();
      this.database = db;
    }
    return this.database;
  }

  walls(): Wall[] {
    return this.db.prepare<[], Wall>('SELECT id, name FROM walls ORDER BY id').all();
  }

  createWall(name: unknown): Wall {
    if (typeof name !== 'string' || !name.trim()) throw new Error('请输入墙名称');
    const row = this.db.prepare('INSERT INTO walls (name) VALUES (?)').run(name.trim());
    return { id: Number(row.lastInsertRowid), name: name.trim() };
  }

  list(wallId: number): WallPin[] {
    return this.db.prepare<[number], Omit<WallPin, 'panel'> & { panel: string | null }>(`SELECT ${fields} FROM pins WHERE wall_id = ? ORDER BY id DESC`).all(wallId)
      .map(row => ({ ...row, panel: row.panel ? wallPanelSchema.parse(JSON.parse(row.panel)) : null }));
  }

  addText(text: unknown, wallId: number) {
    if (typeof text !== 'string' || !text.trim()) throw new Error('请输入便利贴文字');
    return this.insert(wallId, text, null, null);
  }

  addPanel(wallId: number, input: unknown): WallPin {
    return this.insert(wallId, null, null, null, wallPanelSchema.parse(input));
  }

  updatePanel(id: number, input: unknown): void {
    const panel = wallPanelSchema.parse(input);
    const row = this.db.prepare('UPDATE pins SET panel = ? WHERE id = ? AND panel IS NOT NULL').run(JSON.stringify(panel), id);
    if (!row.changes) throw new Error('找不到这张面板');
  }

  private insert(wallId: number, text: string | null, preview: string | null, png: Buffer | null, panel: WallPanel | null = null): WallPin {
    const created = Date.now();
    const row = this.db.prepare('INSERT INTO pins (wall_id, created, text, preview, png, panel) VALUES (?, ?, ?, ?, ?, ?)')
      .run(wallId, created, text, preview, png, panel ? JSON.stringify(panel) : null);
    return { id: Number(row.lastInsertRowid), created, text, preview, panel, x: null, y: null, layer: 0 };
  }

  async paste(wallId: number) {
    const items = await clipboard.read();
    for (const item of items) {
      const type = (['image/png', 'image/jpeg'] as const).find(format => item.types.includes(format));
      if (!type) continue;
      const bytes = Buffer.from(await (await item.getType(type)).arrayBuffer());
      const image = nativeImage.createFromBuffer(bytes);
      if (image.isEmpty()) throw new Error('无法读取剪贴板图片');
      const { width, height } = image.getSize();
      const scale = Math.min(1, 500 / Math.max(width, height));
      const preview = image.resize({ width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) });
      return this.insert(wallId, null, preview.toDataURL(), type === 'image/png' ? bytes : image.toPNG());
    }
    const item = items.find(entry => entry.types.includes('text/plain'));
    if (!item) return null;
    const text = await (await item.getType('text/plain')).text();
    return text.trim() ? this.addText(text, wallId) : null;
  }

  move(id: number, x: number, y: number): number {
    if (!Number.isSafeInteger(id) || !Number.isFinite(x) || !Number.isFinite(y)) throw new Error('无效的便利贴位置');
    const row = this.db.prepare<[number, number, number], { layer: number }>(
      'UPDATE pins SET x = ?, y = ?, layer = (SELECT MAX(layer) + 1 FROM pins) WHERE id = ? RETURNING layer'
    ).get(x, y, id);
    if (!row) throw new Error('找不到这张便利贴');
    return row.layer;
  }

  async copy(id: number) {
    if (!Number.isSafeInteger(id)) throw new Error('无效的便利贴');
    const pin = this.db.prepare<[number], { text: string | null; png: Buffer | null }>('SELECT text, png FROM pins WHERE id = ?').get(id);
    if (!pin) throw new Error('找不到这张便利贴');
    if (pin.text !== null) await clipboard.writeText(pin.text);
    else if (pin.png) await clipboard.write([new ClipboardItem({ 'image/png': new Blob([Uint8Array.from(pin.png)], { type: 'image/png' }) })]);
  }

  remove(id: number) {
    if (!Number.isSafeInteger(id)) throw new Error('无效的便利贴');
    this.db.prepare('DELETE FROM pins WHERE id = ?').run(id);
  }

  close() { this.database?.close(); }
}
