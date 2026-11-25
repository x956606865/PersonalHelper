import {openSync,closeSync} from 'node:fs';
import Database from 'better-sqlite3';
import {Cookie,CookieJar} from 'tough-cookie';
import type {SentRequest} from '../contracts/http-history';
import type {HttpCookie,HttpCookieKey,HttpRequest} from '../contracts/http-client';

export class HttpCookies{
  private jars=new Map<string,CookieJar>();
  private db:Database.Database;
  constructor(file:string){
    closeSync(openSync(file,'a',0o600));
    this.db=new Database(file);
    this.db.exec('CREATE TABLE IF NOT EXISTS jars (environment TEXT PRIMARY KEY, content TEXT NOT NULL)');
  }
  private jar(environment:string){
    let jar=this.jars.get(environment);
    if(!jar){
      const saved=this.db.prepare<[string],{content:string}>('SELECT content FROM jars WHERE environment=?').get(environment);
      jar=saved?CookieJar.deserializeSync(saved.content):new CookieJar();
      this.jars.set(environment,jar);
    }
    return jar;
  }
  private persist(environment:string){
    const snapshot=this.jar(environment).serializeSync()!;
    snapshot.cookies=snapshot.cookies.filter(row=>{
      const cookie=Cookie.fromJSON(row);
      return cookie?.isPersistent() && (cookie.expiryTime()??0)>Date.now();
    });
    if(snapshot.cookies.length)this.db.prepare('INSERT OR REPLACE INTO jars VALUES (?,?)').run(environment,JSON.stringify(snapshot));
    else this.db.prepare('DELETE FROM jars WHERE environment=?').run(environment);
  }
  header(environment:string,request:Pick<HttpRequest,'headers'|'url'>){
    if(request.headers.some(([key])=>key.toLowerCase()==='cookie'))return '';
    return this.jar(environment).getCookieStringSync(request.url);
  }
  needsCookieForDraft(sent:SentRequest){
    if(!sent.edit || sent.edit.headerNames.includes('cookie'))return false;
    const cookie=sent.headers.find(([name])=>name.toLowerCase()==='cookie')?.[1];
    if(!cookie)return false;
    if(!URL.canParse(sent.url))return true;
    const available=new Set(this.jar(sent.environmentId??'').getCookiesSync(sent.url).map(item=>item.key));
    return cookie.split(';').some(pair=>!available.has(pair.split('=',1)[0]!.trim()));
  }
  receive(environment:string,url:string,lines:string[]){
    if(!lines.length)return [];
    const jar=this.jar(environment),secrets:string[]=[];
    for(const line of lines){
      const cookie=Cookie.parse(line);
      if(!cookie)continue;
      if(cookie.value)secrets.push(cookie.value);
      // Resolve Max-Age at receipt. Reading a cookie must not extend its lifetime.
      if(typeof cookie.maxAge==='number' || cookie.maxAge==='-Infinity'){
        cookie.expires=new Date(Math.min(8640000000000000,Math.max(0,cookie.expiryTime(new Date())??0)));
        cookie.maxAge=null;
      }
      jar.setCookieSync(cookie,url,{ignoreError:true});
    }
    this.persist(environment);
    return secrets;
  }
  list(environment:string):HttpCookie[]{
    return this.jar(environment).serializeSync()!.cookies.flatMap(row=>{
      const c=Cookie.fromJSON(row);
      if(!c?.domain || !c.path)return [];
      const expires=c.expiryTime()??Infinity;
      if(expires<=Date.now())return [];
      return [{name:c.key,value:c.value,domain:c.domain,path:c.path,secure:c.secure,httpOnly:c.httpOnly,expires:Number.isFinite(expires)?expires:null}];
    }).sort((a,b)=>a.domain.localeCompare(b.domain) || a.path.localeCompare(b.path) || a.name.localeCompare(b.name));
  }
  clearEnvironment(environment:string){
    this.db.prepare('DELETE FROM jars WHERE environment=?').run(environment);
    this.jars.delete(environment);
  }
  async remove(environment:string,key:HttpCookieKey){
    await this.jar(environment).store.removeCookie(key.domain,key.path,key.name);
    this.persist(environment);
    return this.list(environment);
  }
}
