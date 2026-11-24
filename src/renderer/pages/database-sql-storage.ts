import type {DatabaseProfile} from '../../contracts/database';
import {sshEndpoint} from '../../contracts/ssh';

export const sqlTarget=(profile:DatabaseProfile)=>JSON.stringify([profile.id,profile.database]);

export function migrateSqlStorage(profile:DatabaseProfile,storage:Storage){
  const legacy=JSON.stringify([profile.id,profile.database,profile.host,profile.port,profile.user,profile.ssh && sshEndpoint(profile.ssh)]);
  const target=sqlTarget(profile);
  const move=(oldKey:string,newKey:string)=>{
    const value=storage.getItem(oldKey);
    if(value===null)return;
    const existing=storage.getItem(newKey);
    if(existing!==null && existing!==value)return;
    if(existing===null)storage.setItem(newKey,value);
    storage.removeItem(oldKey);
  };
  move('reipanel.database.sqlTabs.v1.'+legacy+'.'+profile.tls,'reipanel.database.sqlTabs.v2.'+target);
  const prefix='reipanel.database.savedSql.'+legacy+'.';
  const keys=Array.from({length:storage.length},(_,i)=>storage.key(i));
  for(const key of keys){
    if(key?.startsWith(prefix))move(key,'reipanel.database.savedSql.'+target+'.'+key.slice(prefix.length));
  }
}
