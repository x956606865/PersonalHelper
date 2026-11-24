import {dialog,type BrowserWindow} from 'electron';
import {writeFile} from 'node:fs/promises';
import type {DbRequest} from '../contracts/database';

export async function exportResultCsv(window:BrowserWindow,{name,columns,rows}:Extract<DbRequest,{kind:'exportCsv'}>){
  const filename=name.replace(/[\\/:\x00-\x1f]/g,'_').replace(/^\.+/,'').trim() || '查询结果';
  const destination=await dialog.showSaveDialog(window,{
    title:'导出查询结果',defaultPath:filename+'.csv',filters:[{name:'CSV',extensions:['csv']}],
    properties:['showOverwriteConfirmation','createDirectory'],
  });
  if(destination.canceled || !destination.filePath)return false;
  // As in PostgreSQL CSV output, NULL is unquoted and an empty string is quoted.
  const record=(fields:(string|null)[])=>fields.map(value=>value===null?'':'"'+value.replaceAll('"','""')+'"').join(',');
  const csv=[record(columns),...rows.map(record)].join('\r\n')+'\r\n';
  await writeFile(destination.filePath,csv,'utf8');
  return true;
}
