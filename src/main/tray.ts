import { Menu, nativeImage, Tray } from 'electron';
import { PRODUCT_NAME } from '../contracts/product';

// PLATFORM-R10 / R15: two entries only. "退出" goes through the same quit coordinator as every other entry.

/**
 * Template glyph drawn in code (black + alpha), so no image asset has to be bundled: a ring with a dot,
 * at 16 pt and @2x. Pixel byte order does not matter because only the alpha channel is non-zero.
 */
function glyph(size: number): Buffer {
  const pixels = Buffer.alloc(size * size * 4), center = (size - 1) / 2;
  const outer = size * 0.44, inner = size * 0.30, dot = size * 0.14;
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const distance = Math.hypot(x - center, y - center);
    // One pixel of anti-aliasing on every edge.
    const coverage = Math.max(
      Math.min(1, Math.max(0, outer - distance + 0.5), Math.max(0, distance - inner + 0.5)),
      Math.min(1, Math.max(0, dot - distance + 0.5)));
    pixels[(y * size + x) * 4 + 3] = Math.round(coverage * 255);
  }
  return pixels;
}

export function trayImage(): Electron.NativeImage {
  const image = nativeImage.createFromBitmap(glyph(16), { width: 16, height: 16, scaleFactor: 1 });
  image.addRepresentation({ scaleFactor: 2, width: 32, height: 32, buffer: glyph(32) });
  image.setTemplateImage(true);
  return image;
}

export function createTray(actions: { show(): void; quit(): void }): Tray {
  const tray = new Tray(trayImage());
  tray.setToolTip(PRODUCT_NAME);
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: `显示 ${PRODUCT_NAME}`, click: actions.show },
    { type: 'separator' },
    { label: '退出', click: actions.quit },
  ]));
  return tray;
}
