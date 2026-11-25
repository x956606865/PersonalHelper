import type {HttpFolder,HttpRequest,ProjectPolicy} from './http-client';

export interface FolderHeader {pair:[string,string];folderId:string|null;disabled?:boolean}

export function folderHeaders(id:string|null|undefined,folders:Map<string,HttpFolder>,project:ProjectPolicy={}){
  const headers=new Map<string,FolderHeader>();
  function add(scope:ProjectPolicy,folderId:string|null){
    const disabled=new Set(scope.disabledHeaders?.map(key=>key.toLowerCase()));
    for(const pair of scope.headers??[]){
      const key=pair[0].toLowerCase();
      if(!headers.has(key))headers.set(key,{pair,folderId,...(disabled.has(key)?{disabled:true}:{})});
    }
  }
  for(let folder=folders.get(id??'');folder;folder=folders.get(folder.parentId??''))add(folder,folder.id);
  add(project,null);
  return [...headers.values()];
}

// A paused request row suppresses the folder default just like an active override.
export function withFolderHeaders<T extends HttpRequest>(draft:T,paused:ReadonlyArray<{pair:[string,string]}>,defaults:FolderHeader[]):T{
  if(!defaults.length)return draft;
  const local=new Set([...draft.headers,...paused.map(row=>row.pair)].map(([key])=>key.toLowerCase()));
  return {...draft,headers:[...draft.headers,...defaults.filter(({pair,disabled})=>!disabled && !local.has(pair[0].toLowerCase())).map(row=>row.pair)]};
}
