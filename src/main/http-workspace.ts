import Database from 'better-sqlite3';
import {closeSync,openSync} from 'node:fs';
import {workspaceEdit,workspaceLayout,workspaceTab,type HttpWorkspace} from '../contracts/http-workspace';

export class HttpDraftStore{
  private readonly db:Database.Database;
  constructor(file:string){
    closeSync(openSync(file,'a',0o600));this.db=new Database(file);
    this.db.exec('CREATE TABLE IF NOT EXISTS workspace(id TEXT PRIMARY KEY, value TEXT NOT NULL)');
  }
  read():HttpWorkspace|null{
    const get=this.db.prepare<[string],{value:string}>('SELECT value FROM workspace WHERE id=?');
    const meta=get.get('layout');
    if(!meta)return null;
    const layout=workspaceLayout.parse(JSON.parse(meta.value));
    const tabs=layout.ids.map(id=>workspaceTab.parse(JSON.parse(get.get(id)!.value)));
    return {layout,tabs};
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
