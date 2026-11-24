import {randomUUID} from 'node:crypto';
import {closeSync,openSync} from 'node:fs';
import Database from 'better-sqlite3';
import {z} from 'zod';
import {folderChange,insideFolder,type HttpFolder} from '../contracts/http-client';

export class HttpFolders {
  private readonly db:Database.Database;
  constructor(file:string){
    closeSync(openSync(file,'a',0o600));
    this.db=new Database(file);
    this.db.exec(`CREATE TABLE IF NOT EXISTS folders(id TEXT PRIMARY KEY,name TEXT NOT NULL,parentId TEXT REFERENCES folders(id));
      CREATE UNIQUE INDEX IF NOT EXISTS folder_siblings ON folders(ifnull(parentId,''),name)`);
  }
  list():HttpFolder[]{
    return this.db.prepare<[],HttpFolder>('SELECT id,name,parentId FROM folders').all();
  }
  destination(input:unknown){
    if(input==null)return undefined;
    const id=z.uuid().parse(input);
    if(!this.db.prepare('SELECT 1 FROM folders WHERE id=?').get(id))throw new Error('找不到目标文件夹。');
    return id;
  }
  private checkName(parentId:string|null,name:string,id:string){
    if(this.db.prepare('SELECT 1 FROM folders WHERE parentId IS ? AND name=? AND id<>?').get(parentId,name,id))
      throw new Error('这个位置已有同名文件夹。');
  }
  update(inputId:unknown,input:unknown):HttpFolder{
    const id=z.uuid().parse(inputId),change=folderChange.parse(input);
    const folder=this.db.prepare<[string],HttpFolder>('SELECT id,name,parentId FROM folders WHERE id=?').get(id);
    if(!folder)throw new Error('找不到这个文件夹。');
    if('parentId' in change){
      const target=this.destination(change.parentId)??null;
      const parents=new Map(this.list().map(row=>[row.id,row.parentId]));
      if(insideFolder(target,id,parents))throw new Error('不能移动到自身或子文件夹。');
      folder.parentId=target;
    }else folder.name=change.name;
    this.checkName(folder.parentId,folder.name,id);
    this.db.prepare('UPDATE folders SET name=@name,parentId=@parentId WHERE id=@id').run(folder);
    return folder;
  }
  create(parent:unknown,input:unknown):HttpFolder{
    const parentId=this.destination(parent)??null;
    const name=z.string().trim().min(1).max(120).parse(input);
    const folder={id:randomUUID(),name,parentId};
    this.checkName(parentId,name,folder.id);
    this.db.prepare('INSERT INTO folders(id,name,parentId) VALUES(@id,@name,@parentId)').run(folder);
    return folder;
  }
}
