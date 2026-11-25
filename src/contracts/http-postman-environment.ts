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
  const safe=archiveValues(variables.filter(v=>v.value && confidential(v)));
  return variables.map(v=>{
    const secret=confidential(v) || safe.text(v.value)!==v.value;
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
