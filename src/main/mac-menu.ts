import { BrowserWindow, Menu } from 'electron';
import type { MenuItemConstructorOptions } from 'electron';
import type { TerminalHost } from './terminal-host';

export function requestWindowReload(window: BrowserWindow, terminals: TerminalHost, force: boolean): void {
  const count = terminals.countForWindow(window.id);
  if (count) window.webContents.send('terminal:reload-requested', { count, force });
  else reloadWindow(window, force);
}

export function installMacMenu(terminals: TerminalHost): void {
  function reloadItem(force: boolean): MenuItemConstructorOptions {
    return {
      label: force ? '强制刷新' : '刷新',
      accelerator: force ? 'Cmd+Shift+R' : 'Cmd+R',
      click: (_item, window) => {
        if (window instanceof BrowserWindow) requestWindowReload(window, terminals, force);
      },
    };
  }

  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { role: 'appMenu' }, { role: 'fileMenu' }, { role: 'editMenu' },
    { role: 'viewMenu', submenu: [
      reloadItem(false), reloadItem(true), { role: 'toggleDevTools' }, { type: 'separator' },
      { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { type: 'separator' }, { role: 'togglefullscreen' },
    ] },
    { role: 'windowMenu' },
  ]));
}

export function reloadWindow(window: BrowserWindow, force: boolean): void {
  if (force) window.webContents.reloadIgnoringCache();
  else window.webContents.reload();
}
