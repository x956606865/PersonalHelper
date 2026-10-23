import { BrowserWindow, screen } from 'electron';
import { DOCK_WINDOW_ARGUMENT } from '../contracts/dock';

/** Width of the expanded card plus the marker column; the window never resizes, the renderer animates inside it. */
export const DOCK_WIDTH = 360;

/**
 * PROJECT-R36: one transparent, non-activating panel along the right edge of the primary display's work area
 * (which already excludes the menu bar and the system Dock). Loads the same page as the main window so
 * `verifySender` and the change broadcasts treat it like any trusted window.
 */
export function createDockWindow(options: { preload: string; trustedURL: string }): BrowserWindow {
  const { workArea } = screen.getPrimaryDisplay();
  const window = new BrowserWindow({
    x: workArea.x + workArea.width - DOCK_WIDTH, y: workArea.y, width: DOCK_WIDTH, height: workArea.height,
    frame: false, transparent: true, backgroundColor: '#00000000', hasShadow: false, resizable: false, movable: false,
    minimizable: false, maximizable: false, fullscreenable: false, skipTaskbar: true, show: false, title: 'reiPanel 边缘面板',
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
