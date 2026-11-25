import {openSync,closeSync} from 'node:fs';
import Database from 'better-sqlite3';
import {isIP} from 'node:net';
import {Cookie,CookieJar,canonicalDomain} from 'tough-cookie';
import {collectCookieSecret} from './http-cookie-secrets';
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
  private persist(environment:string,jar=this.jar(environment)){
    const snapshot=jar.serializeSync()!;
    snapshot.cookies=snapshot.cookies.filter(row=>{
      const cookie=Cookie.fromJSON(row);
      return cookie?.isPersistent() && (cookie.expiryTime()??0)>Date.now();
    });
    if(snapshot.cookies.length)this.db.prepare('INSERT OR REPLACE INTO jars VALUES (?,?)').run(environment,JSON.stringify(snapshot));
    else this.db.prepare('DELETE FROM jars WHERE environment=?').run(environment);
  }
  header(environment:string,request:Pick<HttpRequest,'headers'|'url'>,secrets?:Set<string>){
    if(request.headers.some(([key])=>key.toLowerCase()==='cookie'))return '';
    const cookies=this.jar(environment).getCookiesSync(request.url);
    if(secrets)for(const c of cookies)collectCookieSecret(secrets,c.key,c.value,c.httpOnly);
    return cookies.map(c=>c.cookieString()).join('; ');
  }
  needsCookieForDraft(sent:SentRequest){
    if(!sent.edit || sent.edit.headerNames.includes('cookie'))return false;
    const cookie=sent.headers.find(([name])=>name.toLowerCase()==='cookie')?.[1];
    if(!cookie)return false;
    if(!URL.canParse(sent.url))return true;
    const available=new Set(this.jar(sent.environmentId??'').getCookiesSync(sent.url).map(item=>item.key));
    return cookie.split(';').some(pair=>!available.has(pair.split('=',1)[0]!.trim()));
  }
  receive(environment:string,url:string,lines:string[],secrets:Set<string>){
    if(!lines.length)return;
    const jar=this.jar(environment);
    for(const line of lines){
      const cookie=Cookie.parse(line);
      if(!cookie)continue;
      collectCookieSecret(secrets,cookie.key,cookie.value,cookie.httpOnly);
      // Resolve Max-Age at receipt. Reading a cookie must not extend its lifetime.
      if(typeof cookie.maxAge==='number' || cookie.maxAge==='-Infinity'){
        cookie.expires=new Date(Math.min(8640000000000000,Math.max(0,cookie.expiryTime(new Date())??0)));
        cookie.maxAge=null;
      }
      jar.setCookieSync(cookie,url,{ignoreError:true});
    }
    this.persist(environment);
  }
  list(environment:string):HttpCookie[]{
    return this.jar(environment).serializeSync()!.cookies.flatMap(row=>{
      const c=Cookie.fromJSON(row);
      if(!c?.domain || !c.path)return [];
      const expires=c.expiryTime()??Infinity;
      if(expires<=Date.now())return [];
      return [{name:c.key,value:c.value,domain:c.domain,path:c.path,hostOnly:!!c.hostOnly,secure:c.secure,httpOnly:c.httpOnly,expires:Number.isFinite(expires)?expires:null}];
    }).sort((a,b)=>a.domain.localeCompare(b.domain) || a.path.localeCompare(b.path) || a.name.localeCompare(b.name));
  }
  save(environment:string,input:HttpCookie,original:HttpCookieKey|null){
    const host=input.domain.replace(/^\./,'');
    const ip=host.startsWith('[') && host.endsWith(']')?host.slice(1,-1):host;
    const ipv6=isIP(ip)===6;
    if(!host || host.startsWith('.') || (!ipv6 && /[\s:/@?#%\\\[\]]/.test(host)))
      throw new Error('域名只需填写主机名或 IP 地址。');
    const origin=URL.parse('https://'+(ipv6?'['+ip+']':host));
    if(!origin)throw new Error('域名无效。');
    const domain=canonicalDomain(origin.hostname)!;
    if(input.expires!==null && (input.expires<=Date.now() || !Number.isFinite(new Date(input.expires).getTime())))
      throw new Error('请选择未来的到期时间。');

    const snapshot=this.jar(environment).serializeSync()!;
    const sameKey=(row:typeof snapshot.cookies[number],key:HttpCookieKey)=>
      row.domain===key.domain && row.path===key.path && (row.key??'')===key.name;
    const existing=original?snapshot.cookies.find(row=>sameKey(row,original)):undefined;
    if(original && !existing)throw new Error('该 Cookie 已不存在，请重新打开面板。');
    const collision=snapshot.cookies.find(row=>sameKey(row,{...input,domain}));
    if(collision && collision!==existing && (Cookie.fromJSON(collision)?.expiryTime()??0)>Date.now())
      throw new Error('该域名和路径已存在同名 Cookie，请编辑原条目。');

    // Stage the change in a copy so a rejected edit leaves the original key intact.
    if(existing!==collision)snapshot.cookies=snapshot.cookies.filter(row=>row!==existing && row!==collision);
    const jar=CookieJar.deserializeSync(snapshot);
    const cookie=(existing && Cookie.fromJSON(existing)) || new Cookie();
    Object.assign(cookie,{key:input.name,value:input.value,domain:input.hostOnly?null:domain,hostOnly:input.hostOnly,
      path:input.path,pathIsDefault:false,secure:input.secure,httpOnly:input.httpOnly,
      expires:input.expires===null?'Infinity':new Date(input.expires),maxAge:null});
    if(!jar.setCookieSync(cookie,origin,{ignoreError:true}))throw new Error('此 Cookie 的域名、作用范围或安全标记无效。');
    this.persist(environment,jar);
    this.jars.set(environment,jar);
    return this.list(environment);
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
