import {z} from 'zod';
import {archiveValues} from './http-archive-values';
import {httpEnvironment,sensitiveKey,variableKey,type HttpEnvironment} from './http-environment';

const document=z.object({
  _postman_variable_scope:z.literal('environment').optional(),
  name:httpEnvironment.shape.name,
  values:z.array(z.object({
    key:variableKey,value:z.union([z.string(),z.number(),z.boolean(),z.null()]).optional(),
    type:z.string().optional(),enabled:z.boolean().optional(),
  })).max(128),
});

export function portableVariables(variables:HttpEnvironment['variables'],credentialKeys:ReadonlySet<string>){
  const confidential=(v:typeof variables[number])=>v.secret || sensitiveKey(v.key) || credentialKeys.has(v.key) || /^(?:authorization|cookie|bearer)$/i.test(v.key);
  const credentials=variables.filter(v=>v.value && confidential(v));
  const safe=archiveValues(credentials);
  const longCredentials=credentials.filter(v=>v.value.length>=8);
  const hostValues=archiveValues(credentials.map(v=>({...v,value:v.value.toLowerCase()})));
  const publicLabel=(part:string)=>/^(?:dev|development|qa|test|testing|stage|staging|prod|production|local|v\d+(?:\.\d+)*)$/i.test(part);
  const secretField=(key:string)=>sensitiveKey(key) || credentialKeys.has(key) || /^(?:access[_-]?key|authorization|cookie|bearer)$/i.test(key);
  function containsCredential(value:string){
    const matches=(text:string)=>safe.text(text)!==text;
    const url=URL.parse(value);
    if(!url || !['http:','https:','ws:','wss:'].includes(url.protocol))return matches(value);
    if(url.username || url.password)return true;
    // Hosts are case-insensitive. Short credentials often coincide with deployment
    // names or versions in public base URLs (dev.api.example.com/dev/v1).
    if(longCredentials.some(v=>url.hostname.includes(v.value.toLowerCase())))return true;
    if(url.hostname.split('.').some(label=>!publicLabel(label) && hostValues.text(label)!==label))return true;
    const segments=url.pathname.split('/').map(segment=>{
      try{return decodeURIComponent(segment);}catch{return segment;}
    });
    const path=segments.join('/');
    if(longCredentials.some(v=>path.includes(v.value)))return true;
    if(segments.some((part,i)=>matches(part) && (!publicLabel(part) || (i>0 && secretField(segments[i-1]!)))))return true;
    if(matches(url.hash) || matches(url.search))return true;
    for(const [key,param] of [...url.searchParams,...new URLSearchParams(url.hash.slice(1))]){
      if(matches(param) || (secretField(key) && param && !/^\{\{\s*\w+\s*\}\}$/.test(param)))return true;
    }
    return false;
  }
  return variables.map(v=>{
    const secret=confidential(v) || containsCredential(v.value);
    return {...v,secret,value:secret?'':v.value};
  });
}

export function availableEnvironmentName(name:string,existingNames:string[]){
  let label=name;
  for(let i=2;existingNames.includes(label);i++){
    const suffix=' ('+i+')';label=name.slice(0,120-suffix.length)+suffix;
  }
  return label;
}

export function postmanEnvironment(env:HttpEnvironment,credentialKeys:ReadonlySet<string>){
  return {id:env.id,name:env.name,_postman_variable_scope:'environment',values:portableVariables(env.variables,credentialKeys)
    .map(v=>({key:v.key,value:v.value,type:v.secret?'secret':'default',enabled:v.enabled!==false}))};
}

export function importPostmanEnvironment(text:string,credentialKeys:ReadonlySet<string>,existingNames:string[]):HttpEnvironment{
  let data:unknown;
  try{data=JSON.parse(text.replace(/^\uFEFF/,''));}catch{throw new Error('文件不是有效的 JSON。');}
  const parsed=document.safeParse(data);
  if(!parsed.success)throw new Error('请选择 Postman 环境 JSON 文件。环境需有名称，最多支持 128 个变量，变量名只支持字母、数字和下划线，且不能以数字开头。');
  const {name,values}=parsed.data;
  const label=availableEnvironmentName(name,existingNames);
  const variables=portableVariables(values.map(v=>({key:v.key,value:String(v.value??''),secret:v.type==='secret',enabled:v.enabled})),credentialKeys);
  const env=httpEnvironment.safeParse({id:crypto.randomUUID(),name:label,variables});
  if(!env.success)throw new Error('请检查是否有重复的变量名，或超过 32768 字符的变量值。');
  return env.data;
}
