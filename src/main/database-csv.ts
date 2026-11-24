import {dialog,type BrowserWindow} from 'electron';
import {open,rename,rm,writeFile} from 'node:fs/promises';
import {dirname,join} from 'node:path';
import {randomUUID} from 'node:crypto';
import type Cursor from 'pg-cursor';
import type {DbReply,DbRequest} from '../contracts/database';

export async function chooseCsvPath(window:BrowserWindow,name:string,title:string){
  const filename=name.replace(/[\\/:\x00-\x1f]/g,'_').replace(/^\.+/,'').trim() || '查询结果';
  const destination=await dialog.showSaveDialog(window,{
    title,defaultPath:filename+'.csv',filters:[{name:'CSV',extensions:['csv']}],
    properties:['showOverwriteConfirmation','createDirectory'],
  });
  return destination.canceled?undefined:destination.filePath;
}

// NULL is unquoted and an empty string is quoted.
const record=(fields:(string|null)[])=>fields.map(value=>value===null?'':'"'+value.replaceAll('"','""')+'"').join(',')+'\r\n';

export async function exportResultCsv(window:BrowserWindow,{name,columns,rows}:Extract<DbRequest,{kind:'exportCsv'}>){
  const file=await chooseCsvPath(window,name,'导出查询结果');
  if(!file)return false;
  await writeFile(file,record(columns)+rows.map(record).join(''),'utf8');
  return true;
}

export async function writeFullCsv(destination:string,cursor:Cursor<(string|null)[]>,columns:string[],
  firstRows:(string|null)[][],batchSize:number,cancelled:()=>boolean):Promise<DbReply>{
  const temp=join(dirname(destination),'.reipanel-'+randomUUID()+'.tmp');
  const file=await open(temp,'wx',0o600);
  try{
    let count=0;
    try{
      await file.writeFile(record(columns));
      let rows=firstRows;
      while(rows.length && !cancelled()){
        await file.writeFile(rows.map(record).join(''));
        count+=rows.length;
        if(rows.length<batchSize || cancelled())break;
        rows=await cursor.read(batchSize);
      }
    }finally{await file.close();}
    if(cancelled())return {kind:'cancelled'};
    await rename(temp,destination);
    return {kind:'fullCsv',rows:count};
  }finally{await rm(temp,{force:true});}
}
