import Database from 'better-sqlite3';
import { clipboard, ClipboardItem, nativeImage } from 'electron';
import type { WallPin } from '../contracts/pinboard';

const fields = 'id, created, text, preview';

export class Pinboard {
  private database?: Database.Database;
  constructor(private file: string) {}

  private get db() {
    if (!this.database) {
      const db = new Database(this.file);
      db.exec('CREATE TABLE IF NOT EXISTS pins (id INTEGER PRIMARY KEY, created INTEGER NOT NULL, text TEXT, preview TEXT, png BLOB)');
      this.database = db;
    }
    return this.database;
  }

  list(): WallPin[] {
    return this.db.prepare<[], WallPin>(`SELECT ${fields} FROM pins ORDER BY id DESC`).all();
  }

  addText(text: unknown) {
    if (typeof text !== 'string' || !text.trim()) throw new Error('请输入便利贴文字');
    return this.insert(text, null, null);
  }

  private insert(text: string | null, preview: string | null, png: Buffer | null): WallPin {
    const created = Date.now();
    const row = this.db.prepare('INSERT INTO pins (created, text, preview, png) VALUES (?, ?, ?, ?)').run(created, text, preview, png);
    return { id: Number(row.lastInsertRowid), created, text, preview };
  }

  async paste() {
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
      return this.insert(null, preview.toDataURL(), type === 'image/png' ? bytes : image.toPNG());
    }
    const item = items.find(entry => entry.types.includes('text/plain'));
    if (!item) return null;
    const text = await (await item.getType('text/plain')).text();
    return text.trim() ? this.addText(text) : null;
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
