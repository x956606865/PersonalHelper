import type {HttpRequest,RequestExample,SavedRequest} from '../http-client';
import type {Candidate,ImportPreview} from './common';

type HttpEntry=Exclude<SavedRequest,{kind:'websocket'}>;
type Source=NonNullable<HttpEntry['openApi']>;
export type SourceLocation={kind:'url'|'file';value:string;label:string};
export type ImportAction='新增'|'更新'|'跳过';

async function digest(text:string){
  const hash=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text));
  return Array.from(new Uint8Array(hash),n=>n.toString(16).padStart(2,'0')).join('');
}

export async function prepareReimport(preview:ImportPreview,library:SavedRequest[],location?:SourceLocation){
  const documentId=location?await digest(location.kind+'\n'+location.value):crypto.randomUUID();
  const label=preview.openApiTitle+(location?' · '+location.label:'');
  const documents=new Map<string,{label:string;destinationId?:string}>();
  const existing=new Map<string,HttpEntry>();
  const unlinked=new Map<string,HttpEntry[]>();
  for(const entry of library){
    if(entry.kind==='websocket')continue;
    if(!entry.openApi){
      const key=legacyOperation(entry.request);
      const values=unlinked.get(key)??[];
      values.push(entry);unlinked.set(key,values);
      continue;
    }
    const source=entry.openApi;
    documents.set(source.documentId,{label:source.label,destinationId:source.destinationId});
    existing.set(operation(source.documentId,source.method,source.path),entry);
  }
  const fingerprints=new Map<string,string>();
  await Promise.all(preview.items.map(async item=>{
    const examples=item.examples?.map(({id,...definition})=>definition);
    fingerprints.set(item.id,await digest(JSON.stringify([item.name,item.request,examples])));
  }));
  return {documentId,label,documents,existing,unlinked,fingerprints};
}
export type ReimportPlan=Awaited<ReturnType<typeof prepareReimport>>;

function operation(id:string,method:HttpRequest['method'],path:string){return JSON.stringify([id,method,path]);}

function legacyOperation(request:HttpRequest){return operation('',request.method,request.url.split(/[?#]/,1)[0]!);}

// The document version can change without changing this operation.
function sameReference(previous:HttpEntry['reference'],incoming:Candidate['reference']){
  if(!previous || !incoming)return previous===incoming;
  function comparable(ref:NonNullable<Candidate['reference']>){
    const {info,...definition}=JSON.parse(ref.document);
    return JSON.stringify([definition,ref.servers,ref.security]);
  }
  return comparable(previous)===comparable(incoming);
}
export function importRow(plan:ReimportPlan,documentId:string,item:Candidate,link?:string){
  const path=item.openApiPath!;
  const tracked=plan.existing.get(operation(documentId,item.request.method,path));
  const candidates=tracked?[]:plan.unlinked.get(legacyOperation(item.request))??[];
  const previous=tracked??candidates.find(entry=>entry.id===link);
  const source:Source={documentId,label:plan.documents.get(documentId)?.label??plan.label,method:item.request.method,path,
    fingerprint:plan.fingerprints.get(item.id)!};
  const sameRequest=previous?.openApi?.fingerprint===source.fingerprint;
  const unchanged=sameRequest && JSON.stringify(previous?.parameters)===JSON.stringify(item.parameters)
    && sameReference(previous?.reference,item.reference)
    && JSON.stringify(previous?.bodyDefinition)===JSON.stringify(item.bodyDefinition);
  const action:ImportAction=!previous?'新增':unchanged?'跳过':'更新';
  return {action,previous,source,candidates,sameRequest};
}

export function mergeExamples(previous:RequestExample[]=[],incoming:RequestExample[]=[]){
  const originalIds=new Map(previous.filter(ex=>ex.importKey).map(ex=>[ex.importKey,ex.id]));
  const manual=previous.filter(ex=>!ex.importKey);
  function content({id,importKey,...example}:RequestExample){return JSON.stringify(example);}
  const retained=new Set(manual.map(content));
  const imported=incoming.filter(ex=>!retained.has(content(ex))).map(ex=>({...ex,id:originalIds.get(ex.importKey)??ex.id}));
  const merged=[...imported,...manual];
  return merged.length?merged:undefined;
}
