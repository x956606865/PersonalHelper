import {queryDefaults,type QueryDefault} from '../contracts/http-query-defaults';
import {randomUUID} from 'node:crypto';
import {closeSync,openSync} from 'node:fs';
import Database from 'better-sqlite3';
import {z} from 'zod';
import {folderChange,insideFolder,projectPolicyChange,type ProjectPolicy,type HttpFolder} from '../contracts/http-client';

import {HttpDefinitionVersions} from './http-definition-versions';

export class HttpFolders {
  readonly versions:HttpDefinitionVersions;
  private readonly db:Database.Database;
  constructor(file:string){
    closeSync(openSync(file,'a',0o600));
    this.db=new Database(file);
    this.versions=new HttpDefinitionVersions(this.db);
    this.db.exec(`CREATE TABLE IF NOT EXISTS folders(id TEXT PRIMARY KEY,name TEXT NOT NULL,parentId TEXT REFERENCES folders(id));
      CREATE UNIQUE INDEX IF NOT EXISTS folder_siblings ON folders(ifnull(parentId,''),name)`);
    if(!this.db.prepare("SELECT 1 FROM pragma_table_info('folders') WHERE name='auth'").get())
      this.db.exec('ALTER TABLE folders ADD COLUMN auth TEXT');
    if(!this.db.prepare("SELECT 1 FROM pragma_table_info('folders') WHERE name='headers'").get())
      this.db.exec('ALTER TABLE folders ADD COLUMN headers TEXT');
    if(!this.db.prepare("SELECT 1 FROM pragma_table_info('folders') WHERE name='queryDefaults'").get())
      this.db.exec('ALTER TABLE folders ADD COLUMN queryDefaults TEXT');
    if(!this.db.prepare("SELECT 1 FROM pragma_table_info('folders') WHERE name='disabledHeaders'").get())
      this.db.exec('ALTER TABLE folders ADD COLUMN disabledHeaders TEXT');
    if(!this.db.prepare("SELECT 1 FROM pragma_table_info('folders') WHERE name='baseUrlVariable'").get())
      this.db.exec('ALTER TABLE folders ADD COLUMN baseUrlVariable TEXT');
    this.db.exec('CREATE TABLE IF NOT EXISTS project_policy(id INTEGER PRIMARY KEY CHECK(id=1),settings TEXT NOT NULL)');
    this.db.exec('CREATE TABLE IF NOT EXISTS project_query(id INTEGER PRIMARY KEY CHECK(id=1),rows TEXT NOT NULL)');
  }
  projectPolicy():ProjectPolicy{
    const row=this.db.prepare<[],{settings:string}>('SELECT settings FROM project_policy WHERE id=1').get();
    return row?JSON.parse(row.settings):{};
  }
  saveProjectPolicy(input:unknown){
    const change=projectPolicyChange.parse(input),policy=this.projectPolicy();
    if('auth' in change)policy.auth=change.auth??undefined;
    else if('baseUrlVariable' in change)policy.baseUrlVariable=change.baseUrlVariable??undefined;
    else {policy.headers=change.headers;policy.disabledHeaders=change.disabledHeaders;}
    this.db.prepare('INSERT OR REPLACE INTO project_policy(id,settings) VALUES(1,?)').run(JSON.stringify(policy));
    return policy;
  }
  projectQuery():QueryDefault[]{
    const row=this.db.prepare<[],{rows:string}>('SELECT rows FROM project_query WHERE id=1').get();
    return row?JSON.parse(row.rows):[];
  }
  saveProjectQuery(input:unknown){
    const rows=queryDefaults.parse(input);
    this.db.prepare('INSERT OR REPLACE INTO project_query(id,rows) VALUES(1,?)').run(JSON.stringify(rows));
    return rows;
  }
  list():HttpFolder[]{
    return this.db.prepare<[],Omit<HttpFolder,'auth'|'headers'|'query'|'disabledHeaders'|'baseUrlVariable'> & {baseUrlVariable:string|null;auth:string|null;headers:string|null;disabledHeaders:string|null;queryDefaults:string|null}>('SELECT id,name,parentId,auth,headers,disabledHeaders,queryDefaults,baseUrlVariable FROM folders').all()
      .map(({auth,headers,queryDefaults,disabledHeaders,baseUrlVariable,...folder})=>({...folder,baseUrlVariable:baseUrlVariable??undefined,disabledHeaders:disabledHeaders?JSON.parse(disabledHeaders):undefined,query:queryDefaults?JSON.parse(queryDefaults):undefined,auth:auth?JSON.parse(auth):undefined,headers:headers?JSON.parse(headers):undefined}));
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
    const folders=this.list();
    const folder=folders.find(row=>row.id===id);
    if(!folder)throw new Error('找不到这个文件夹。');
    if('baseUrlVariable' in change){
      this.db.prepare('UPDATE folders SET baseUrlVariable=? WHERE id=?').run(change.baseUrlVariable,id);
      return {...folder,baseUrlVariable:change.baseUrlVariable??undefined};
    }
    if('query' in change){
      this.db.prepare('UPDATE folders SET queryDefaults=? WHERE id=?').run(JSON.stringify(change.query),id);
      return {...folder,query:change.query};
    }
    if('headers' in change){
      this.db.prepare('UPDATE folders SET headers=?,disabledHeaders=? WHERE id=?').run(JSON.stringify(change.headers),JSON.stringify(change.disabledHeaders??[]),id);
      return {...folder,headers:change.headers,disabledHeaders:change.disabledHeaders};
    }
    if('auth' in change){
      this.db.prepare('UPDATE folders SET auth=? WHERE id=?').run(change.auth?JSON.stringify(change.auth):null,id);
      return {...folder,auth:change.auth??undefined};
    }
    if('parentId' in change){
      const target=this.destination(change.parentId)??null;
      const parents=new Map(folders.map(row=>[row.id,row.parentId]));
      if(insideFolder(target,id,parents))throw new Error('不能移动到自身或子文件夹。');
      folder.parentId=target;
    }else folder.name=change.name;
    this.checkName(folder.parentId,folder.name,id);
    this.db.prepare('UPDATE folders SET name=@name,parentId=@parentId WHERE id=@id').run({name:folder.name,parentId:folder.parentId,id});
    return folder;
  }
  deleteConfirmedTree(root:string,confirmed:Set<string>){
    const folders=this.list(),parents=new Map(folders.map(f=>[f.id,f.parentId]));
    const actual=folders.filter(f=>insideFolder(f.id,root,parents));
    if(!actual.length || actual.length!==confirmed.size || actual.some(f=>!confirmed.has(f.id)))
      throw new Error('文件夹结构已变化，请重新确认。');
    this.db.prepare('DELETE FROM folders WHERE id IN (SELECT value FROM json_each(?))').run(JSON.stringify([...confirmed]));
    return actual;
  }
  restoreDeleted(folders:HttpFolder[],destinations:Set<string>){
    this.db.transaction(()=>{
      // Insert the whole tree in one statement so parent keys are checked together.
      this.db.prepare(`INSERT INTO folders(id,parentId,name,auth,headers,disabledHeaders,queryDefaults,baseUrlVariable)
        SELECT value->>'id',value->>'parentId',value->>'name',value->>'auth',value->>'headers',
          value->>'disabledHeaders',value->>'query',value->>'baseUrlVariable' FROM json_each(?)`).run(JSON.stringify(folders));
      for(const id of destinations)this.destination(id);
    })();
  }
  copyTree(input:unknown,copyName:string){
    const rootId=z.uuid().parse(input),all=this.list();
    const root=all.find(folder=>folder.id===rootId);
    if(!root)throw new Error('找不到这个文件夹。');
    this.checkName(root.parentId,copyName,'');
    const children=new Map<string,HttpFolder[]>();
    for(const folder of all){
      if(!folder.parentId)continue;
      const group=children.get(folder.parentId)??[];
      group.push(folder);children.set(folder.parentId,group);
    }
    const ids:Record<string,string>={},folders:HttpFolder[]=[];
    const insert=this.db.prepare(`INSERT INTO folders(id,name,parentId,auth,headers,disabledHeaders,queryDefaults,baseUrlVariable)
      SELECT ?,?,?,auth,headers,disabledHeaders,queryDefaults,baseUrlVariable FROM folders WHERE id=?`);
    this.db.transaction(()=>{
      const queue=[root];
      for(const source of queue){
        const id=randomUUID(),name=source===root?copyName:source.name;
        const parentId=source===root?root.parentId:ids[source.parentId!]!;
        insert.run(id,name,parentId,source.id);
        ids[source.id]=id;folders.push({...source,id,name,parentId});
        for(const child of children.get(source.id)??[])queue.push(child);
      }
    })();
    return {folders,ids};
  }
  close(){this.db.close();}
  create(parent:unknown,input:unknown):HttpFolder{
    const parentId=this.destination(parent)??null;
    const name=z.string().trim().min(1).max(120).parse(input);
    const folder={id:randomUUID(),name,parentId};
    this.checkName(parentId,name,folder.id);
    this.db.prepare('INSERT INTO folders(id,name,parentId) VALUES(@id,@name,@parentId)').run(folder);
    return folder;
  }
}
