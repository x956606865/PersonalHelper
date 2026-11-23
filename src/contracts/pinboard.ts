import { z } from 'zod';
import { taskIdSchema } from './result';
import { watchedPortsSchema } from './local-tools';

export const noteFontPresets = ['book', 'sans', 'mono'] as const;
export const noteFontSchema = z.union([z.enum(noteFontPresets), z.templateLiteral(['local:', z.string().min(1).max(128)])]);
export type NoteFont = z.infer<typeof noteFontSchema>;

export const taskFontParts = ['title', 'count', 'input', 'task', 'detail'] as const;
export const taskFontSize = { min: 10, max: 32 } as const;
const taskPartFont = z.strictObject({
  family: noteFontSchema.optional(),
  size: z.number().int().min(taskFontSize.min).max(taskFontSize.max).optional(),
});
const taskTypographySchema = z.partialRecord(z.enum(taskFontParts), taskPartFont);
export type TaskTypography = z.infer<typeof taskTypographySchema>;

export const wallPanelSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('today-tasks'), typography: taskTypographySchema.optional() }),
  z.strictObject({ type: z.literal('project-git'), projectId: taskIdSchema }),
  z.strictObject({ type: z.literal('ports'), ports: watchedPortsSchema }),
]);
export type WallPanel = z.infer<typeof wallPanelSchema>;

export type PinPosition = { x: number; y: number };
export const photoStyles = ['print','original','corners','postage','sketch'] as const;
export type PhotoStyle = typeof photoStyles[number];
export type ViewRect = PinPosition & { width: number; height: number };
export const textNoteLimits = { minWidth: 176, minHeight: 120, maxSize: 2048 } as const;
export const textNoteRect = z.object({
  x: z.number(), y: z.number(),
  width: z.number().int().min(textNoteLimits.minWidth).max(textNoteLimits.maxSize),
  height: z.number().int().min(textNoteLimits.minHeight).max(textNoteLimits.maxSize),
});
export const taskNoteMinHeight = 148;
export const taskNoteRect = textNoteRect.extend({ height: z.number().int().min(taskNoteMinHeight).max(textNoteLimits.maxSize) });
export const pinScalePercent = { min: 25, max: 300 } as const;
export const hexColor = z.string().regex(/^#[0-9a-f]{6}$/i);
const frameSchema = z.strictObject({ photoId: z.number().int().positive(), x: z.number().min(0).max(100), y: z.number().min(0).max(100), zoom: z.number().min(1).max(3) });
export const filmSchema = z.strictObject({ kind: z.literal('film'), direction: z.enum(['horizontal','vertical']), frames: z.array(frameSchema).max(5) });
export type Film = z.infer<typeof filmSchema>;
export const wallPaletteSchema = z.array(hexColor).min(1).max(5).nullable();
export type WallPalette = z.infer<typeof wallPaletteSchema>;
const strokeSchema = z.strictObject({ brush:z.enum(['pencil','marker','crayon']), width:z.number().min(1).max(48).optional(), color:hexColor, points:z.array(z.tuple([z.number(),z.number()])).min(1) });
export const drawingSchema = z.strictObject({kind:z.literal('drawing'), width:z.number().positive(), height:z.number().positive(), strokes:z.array(strokeSchema).min(1)});
export type Drawing = z.infer<typeof drawingSchema>;
export const drawingPinSchema = z.strictObject({x:z.number(), y:z.number(), drawing:drawingSchema});
const backingSchema = z.strictObject({ kind: z.literal('backing'), material: z.enum(['vellum','gingham','fiber']), color: hexColor, overlay: z.boolean() });
const washiSchema = z.strictObject({ kind: z.literal('washi'), material: z.enum(['stripe','sprig','gingham']), color: hexColor });
export const craftSchema = z.discriminatedUnion('kind', [backingSchema, washiSchema]);
export type Craft = z.infer<typeof craftSchema>;
export const craftRectSchema = z.strictObject({ x: z.number(), y: z.number(), width: z.number().int().min(32).max(2048),
  height: z.number().int().min(12).max(2048), angle: z.number().min(-360).max(360) });
export type CraftRect = z.infer<typeof craftRectSchema>;
export const collageSchema = z.discriminatedUnion('kind', [backingSchema, washiSchema, drawingSchema, filmSchema, z.strictObject({ kind: z.literal('pocket') }),
  z.strictObject({ kind: z.literal('palette'), colors: z.array(hexColor).min(1).max(5) })]);
export type Collage = z.infer<typeof collageSchema>;
export const printFinishes = ['original','matte','silver','risograph'] as const;
export type PrintFinish = typeof printFinishes[number];
export const stationerySchema = z.strictObject({
  color: z.enum(['auto', 'cream', 'blue', 'sage', 'rose']),
  finish: z.enum(printFinishes).optional(),
  edge: z.enum(['straight','punched','torn']).optional(), stacked: z.boolean().optional(),
  paperColor: hexColor.optional(), tapeColor: hexColor.optional(), inkColor: hexColor.optional(),
  pattern: z.enum(['plain', 'ruled', 'grid']),
  tape: z.enum(['auto', 'frost', 'check', 'stripe']),
});
export type Stationery = z.infer<typeof stationerySchema>;
export const defaultStationery: Stationery = { color: 'auto', pattern: 'plain', tape: 'auto' };
const shortText = z.string().trim().min(1).max(48).regex(/^[^\r\n]+$/);
const dateStampSchema = z.strictObject({ style: z.literal('date'), text: z.iso.date() });
const phraseStampSchema = z.strictObject({ style: z.literal('phrase'), text: shortText });
export const stampSchema = z.discriminatedUnion('style', [dateStampSchema, phraseStampSchema]);
export type Stamp = z.infer<typeof stampSchema>;
export const wallMarkSchema = z.discriminatedUnion('style', [
  z.strictObject({ style: z.enum(['torn', 'embossed']), text: shortText }), dateStampSchema, phraseStampSchema,
]);
export type WallMark = z.infer<typeof wallMarkSchema>;
export type WallPin = { fileName: string | null; fileSize: number | null; filmSourceOnly: boolean; collage: Collage | null; pocketId: number | null; stationery: Stationery; markStyle: WallMark['style'] | null; photoStamp: Stamp | null; textFont: NoteFont | null; width: number | null; height: number | null; scalePercent: number; locked: boolean; angle: number; photoStyle: PhotoStyle | 'sticker'; x: number | null; y: number | null; layer: number; panel: WallPanel | null; id: number; created: number; text: string | null; preview: string | null };

export const wallBackgroundPresets = ['dots', 'felt', 'felt-yellow'] as const;
export type WallBackgroundPreset = typeof wallBackgroundPresets[number];
export type WallBackground = WallBackgroundPreset | `data:image/webp;base64,${string}`;
export type Wall = { id: number; name: string };

export const wallTaskRefSchema = z.strictObject({
  taskId: taskIdSchema, occurrence: z.number().int().min(-1), scheduledDate: z.string(),
  completedOccurrence: z.boolean(), title: z.string().max(1000),
});
export type WallTaskRef = z.infer<typeof wallTaskRefSchema>;
export type WallTaskRow = WallTaskRef & { id: number };
export const threadStyles = ['curve','cotton'] as const;
export const wallLinkSchema = z.strictObject({ rowId: z.number().int().positive(), targetId: z.number().int().positive(), style: z.enum(threadStyles).optional() });
export type WallLink = z.infer<typeof wallLinkSchema>;

export const wallContentChanged = 'pinboard:content-changed';

// Clipboard operations use this destination for pins that do not yet belong to a wall.
export const inboxDestination = 0;
export type InboxItem = Pick<WallPin, 'id' | 'created' | 'text' | 'preview' | 'fileName' | 'fileSize'> & { hasOriginal: boolean };
export interface PinboardClient {
  inbox(limit: number): Promise<InboxItem[]>;
  placeInbox(id: number, wallId: number, position: PinPosition): Promise<void>;
  discardInbox(id: number): Promise<void>;
  editCraft(id: number, craft: Craft): Promise<void>;
  reshapeCraft(id: number, rect: CraftRect): Promise<void>;
  setLinkStyle(link: WallLink): Promise<void>;
  palette(wallId: number): Promise<WallPalette>;
  setPalette(wallId: number, palette: WallPalette): Promise<void>;
  addDrawing(wallId: number, input: z.infer<typeof drawingPinSchema>): Promise<WallPin>;
  addFile(wallId: number, name: string, bytes: ArrayBuffer, position: PinPosition | null): Promise<WallPin>;
  saveFile(id: number, name: string): Promise<boolean>;
  subscribe(listener: (wallId: number) => void): () => void;
  addCollage(wallId: number, collage: Collage): Promise<WallPin>;
  editFilm(id: number, film: Film): Promise<void>;
  setPocket(id: number, pocketId: number | null): Promise<void>;
  addCutout(wallId: number, data: { png: string; collect: boolean }): Promise<WallPin>;
  saveSticker(png: string): Promise<void>;
  cutouts(): Promise<string[]>;
  originalPhoto(id: number): Promise<string>;
  rememberTasks(panelId: number, tasks: WallTaskRef[]): Promise<WallTaskRow[]>;
  clearRows(panelId: number, ids: number[]): Promise<void>;
  links(wallId: number): Promise<WallLink[]>;
  connect(link: WallLink): Promise<void>;
  disconnect(link: WallLink): Promise<void>;
  exportView(rect: ViewRect): Promise<boolean>;
  addMark(wallId: number, mark: WallMark): Promise<WallPin>;
  updateMark(id: number, mark: WallMark): Promise<void>;
  setStationery(id: number, style: Stationery): Promise<void>;
  setPhotoStamp(id: number, stamp: Stamp | null): Promise<void>;
  addSticker(wallId: number, png: string): Promise<WallPin>;
  walls(): Promise<Wall[]>;
  background(wallId: number): Promise<WallBackground>;
  setBackground(wallId: number, background: WallBackground): Promise<void>;
  createWall(name: string): Promise<Wall>;
  list(wallId?: number): Promise<WallPin[]>;
  addText(text: string, wallId?: number): Promise<WallPin>;
  addPanel(wallId: number, panel: WallPanel): Promise<WallPin>;
  updatePanel(id: number, panel: WallPanel): Promise<void>;
  paste(wallId?: number): Promise<WallPin | null>;
  /** A canvas position locks the pin in place. Passing null unlocks it. */
  setLock(id: number, position: PinPosition | null): Promise<void>;
  setTextFont(id: number, font: NoteFont | null): Promise<void>;
  resizeTaskPanel(id: number, rect: ViewRect | null): Promise<void>;
  resizeText(id: number, rect: ViewRect): Promise<void>;
  setScalePercent(id: number, percent: number): Promise<void>;
  setAngle(id: number, angle: number): Promise<void>;
  setPhotoStyle(id: number, style: PhotoStyle): Promise<void>;
  move(id: number, position: PinPosition): Promise<number>;
  copy(id: number): Promise<void>;
  remove(id: number): Promise<void>;
}

export const pinboardChannels = {
  inbox: 'pinboard:inbox', placeInbox: 'pinboard:inbox-place', discardInbox: 'pinboard:inbox-discard',
  editCraft: 'pinboard:edit-craft', reshapeCraft: 'pinboard:reshape-craft', setLinkStyle: 'pinboard:set-link-style',
  palette:'pinboard:palette', setPalette:'pinboard:set-palette', addDrawing:'pinboard:add-drawing',
  addFile: 'pinboard:add-file', saveFile: 'pinboard:save-file',
  addCollage: 'pinboard:add-collage', editFilm: 'pinboard:edit-film', setPocket: 'pinboard:set-pocket',
  addCutout: 'pinboard:add-cutout', cutouts: 'pinboard:cutouts', saveSticker: 'pinboard:save-sticker',
  originalPhoto: 'pinboard:original-photo', rememberTasks: 'pinboard:remember-tasks', clearRows: 'pinboard:clear-rows',
  links: 'pinboard:links', connect: 'pinboard:connect', disconnect: 'pinboard:disconnect',
  addMark: 'pinboard:add-mark', updateMark: 'pinboard:update-mark', setStationery: 'pinboard:set-stationery', setPhotoStamp: 'pinboard:set-photo-stamp',
  exportView: 'pinboard:export-view', addSticker: 'pinboard:add-sticker',
  background: 'pinboard:background', setBackground: 'pinboard:set-background',
  walls: 'pinboard:walls', createWall: 'pinboard:create-wall',
  list: 'pinboard:list', addText: 'pinboard:add-text', paste: 'pinboard:paste',
  addPanel: 'pinboard:add-panel', updatePanel: 'pinboard:update-panel',
  setTextFont: 'pinboard:set-text-font', resizeText: 'pinboard:resize-text', resizeTaskPanel: 'pinboard:resize-task-panel', setScalePercent: 'pinboard:set-scale-percent', setLock: 'pinboard:set-lock', setAngle: 'pinboard:set-angle', setPhotoStyle: 'pinboard:set-photo-style', move: 'pinboard:move', copy: 'pinboard:copy', remove: 'pinboard:remove',
} as const;
