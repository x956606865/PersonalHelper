import type {HttpRequest,RequestExample} from './http-client';
import {queryParts,sensitiveKey} from './http-environment';
import {allowsHttpBody} from './http-method';

export function exampleValues(request:HttpRequest,baseHeaders:HttpRequest['headers']=request.headers){
  const {body,multipart,binary,pathParams}=request;
  const contentType=request.headers.find(([key])=>key.toLowerCase()==='content-type')?.[1];
  const editable=(key:string)=>!sensitiveKey(key) && !/^(?:content-type|cookie|(?:proxy-)?authorization|host|content-length)$/i.test(key);
  const changed=new Set(request.headers.filter(([key])=>editable(key)).map(([key])=>key.toLowerCase()));
  for(const name of changed){
    const values=(headers:HttpRequest['headers'])=>headers.filter(([key])=>key.toLowerCase()===name).map(([,value])=>value);
    if(JSON.stringify(values(request.headers))===JSON.stringify(values(baseHeaders)))changed.delete(name);
  }
  const headerOverrides=changed.size?request.headers.filter(([key])=>changed.has(key.toLowerCase())):undefined;
  return {headerOverrides,query:queryParts(request.url).query,pathParams,body,contentType,multipart,binary};
}

type ExampleValues=Pick<RequestExample,'query'|'body'|'pathParams'|'contentType'|'multipart'|'binary'|'headerOverrides'>;

export function applyExample(request:HttpRequest,example:ExampleValues,previous?:RequestExample,baseHeaders:HttpRequest['headers']=request.headers):HttpRequest{
  const {base,fragment}=queryParts(request.url);
  const restore=new Set(previous?.headerOverrides?.map(([key])=>key.toLowerCase()));
  const override=new Set(example.headerOverrides?.map(([key])=>key.toLowerCase()));
  const headers=[...request.headers.filter(([key])=>!restore.has(key.toLowerCase())),...baseHeaders.filter(([key])=>restore.has(key.toLowerCase()))]
    .filter(([key])=>key.toLowerCase()!=='content-type' && !override.has(key.toLowerCase()));
  if(example.headerOverrides)headers.push(...example.headerOverrides);
  if(example.contentType)headers.push(['Content-Type',example.contentType]);
  const canSendBody=allowsHttpBody(request.method);
  return {...request,url:base+(example.query?'?'+example.query:'')+fragment,headers,pathParams:example.pathParams,
    body:canSendBody?example.body:'',multipart:canSendBody?example.multipart:undefined,binary:canSendBody?example.binary:undefined};
}
