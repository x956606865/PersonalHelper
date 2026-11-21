import { ipcRenderer, webUtils } from 'electron';
import { ATTACHMENT_MAX_BYTES } from '../contracts/attachment-limit';

export async function collectShelfFile(file: File) {
  const path = webUtils.getPathForFile(file);
  if (path) { await ipcRenderer.invoke('shelf:file', path); return; }
  if (file.size > ATTACHMENT_MAX_BYTES) throw new Error('请从文件夹拖入超过 100 MiB 的本地文件');
  await ipcRenderer.invoke('shelf:file', await file.arrayBuffer(), file.name);
}
