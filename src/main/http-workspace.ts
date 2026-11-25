import Database from 'better-sqlite3';
import {closeSync,openSync} from 'node:fs';
import {workspaceEdit,workspaceLayout,workspaceTab,type HttpWorkspace,type WorkspaceTab} from '../contracts/http-workspace';

function json(value:string|undefined):unknown{
  if(value===undefined)return;
  try{return JSON.parse(value);}catch{return undefined;}
}

export class HttpDraftStore{
  private readonly db:Database.Database;
  constructor(file:string){
    closeSync(openSync(file,'a',0o600));this.db=new Database(file);
    this.db.exec('CREATE TABLE IF NOT EXISTS workspace(id TEXT PRIMARY KEY, value TEXT NOT NULL)');
  }
  read():HttpWorkspace|null{
    const get=this.db.prepare<[string],{value:string}>('SELECT value FROM workspace WHERE id=?');
    const meta=get.get('layout');
    const layout=workspaceLayout.safeParse(json(meta?.value)).data;
    const ids=layout?.ids??this.db.prepare<[],{id:string}>("SELECT id FROM workspace WHERE id<>'layout' ORDER BY rowid").all().map(row=>row.id);
    if(!meta && !ids.length)return null;
    const tabs:WorkspaceTab[]=[],skipped:HttpWorkspace['skipped']=[];
    for(const [index,id] of [...new Set(ids)].entries()){
      const tab=workspaceTab.safeParse(json(get.get(id)?.value)).data;
      if(tab?.id===id)tabs.push(tab);
      else skipped.push({id,position:index+1});
    }
    const activeId=tabs.find(tab=>tab.id===layout?.activeId)?.id??tabs[0]?.id;
    return {tabs,skipped,layoutDamaged:!layout,layout:activeId?{
      ids:tabs.map(tab=>tab.id),activeId,focus:layout?.activeId===activeId?layout.focus:null,
    }:null};
  }
  write(input:unknown){
    const {layout,changed,removed}=workspaceEdit.parse(input);
    const put=this.db.prepare('INSERT OR REPLACE INTO workspace(id,value) VALUES(?,?)');
    this.db.transaction(()=>{
      for(const tab of changed)put.run(tab.id,JSON.stringify(tab));
      for(const id of removed)this.db.prepare('DELETE FROM workspace WHERE id=?').run(id);
      put.run('layout',JSON.stringify(layout));
    })();
  }
}
