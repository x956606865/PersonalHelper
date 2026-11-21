import { toBlob } from 'html-to-image';
import { createPinboardClient } from '../client/pinboard-client';
import type { Bridge } from '../renderer/lib/bridge';
import type { ViewRect, WallPin } from '../contracts/pinboard';
import { accessCode, changeSubscription, request } from './api';

export { errorText } from '../renderer/lib/error-text';

const client = crypto.getRandomValues(new Uint32Array(3)).join('-');
const subscribe = changeSubscription('board/changes?client=' + client);

async function rpc<T>(operation: string, ...args: unknown[]): Promise<T> {
  const response = await request('board/' + operation + '?client=' + client, {
    method: 'POST', headers: {'Content-Type':'application/json'}, body: JSON.stringify(args),
  });
  return response.json();
}

async function exportView({width, height}: ViewRect) {
  const surface = document.querySelector<HTMLElement>('.pin-surface');
  if (!surface) return false;
  const blob = await toBlob(surface, {width, height, skipFonts:true});
  if (!blob) throw new Error('生成图片失败');
  download(blob,'便利贴墙.png');
  return true;
}

function download(blob: Blob, name: string) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

function panel<T>(operation: string) {
  return (input?: unknown) => rpc<T>('panel/' + operation, input);
}

type Changes = {subscribe: typeof subscribe};
type WallApi = Pick<Bridge,'pinboard'> & {
  lanWeb: Pick<Bridge['lanWeb'],'access'>;
  schedule: Pick<Bridge['schedule'],'today'> & Changes;
  tasks: Pick<Bridge['tasks'],'get' | 'create' | 'setCompleted'>;
  projects: Pick<Bridge['projects'],'list' | 'get'> & Changes;
  git: Pick<Bridge['git'],'list' | 'status'> & Changes;
  localTools: Pick<Bridge['localTools'],'listPorts'>;
};
export const api: WallApi = {
  lanWeb: { access: async () => ({urls:[location.origin],code:null,error:null}) },
  pinboard: {
    ...createPinboardClient(rpc, listener => subscribe(() => listener(0))), exportView,
    async addFile(wallId,name,bytes,position) {
      const params = new URLSearchParams({client,name});
      if (position) { params.set('x',String(position.x)); params.set('y',String(position.y)); }
      return (await request('board/files/'+wallId+'?'+params,{method:'POST',headers:{'Content-Type':'application/octet-stream'},body:bytes})).json();
    },
    async saveFile(id) {
      const form = document.createElement('form');
      form.method = 'POST';
      form.action = '/api/board/files/' + id;
      const code = document.createElement('input');
      code.type = 'hidden'; code.name = 'code'; code.value = accessCode();
      form.append(code); document.body.append(form); form.submit(); form.remove();
      return true;
    },
  },
  schedule: { today:panel('schedule.today'), subscribe },
  tasks: { get:panel('get'), create:panel('create'), setCompleted:panel('setCompleted') },
  projects: { list:panel('projects.list'), get:panel('projects.get'), subscribe },
  git: { list:panel('git.list'), status:panel('git.status'), subscribe },
  localTools: { listPorts:panel('localTools.listPorts') },
};

function pasteImage(wallId: number, file: Blob) {
  return new Promise<string>((resolve,reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  }).then(url => rpc<WallPin>('addPhoto',wallId,url));
}

export function pasteData(wallId: number, data: DataTransfer) {
  const image = Array.from(data.files).find(f => ['image/png','image/jpeg'].includes(f.type));
  if (image) return pasteImage(wallId,image);
  const text = data.getData('text/plain');
  return text.trim() ? api.pinboard.addText(text,wallId) : Promise.resolve(null);
}

export async function readClipboard(wallId: number) {
  const items = await navigator.clipboard.read();
  for (const item of items) {
    const type = item.types.find(type => type === 'image/png' || type === 'image/jpeg');
    if (type) return pasteImage(wallId,await item.getType(type));
  }
  const text = items.find(item => item.types.includes('text/plain'));
  const value = text && await (await text.getType('text/plain')).text();
  return value?.trim() ? api.pinboard.addText(value,wallId) : null;
}
