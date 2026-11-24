import {mkdir,readdir,readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {httpRequest,savedRequest,type HttpResponse} from '../contracts/http-client';
import {z} from 'zod';
import {httpEnvironment} from '../contracts/http-environment';
import {writeJsonFile} from './json-file';

async function listEntries<T extends {name:string}>(directory:string,schema:z.ZodType<T>){
  await mkdir(directory,{recursive:true,mode:0o700});
  const files=(await readdir(directory)).filter(name=>/^[a-f\d-]{36}\.json$/i.test(name));
  const entries=await Promise.all(files.map(async name=>schema.parse(JSON.parse(await readFile(join(directory,name),'utf8')))));
  return entries.sort((a,b)=>a.name.localeCompare(b.name));
}

export const listRequests=(directory:string)=>listEntries(directory,savedRequest);
export const listEnvironments=(directory:string)=>listEntries(directory,httpEnvironment);
export async function saveEnvironment(directory:string,input:unknown){
  const entry=httpEnvironment.parse(input);
  await mkdir(directory,{recursive:true,mode:0o700});
  await writeJsonFile(join(directory,entry.id+'.json'),entry);
}

export async function saveRequest(directory:string,input:unknown){
  const entry=savedRequest.parse(input);
  await mkdir(directory,{recursive:true,mode:0o700});
  await writeJsonFile(join(directory,entry.id+'.json'),entry);
}

export async function sendRequest(input:unknown):Promise<HttpResponse>{
  const request=httpRequest.parse(input);
  const started=performance.now();
  const response=await fetch(request.url,{
    method:request.method,headers:request.headers.filter(([key])=>key.toLowerCase()!=='content-length'),
    body:request.method==='POST'?request.body:undefined,
    redirect:'manual',signal:AbortSignal.timeout(60000),
  });
  const reader=response.body?.getReader();
  const limit=2*1024*1024;
  const decoder=new TextDecoder();
  const parts:string[]=[];
  let bytes=0,truncated=false;
  while(reader){
    const {value,done}=await reader.read();
    if(done)break;
    const remaining=limit-bytes;
    parts.push(decoder.decode(value.subarray(0,remaining),{stream:true}));
    bytes+=value.length;
    if(bytes>limit){truncated=true;await reader.cancel();break;}
  }
  parts.push(decoder.decode());
  return {status:response.status,statusText:response.statusText,elapsed:Math.round(performance.now()-started),body:parts.join(''),truncated};
}
