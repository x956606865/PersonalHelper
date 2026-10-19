import { contextBridge, ipcRenderer } from 'electron';
import { diagnosticChannels } from '../contracts/diagnostics';
import type { DiagnosticsClient } from '../contracts/diagnostics';

const diagnostics: DiagnosticsClient = {
  read: () => ipcRenderer.invoke(diagnosticChannels.read),
  rendered: () => ipcRenderer.invoke(diagnosticChannels.rendered),
};
contextBridge.exposeInMainWorld('reiPanel', { mode: 'storage-spike', diagnostics });
