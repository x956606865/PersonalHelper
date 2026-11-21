import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { createInterface } from 'node:readline';
import { app, BrowserWindow, nativeImage, screen, type Display } from 'electron';
import { mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { ATTACHMENT_MAX_BYTES } from '../contracts/task-notes';
import { detectAttachmentMediaType } from '../core/attachment-content';
import { windowsRelease } from './windows-release';

function bounds(display: Display, open: boolean) {
  const area = display.workArea;
  const width = Math.min(area.width, open ? 284 : 32);
  const height = Math.min(area.height, open ? 314 : 72);
  const offset = Math.min(Math.round(area.height * 0.22), Math.max(0, area.height - 314));
  return { x: area.x + area.width - width, y: area.y + offset, width, height };
}

function contains(rect: Electron.Rectangle, point: Electron.Point) {
  return point.x >= rect.x && point.x < rect.x + rect.width && point.y >= rect.y && point.y < rect.y + rect.height;
}

const windowsShelfHelper = () => path.join(__dirname, 'shelf-fullscreen.exe').replace(/app\.asar(?=[\\/])/, 'app.asar.unpacked');

type MacProbe = { draggingFile(): boolean; fullscreenDisplays(): number[]; moveFile(view: Buffer, path: string): Promise<boolean> | boolean };

export class DragShelf {
  private panel?: BrowserWindow;
  private sources = new Map<string, number>();
  private directory?: string;
  private probe?: MacProbe;
  private watcher?: ChildProcess;
  private fullscreen?: Set<number>;
  private nextFullscreenCheck = 0;
  private timer?: NodeJS.Timeout;
  private displayId?: number;
  private expanded = false;
  private overDrag = false;
  private shellDrag = false;
  private afterDrop = false;
  private lastInside = 0;

  constructor(private html: string, private trustedURL: string, private register: (window: BrowserWindow) => void) {
    if (process.platform === 'darwin') {
      try { this.probe = require(path.join(__dirname, '../native/shelf-drag.node')); }
      catch (error) { console.error('暂存区全屏检测不可用', error); }
    }
  }

  enable(enabled: boolean) {
    if (enabled === !!this.timer) return;
    if (!enabled) {
      clearInterval(this.timer);
      this.timer = undefined;
      this.watcher?.kill();
      this.watcher = undefined;
      this.fullscreen = undefined;
      this.displayId = undefined;
      this.shellDrag = this.overDrag = this.afterDrop = this.expanded = false;
      this.panel?.destroy();
      return;
    }
    if (process.platform === 'win32') this.watchWindows();
    this.nextFullscreenCheck = 0;
    this.timer = setInterval(this.sample, 125);
    this.timer.unref();
    this.sample();
  }

  private watchWindows() {
    const child = spawn(windowsShelfHelper(), { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
    this.watcher = child;
    createInterface({ input: child.stdout }).on('line', line => {
      if (this.watcher !== child) return;
      const state: {displays: Electron.Point[]; dragging: boolean} = JSON.parse(line);
      this.shellDrag = state.dragging;
      this.fullscreen = new Set(state.displays.map(point => screen.getDisplayNearestPoint(screen.screenToDipPoint(point)).id));
      this.sample();
    });
    child.on('error', error => console.error('全屏检测不可用', error));
    child.on('exit', () => {
      if (this.watcher === child) { this.fullscreen = undefined; this.panel?.hide(); }
    });
  }

  private create(display: Display) {
    const window = new BrowserWindow({
      ...bounds(display, false), frame: false, show: false, transparent: true, hasShadow: false,
      title: '暂存区', skipTaskbar: true, resizable: false, movable: false, fullscreenable: false, focusable: false,
      ...(process.platform === 'darwin' ? { type: 'panel' } : {}),
      webPreferences: { preload: path.join(__dirname, '../preload/shelf.cjs'), sandbox: true,
        contextIsolation: true, nodeIntegration: false, devTools: !windowsRelease },
    });
    this.panel = window;
    this.register(window);
    window.on('closed', () => { this.panel = undefined; });
    window.setAlwaysOnTop(true, 'floating');
    if (process.platform === 'darwin') window.setVisibleOnAllWorkspaces(true, {visibleOnFullScreen: false, skipTransformProcessType: true});
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    window.webContents.on('will-navigate', (event, url) => { if (url !== this.trustedURL) event.preventDefault(); });
    void window.loadFile(this.html).then(() => this.sample()).catch(error => {
      if (!window.isDestroyed()) console.error('暂存区加载失败', error);
    });
    return window;
  }

  private sample = () => {
    if (!this.timer) return;
    const now = Date.now();
    if (this.probe && now >= this.nextFullscreenCheck) {
      this.fullscreen = new Set(this.probe.fullscreenDisplays());
      this.nextFullscreenCheck = now + 350;
    }
    const point = screen.getCursorScreenPoint();
    const display = screen.getDisplayNearestPoint(point);
    const blocked = this.fullscreen?.has(display.id) ?? (process.platform === 'win32' || process.platform === 'darwin');
    if (blocked) {
      if (this.panel?.isVisible()) this.panel.hide();
      this.displayId = undefined;
      this.overDrag = this.expanded = false;
      this.lastInside = 0;
      return;
    }
    const window = this.panel ?? this.create(display);
    const dragging = this.probe?.draggingFile() ?? this.shellDrag;
    const compact = bounds(display, false);
    const hover = contains(bounds(display, this.expanded && this.displayId === display.id), point);
    if (!dragging && !contains(compact, point)) this.afterDrop = false;
    if (hover && !this.afterDrop) this.lastInside = now;
    const open = !this.afterDrop && (hover || dragging || this.overDrag || now - this.lastInside < 180);
    if (this.displayId !== display.id || this.expanded !== open || !window.isVisible()) {
      this.expanded = open;
      this.displayId = display.id;
      window.setBounds(open ? bounds(display, true) : compact);
      if (!window.webContents.isLoadingMainFrame() && window.webContents.getURL() === this.trustedURL && !window.isVisible()) window.showInactive();
    }
  };

  gesture(window: BrowserWindow, state: unknown) {
    if (window !== this.panel) return;
    if (state === 'enter') this.overDrag = true;
    if (state === 'leave' || state === 'drop') this.overDrag = false;
    if (state === 'drop') { this.afterDrop = true; this.lastInside = 0; }
    this.sample();
  }

  async moveOriginal(window: BrowserWindow, file: string) {
    if (!statSync(file, { throwIfNoEntry: false })?.isFile()) throw new Error('原文件已移动或删除，请重新拖入');
    // A target can accept a drop before its conflict dialog has been resolved.
    // Only retire the shelf entry once the original has actually left that path.
    if (this.probe) {
      const accepted = await this.probe.moveFile(window.getNativeWindowHandle(), file);
      return accepted && !statSync(file, { throwIfNoEntry: false });
    }
    if (process.platform === 'win32') {
      return new Promise<boolean>((resolve, reject) => {
        execFile(windowsShelfHelper(), ['--move', file], { windowsHide: true }, (error, stdout) => {
          if (error) reject(new Error('无法启动文件移动，请重试'));
          else resolve(stdout.trim() === 'moved');
        });
      });
    }
    throw new Error('当前系统无法移动原件');
  }

  dragReference(window: BrowserWindow, id: number, file: string) {
    if (!statSync(file, {throwIfNoEntry:false})?.isFile()) throw new Error('原文件已移动或删除，请重新拖入');
    this.startDrag(window, id, file);
  }

  drag(window: BrowserWindow, id: number, item: { name: string; bytes: Buffer }) {
    this.directory ??= mkdtempSync(path.join(app.getPath('temp'), 'reipanel-shelf-'));
    const folder = mkdtempSync(path.join(this.directory, 'item-'));
    const file = path.join(folder, path.basename(item.name));
    writeFileSync(file, item.bytes);
    this.startDrag(window, id, file);
  }

  private startDrag(window: BrowserWindow, id: number, file: string) {
    this.sources.set(path.normalize(file), id);
    const icon = nativeImage.createFromPath(path.join(__dirname, '../renderer/logo.png')).resize({ width: 40 });
    window.webContents.startDrag({ file, icon });
  }

  source(file: string) {
    return file ? this.sources.get(path.normalize(file)) ?? null : null;
  }

  close() {
    this.enable(false);
    try { if (this.directory) rmSync(this.directory, { recursive: true, force: true }); }
    catch (error) { console.warn('暂存文件仍在使用', error); }
  }
}


// Browsers may offer an image URL instead of a file. Fetch it only on an explicit drop.
export async function readDraggedImage(input: unknown) {
  if (typeof input !== 'string' || !/^(https?:\/\/|data:image\/)/i.test(input)) throw new Error('请拖入图片文件');
  const url = new URL(input);
  const response = await fetch(url, { signal: AbortSignal.timeout(30000) });
  if (!response.ok || !response.body) throw new Error('无法读取这张图片，可以将图片文件拖入收集箱');
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > ATTACHMENT_MAX_BYTES) { await reader.cancel(); throw new Error('单张图片不能超过 100 MiB'); }
    chunks.push(value);
  }
  const bytes = Buffer.concat(chunks, size);
  const mime = detectAttachmentMediaType(bytes);
  if (!mime.startsWith('image/')) throw new Error('请拖入 PNG、JPEG、GIF 或 WebP 图片，或直接拖入文件');
  const ext = mime === 'image/jpeg' ? 'jpg' : mime.slice(6);
  const segment = url.protocol === 'data:' ? '' : path.posix.basename(url.pathname);
  let name = segment;
  try { name = decodeURIComponent(segment); } catch { /* Keep the literal file name. */ }
  name = name.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').slice(0, 128) || '图片';
  if (!/\.(png|jpe?g|gif|webp)$/i.test(name)) name += '.' + ext;
  return { name, bytes };
}
