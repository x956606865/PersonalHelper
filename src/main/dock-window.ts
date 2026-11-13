import { BrowserWindow, screen } from 'electron';
import { PRODUCT_NAME } from '../contracts/product';
import { DOCK_WINDOW_ARGUMENT } from '../contracts/dock';

/** Width of the expanded card plus the marker column; the window never resizes, the renderer animates inside it. */
export const DOCK_WIDTH = 360;

/**
 * PROJECT-R36: one transparent, non-activating panel along the right edge of the primary display's work area
 * (which already excludes the menu bar and the system Dock). Loads the same page as the main window so
 * `verifySender` and the change broadcasts treat it like any trusted window.
 */
function dockBounds(): Electron.Rectangle {
  const { workArea } = screen.getPrimaryDisplay();
  return { x: workArea.x + workArea.width - DOCK_WIDTH, y: workArea.y, width: DOCK_WIDTH, height: workArea.height };
}

/** PROJECT-R36: re-snaps to the primary display after displays are plugged, unplugged or rearranged, or the system Dock moves. */
export function followPrimaryDisplay(window: () => BrowserWindow | undefined): void {
  const place = () => { const current = window(); if (current && !current.isDestroyed()) current.setBounds(dockBounds()); };
  screen.on('display-added', place);
  screen.on('display-removed', place);
  screen.on('display-metrics-changed', place);
}

export function createDockWindow(options: { preload: string; trustedURL: string }): BrowserWindow {
  const window = new BrowserWindow({
    ...dockBounds(),
    frame: false, transparent: true, backgroundColor: '#00000000', hasShadow: false, resizable: false, movable: false,
    minimizable: false, maximizable: false, fullscreenable: false, skipTaskbar: true, show: false, title: `${PRODUCT_NAME} 边缘面板`,
    // macOS: NonactivatingPanel, so hovering and clicking never pull focus from the app being used.
    ...(process.platform === 'darwin' ? { type: 'panel' } : {}),
    webPreferences: {
      preload: options.preload, contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true,
      additionalArguments: [DOCK_WINDOW_ARGUMENT],
    },
  });
  window.setAlwaysOnTop(true, 'floating');
  // Click-through until the renderer reports the pointer over a marker or the card.
  window.setIgnoreMouseEvents(true, { forward: true });
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event, url) => { if (url !== options.trustedURL) event.preventDefault(); });
  window.webContents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  window.once('ready-to-show', () => window.showInactive());
  return window;
}
