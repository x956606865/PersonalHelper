import type {HttpRequest,RequestExample} from './http-client';
import type {archiveValues} from './http-archive-values';
import type {HttpAuth} from './http-auth';
import {encodeHttpPairs,queryParts,sensitiveKey} from './http-environment';
import {allowsHttpBody} from './http-method';

export function exampleValues(request:HttpRequest,baseHeaders:HttpRequest['headers']=request.headers){
  const {body,pausedForm,multipart,binary,pathParams}=request;
  const contentType=request.headers.find(([key])=>key.toLowerCase()==='content-type')?.[1];
  const editable=(key:string)=>!sensitiveKey(key) && !/^(?:content-type|cookie|(?:proxy-)?authorization|host|content-length)$/i.test(key);
  const changed=new Set(request.headers.filter(([key])=>editable(key)).map(([key])=>key.toLowerCase()));
  for(const name of changed){
    const values=(headers:HttpRequest['headers'])=>headers.filter(([key])=>key.toLowerCase()===name).map(([,value])=>value);
    if(JSON.stringify(values(request.headers))===JSON.stringify(values(baseHeaders)))changed.delete(name);
  }
  const headerOverrides=changed.size?request.headers.filter(([key])=>changed.has(key.toLowerCase())):undefined;
  return {headerOverrides,query:queryParts(request.url).query,pathParams,body,pausedForm,contentType,multipart,binary};
}

type ExampleValues=Pick<RequestExample,'query'|'body'|'pausedForm'|'pathParams'|'contentType'|'multipart'|'binary'|'headerOverrides'|'source'>;

export function applyExample(request:HttpRequest,example:ExampleValues,previous?:RequestExample,baseHeaders:HttpRequest['headers']=request.headers):HttpRequest{
  const method=example.source?.method??request.method;
  const {base,fragment}=queryParts(example.source?.url??request.url);
  function inheritedHeaders(){
    const restore=new Set(previous?.headerOverrides?.map(([key])=>key.toLowerCase()));
    const override=new Set(example.headerOverrides?.map(([key])=>key.toLowerCase()));
    const headers=[...request.headers.filter(([key])=>!restore.has(key.toLowerCase())),...baseHeaders.filter(([key])=>restore.has(key.toLowerCase()))]
      .filter(([key])=>key.toLowerCase()!=='content-type' && !override.has(key.toLowerCase()));
    if(example.headerOverrides)headers.push(...example.headerOverrides);
    if(example.contentType)headers.push(['Content-Type',example.contentType]);
    return headers;
  }
  const canSendBody=allowsHttpBody(method);
  return {...request,method,url:base+(example.query?'?'+example.query:'')+fragment,headers:example.source?.headers??inheritedHeaders(),pathParams:example.pathParams,
    body:canSendBody?example.body:'',pausedForm:canSendBody?example.pausedForm:undefined,multipart:canSendBody?example.multipart:undefined,binary:canSendBody?example.binary:undefined};
}

// Capture the editor values used for this send, retaining variable references and file names only.
export function sentExampleRequest(request:HttpRequest,auth:HttpAuth|undefined,values:ReturnType<typeof archiveValues>){
  const pairs=(rows:[string,string][]):[string,string][]=>rows.map(([key,value])=>[key,values.field(key,value)]);
  function queryText(raw:string){
    return raw.split('&').map(row=>{
      const pair=new URLSearchParams(row).entries().next().value;
      if(!pair)return row;
      const safe=values.field(pair[0],pair[1]);
      return safe===pair[1]?row:encodeHttpPairs([[pair[0],safe]]);
    }).join('&');
  }
  const {base,query,fragment}=queryParts(request.url);
  const contentType=request.headers.find(([key])=>key.toLowerCase()==='content-type')?.[1];
  const form=contentType?.split(';')[0]?.trim().toLowerCase()==='application/x-www-form-urlencoded';
  return {
    source:{method:request.method,url:values.text(base+fragment),headers:pairs(request.headers),auth},
    query:queryText(query),pathParams:pairs(request.pathParams??[]),contentType,
    body:form?queryText(request.body):values.body(request.body),
    binary:request.binary,multipart:request.multipart?.map(part=>part.kind==='file'?part:{...part,value:values.field(part.name,part.mediaType?values.body(part.value):part.value)}),
  };
}
