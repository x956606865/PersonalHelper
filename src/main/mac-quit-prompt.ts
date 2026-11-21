import type { BrowserWindow, IpcMainEvent } from 'electron';

export function confirmMacQuit(window: BrowserWindow, detail: string): Promise<boolean> {
  const contents = window.webContents;
  if (window.isMinimized()) window.restore();
  if (!window.isVisible()) window.show();
  return new Promise(resolve => {
    const finish = (stop: boolean) => {
      contents.ipc.removeListener('quit:answer', answer);
      contents.removeListener('did-navigate', cancel);
      contents.removeListener('render-process-gone', cancel);
      window.removeListener('closed', cancel);
      resolve(stop);
    };
    const cancel = () => finish(false);
    const answer = (event: IpcMainEvent, stop: unknown) => {
      if (event.senderFrame === contents.mainFrame) finish(stop === true);
    };
    contents.ipc.on('quit:answer', answer);
    contents.once('did-navigate', cancel);
    contents.once('render-process-gone', cancel);
    window.once('closed', cancel);
    contents.send('quit:confirm', detail);
  });
}
