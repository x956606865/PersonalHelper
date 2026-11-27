import type {HttpEnvironment} from '../http-environment';
import type {BodyDefinition} from '../http-body-definition';
import type {HttpAuth} from '../http-auth';
import {exampleValues} from '../http-examples';
import {httpTemplate,requestExample,type RequestExample,type HttpRequest,type ApiReference,type OpenApiParameter,type PausedRows} from '../http-client';
import {allowsHttpBody,httpMethods} from '../http-method';
import {encodeHttpPairs,hasVariables,queryParts,sensitiveKey} from '../http-environment';

export type Fields=Record<string,unknown>;
export type Pair=[string,string];
export const obj=(v:unknown):Fields=>v!==null && typeof v==='object' && !Array.isArray(v)?v as Fields:{};
export const rows=(v:unknown):Fields[]=>Array.isArray(v)?v.map(obj):[];
export const str=(v:unknown)=>typeof v==='string'?v:'';
export const literal=(v:unknown)=>v==null?'':typeof v==='string'?v:JSON.stringify(v);
export const active=(v:unknown)=>rows(v).filter(row=>row.disabled!==true && row.enabled!==false && row.enable!==false);
export const pairs=(v:unknown):Pair[]=>active(v).map(row=>[str(row.key??row.name),literal(row.value??row.example??row.default)] as Pair).filter(([name])=>name!=='');
export function pausedQueryRows(input:unknown):PausedRows['query']{
  const entries=rows(input).filter(row=>str(row.key??row.name));
  return entries.flatMap((row,index)=>row.disabled===true || row.enabled===false || row.enable===false
    ?[{index,pair:[str(row.key??row.name),literal(row.value??row.example??row.default)] as Pair}]:[]);
}
export function appendQuery(url:string,params:Pair[]){
  if(!params.length)return url;
  const {base,query,fragment}=queryParts(url);
  return base+'?'+[query,encodeHttpPairs(params)].filter(Boolean).join('&')+fragment;
}
export function setHeader(request:HttpRequest,name:string,value:string){
  if(value && !request.headers.some(([key])=>key.toLowerCase()===name.toLowerCase()))request.headers.push([name,value]);
}
export function draft(method:unknown,url:string):HttpRequest{
  const normalized=str(method).toUpperCase();
  const supported=httpMethods.find(m=>m===normalized);
  if(!supported)throw new Error('未支持的 HTTP 方法 '+normalized);
  return {url,method:supported,headers:[],body:''};
}
export function setForm(request:HttpRequest,params:unknown,mime:string){
  if(!allowsHttpBody(request.method))return;
  if(mime.startsWith('multipart/form-data')){
    request.multipart=rows(params).flatMap((row):NonNullable<HttpRequest['multipart']>=>{
      const name=str(row.name??row.key);
      const disabled=row.disabled===true || row.enabled===false || row.enable===false?true:undefined;
      if(disabled && !name)return [];
      if(row.type!=='file' && !row.fileName)return [{kind:'text',disabled,name,value:literal(row.value),mediaType:row.contentType==='application/json'?'application/json':undefined}];
      const sources=Array.isArray(row.src)?row.src:[row.src??row.fileName??row.value];
      return (sources.length?sources:['']).map(file=>({kind:'file' as const,disabled,name,hint:str(file).split(/[/\\]/).pop(),mediaType:str(row.contentType)||undefined}));
    });
  }else{
    const paused=pausedQueryRows(params);
    if(paused.length)request.pausedForm=paused;
    request.body=encodeHttpPairs(pairs(params));setHeader(request,'Content-Type','application/x-www-form-urlencoded');
  }
}
export interface Candidate {reference?:ApiReference;bodyDefinition?:BodyDefinition;openApiPath?:string;parameters?:OpenApiParameter[];id:string;name:string;groups:string[];request:HttpRequest;examples?:RequestExample[];auth?:HttpAuth;inheritedAuth?:HttpAuth;paused?:PausedRows}
export class ImportPreview {
  openApiTitle?:string;
  items:Candidate[]=[];
  environments:HttpEnvironment[]=[];
  warnings=new Set<string>();
  emptyFolders:string[][]=[];
  folderAuth=new Map<string,HttpAuth>();
  constructor(public format:string){}
  add(name:string,groups:string[],read:()=>HttpRequest){
    try{
      const request=read();
      const parsed=httpTemplate.safeParse(request);
      if(!parsed.success)throw new Error('地址、请求头或正文格式无效');
      if(request.headers.some(([key,value])=>value && !hasVariables(value) && (sensitiveKey(key) || /^(?:cookie|(?:proxy-)?authorization)$/i.test(key))))
        this.warnings.add('部分请求头含有凭据，导入后会随请求保存。');
      if(groups.some(group=>group.length>120))throw new Error('文件夹名称超过 120 字');
      const item:Candidate={id:crypto.randomUUID(),name:(name.trim()||request.method+' '+request.url).slice(0,120),groups:groups.filter(Boolean),request:parsed.data};
      this.items.push(item);return item;
    }catch(error){this.warnings.add((name||'未命名请求')+'：'+(error instanceof Error?error.message:'无法导入'));}
  }
  addExample(item:Candidate,name:string,read:()=>HttpRequest,response?:RequestExample['response'],pausedQuery?:PausedRows['query']){
    try{
      const request=httpTemplate.parse(read());
      const example=requestExample.parse({...exampleValues(request,item.request.headers),pausedQuery:pausedQuery?.length?pausedQuery:undefined,id:crypto.randomUUID(),name:name.trim().slice(0,120)||'示例 '+((item.examples?.length??0)+1),response});
      (item.examples??=[]).push(example);return example;
    }catch{this.warnings.add(item.name+' / '+name+'：示例格式无效，已跳过。');}
  }

}
