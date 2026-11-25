import type {HttpRequest} from '../http-client';
import {encodeHttpPairs} from '../http-environment';
import {obj,str,literal,type Fields,type Pair} from './common';
import type {Resolve} from './openapi-operation';

export function formBody(request:HttpRequest,mime:string,schema:Fields,values:unknown,encoding:Fields,resolve:Resolve){
  const multipart=mime==='multipart/form-data';
  const query:Pair[]=[];
  if(multipart)request.multipart=[];
  const required=new Set(Array.isArray(schema.required)?schema.required:[]);
  const exampleValues=obj(values);
  for(const [name,raw] of Object.entries(obj(schema.properties))){
    const field=resolve(raw),item=field.type==='array'?resolve(field.items):field;
    if(field.readOnly)continue;
    const sample=[Object.hasOwn(exampleValues,name)?exampleValues[name]:undefined,field.example,Array.isArray(field.examples)?field.examples[0]:undefined,
      field.default,Array.isArray(field.enum)?field.enum[0]:undefined].find(value=>value!==undefined);
    const disabled=!required.has(name) && sample===undefined?true:undefined;
    const partType=str(obj(encoding[name]).contentType).trim();
    if(multipart && (item.format==='binary' || item.type==='file' || item.contentMediaType==='application/octet-stream')){
      const type=partType||str(item.contentMediaType);
      request.multipart!.push({kind:'file',name,disabled,mediaType:/^[\w.+-]+\/[\w.+-]+$/.test(type)?type:undefined});
      continue;
    }
    const objectField=field.type==='object' || !!field.properties;
    const jsonPart=partType?partType.split(';',1)[0]!.trim().toLowerCase()==='application/json':objectField;
    if(multipart && jsonPart){
      const empty=field.type==='array'?'[]':objectField?'{}':'';
      request.multipart!.push({kind:'text',mediaType:'application/json',name,disabled,value:sample===undefined?empty:JSON.stringify(sample,null,2)});
      continue;
    }
    const explode=obj(encoding[name]).explode!==false;
    const parts=Array.isArray(sample)?explode?sample:[sample.map(literal).join(',')]:[sample];
    for(const v of parts.length?parts:['']){
      if(multipart)request.multipart!.push({kind:'text',name,value:literal(v),disabled});
      else if(disabled)(request.pausedForm??=[]).push({index:query.length+(request.pausedForm?.length??0),pair:[name,literal(v)]});
      else query.push([name,literal(v)]);
    }
  }
  if(!multipart)request.body=encodeHttpPairs(query);
}

export function queryValues(name:string,value:unknown,p:Fields):Pair[]{
  const explode=p.explode??(p.style===undefined || p.style==='form');
  if(Array.isArray(value)){
    if(p.collectionFormat==='multi' || (!p.collectionFormat && explode))return value.map(v=>[name,literal(v)]);
    const delimiter=p.style==='spaceDelimited' || p.collectionFormat==='ssv'?' ':p.style==='pipeDelimited' || p.collectionFormat==='pipes'?'|':p.collectionFormat==='tsv'?'\t':',';
    return [[name,value.map(literal).join(delimiter)]];
  }
  if(value && typeof value==='object'){
    const entries=Object.entries(value);
    if(p.style==='deepObject')return entries.map(([k,v])=>[name+'['+k+']',literal(v)]);
    if(explode)return entries.map(([k,v])=>[k,literal(v)]);
    return [[name,entries.flatMap(([k,v])=>[k,literal(v)]).join(',')]];
  }
  return [[name,literal(value)]];
}
