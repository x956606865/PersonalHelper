import { dialog, type BrowserWindow } from 'electron';
import { writeFile } from 'node:fs/promises';
import { z } from 'zod';

const viewportRect = z.object({ x: z.number().nonnegative(), y: z.number().nonnegative(), width: z.number().positive(), height: z.number().positive() });

export async function exportPinboardView(window: BrowserWindow, input: unknown): Promise<boolean> {
  const rect = viewportRect.parse(input);
  const zoom = window.webContents.getZoomFactor();
  const x = Math.ceil(rect.x * zoom), y = Math.ceil(rect.y * zoom);
  const width = Math.floor((rect.x + rect.width) * zoom) - x;
  const height = Math.floor((rect.y + rect.height) * zoom) - y;
  if (width < 1 || height < 1) throw new Error('墙面不可见');
  const image = await window.webContents.capturePage({ x, y, width, height });
  if (image.isEmpty()) throw new Error('无法截取墙面');
  const result = await dialog.showSaveDialog(window, {
    title: '导出当前视图', defaultPath: '便利贴墙.png', filters: [{ name: 'PNG 图片', extensions: ['png'] }],
    properties: ['showOverwriteConfirmation', 'createDirectory'],
  });
  if (result.canceled || !result.filePath) return false;
  await writeFile(result.filePath, image.toPNG());
  return true;
}
