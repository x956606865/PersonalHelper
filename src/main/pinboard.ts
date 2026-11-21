import Database from 'better-sqlite3';
import { clipboard, ClipboardItem, nativeImage } from 'electron';
import { pinScalePercent, textNoteRect, wallBackgroundPresets, wallPanelSchema, type Wall, type WallBackground, type WallPanel, type WallPin } from '../contracts/pinboard';

const fields = 'id, created, text, preview, x, y, width, height, layer, angle, scale_percent AS scalePercent, locked, panel, photo_style AS photoStyle';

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
        if (db.pragma('user_version', { simple: true }) === 3) {
          db.exec("ALTER TABLE walls ADD COLUMN background TEXT NOT NULL DEFAULT 'dots'; PRAGMA user_version = 4;");
        }
        if (db.pragma('user_version', { simple: true }) === 4) {
          db.exec("ALTER TABLE pins ADD COLUMN photo_style TEXT NOT NULL DEFAULT 'print'; PRAGMA user_version = 5;");
        }
        if (db.pragma('user_version', { simple: true }) === 5) {
          db.exec('ALTER TABLE pins ADD COLUMN angle REAL NOT NULL DEFAULT 0; PRAGMA user_version = 6;');
        }
        if (db.pragma('user_version', { simple: true }) === 6) {
          db.exec('ALTER TABLE pins ADD COLUMN locked INTEGER NOT NULL DEFAULT 0; PRAGMA user_version = 7;');
        }
        if (db.pragma('user_version', { simple: true }) === 7) {
          db.exec('ALTER TABLE pins ADD COLUMN scale_percent INTEGER NOT NULL DEFAULT 100; PRAGMA user_version = 8;');
        }
        if (db.pragma('user_version', { simple: true }) === 8) {
          db.exec('ALTER TABLE pins ADD COLUMN width INTEGER; ALTER TABLE pins ADD COLUMN height INTEGER; PRAGMA user_version = 9;');
        }
      })();
      this.database = db;
    }
    return this.database;
  }

  walls(): Wall[] {
    return this.db.prepare<[], Wall>('SELECT id, name FROM walls ORDER BY id').all();
  }

  background(id: number): WallBackground {
    const row = this.db.prepare<[number], { background: WallBackground }>('SELECT background FROM walls WHERE id = ?').get(id);
    if (!row) throw new Error('找不到这面墙');
    return row.background;
  }

  setBackground(id: number, background: unknown): void {
    if (typeof background !== 'string' || (!wallBackgroundPresets.some(preset => preset === background) &&
        !/^data:image\/webp;base64,[A-Za-z0-9+/]+=*$/.test(background))) throw new Error('无效的墙面背景');
    if (!this.db.prepare('UPDATE walls SET background = ? WHERE id = ?').run(background, id).changes) throw new Error('找不到这面墙');
  }

  createWall(name: unknown): Wall {
    if (typeof name !== 'string' || !name.trim()) throw new Error('请输入墙名称');
    const row = this.db.prepare('INSERT INTO walls (name) VALUES (?)').run(name.trim());
    return { id: Number(row.lastInsertRowid), name: name.trim() };
  }

  list(wallId: number): WallPin[] {
    return this.db.prepare<[number], Omit<WallPin, 'panel' | 'locked'> & { locked: number; panel: string | null }>(`SELECT ${fields} FROM pins WHERE wall_id = ? ORDER BY id DESC`).all(wallId)
      .map(row => ({ ...row, locked: Boolean(row.locked), panel: row.panel ? wallPanelSchema.parse(JSON.parse(row.panel)) : null }));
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

  addSticker(wallId: number, data: unknown): WallPin {
    if (typeof data !== 'string' || data.length > 2_000_000 || !data.startsWith('data:image/png;base64,'))
      throw new Error('无法读取贴纸图片');
    const png = Buffer.from(data.slice('data:image/png;base64,'.length), 'base64');
    if (nativeImage.createFromBuffer(png).isEmpty()) throw new Error('贴纸图片无效');
    return this.insert(wallId, null, data, png, null, 'sticker');
  }

  private insert(wallId: number, text: string | null, preview: string | null, png: Buffer | null, panel: WallPanel | null = null, photoStyle: WallPin['photoStyle'] = 'print'): WallPin {
    const created = Date.now();
    const tilt = 1 + Math.floor(Math.random() * 3);
    const angle = Math.random() < 0.5 ? -tilt : tilt;
    const row = this.db.prepare('INSERT INTO pins (wall_id, created, text, preview, png, panel, angle, photo_style) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(wallId, created, text, preview, png, panel ? JSON.stringify(panel) : null, angle, photoStyle);
    return { id: Number(row.lastInsertRowid), created, text, preview, panel, locked: false, angle, scalePercent: 100, photoStyle, x: null, y: null, width: null, height: null, layer: 0 };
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

  setLock(id: number, position: unknown): void {
    if (position === null) {
      if (!this.db.prepare('UPDATE pins SET locked = 0 WHERE id = ?').run(id).changes) throw new Error('找不到这张贴');
      return;
    }
    if (typeof position !== 'object' || !('x' in position) || !('y' in position) ||
        !Number.isFinite(position.x) || !Number.isFinite(position.y)) throw new Error('无效的便利贴位置');
    const result = this.db.prepare('UPDATE pins SET locked = 1, x = COALESCE(x, ?), y = COALESCE(y, ?) WHERE id = ?')
      .run(position.x, position.y, id);
    if (!result.changes) throw new Error('找不到这张贴');
  }

  resizeText(id: number, input: unknown): void {
    const { x, y, width, height } = textNoteRect.parse(input);
    const result = this.db.prepare('UPDATE pins SET x = ?, y = ?, width = ?, height = ? WHERE id = ? AND text IS NOT NULL AND locked = 0')
      .run(x, y, width, height, id);
    if (!result.changes) throw new Error('只能调整已解锁的文字贴尺寸');
  }

  setScalePercent(id: number, percent: unknown): void {
    if (typeof percent !== 'number' || !Number.isInteger(percent) || percent < pinScalePercent.min || percent > pinScalePercent.max)
      throw new Error('无效的缩放比例');
    const result = this.db.prepare('UPDATE pins SET scale_percent = ? WHERE id = ? AND locked = 0 AND panel IS NULL').run(percent, id);
    if (!result.changes) throw new Error('只能缩放已解锁的照片和文字便利贴');
  }

  setAngle(id: number, angle: unknown): void {
    if (typeof angle !== 'number' || !Number.isFinite(angle) || Math.abs(angle) > 360) throw new Error('角度应在 −360° 到 360° 之间');
    if (!this.db.prepare('UPDATE pins SET angle = ? WHERE id = ? AND locked = 0').run(angle, id).changes) throw new Error('便利贴已锁定或不存在');
  }

  setPhotoStyle(id: number, style: unknown): void {
    if (style !== 'print' && style !== 'original') throw new Error('无效的照片样式');
    if (!this.db.prepare("UPDATE pins SET photo_style = ? WHERE id = ? AND preview IS NOT NULL AND photo_style != 'sticker'").run(style, id).changes)
      throw new Error('找不到这张照片');
  }

  move(id: number, x: number, y: number): number {
    if (!Number.isSafeInteger(id) || !Number.isFinite(x) || !Number.isFinite(y)) throw new Error('无效的便利贴位置');
    const row = this.db.prepare<[number, number, number], { layer: number }>(
      'UPDATE pins SET x = ?, y = ?, layer = (SELECT MAX(layer) + 1 FROM pins) WHERE id = ? AND locked = 0 RETURNING layer'
    ).get(x, y, id);
    if (!row) throw new Error('便利贴已锁定或不存在');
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
