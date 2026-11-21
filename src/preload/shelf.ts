import { contextBridge, ipcRenderer } from 'electron';
import { collectShelfFile } from './shelf-file';
import type { ShelfDropBridge } from '../contracts/shelf';

const bridge: ShelfDropBridge = {
  list: limit => ipcRenderer.invoke('pinboard:inbox', limit),
  drag: (id, mode) => ipcRenderer.invoke('shelf:drag', id, mode),
  remove: id => ipcRenderer.invoke('pinboard:inbox-discard', id),
  subscribe(listener) {
    const notify = (_event: Electron.IpcRendererEvent, id: number) => { if (!id) listener(); };
    ipcRenderer.on('pinboard:content-changed', notify);
    return () => { ipcRenderer.removeListener('pinboard:content-changed', notify); };
  },
  gesture: state => ipcRenderer.invoke('shelf:gesture', state),
  save: collectShelfFile,
  image: url => ipcRenderer.invoke('shelf:image', url),
  failed: message => ipcRenderer.invoke('shelf:failed', message),
};
contextBridge.exposeInMainWorld('shelfDrop', bridge);
