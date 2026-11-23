import path from 'node:path';
import { ATTACHMENT_MAX_BYTES, attachmentNameSchema } from '../contracts/task-notes';
import { detectAttachmentMediaType } from '../core/attachment-content';
import { z } from 'zod';
import Database from 'better-sqlite3';
import { clipboard, ClipboardItem, nativeImage } from 'electron';
import { inboxDestination, type InboxItem, craftSchema, craftRectSchema, photoStyles, drawingPinSchema, wallPaletteSchema, type WallPalette, collageSchema, filmSchema, type Collage, type Film, defaultStationery, stationerySchema, wallMarkSchema, stampSchema, noteFontSchema, wallLinkSchema, wallTaskRefSchema, type WallTaskRow, type WallLink, pinScalePercent, textNoteRect, taskNoteRect, wallBackgroundPresets, wallPanelSchema, type Wall, type WallBackground, type WallPanel, type WallPin } from '../contracts/pinboard';

const fields = 'file_name AS fileName, COALESCE(source_size, length(file_bytes)) AS fileSize, film_source_only AS filmSourceOnly, collage, pocket_id AS pocketId, stationery, mark_style AS markStyle, photo_stamp AS photoStamp, text_font AS textFont, id, created, text, preview, x, y, width, height, layer, angle, scale_percent AS scalePercent, locked, panel, photo_style AS photoStyle';

function stickerImage(data: unknown) {
  if (typeof data !== 'string' || data.length > 2_000_000 || !data.startsWith('data:image/png;base64,'))
    throw new Error('无法读取贴纸图片');
  const png = Buffer.from(data.slice('data:image/png;base64,'.length), 'base64');
  if (nativeImage.createFromBuffer(png).isEmpty()) throw new Error('贴纸图片无效');
  return {dataUrl: data, png};
}

export class Pinboard {
  private database?: Database.Database;
  constructor(private file: string) {}

  private get db() {
    if (!this.database) {
      const db = new Database(this.file);
      db.pragma('foreign_keys = ON');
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
        if (db.pragma('user_version', { simple: true }) === 9) {
          db.exec(`CREATE TABLE wall_task_rows (
            id INTEGER PRIMARY KEY AUTOINCREMENT, panel_id INTEGER NOT NULL REFERENCES pins(id) ON DELETE CASCADE,
            task_id TEXT NOT NULL, occurrence INTEGER NOT NULL, scheduled_date TEXT NOT NULL,
            completed_occurrence INTEGER NOT NULL, title TEXT NOT NULL,
            UNIQUE(panel_id, task_id, occurrence, scheduled_date));
            CREATE TABLE wall_task_links (
              row_id INTEGER NOT NULL REFERENCES wall_task_rows(id) ON DELETE CASCADE,
              target_id INTEGER NOT NULL REFERENCES pins(id) ON DELETE CASCADE, PRIMARY KEY(row_id, target_id));
            PRAGMA user_version = 10;`);
        }
        if (db.pragma('user_version', { simple: true }) === 10) {
          db.exec('ALTER TABLE pins ADD COLUMN text_font TEXT; PRAGMA user_version = 11;');
        }
        if (db.pragma('user_version', { simple: true }) === 11) {
          db.exec(`ALTER TABLE pins ADD COLUMN stationery TEXT; ALTER TABLE pins ADD COLUMN mark_style TEXT;
            ALTER TABLE pins ADD COLUMN photo_stamp TEXT; PRAGMA user_version = 12;`);
        }
        if (db.pragma('user_version', { simple: true }) === 12) {
          db.exec(`ALTER TABLE pins ADD COLUMN collage TEXT;
            ALTER TABLE pins ADD COLUMN film_source_only INTEGER NOT NULL DEFAULT 0;
            ALTER TABLE pins ADD COLUMN pocket_id INTEGER REFERENCES pins(id) ON DELETE SET NULL;
            CREATE TABLE cutouts (png TEXT NOT NULL UNIQUE);
            PRAGMA user_version = 13;`);
        }
        if (db.pragma('user_version', { simple: true }) === 13) {
          db.exec('ALTER TABLE pins ADD COLUMN file_name TEXT; ALTER TABLE pins ADD COLUMN file_bytes BLOB; PRAGMA user_version = 14;');
        }
        if (db.pragma('user_version', { simple: true }) === 14) {
          db.exec('ALTER TABLE walls ADD COLUMN palette TEXT; PRAGMA user_version = 15;');
        }
        if (db.pragma('user_version', { simple: true }) === 15) {
          db.exec("ALTER TABLE wall_task_links ADD COLUMN style TEXT NOT NULL DEFAULT 'curve'; PRAGMA user_version = 16;");
        }
        if (db.pragma('user_version', { simple: true }) === 16) {
          db.exec('ALTER TABLE pins ADD COLUMN source_path TEXT; ALTER TABLE pins ADD COLUMN source_size INTEGER; PRAGMA user_version = 17;');
        }
      })();
      this.database = db;
    }
    return this.database;
  }

  walls(): Wall[] {
    return this.db.prepare<[], Wall>('SELECT id, name FROM walls ORDER BY id').all();
  }

  palette(id: number): WallPalette {
    const row = this.db.prepare<[number],{palette:string|null}>('SELECT palette FROM walls WHERE id = ?').get(id);
    if (!row) throw new Error('找不到这面墙');
    return row.palette ? wallPaletteSchema.parse(JSON.parse(row.palette)) : null;
  }

  setPalette(id: number, input: unknown) {
    const colors = wallPaletteSchema.parse(input);
    if (!this.db.prepare('UPDATE walls SET palette = ? WHERE id = ?').run(colors && JSON.stringify(colors),id).changes) throw new Error('找不到这面墙');
  }

  addDrawing(wallId: number, input: unknown) {
    const {x,y,drawing} = drawingPinSchema.parse(input);
    return this.db.transaction(() => {
      const pin = this.insert(wallId,null,null,null,null,'print',null,drawing);
      this.setAngle(pin.id,0);
      return {...pin,x,y,angle:0,layer:this.move(pin.id,x,y)};
    })();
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
    return this.db.prepare<[number], Omit<WallPin, 'filmSourceOnly' | 'collage' | 'panel' | 'locked' | 'stationery' | 'photoStamp'> & { filmSourceOnly: number; collage: string | null; locked: number; panel: string | null; stationery: string | null; photoStamp: string | null }>(`SELECT ${fields} FROM pins WHERE wall_id = ? ORDER BY id DESC`).all(wallId)
      .map(row => ({ ...row, filmSourceOnly: Boolean(row.filmSourceOnly), collage: row.collage ? collageSchema.parse(JSON.parse(row.collage)) : null, stationery: row.stationery ? stationerySchema.parse(JSON.parse(row.stationery)) : defaultStationery,
        photoStamp: row.photoStamp ? stampSchema.parse(JSON.parse(row.photoStamp)) : null, locked: Boolean(row.locked), panel: row.panel ? wallPanelSchema.parse(JSON.parse(row.panel)) : null }));
  }

  originalPhoto(id: number): string {
    const row = this.db.prepare<[number], { png: Buffer }>("SELECT COALESCE(png,file_bytes) AS png FROM pins WHERE id = ? AND preview IS NOT NULL AND photo_style != 'sticker'").get(id);
    if (!row) throw new Error('找不到照片原图');
    return 'data:' + detectAttachmentMediaType(row.png) + ';base64,' + row.png.toString('base64');
  }

  rememberTasks(panelId: number, input: unknown): WallTaskRow[] {
    const tasks = wallTaskRefSchema.array().parse(input);
    if (!this.db.prepare("SELECT id FROM pins WHERE id = ? AND json_extract(panel, '$.type') = 'today-tasks'").get(panelId))
      throw new Error('找不到待办面板');
    const insert = this.db.prepare(`INSERT INTO wall_task_rows(panel_id, task_id, occurrence, scheduled_date, completed_occurrence, title)
      VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(panel_id, task_id, occurrence, scheduled_date)
      DO UPDATE SET title = excluded.title, completed_occurrence = excluded.completed_occurrence
      WHERE title <> excluded.title OR completed_occurrence <> excluded.completed_occurrence`);
    return this.db.transaction(() => {
      for (const task of tasks) insert.run(panelId, task.taskId, task.occurrence, task.scheduledDate, Number(task.completedOccurrence), task.title);
      return this.taskRows(panelId);
    })();
  }

  taskRows(panelId: number) {
    const rows = this.db.prepare<[number], Omit<WallTaskRow, 'completedOccurrence'> & { completedOccurrence: number }>(
      `SELECT id, task_id AS taskId, occurrence, scheduled_date AS scheduledDate, title, completed_occurrence AS completedOccurrence
      FROM wall_task_rows WHERE panel_id = ? ORDER BY id`).all(panelId);
    return rows.map(row => ({ ...row, completedOccurrence: Boolean(row.completedOccurrence) }));
  }

  clearRows(panelId: number, input: unknown) {
    const ids = z.array(z.number().int().positive()).parse(input);
    const remove = this.db.prepare('DELETE FROM wall_task_rows WHERE panel_id = ? AND id = ?');
    this.db.transaction(() => { for (const id of ids) remove.run(panelId, id); })();
  }

  links(wallId: number): WallLink[] {
    return this.db.prepare<[number], WallLink>(`SELECT row_id AS rowId, target_id AS targetId, style FROM wall_task_links
      JOIN pins ON pins.id = target_id WHERE wall_id = ?`).all(wallId);
  }

  connect(input: unknown) {
    const { rowId, targetId, style = 'curve' } = wallLinkSchema.parse(input);
    const valid = this.db.prepare(`SELECT 1 FROM wall_task_rows r JOIN pins p ON p.id = r.panel_id
      JOIN pins t ON t.wall_id = p.wall_id AND t.id <> p.id WHERE r.id = ? AND t.id = ?`).get(rowId, targetId);
    if (!valid) throw new Error('请选择同一面墙上的其他便利贴');
    this.db.prepare('INSERT OR IGNORE INTO wall_task_links (row_id, target_id, style) VALUES (?, ?, ?)').run(rowId, targetId, style);
  }

  setLinkStyle(input: unknown) {
    const {rowId, targetId, style} = wallLinkSchema.required().parse(input);
    const updated = this.db.prepare('UPDATE wall_task_links SET style = ? WHERE row_id = ? AND target_id = ?').run(style, rowId, targetId);
    if (!updated.changes) throw new Error('找不到这条连线');
  }

  disconnect(input: unknown) {
    const { rowId, targetId } = wallLinkSchema.parse(input);
    this.db.prepare('DELETE FROM wall_task_links WHERE row_id = ? AND target_id = ?').run(rowId, targetId);
  }

  inbox(limit: unknown) {
    const count = z.number().int().positive().parse(limit);
    const rows = this.db.prepare<[number], Omit<InboxItem, 'hasOriginal'> & {hasOriginal: number}>(`SELECT source_path IS NOT NULL AS hasOriginal, id, created, substr(text, 1, 240) AS text, preview, file_name AS fileName, COALESCE(source_size, length(file_bytes)) AS fileSize
      FROM pins WHERE wall_id IS NULL ORDER BY id DESC LIMIT ?`).all(count);
    return rows.map(row => ({ ...row, hasOriginal: Boolean(row.hasOriginal) }));
  }

  placeInbox(id: unknown, wall: unknown, position: unknown) {
    const pinId = z.number().int().positive().parse(id);
    const wallId = z.number().int().positive().parse(wall);
    const {x, y} = z.object({ x: z.number(), y: z.number() }).parse(position);
    const result = this.db.prepare(`UPDATE pins SET wall_id = ?, x = ?, y = ?, source_path = CASE WHEN file_bytes IS NULL THEN source_path END,
      layer = (SELECT COALESCE(MAX(layer), 0) + 1 FROM pins WHERE wall_id = ?)
      WHERE id = ? AND wall_id IS NULL`).run(wallId, x, y, wallId, pinId);
    if (!result.changes) throw new Error('这条素材已移出收集箱');
  }

  addInboxReference(file: string, size: number) {
    return this.db.transaction(() => {
      const pin = this.insert(null, null, null, null);
      this.db.prepare('UPDATE pins SET file_name = ?, source_path = ?, source_size = ? WHERE id = ?')
        .run(path.basename(file), file, size, pin.id);
      return pin.id;
    })();
  }

  reference(id: number, inboxOnly = false) {
    return this.db.prepare<[number, number], {name: string; path: string}>(`SELECT file_name AS name, source_path AS path
      FROM pins WHERE id = ? AND source_size IS NOT NULL AND (? = 0 OR wall_id IS NULL)`).get(id, Number(inboxOnly));
  }

  inboxOriginal(id: number) {
    return this.db.prepare<[number], {path: string}>(`SELECT source_path AS path FROM pins
      WHERE id = ? AND wall_id IS NULL AND source_path IS NOT NULL`).get(id)?.path;
  }

  inInbox(id: number) {
    return !!this.db.prepare('SELECT 1 FROM pins WHERE id = ? AND wall_id IS NULL').get(id);
  }

  inboxFile(id: number) {
    const row = this.db.prepare<[number], {name: string; bytes: Buffer}>(`SELECT
      COALESCE(file_name, CASE WHEN png IS NULL THEN '文字-' || id || '.txt' ELSE '图片-' || id || '.png' END) AS name,
      COALESCE(file_bytes, png, CAST(text AS BLOB)) AS bytes FROM pins WHERE id = ? AND wall_id IS NULL AND source_size IS NULL`).get(id);
    if (!row) throw new Error('这条素材已移出收集箱');
    return row;
  }

  discardInbox(id: unknown) {
    this.db.prepare('DELETE FROM pins WHERE id = ? AND wall_id IS NULL').run(z.number().int().positive().parse(id));
  }

  addText(text: unknown, wallId: number) {
    if (typeof text !== 'string' || !text.trim()) throw new Error('请输入便利贴文字');
    return this.insert(wallId === inboxDestination ? null : wallId, text, null, null);
  }

  addPanel(wallId: number, input: unknown): WallPin {
    return this.insert(wallId, null, null, null, wallPanelSchema.parse(input));
  }

  updatePanel(id: number, input: unknown): void {
    const panel = wallPanelSchema.parse(input);
    const row = this.db.prepare('UPDATE pins SET panel = ? WHERE id = ? AND panel IS NOT NULL').run(JSON.stringify(panel), id);
    if (!row.changes) throw new Error('找不到这张面板');
  }

  addMark(wallId: number, input: unknown) {
    const mark = wallMarkSchema.parse(input);
    return this.insert(wallId, mark.text, null, null, null, 'print', mark.style);
  }

  updateMark(id: number, input: unknown) {
    const mark = wallMarkSchema.parse(input);
    if (!this.db.prepare('UPDATE pins SET text = ?, mark_style = ? WHERE id = ? AND mark_style IS NOT NULL').run(mark.text, mark.style, id).changes)
      throw new Error('找不到这张题签或印章');
  }

  setStationery(id: number, input: unknown) {
    const style = stationerySchema.parse(input);
    const updated = this.db.prepare(`UPDATE pins SET stationery = ? WHERE id = ?
      AND (text IS NOT NULL OR (preview IS NOT NULL AND photo_style != 'sticker' AND ? = 'auto' AND ? = 'plain'))`)
      .run(JSON.stringify(style), id, style.color, style.pattern);
    if (!updated.changes) throw new Error('这张贴不支持该外观');
  }

  setPhotoStamp(id: number, input: unknown) {
    const stamp = stampSchema.nullable().parse(input);
    if (!this.db.prepare("UPDATE pins SET photo_stamp = ? WHERE id = ? AND preview IS NOT NULL AND photo_style != 'sticker'")
      .run(stamp ? JSON.stringify(stamp) : null, id).changes) throw new Error('找不到这张照片');
  }

  private checkFrames(wallId: number, film: Film) {
    const photo = this.db.prepare("SELECT 1 FROM pins WHERE wall_id = ? AND id = ? AND preview IS NOT NULL AND photo_style != 'sticker'");
    if (film.frames.length < 3 || new Set(film.frames.map(frame => frame.photoId)).size !== film.frames.length ||
      film.frames.some(frame => !photo.get(wallId, frame.photoId))) throw new Error('请选择本墙的三至五张不同照片');
  }

  addCollage(wallId: number, input: unknown) {
    const collage = collageSchema.parse(input);
    if (collage.kind === 'film') this.checkFrames(wallId, collage);
    return this.insert(wallId, null, null, null, null, 'print', null, collage);
  }

  editCraft(id: number, input: unknown) {
    const craft = craftSchema.parse(input);
    const update = this.db.prepare("UPDATE pins SET collage = ? WHERE id = ? AND json_extract(collage,'$.kind') = ?");
    if (!update.run(JSON.stringify(craft), id, craft.kind).changes) throw new Error('找不到这件拼贴');
  }

  reshapeCraft(id: number, input: unknown) {
    const {x,y,width,height,angle} = craftRectSchema.parse(input);
    const update = this.db.prepare(`UPDATE pins SET x = ?, y = ?, width = ?, height = ?, angle = ? WHERE id = ?
      AND locked = 0 AND json_extract(collage,'$.kind') IN ('backing','washi')`);
    if (!update.run(x,y,width,height,angle,id).changes) throw new Error('只能调整已解锁的底纸或胶带');
  }

  editFilm(id: number, input: unknown) {
    const film = filmSchema.parse(input);
    const row = this.db.prepare<[number], { wall_id: number }>("SELECT wall_id FROM pins WHERE id = ? AND json_extract(collage,'$.kind') = 'film'").get(id);
    if (!row) throw new Error('找不到胶片条');
    this.checkFrames(row.wall_id, film);
    this.db.transaction(() => {
      this.db.prepare('UPDATE pins SET collage = ? WHERE id = ?').run(JSON.stringify(film), id);
      this.pruneFilmSources(row.wall_id);
    })();
  }

  setPocket(id: number, input: unknown) {
    const pocketId = z.number().int().positive().nullable().parse(input);
    const result = this.db.prepare(`UPDATE pins SET pocket_id = @pocketId WHERE id = @id AND locked = 0
      AND collage IS NULL AND panel IS NULL AND (@pocketId IS NULL OR EXISTS
        (SELECT 1 FROM pins bag WHERE bag.id = @pocketId AND bag.wall_id = pins.wall_id AND json_extract(bag.collage,'$.kind') = 'pocket'))`).run({ pocketId, id });
    if (!result.changes) throw new Error('无法收纳这张贴');
  }

  addCutout(wallId: number, input: unknown) {
    const {png, collect} = z.strictObject({png: z.string(), collect: z.boolean()}).parse(input);
    return this.db.transaction(() => {
      const pin = this.addSticker(wallId, png);
      if (collect) this.collectSticker(png);
      return pin;
    })();
  }

  private collectSticker(png: string) {
    this.db.prepare('INSERT OR IGNORE INTO cutouts (png) VALUES (?)').run(png);
  }

  saveSticker(data: unknown) {
    this.collectSticker(stickerImage(data).dataUrl);
  }

  cutouts() {
    return this.db.prepare<[], {png: string}>('SELECT png FROM cutouts ORDER BY rowid DESC').all().map(row => row.png);
  }

  addSticker(wallId: number, data: unknown): WallPin {
    const {dataUrl, png} = stickerImage(data);
    return this.insert(wallId, null, dataUrl, png, null, 'sticker');
  }

  private insert(wallId: number | null, text: string | null, preview: string | null, png: Buffer | null, panel: WallPanel | null = null, photoStyle: WallPin['photoStyle'] = 'print', markStyle: WallPin['markStyle'] = null, collage: Collage | null = null): WallPin {
    const created = Date.now();
    const tilt = 1 + Math.floor(Math.random() * 3);
    const angle = Math.random() < 0.5 ? -tilt : tilt;
    const row = this.db.prepare('INSERT INTO pins (wall_id, created, text, preview, png, panel, angle, photo_style, mark_style, collage) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(wallId, created, text, preview, png, panel ? JSON.stringify(panel) : null, angle, photoStyle, markStyle, collage && JSON.stringify(collage));
    return { fileName: null, fileSize: null, filmSourceOnly: false, collage, pocketId: null, id: Number(row.lastInsertRowid), created, text, markStyle, stationery: defaultStationery, photoStamp: null, textFont: null, preview, panel, locked: false, angle, scalePercent: 100, photoStyle, x: null, y: null, width: null, height: null, layer: 0 };
  }

  addFile(wallId: number, name: unknown, bytes: Buffer, position: unknown, original: string | null = null): WallPin {
    const fileName = attachmentNameSchema.parse(name);
    if (/[\\:\x00-\x1f]/.test(fileName) || fileName === '.' || fileName === '..') throw new Error('文件名不可用');
    if (bytes.length > ATTACHMENT_MAX_BYTES) throw new Error('单个文件不能超过 100 MiB');
    const point = z.object({x:z.number(), y:z.number()}).nullable().parse(position);
    const image = detectAttachmentMediaType(bytes).startsWith('image/') ? nativeImage.createFromBuffer(bytes) : null;
    const preview = image && !image.isEmpty() ? this.thumbnail(image) : null;
    return this.db.transaction(() => {
      const pin = this.insert(wallId === inboxDestination ? null : wallId, null, preview, null);
      this.db.prepare('UPDATE pins SET file_name = ?, file_bytes = ?, source_path = ? WHERE id = ?').run(fileName,bytes,original,pin.id);
      const layer = point ? this.move(pin.id,point.x,point.y) : pin.layer;
      return {...pin, ...point, layer, fileName, fileSize:bytes.length};
    })();
  }

  fileContent(id: number) {
    const row = this.db.prepare<[number],{name:string; bytes:Buffer}>('SELECT file_name AS name, file_bytes AS bytes FROM pins WHERE id = ? AND file_bytes IS NOT NULL').get(id);
    if (!row) throw new Error('找不到文件');
    return row;
  }

  private thumbnail(image: Electron.NativeImage) {
    const { width, height } = image.getSize();
    const scale = Math.min(1, 500 / Math.max(width, height));
    return image.resize({ width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) }).toDataURL();
  }

  addPhoto(wallId: number, bytes: Buffer, type: string) {
    const image = nativeImage.createFromBuffer(bytes);
    if (image.isEmpty()) throw new Error('无法读取剪贴板图片');
    return this.insert(wallId === inboxDestination ? null : wallId, null, this.thumbnail(image), type === 'image/png' ? bytes : image.toPNG());
  }

  async paste(wallId: number) {
    const items = await clipboard.read();
    for (const item of items) {
      const type = (['image/png', 'image/jpeg'] as const).find(format => item.types.includes(format));
      if (!type) continue;
      const bytes = Buffer.from(await (await item.getType(type)).arrayBuffer());
      return this.addPhoto(wallId, bytes, type);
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

  resizeTaskPanel(id: number, input: unknown): void {
    const rect = taskNoteRect.nullable().parse(input);
    const result = this.db.prepare(`UPDATE pins SET x = COALESCE(?, x), y = COALESCE(?, y),
      width = COALESCE(?, width), height = ? WHERE id = ? AND locked = 0 AND json_extract(panel, '$.type') = 'today-tasks'`)
      .run(rect?.x ?? null, rect?.y ?? null, rect?.width ?? null, rect?.height ?? null, id);
    if (!result.changes) throw new Error('只能调整已解锁的待办贴尺寸');
  }

  resizeText(id: number, input: unknown): void {
    const { x, y, width, height } = textNoteRect.parse(input);
    const result = this.db.prepare('UPDATE pins SET x = ?, y = ?, width = ?, height = ? WHERE id = ? AND text IS NOT NULL AND mark_style IS NULL AND locked = 0')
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

  setTextFont(id: number, input: unknown) {
    const font = noteFontSchema.nullable().parse(input);
    if (!this.db.prepare('UPDATE pins SET text_font = ? WHERE id = ? AND text IS NOT NULL').run(font, id).changes)
      throw new Error('找不到这张文字贴');
  }

  setPhotoStyle(id: number, style: unknown): void {
    const value = z.enum(photoStyles).parse(style);
    if (!this.db.prepare("UPDATE pins SET photo_style = ? WHERE id = ? AND preview IS NOT NULL AND photo_style != 'sticker'").run(value, id).changes)
      throw new Error('找不到这张照片');
  }

  move(id: number, x: number, y: number, wallId: number | null = null): number {
    if (!Number.isSafeInteger(id) || !Number.isFinite(x) || !Number.isFinite(y)) throw new Error('无效的便利贴位置');
    const row = this.db.prepare<[number, number, number, number | null, number | null], { layer: number }>(
      'UPDATE pins SET x = ?, y = ?, layer = (SELECT MAX(layer) + 1 FROM pins) WHERE id = ? AND locked = 0 AND (? IS NULL OR wall_id = ?) RETURNING layer'
    ).get(x, y, id, wallId, wallId);
    if (!row) throw new Error('便利贴已锁定或不存在');
    return row.layer;
  }

  content(id: number) {
    if (!Number.isSafeInteger(id)) throw new Error('无效的便利贴');
    const pin = this.db.prepare<[number], { text: string | null; png: Buffer | null }>('SELECT text, COALESCE(png, CASE WHEN preview IS NOT NULL THEN file_bytes END) AS png FROM pins WHERE id = ?').get(id);
    if (!pin) throw new Error('找不到这张便利贴');
    if (pin.png && detectAttachmentMediaType(pin.png) !== 'image/png') pin.png = nativeImage.createFromBuffer(pin.png).toPNG();
    return pin;
  }

  async copy(id: number) {
    const pin = this.content(id);
    if (pin.text !== null) await clipboard.writeText(pin.text);
    else if (pin.png) await clipboard.write([new ClipboardItem({ 'image/png': new Blob([Uint8Array.from(pin.png)], { type: 'image/png' }) })]);
  }

  remove(id: number) {
    if (!Number.isSafeInteger(id)) throw new Error('无效的便利贴');
    this.db.transaction(() => {
      const pin = this.db.prepare<[number], {wall_id: number}>('SELECT wall_id FROM pins WHERE id = ?').get(id);
      if (!pin) return;
      const used = this.db.prepare(`SELECT 1 FROM pins AS film, json_each(film.collage, '$.frames') AS frame
        WHERE film.wall_id = ? AND json_extract(frame.value,'$.photoId') = ? LIMIT 1`).get(pin.wall_id, id);
      if (used) {
        // A film still owns the image. Remove the wall item and its connections, keeping its original for the frames.
        this.db.prepare('DELETE FROM wall_task_links WHERE target_id = ?').run(id);
        this.db.prepare('UPDATE pins SET film_source_only = 1, pocket_id = NULL WHERE id = ?').run(id);
      } else {
        this.db.prepare('DELETE FROM pins WHERE id = ?').run(id);
      }
      this.pruneFilmSources(pin.wall_id);
    })();
  }

  private pruneFilmSources(wallId: number) {
    this.db.prepare(`DELETE FROM pins WHERE wall_id = ? AND film_source_only = 1 AND id NOT IN (
      SELECT json_extract(frame.value,'$.photoId') FROM pins AS film, json_each(film.collage,'$.frames') AS frame WHERE film.wall_id = ?
    )`).run(wallId, wallId);
  }

  close() { this.database?.close(); }
}
