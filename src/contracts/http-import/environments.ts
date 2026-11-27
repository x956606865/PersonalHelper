import {httpEnvironment,type HttpEnvironment} from '../http-environment';
import {readPostmanEnvironment} from '../http-postman-environment';
import {ImportPreview,literal,obj,rows,str,type Fields} from './common';

type Variable=HttpEnvironment['variables'][number];

function add(preview:ImportPreview,name:unknown,variables:Variable[]){
  const env=httpEnvironment.safeParse({id:crypto.randomUUID(),name,variables});
  if(env.success)preview.environments.push(env.data);
  else preview.warnings.add('环境「'+(str(name)||'未命名')+'」无法导入，请检查环境名、变量名称、数量和长度。');
}

function lineage(env:Fields,parent:(row:Fields)=>Fields|undefined){
  const chain:Fields[]=[];
  for(let row:Fields|undefined=env;row;row=parent(row)){
    if(chain.includes(row))throw new Error('环境的继承关系存在循环。');
    chain.unshift(row);
  }
  return chain;
}

export function standaloneEnvironments(data:unknown){
  const doc=obj(data);
  if(doc._postman_variable_scope==='environment' || (!doc._postman_variable_scope && doc.name && Array.isArray(doc.values) && rows(doc.values).every(v=>typeof v.key==='string'))){
    const result=new ImportPreview('Postman');
    result.environments.push(readPostmanEnvironment(doc));
    return result;
  }
  const bruno=obj(doc.info).type==='bruno-environment';
  const entries=Array.isArray(data)?rows(data):[doc];
  const hopp=entries.length>0 && entries.every(e=>typeof e.name==='string' && Array.isArray(e.variables) &&
    (typeof e.v==='number' || rows(e.variables).every(v=>typeof v.key==='string'))) &&
    entries.some(e=>typeof e.v==='number' || rows(e.variables).length>0);
  if(!bruno && !hopp)return;
  const preview=new ImportPreview(bruno?'Bruno':'Hoppscotch');
  const environments=bruno && Array.isArray(doc.environments)?rows(doc.environments):entries;
  const byName=new Map(environments.map(e=>[e.name,e]));
  for(const env of environments){
    const variables=new Map<string,Variable>();
    for(const layer of lineage(env,row=>bruno?byName.get(row.extends):undefined)){
      if(!Array.isArray(layer.variables))throw new Error('环境文件缺少变量列表。');
      if(bruno && layer.extends && !byName.has(layer.extends))preview.warnings.add('环境「'+str(layer.name)+'」缺少父环境「'+str(layer.extends)+'」，仅导入文件内的变量。');
      for(const v of rows(layer.variables)){
        const key=str(bruno?v.name:v.key);
        variables.set(key,{key,value:bruno?literal(v.value):(literal(v.currentValue) || literal(v.initialValue) || literal(v.value)),
          secret:v.secret===true || variables.get(key)?.secret===true,enabled:v.enabled!==false});
      }
    }
    add(preview,env.name,[...variables.values()]);
  }
  return preview;
}

export function insomniaEnvironments(preview:ImportPreview,doc:Fields){
  function variables(env:Fields,parent:Variable[]){
    const values=new Map(parent.map(v=>[v.key,v]));
    const secrets=new Set(Array.isArray(env.confidentialKeys)?env.confidentialKeys:[]);
    for(const [key,value] of Object.entries(obj(env.data))){
      values.set(key,{key,value:literal(value),secret:secrets.has(key) || values.get(key)?.secret===true});
    }
    return [...values.values()];
  }
  if(Array.isArray(doc.resources)){
    const envs=rows(doc.resources).filter(r=>r._type==='environment');
    const byId=new Map(envs.map(e=>[e._id,e]));
    for(const env of envs){
      const chain=lineage(env,e=>byId.get(e.parentId));
      add(preview,env.name,chain.reduce<Variable[]>((parent,e)=>variables(e,parent),[]));
    }
  }else if(doc.environments){
    const base=obj(doc.environments),inherited=variables(base,[]);
    add(preview,base.name??doc.name,inherited);
    for(const child of rows(base.subEnvironments))add(preview,child.name,variables(child,inherited));
  }
}
