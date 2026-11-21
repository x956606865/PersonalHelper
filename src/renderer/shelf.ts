import { collectDrop } from './pages/shelf-drop';
import { shelfDescription } from './pages/shelf-size';
import type { ShelfDragMode } from '../contracts/shelf';
import type { InboxItem } from '../contracts/pinboard';
import './shelf.css';

const surface = document.querySelector<HTMLElement>('.edge-shelf')!;
const list = surface.querySelector('ul')!;
const more = surface.querySelector<HTMLButtonElement>('.more')!;
const hint = surface.querySelector<HTMLElement>('.drop-hint')!;
const open = matchMedia('(min-width:61px)');
const bridge = window.shelfDrop;
let limit = 20;
let request = 0;
let leaveTimer: ReturnType<typeof setTimeout>;

let mode: ShelfDragMode = 'copy';
const controls = surface.querySelectorAll<HTMLButtonElement>('.drag-mode button');
function selectMode(next: ShelfDragMode) {
  mode = next;
  controls.forEach(button => button.setAttribute('aria-pressed', String(button.dataset.mode === next)));
  void refresh();
}
controls.forEach(button => { button.onclick = () => selectMode(button.dataset.mode === 'move' ? 'move' : 'copy'); });

function row(item: InboxItem) {
  const li = document.createElement('li');
  li.draggable = mode === 'copy' || item.hasOriginal;
  const thumb = document.createElement('div');
  thumb.className = 'thumb';
  if (item.preview) {
    const img = new Image(); img.src = item.preview; img.draggable = false; img.alt = ''; thumb.append(img);
  } else thumb.textContent = item.fileName?.split('.').pop()?.slice(0, 4).toUpperCase() || 'TXT';
  const meta = document.createElement('div'); meta.className = 'meta';
  const title = document.createElement('b'); title.textContent = item.fileName || item.text || '图片'; title.title = title.textContent;
  const detail = document.createElement('small');
  detail.textContent = item.fileSize != null ? shelfDescription(item.fileSize) : item.preview ? '图片' : '文字';
  if (!li.draggable) detail.textContent = '仅可复制拖出';
  meta.append(title, detail);
  const remove = document.createElement('button'); remove.textContent = '×'; remove.title = '从暂存区移除';
  remove.onclick = () => { void bridge.remove(item.id).catch(report); };
  li.append(thumb, meta, remove);
  li.ondragstart = event => {
    event.preventDefault();
    if (!li.draggable) return;
    const operation = mode;
    if (operation === 'move') selectMode('copy');
    void bridge.drag(item.id, operation).catch(report);
  };
  return li;
}

function report(err: unknown) {
  hint.textContent = err instanceof Error ? err.message : '操作失败，请重试';
}

async function refresh() {
  const current = ++request;
  if (!open.matches || document.hidden) { list.replaceChildren(); return; }
  try {
    const items = await bridge.list(limit + 1);
    if (request !== current) return;
    list.replaceChildren(...items.slice(0, limit).map(row)); more.hidden = items.length <= limit;
  } catch (err) { report(err); }
}
open.addEventListener('change', refresh);
document.addEventListener('visibilitychange', refresh);
bridge.subscribe(refresh);
more.onclick = () => { limit += 20; void refresh(); };
void refresh();

function highlight(over: boolean) {
  surface.dataset.over = String(over);
  hint.textContent = over ? '松开暂存' : '拖入图片或文件';
}
function enter(event: DragEvent) {
  const data = event.dataTransfer;
  if (!data || !data.types.some(type => ['Files','DownloadURL','text/uri-list'].includes(type))) return;
  event.preventDefault(); data.dropEffect = 'copy';
  clearTimeout(leaveTimer);
  if (surface.dataset.over !== 'true') { highlight(true); void bridge.gesture('enter'); }
}
surface.addEventListener('dragenter', enter);
surface.addEventListener('dragover', enter);
surface.addEventListener('dragleave', event => {
  if (event.relatedTarget instanceof Node && surface.contains(event.relatedTarget)) return;
  clearTimeout(leaveTimer);
  leaveTimer = setTimeout(() => { highlight(false); void bridge.gesture('leave'); }, 80);
});
surface.addEventListener('drop', event => {
  event.preventDefault();
  if (!event.dataTransfer) return;
  clearTimeout(leaveTimer); highlight(false); void bridge.gesture('drop');
  void collectDrop(event.dataTransfer, bridge.save, bridge.image)
    .catch(err => bridge.failed(err instanceof Error ? err.message : '文件暂存失败'));
});
