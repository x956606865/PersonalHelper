import {visit} from 'jsonc-parser/lib/esm/main';
import type {HttpAuth} from './http-auth';
import {sensitiveKey,type HttpEnvironment} from './http-environment';

// Templates are never resolved. An archived payload can already contain an environment credential.
export function credentialVariableNames(policies:(HttpAuth|undefined)[]){
  return new Set(policies.flatMap(auth=>auth?.kind==='basic'?[auth.passwordVariable]:auth?.kind==='oauth2'?[auth.clientSecretVariable]:
    auth && 'variable' in auth?[auth.variable]:[]));
}
export function credentialVariables(environments:HttpEnvironment[],policies:(HttpAuth|undefined)[]){
  const credentialNames=credentialVariableNames(policies);
  return environments.flatMap(env=>env.variables).filter(v=>v.value && (v.secret || sensitiveKey(v.key) || credentialNames.has(v.key)));
}

export function archiveValues(variables:{key:string;value:string}[],hidden:Iterable<string>=[]){
  const secrets=new Map<string,string>();
  for(const value of hidden)if(value)secrets.set(value,'••••');
  for(const variable of variables)if(variable.value)secrets.set(variable.value,'{{'+variable.key+'}}');
  const escape=(value:string)=>value.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
  const literals=[...secrets.keys()].sort((a,b)=>b.length-a.length);
  const matcher=literals.length?new RegExp('\\{\\{\\s*\\w+\\s*\\}\\}|'+literals.map(value=>value.length>=8?escape(value):'(?<![\\p{L}\\p{N}_])'+escape(value)+'(?![\\p{L}\\p{N}_])').join('|'),'gu'):undefined;
  function text(value:string){return matcher?value.replace(matcher,match=>secrets.get(match)??match):value;}
  function field(key:string,value:string){
    if(!value)return value;
    const auth=/^(?:proxy-)?authorization$/i.test(key);
    if(!auth && !sensitiveKey(key) && !/^(?:set-)?cookie$/i.test(key))return text(value);
    const scheme=auth?value.match(/^(Bearer|Basic)\s+/i)?.[0]??'':'';
    const secret=value.slice(scheme.length);
    if(/^\{\{\s*\w+\s*\}\}$/.test(secret))return value;
    const variable=/^bearer/i.test(scheme)?'token':key.replace(/\W/g,'_').replace(/^(?=\d)/,'_');
    return scheme+(secrets.get(secret)??'{{'+variable+'}}');
  }
  function body(source:string){
    if(!/^\s*[[{]/.test(source))return text(source);
    const pieces:string[]=[];
    let start=0,invalid=false;
    visit(source,{onError:()=>{invalid=true;},onLiteralValue:(value,offset,length,_line,_column,path)=>{
      if(typeof value!=='string')return;
      const key=path().at(-1);
      const safe=typeof key==='string'?field(key,value):text(value);
      if(safe!==value){pieces.push(source.slice(start,offset),JSON.stringify(safe));start=offset+length;}
    }});
    return invalid?text(source):pieces.join('')+source.slice(start);
  }
  return {text,field,body};
}
