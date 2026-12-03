import type Database from 'better-sqlite3';
import type {ApiDefinition, ApiVersion, ApiVersionSource} from '../contracts/project-knowledge-apis';

interface Row extends ApiVersion {snapshot:string; pending:number}

export class HttpDefinitionVersions {
  constructor(private readonly db:Database.Database) {
    db.exec(`CREATE TABLE IF NOT EXISTS api_definition_versions(
      api TEXT NOT NULL, version INTEGER NOT NULL, createdAt TEXT NOT NULL, source TEXT NOT NULL,
      restoredFrom INTEGER, snapshot TEXT NOT NULL, pending INTEGER NOT NULL, PRIMARY KEY(api,version))`);
  }
  atomic<T>(run:()=>T) {return this.db.transaction(run)();}
  private latest(id:string) {
    return this.db.prepare<[string],Row>('SELECT * FROM api_definition_versions WHERE api=? ORDER BY version DESC LIMIT 1').get(id);
  }
  private append(def:ApiDefinition,version:number,source:ApiVersionSource,restoredFrom:number|null,pending:boolean) {
    this.db.prepare('INSERT INTO api_definition_versions VALUES(?,?,?,?,?,?,?)')
      .run(def.id,version,new Date().toISOString(),source,restoredFrom,JSON.stringify(def),Number(pending));
    return version;
  }
  // Request JSON is replaced atomically, separately from SQLite. Finish interrupted writes against the actual file.
  sync(id:string,current?:ApiDefinition) {
    let last=this.latest(id);
    const snapshot=current && JSON.stringify(current);
    if(last?.pending) {
      if(last.snapshot===snapshot) {
        this.db.prepare('UPDATE api_definition_versions SET pending=0 WHERE api=? AND version=?').run(id,last.version);
      } else {
        this.db.prepare('DELETE FROM api_definition_versions WHERE api=? AND version=?').run(id,last.version);
        last=this.latest(id);
      }
    }
    if(current && last?.snapshot!==snapshot) return this.append(current,(last?.version??0)+1,last?'external':'baseline',null,false);
    return last?.version??0;
  }
  stage(before:ApiDefinition|undefined,after:ApiDefinition,source:ApiVersionSource,restoredFrom:number|null=null) {
    return this.atomic(()=>{
      const version=this.sync(after.id,before);
      if(source!=='restore' && JSON.stringify(before)===JSON.stringify(after))return false;
      this.append(after,version+1,source,restoredFrom,true);
      return true;
    });
  }
  list(id:string,before?:number) {
    return this.db.prepare<[string,number],ApiVersion>(`SELECT version,source,createdAt,restoredFrom
      FROM api_definition_versions WHERE api=? AND version<? AND pending=0 ORDER BY version DESC LIMIT 50`)
      .all(id,before??Number.MAX_SAFE_INTEGER);
  }
  read(id:string,version:number):ApiDefinition {
    const row=this.db.prepare<[string,number],{snapshot:string}>('SELECT snapshot FROM api_definition_versions WHERE api=? AND version=? AND pending=0').get(id,version);
    if(!row)throw new Error('接口版本不存在。');
    return JSON.parse(row.snapshot);
  }
}
