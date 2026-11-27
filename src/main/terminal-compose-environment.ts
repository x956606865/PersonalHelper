import type {ComposeEnvironmentRow} from '../contracts/terminal-docker';
import {sensitiveKey} from '../contracts/http-environment';

function confidential(name:string,value:string|null) {
  return sensitiveKey(name) || /passwd|credential|(?:^|_)(?:pwd|auth|cookie|dsn|uri|.*key)(?:_|$)/i.test(name)
    || !!value && (/:\/\/[^/\s]+@/.test(value) || /-----BEGIN [\w ]*PRIVATE KEY-----/.test(value));
}

export function compareEnvironment(config:Record<string,string|null>,entries:string[]|undefined):ComposeEnvironmentRow[] {
  const actual=new Map<string,string>();
  for(const entry of entries ?? []){
    const split=entry.indexOf('=');
    if(split>=0)actual.set(entry.slice(0,split),entry.slice(split+1));
  }
  const names=new Set([...Object.keys(config),...actual.keys()]);
  const rows:ComposeEnvironmentRow[]=[];
  for(const name of names){
    const declared=Object.hasOwn(config,name);
    const expected=declared ? config[name] ?? null : null;
    const value=actual.get(name) ?? null;
    const mask=confidential(name,expected) || confidential(name,value);
    rows.push({name,configured:mask && expected!==null?'••••':expected,
      actual:mask && value!==null?'••••':value,
      status:!entries?'noContainer':!declared?'containerOnly':expected===value?'same':'changed'});
  }
  const order={changed:0,same:1,noContainer:1,containerOnly:2};
  return rows.sort((a,b)=>order[a.status]-order[b.status] || a.name.localeCompare(b.name));
}
