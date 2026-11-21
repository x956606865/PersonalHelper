import { app, Menu } from 'electron';

export const windowsRelease = process.platform === 'win32' && app.isPackaged;

export function configureWindowsUI() {
  if (process.platform !== 'win32') return;
  void app.whenReady().then(() => Menu.setApplicationMenu(null));
  if (!windowsRelease) return;
  app.on('web-contents-created', (_event, contents) => {
    contents.on('before-input-event', (event, input) => {
      const key = input.key.toLowerCase();
      if (key === 'f5' || key === 'f12' || (input.control && !input.alt &&
          (key === 'r' || (input.shift && ['i', 'j', 'c'].includes(key))))) event.preventDefault();
    });
  });
}
