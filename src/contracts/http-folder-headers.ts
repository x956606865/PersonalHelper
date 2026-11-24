import type {HttpFolder,HttpRequest,PausedRows} from './http-client';

export interface FolderHeader {pair:[string,string];folderId:string}

export function folderHeaders(id:string|null|undefined,folders:Map<string,HttpFolder>){
  const headers=new Map<string,FolderHeader>();
  for(let folder=folders.get(id??'');folder;folder=folders.get(folder.parentId??'')){
    for(const pair of folder.headers??[]){
      const key=pair[0].toLowerCase();
      if(!headers.has(key))headers.set(key,{pair,folderId:folder.id});
    }
  }
  return [...headers.values()];
}

// A paused request row suppresses the folder default just like an active override.
export function withFolderHeaders<T extends HttpRequest>(draft:T,paused:PausedRows['headers'],defaults:FolderHeader[]):T{
  if(!defaults.length)return draft;
  const local=new Set([...draft.headers,...paused.map(row=>row.pair)].map(([key])=>key.toLowerCase()));
  return {...draft,headers:[...draft.headers,...defaults.filter(({pair})=>!local.has(pair[0].toLowerCase())).map(row=>row.pair)]};
}
