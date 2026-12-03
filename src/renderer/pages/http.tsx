import {BaseUrlField} from './http-base-url-field';
import {InheritedQueryEditor} from './http-inherited-query';
import {inheritedQuery,withQueryDefaults,type QueryDefault} from '../../contracts/http-query-defaults';
import {useBrowserLogin} from './http-browser-login';
import {HttpSplitLayout,type RequestScroll} from './http-split-layout';
import {readBodyDefinition} from '../../contracts/http-body-definition';
import {resolver} from '../../contracts/http-import/openapi-operation';
import {obj} from '../../contracts/http-import/common';
import {OperationDocs} from './http-operation-docs';
import {apiDefinition,requestRoute,sameRoute,splitApiAddress} from '../../contracts/project-knowledge-apis';
import {ApiKnowledgeDialog} from './project-knowledge-apis';
import {ParameterName} from './http-parameter-definition';
import {VariableField,VariableOptions} from './http-variable-field';
import {archiveValues,credentialVariableNames,credentialVariables} from '../../contracts/http-archive-values';
import {ExampleManager,ExampleNameDialog,ExampleResponseDialog,type ExampleAction} from './http-examples';
import {applyExample,exampleValues,sentExampleRequest} from '../../contracts/http-examples';
import type {RequestExample} from '../../contracts/http-client';
import {Activity,useEffect,useEffectEvent,useLayoutEffect,useMemo,useRef,useState,type ClipboardEvent,type KeyboardEvent} from 'react';
import {importCurl} from '../../contracts/http-curl';
import {isCurl} from '../../contracts/http-import';
import {httpTemplate,httpTimeout,maxTimeoutSeconds,type ProjectPolicy,type HttpRequest,type HttpFolder,type SavedRequest,type PausedRows,type HttpSendResult,type HttpStreamEvent} from '../../contracts/http-client';
import type {HttpWorkspace,WorkspaceLayout,WorkspaceTab} from '../../contracts/http-workspace';
import {httpMethods,allowsHttpBody} from '../../contracts/http-method';
import {protectEnvironment,inheritedBaseUrl,isEnvironmentPath,variableKey,dynamicKeys,requestDynamicValues,encodeHttpPairs,hasVariables,maskHttpText,queryCredentialForms,queryParts,resolveHttpDraft,sensitiveKey,withoutQueryParameters,type HttpEnvironment} from '../../contracts/http-environment';
import {pairRows,queryRows,splitRows,splitQueryRows,type PairRow,type BlankQueryRow} from './http-pair-rows';
import {applyAuth,folderAuthChain,httpAuth,type HttpAuth} from '../../contracts/http-auth';
import {AuthFields} from './http-auth';
import {FolderSelect,HttpLibrary,indexFolders,folderAuthSource,libraryCopyName} from './http-library';
import {insertRestoredIds} from './http-library-drag';
import {appendSocketMessage,WebSocketPanel,type SocketLog,type SocketPhase} from './http-websocket';
import {resolveSocketHandshake,type SocketAction,type SocketDraft} from '../../contracts/http-websocket';
import {EventStreamView} from './http-event-stream';
import {bytes} from '../lib/format-bytes';
import {HttpSizeDetails} from './http-response-size';
import {HttpTimingDetails} from './http-timing';
import {XmlResponseBody} from './http-xml';
import {HtmlResponseBody} from './http-html';
import {HttpResponseBody} from './http-json';
import {HttpCookieDialog} from './http-cookies';
import type {SentRequest} from '../../contracts/http-history';
import {historyDraft,historyHeaderBindings,historyRefills} from '../../contracts/http-history-draft';
import {RequestPreview} from './http-request-preview';
import {SentRequestView} from './http-sent-request';
import {HttpHistoryDialog} from './http-history';
import {ResponseVariableDialog} from './http-response-variable';
import type {ResponseField} from './http-json-lines';
import {EnvironmentBadge} from './http-environment';
import {EnvironmentManager} from './http-environment-manager';
import {HttpImportDialog} from './http-import';
import {Icon} from '../components/icon';
import {Dialog,Notice,useToast} from '../components/ui';
import {useHttpProject} from './http-project-context';
import {defaultHttpProjectId} from '../../contracts/http-project';
import './http.css';

import {pairsEditor} from './http-pairs';
import {folderHeaders,withFolderHeaders} from '../../contracts/http-folder-headers';
import {InheritedHeaders} from './http-inherited-headers';
import {JsonRequestBody} from './http-json-request';
import {MultipartEditor,type DraftPart} from './http-multipart';
import {multipartType} from '../../contracts/http-multipart';

type Draft=Omit<HttpRequest,'multipart'|'binary'> & {
  multipart?:DraftPart[];binary?:NonNullable<HttpRequest['binary']> & {file?:File};
};
const binaryFormat='@binary';
const emptyRequest=():HttpRequest=>({method:'GET',url:'',headers:[],body:''});
const bodyTypes:Record<string,string>={'':'原始正文','application/json':'JSON','application/x-www-form-urlencoded':'URL 编码表单','text/plain':'纯文本',[multipartType]:'文件表单 (multipart/form-data)',[binaryFormat]:'二进制文件'};
type Transfer={id:string;phase:'sending'|'receiving'|'canceling'};
interface RequestTab extends WorkspaceTab {
  blankQueryRows?:BlankQueryRow[];
  draft:Draft;responseTab:'正文'|'响应头'|'实际请求';
  socketPhase?:SocketPhase;socketProtocol?:string;socketTarget?:string;socketProxyUrl?:string;socketEnvironment?:string;socketLog?:SocketLog;socketError?:string;
  exampleRequest?:ReturnType<typeof sentExampleRequest>;
  result?:HttpSendResult;transfer?:Transfer;error?:string;events?:HttpStreamEvent[];
}
function projectCredentialKeys(projectPolicy:ProjectPolicy,projectQuery:QueryDefault[],folders:HttpFolder[],entries:SavedRequest[],tabs:RequestTab[],imported:Pick<HttpRequest,'url'|'headers'>[]=[]){
  const httpEntries=entries.filter(e=>e.kind!=='websocket');
  const sources=httpEntries.flatMap(e=>e.examples?.flatMap(x=>x.source?[x.source]:[])??[]);
  const keys=credentialVariableNames([projectPolicy,...folders,...entries,...tabs,...sources].map(item=>item.auth));
  // A request may bind a credential directly in a header or a query parameter.
  const sharedQuery=[...projectQuery,...folders.flatMap(f=>f.query??[])];
  for(const request of [{url:'?'+encodeHttpPairs(sharedQuery.map(r=>r.pair)),headers:projectPolicy.headers??[]},...httpEntries.map(e=>e.request),...tabs.map(t=>t.draft),...imported,
    ...[...entries.flatMap(e=>e.kind==='websocket'?[e.request]:[]),...tabs.flatMap(t=>t.ws?[t.ws]:[])].map(ws=>({url:ws.url,headers:ws.headers?.map(r=>r.pair)??[]})),...sources,...folders.map(f=>({url:'',headers:f.headers??[]}))]){
    const {query}=queryParts(request.url);
    for(const [key,value] of [...request.headers,...new URLSearchParams(query)]){
      if(!sensitiveKey(key) && !/^(?:(?:proxy-)?authorization|cookie)$/i.test(key))continue;
      for(const match of value.matchAll(/\{\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*\}\}/g))keys.add(match[1]!);
    }
  }
  return keys;
}
function createTab(number:number,envId:string,draft:Draft=emptyRequest(),id:string=crypto.randomUUID(),paused:PausedRows={query:[],headers:[]}):RequestTab{
  return {id,number,envId,draft,paused,tab:draft.binary || draft.multipart || draft.body || draft.pausedForm?.length?'请求体':'查询参数',responseTab:'正文'};
}
function isBlankRequest(tab:RequestTab){
  const {draft,paused}=tab;
  return !tab.ws && !tab.auth && !tab.result && !tab.transfer && !tab.error && !tab.exampleId
    && draft.method==='GET' && !draft.url && !draft.headers.length && !draft.body && !draft.multipart && !draft.binary
    && !draft.baseUrlVariable && draft.timeoutSeconds===undefined && !draft.followRedirects && !draft.pathParams?.length
    && !draft.pausedForm?.length && !paused.headers.length && !paused.query.length;
}
const errorText=(e:unknown)=>String(e).replace(/^Error: (Error invoking remote method '[^']+': Error: )?/,'');
function keepDialogFocus(event:KeyboardEvent<HTMLElement>){
  if(event.key!=='Tab' || !(event.target instanceof HTMLElement))return;
  const modal=event.target.closest('[role=dialog]');
  if(!modal)return;
  const controls=Array.from(modal.querySelectorAll<HTMLElement>('button:not(:disabled),input:not(:disabled),select:not(:disabled),textarea:not(:disabled),summary,[href],[tabindex="0"]'))
    .filter(el=>el.tabIndex>=0 && el.checkVisibility());
  const first=controls[0],last=controls.at(-1);
  if(event.shiftKey && event.target===first){event.preventDefault();last?.focus();}
  else if(!event.shiftKey && event.target===last){event.preventDefault();first?.focus();}
}
function ResponseCard({item,select,saveField,onSaveExample}:{onSaveExample:()=>void;item:RequestTab;select:(name:RequestTab['responseTab'])=>void;saveField?:(field:ResponseField)=>void}){
  const {responseTab,result,transfer,error}=item;
  const [detail,setDetail]=useState<'timing'|'size'|null>(null);
  const response=result && 'status' in result?result:undefined;
  const mediaType=response?.headers.find(([key])=>key.toLowerCase()==='content-type')?.[1].split(';',1)[0]?.trim().toLowerCase();
  const xml=mediaType==='text/xml' || mediaType==='application/xml' || mediaType?.endsWith('+xml');
  const hops=result && 'hops' in result?result.hops:undefined;
  const sent=result?.sentRequest;
  const views:RequestTab['responseTab'][]=['正文'];
  if(response)views.push('响应头');
  if(sent)views.push('实际请求');
  return <section className="http-card http-response" aria-label="响应" data-phase={transfer?.phase}><header><h2>响应</h2>
        {result && <div className="http-summary">{sent && sent.environmentId!==(item.envId || null) && <span>{sent.environmentName}</span>}{response && <strong data-ok={response.status>=200 && response.status<300}>{response.status} {response.statusText}</strong>}
          <button className="http-timing-toggle" aria-expanded={detail==='timing'} aria-label={'耗时明细，'+result.elapsed+' ms'} onClick={()=>setDetail(detail==='timing'?null:'timing')}>
            {result.elapsed} ms<Icon name={detail==='timing'?'chevronUp':'chevronDown'} size={12}/></button>
          {response && <button className="http-timing-toggle" aria-expanded={detail==='size'} aria-label={'响应大小，'+bytes(response.size.capturedBytes)+(response.truncated?'，已截断':'')}
            onClick={()=>setDetail(detail==='size'?null:'size')}>
            {bytes(response.size.capturedBytes)}{response.truncated?' · 已截断':''}<Icon name={detail==='size'?'chevronUp':'chevronDown'} size={12}/></button>}
          {response?.exampleResponse && item.exampleRequest && <button className="btn btn-secondary btn-sm" onClick={onSaveExample}><Icon name="book" size={14}/>保存为示例</button>}</div>}</header>
        {response && detail==='size' && <HttpSizeDetails size={response.size} truncated={response.truncated}/>}
        {result && detail==='timing' && <HttpTimingDetails timing={result.timing} elapsed={result.elapsed}/>}
        {!!hops?.length && <div className="http-redirect-trace"><h3>重定向链</h3><ol aria-label="重定向链">
          {hops.map((hop,index)=><li key={index}><b>{hop.status}</b><span>{hop.method}</span><code>{hop.url}</code></li>)}
        </ol></div>}
        {views.length>1 && <div className="http-tabs">{views.map(name=><button key={name} aria-pressed={responseTab===name} onClick={()=>select(name)}>{name==='正文' && item.events?'事件':name}</button>)}</div>}
        {sent && responseTab==='实际请求'?<SentRequestView request={sent}/>:item.events && responseTab==='正文'?<>
          {error && <Notice tone="error">{error}</Notice>}
          <EventStreamView events={item.events} state={transfer?(transfer.phase==='canceling'?'正在停止':'接收中'):result && 'canceled' in result?'已停止':response?.truncated?'已达到 2 MiB 上限':'已结束'}/>
        </>:error?<Notice tone="error">{error}</Notice>:result && 'canceled' in result?<p className="http-muted" role="status">已取消</p>:response?<>
          {responseTab==='正文'?(response.download?<div className="http-download-result" role="status">
            <Icon name="download" size={16}/><strong>已保存 {response.download.name}</strong><span>{response.download.bytes.toLocaleString()} 字节</span>
          </div>:mediaType==='text/html' && response.body && !response.truncated?<HtmlResponseBody body={response.body}/>:xml && response.body && !response.truncated?<XmlResponseBody body={response.body}/>:<HttpResponseBody body={response.body} truncated={response.truncated} saveField={saveField}/>):
            <table className="http-header-table" aria-label="响应头"><tbody>{response.headers.map(([key,value],i)=><tr key={i}><th scope="row">{key}</th><td>{value}</td></tr>)}</tbody></table>}</>:
          <p className="http-muted http-response-empty" role="status"><Icon name={transfer?'loader':'inbox'} size={16}/>{transfer?{sending:'正在发送请求…',receiving:'正在接收响应…',canceling:'正在取消…'}[transfer.phase]:'发送请求后在这里查看响应。'}</p>}
      </section>;
}

function storedTab({id,number,draft,paused,envId,auth,tab,ws,exampleId,draftCopy,baseRoute}:RequestTab):WorkspaceTab{
  const multipart=draft.multipart?.map(part=>part.kind==='text'?{kind:part.kind,disabled:part.disabled,name:part.name,mediaType:part.mediaType,value:part.value}:
    {kind:part.kind,disabled:part.disabled,name:part.name,hint:part.file?.name??part.hint,mediaType:part.mediaType});
  const binary=draft.binary?{hint:draft.binary.hint}:undefined;
  return {id,number,draft:{...draft,multipart,binary},paused,envId,auth,tab,ws,exampleId,draftCopy,baseRoute};
}

// Compare editable values, including incomplete drafts. Workspace and library schemas can order keys differently.
function sameValues(a:unknown,b:unknown):boolean{
  if(a===b)return true;
  if(!a || !b || typeof a!=='object' || typeof b!=='object')return false;
  if(Array.isArray(a) || Array.isArray(b))return Array.isArray(a) && Array.isArray(b) && a.length===b.length && a.every((v,i)=>sameValues(v,b[i]));
  const left=a as Record<string,unknown>,right=b as Record<string,unknown>;
  return Object.keys(left).every(key=>sameValues(left[key],right[key])) && Object.keys(right).every(key=>right[key]===undefined || key in left);
}
function comparableRequest(request:HttpRequest){
  return {...request,url:request.url.trim(),followRedirects:!!request.followRedirects,
    headers:request.headers.filter(([k,v])=>k || v),pathParams:request.pathParams?.filter(([,v])=>v)??[],
    pausedForm:request.pausedForm??[]};
}
function hasUnsavedChanges(item:RequestTab,entry?:SavedRequest){
  if(item.ws){
    const saved=entry?.kind==='websocket'?entry:undefined;
    return !sameValues(item.ws,saved?.request??{url:'',format:'text',body:''}) || !sameValues(item.auth,saved?.auth);
  }
  const saved=entry?.kind==='websocket'?undefined:entry;
  const example=saved?.examples?.find(e=>e.id===item.exampleId);
  const base=saved?.request??emptyRequest();
  const expected=example?applyExample(base,example):base;
  const expectedHeaders=example?.source?[]:saved?.paused?.headers??[];
  return !sameValues(item.auth,example?.source?example.source.auth:saved?.auth)
    || !sameValues(item.paused.query,(example?example.pausedQuery:saved?.paused?.query)??[])
    || !sameValues(item.paused.headers.filter(r=>r.pair[0] || r.pair[1]),expectedHeaders)
    || !sameValues(comparableRequest(storedTab(item).draft),comparableRequest(expected));
}

function checkedDraft(draft:Draft,pathFields:Map<string,string>,enabledOnly=false){
  const canHaveBody=allowsHttpBody(draft.method);
  const parts=canHaveBody?draft.multipart:undefined;
  const result=httpTemplate.safeParse({...draft,pathParams:pathFields.size?[...pathFields]:undefined,headers:draft.headers.filter(([k,v])=>k || v),
    multipart:enabledOnly?parts?.filter(part=>!part.disabled):parts,pausedForm:!enabledOnly && canHaveBody?draft.pausedForm:undefined,
    binary:canHaveBody?draft.binary:undefined,body:canHaveBody?draft.body:''});
  if(!result.success)throw new Error('请检查 HTTP 地址、请求头和表单字段。');
  return result.data;
}

export function HttpProjectWorkspace({visible}:{visible:boolean}){
  const {client}=useHttpProject();
  const [workspace,setWorkspace]=useState<HttpWorkspace|null>();
  const [error,setError]=useState('');
  const [attempt,retry]=useState(0);
  useEffect(()=>{
    let mounted=true;
    client.readWorkspace().then(value=>{if(mounted)setWorkspace(value);},e=>{if(mounted)setError(errorText(e));});
    return ()=>{mounted=false;};
  },[attempt]);
  if(workspace===undefined)return visible && <main className="page http-page"><div className="page-inner">
    <h1 className="page-title">接口管理</h1>{error?<><Notice tone="error">{error}</Notice>
    <button className="btn btn-secondary" onClick={()=>{setError('');retry(n=>n+1);}}>重新读取草稿</button></>:<p role="status">正在读取草稿…</p>}</div></main>;
  return <HttpEditor visible={visible} initial={workspace}/>;
}

function HttpEditor({visible,initial}:{visible:boolean;initial:HttpWorkspace|null}){
  const {client,id:projectId}=useHttpProject();
  const suffix=projectId===defaultHttpProjectId?'':'-'+projectId;
  const environmentKey='reipanel.http.environment'+suffix;
  const panelId='http-request-panel'+suffix;
  const tabPrefix='http-tab'+suffix+'-';
  const toast=useToast();
  const [entries,setEntries]=useState<SavedRequest[]>([]);
  const [projectPolicy,setProjectPolicy]=useState<ProjectPolicy>({});
  const [projectQuery,setProjectQuery]=useState<QueryDefault[]>([]);
  const [folders,setFolders]=useState<HttpFolder[]>([]),[saveFolder,setSaveFolder]=useState('');
  const folderIndex=useMemo(()=>indexFolders(folders),[folders]);
  function rememberEntries(changed:SavedRequest[],restorePositions?:string[]){
    const ids=new Set(changed.map(entry=>entry.id));
    if(restorePositions){
      setEntries(rows=>{
        const byId=new Map([...rows,...changed].map(entry=>[entry.id,entry]));
        return insertRestoredIds(rows.map(row=>row.id),restorePositions,ids).map(id=>byId.get(id)!);
      });
      return;
    }
    setEntries(rows=>{
      const byId=new Map(rows.map(row=>[row.id,row]));
      const merged=changed.map(entry=>{
        const prior=byId.get(entry.id);
        return prior && prior.kind!=='websocket' && entry.kind!=='websocket' ? {...entry,knowledge:prior.knowledge} : entry;
      });
      return [...rows.filter(entry=>!ids.has(entry.id)),...merged].sort((a,b)=>a.name.localeCompare(b.name));
    });
  }
  function rememberEntry(entry:SavedRequest){rememberEntries([entry]);}
  const layoutRef=useRef<HTMLDivElement>(null);
  const [compact,setCompact]=useState(false);
  const [libraryOverride,setLibraryOverride]=useState<boolean>();
  useLayoutEffect(()=>{
    const layout=layoutRef.current;
    if(!layout)return;
    const resize=()=>{if(layout.clientWidth)setCompact(layout.clientWidth<900);};
    resize();
    const observer=new ResizeObserver(resize);
    observer.observe(layout);return ()=>observer.disconnect();
  },[]);
  const libraryOpen=libraryOverride??!compact;
  const [tabs,setTabs]=useState<RequestTab[]>(()=>initial?.tabs.length?initial.tabs.map(tab=>({...tab,responseTab:'正文'})):[createTab(1,localStorage.getItem(environmentKey)??'')]);
  const nextNumber=useRef(1+Math.max(...tabs.map(tab=>tab.number)));
  const [activeId,setActiveId]=useState(initial?.layout?.activeId??tabs[0]!.id);
  const [showRecovery,setShowRecovery]=useState(!!(initial?.layoutDamaged || initial?.skipped.length));
  const [draggedTab,setDraggedTab]=useState<string>();
  const [dropTab,setDropTab]=useState<string>();
  function finishTabDrag(){
    setDraggedTab(undefined);setDropTab(undefined);
  }
  function dropOnTab(targetId:string){
    finishTabDrag();
    setTabs(current=>{
      const from=current.findIndex(t=>t.id===draggedTab),to=current.findIndex(t=>t.id===targetId);
      if(from<0 || to<0 || from===to)return current;
      const next=[...current];
      next.splice(from,1);next.splice(to,0,current[from]!);
      return next;
    });
  }
  type Focus=NonNullable<WorkspaceLayout['focus']>;
  const [editorFocus,setEditorFocus]=useState<{id:string;field:Focus}|null>(()=>initial?.layout?.focus?{id:initial.layout.activeId,field:initial.layout.focus}:null);
  const focus=editorFocus?.id===activeId?editorFocus.field:null;
  const previous=useRef<{tabs:RequestTab[];activeId:string;focus:WorkspaceLayout['focus']}|null>(null);
  const [draftError,setDraftError]=useState(false);
  useLayoutEffect(()=>{
    const old=previous.current;
    const byId=new Map(old?.tabs.map(t=>[t.id,t]));
    const changed=tabs.filter(t=>{
      const before=byId.get(t.id);
      return !before || before.baseRoute!==t.baseRoute || before.draftCopy!==t.draftCopy || before.exampleId!==t.exampleId || before.ws!==t.ws || before.draft!==t.draft || before.paused!==t.paused || before.envId!==t.envId || before.auth!==t.auth || before.tab!==t.tab;
    });
    const ids=tabs.map(t=>t.id);
    if(!changed.length && old?.activeId===activeId && old.focus===focus && old.tabs.length===tabs.length && old.tabs.every((t,i)=>t.id===ids[i]))return;
    previous.current={tabs,activeId,focus};
    const currentIds=new Set(ids);
    void client.writeWorkspace({layout:{ids,activeId,focus},changed:changed.map(storedTab),removed:[...byId.keys()].filter(id=>!currentIds.has(id))})
      .then(()=>setDraftError(false),()=>{previous.current=null;setDraftError(true);});
  },[tabs,activeId,focus]);
  function rememberFocus(target:EventTarget){
    if(!(target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) || !target.closest('#'+panelId))return;
    const label=target.getAttribute('aria-label');
    if(!label || target.type==='checkbox' || target.type==='file')return;
    const start=target.selectionStart,end=target.selectionEnd;
    setEditorFocus(old=>old?.id===activeId && old.field.label===label && old.field.start===start && old.field.end===end?
      old:{id:activeId,field:{label,start,end}});
  }
  const active=tabs.find(item=>item.id===activeId)??tabs[0]!;
  const {id,draft,paused,envId,tab,result,transfer}=active;
  const scrollByTab=useRef(new Map<string,RequestScroll>());
  if(!scrollByTab.current.has(id))scrollByTab.current.set(id,{});
  // Async callbacks retain the tab that initiated the operation.
  function update(change:Partial<RequestTab>){
    setTabs(items=>items.map(item=>item.id===id?{...item,...change}:item));
  }
  function setDraft(draft:Draft){update({draft});}
  const [showCookies,setShowCookies]=useState(false);
  const [showHistory,setShowHistory]=useState(false);
  const [storedEnvironments,setEnvironments]=useState<HttpEnvironment[]>([]);
  const [field,setField]=useState<ResponseField>();
  const [manageEnvs,setManageEnvs]=useState(false);
  const credentialKeys=useMemo(()=>projectCredentialKeys(projectPolicy,projectQuery,folders,entries,tabs),[projectPolicy,projectQuery,folders,entries,tabs]);
  const environments=useMemo(()=>storedEnvironments.map(env=>protectEnvironment(env,credentialKeys)),[storedEnvironments,credentialKeys]);
  useEffect(()=>{
    const promoted=environments.filter((env,i)=>env!==storedEnvironments[i]);
    if(!promoted.length)return;
    setEnvironments(environments);
    for(const env of promoted){
      const before=storedEnvironments.find(row=>row.id===env.id)!;
      const keys=env.variables.filter((v,i)=>v.secret && !before.variables[i]!.secret).map(v=>v.key);
      void client.markEnvironmentSecrets(env.id,keys).catch(()=>toast('error','环境「'+env.name+'」的保密标记保存失败，请重新打开环境管理并保存。'));
    }
  },[environments,storedEnvironments]);
  const environment=environments.find(e=>e.id===envId);
  const selected=entries.find(e=>e.id===id);
  const selectedHttp=selected?.kind==='websocket'?undefined:selected;
  const savedRoute=selectedHttp && requestRoute(selectedHttp.request);
  const routeConflict=savedRoute && active.baseRoute && !sameRoute(savedRoute,active.baseRoute) && !sameRoute(savedRoute,requestRoute(active.draft));
  const [exampleDialog,setExampleDialog]=useState<{entryId:string;action:ExampleAction;example?:RequestExample}>();
  const dialogEntry=entries.find(e=>e.id===exampleDialog?.entryId && e.kind!=='websocket');
  const dialogExamples=dialogEntry && dialogEntry.kind!=='websocket'?dialogEntry.examples??[]:[];
  const currentExample=selectedHttp?.examples?.find(item=>item.id===active.exampleId);
  const contextFolder=selected?selected.folderId:active.draftCopy?.folderId;
  const chain=folderAuthChain(contextFolder,folderIndex.byId);
  const policy=active.auth??chain[0]?.auth??projectPolicy.auth;
  const ancestorPolicies=[...chain.map(folder=>folder.auth),projectPolicy.auth];
  const validAuth=!active.auth || httpAuth.safeParse(active.auth).success;
  const [libraryReady,setLibraryReady]=useState(false);
  const folderReady=!contextFolder || folderIndex.byId.has(contextFolder);
  const defaults=folderHeaders(contextFolder,folderIndex.byId,projectPolicy);
  const queryDefaults=inheritedQuery(projectQuery,contextFolder,folderIndex.byId);
  const baseDefault=inheritedBaseUrl(contextFolder,folderIndex.byId,projectPolicy.baseUrlVariable);
  const baseSource=draft.baseUrlVariable?'接口':baseDefault.folder?folderIndex.paths.get(baseDefault.folder.id):projectPolicy.baseUrlVariable?'项目':'环境默认';
  const baseVariables=useMemo(()=>[...new Set(environments.flatMap(env=>env.variables.map(v=>v.key)))].sort(),[environments]);
  function inheritedDraft<T extends HttpRequest>(input:T){
    return withQueryDefaults(withFolderHeaders({...input,baseUrlVariable:input.baseUrlVariable??baseDefault.variable},paused.headers,defaults),paused.query,queryDefaults);
  }
  const effectiveDraft=inheritedDraft(draft);
  const withAuth=applyAuth(effectiveDraft,policy,ancestorPolicies);
  const resolved=resolveHttpDraft(withAuth,environment);
  const login=useBrowserLogin(client,environment?.id,resolved.request.url,active.ws?undefined:resolved.browserGrant,environment?.proxyUrl);
  function headerPreview([key,value]:[string,string]){
    if(resolved.missing.length || !hasVariables(value))return;
    if(!withAuth.headers.some(([name,template])=>name===key && template===value))return;
    const actual=resolved.request.headers.find(([name])=>name===key);
    if(actual)return maskHttpText(actual[1],resolved.secrets);
  }
  const refills=historyRefills(withAuth);
  const variableNames=(environment?.variables??[]).filter(v=>v.enabled!==false).map(v=>v.key);
  function rememberEnvironment(env:HttpEnvironment){
    setEnvironments(rows=>[...rows.filter(row=>row.id!==env.id),env].sort((a,b)=>a.name.localeCompare(b.name)));
  }
  function selectEnvironment(envId:string){
    update({envId});localStorage.setItem(environmentKey,envId);
  }
  const typeHeader=effectiveDraft.headers.find(([key])=>key.toLowerCase()==='content-type')?.[1]??'';
  const rawType=typeHeader.split(';')[0]?.trim().toLowerCase()??'';
  const contentType=draft.binary?binaryFormat:draft.multipart?multipartType:rawType===multipartType?'raw-multipart':rawType;
  const parts=allowsHttpBody(draft.method)?draft.multipart:undefined;
  const enabledParts=parts?.filter(part=>!part.disabled);
  const binary=allowsHttpBody(draft.method)?draft.binary:undefined;
  function uploadFiles(){
    if(binary?.file)return [binary.file];
    return (enabledParts??[]).flatMap(part=>part.file?[part.file]:[]);
  }
  const incompleteForm=enabledParts?.some(part=>!part.name || (part.kind==='file' && !part.file));
  function updateHeaders(rows:PairRow[],nextDraft=draft){
    const split=splitRows(rows);
    update({draft:{...nextDraft,headers:split.active.map(row=>row.pair)},paused:{...paused,headers:split.paused}});
  }
  function updateForm(rows:PairRow[]){
    const {active,paused}=splitRows(rows);
    setDraft({...draft,body:encodeHttpPairs(active.map(row=>row.pair)),pausedForm:paused.length?paused:undefined});
  }
  function updateQuery(rows:PairRow[]){
    const {base,fragment}=queryParts(draft.url);
    const split=splitQueryRows(rows);
    const query=split.active.map(row=>row.raw??encodeHttpPairs([row.pair])).join('&');
    update({draft:{...draft,url:base+(query?'?'+query:'')+fragment},paused:{...paused,query:split.paused},blankQueryRows:split.blanks});
  }
  function changeType(type:string){
    const rows=pairRows(draft.headers,paused.headers).filter(row=>row.pair[0].toLowerCase()!=='content-type');
    if(type && type!==multipartType && type!==binaryFormat)rows.push({pair:['Content-Type',type],enabled:true});
    else if(defaults.some(({pair})=>pair[0].toLowerCase()==='content-type'))rows.push({pair:['Content-Type',''],enabled:false});
    updateHeaders(rows,{...draft,pausedForm:undefined,binary:type===binaryFormat?{}:undefined,multipart:type===multipartType?[]:undefined,
      body:type===multipartType || type===binaryFormat?'':draft.body});
  }
  function setBinaryType(value:string){
    const rows=pairRows(draft.headers,paused.headers).filter(row=>row.pair[0].toLowerCase()!=='content-type');
    if(value || defaults.some(({pair})=>pair[0].toLowerCase()==='content-type'))rows.push({pair:['Content-Type',value],enabled:!!value});
    updateHeaders(rows);
  }
  const [loadError,setLoadError]=useState('');
  const [modal,setModal]=useState<'import'|'save'|'saveAs'|'responseExample'|'openapi'|'knowledge'|'preview'>(),[value,setValue]=useState(''),[feedback,setFeedback]=useState('');
  const [closingId,setClosingId]=useState<string>();
  const closingTab=tabs.find(item=>item.id===closingId);
  const closingEntry=entries.find(entry=>entry.id===closingId);
  const [saving,setSaving]=useState(false);
  const busy=saving || !!transfer;
  useEffect(()=>client.onReceiving(({sendId,events})=>setTabs(items=>items.map(item=>{
    if(item.transfer?.id!==sendId)return item;
    return {...item,transfer:item.transfer.phase==='sending'?{id:sendId,phase:'receiving'}:item.transfer,
      events:events?(item.events??[]).concat(events):item.events};
  }))),[]);
  const refreshSavedTabs=useEffectEvent((requests:SavedRequest[])=>{
    const prior=new Map(entries.map(entry=>[entry.id,entry]));
    const next=new Map(requests.map(entry=>[entry.id,entry]));
    setTabs(items=>items.map(item=>{
      const before=prior.get(item.id),after=next.get(item.id);
      if(!after || after.kind==='websocket' || item.ws)return item;
      const baseline=item.baseRoute ?? requestRoute(before && before.kind!=='websocket'?before.request:after.request);
      if(!before || before.kind==='websocket' || item.exampleId || item.transfer ||
        item.draft.binary?.file || item.draft.multipart?.some(part=>part.file) || hasUnsavedChanges(item,before) ||
        sameValues(before.request,after.request))return item.baseRoute?item:{...item,baseRoute:baseline};
      return {...item,baseRoute:requestRoute(after.request),draft:after.request,blankQueryRows:undefined,paused:after.paused??{query:[],headers:[]},auth:after.auth};
    }));
  });
  useEffect(()=>{
    let generation=0;
    const load=async()=>{
      const version=++generation;
      try{
        const [files,dirs,query,policy]=await Promise.all([client.readLibraryFiles(),client.listFolders(),client.projectQuery(),client.projectPolicy()]);
        if(version!==generation)return;
        refreshSavedTabs(files.requests);
        setEnvironments(files.environments);setFolders(dirs);setEntries(files.requests);setProjectQuery(query);setProjectPolicy(policy);setLibraryReady(true);
        setLoadError(files.unreadable.length?'以下文件无法读取：'+files.unreadable.join('、'):'');
      }catch(e){if(version===generation)setLoadError(errorText(e));}
    };
    void load();
    const stop=client.onKnowledgeChanged(linksOnly=>{if(!linksOnly)void load();});
    return ()=>{generation++;stop();};
  },[client]);
  const strip=useRef<HTMLDivElement>(null);
  const addressInput=useRef<HTMLInputElement>(null);
  const focusPastedAddress=useRef(false);
  useLayoutEffect(()=>{
    if(focusPastedAddress.current){
      focusPastedAddress.current=false;
      addressInput.current?.focus();
    }
  },[id,draft]);
  const lastFocus=useRef<HTMLElement|null>(null);
  const restoreFocus=useRef(initial?.layout?.focus);
  useLayoutEffect(()=>{
    if(!visible)return;
    const saved=restoreFocus.current;
    restoreFocus.current=null;
    if(saved){
      const input=document.querySelector<HTMLInputElement|HTMLTextAreaElement>('#'+panelId+' [aria-label="'+CSS.escape(saved.label)+'"]');
      if(input?.checkVisibility() && !input.matches(':disabled')){
        input.focus({preventScroll:true});
        if(saved.start!==null && saved.end!==null)input.setSelectionRange(saved.start,saved.end);
        return;
      }
    }
    const previous=lastFocus.current;
    if(previous?.checkVisibility() && !previous.matches(':disabled'))previous.focus({preventScroll:true});
    else strip.current?.querySelector<HTMLButtonElement>('[aria-selected="true"]')?.focus({preventScroll:true});
  },[visible]);
  useEffect(()=>{
    const bar=strip.current,tab=bar?.querySelector<HTMLElement>('[aria-selected="true"]');
    if(!bar || !tab)return;
    const item=tab.getBoundingClientRect(),area=bar.getBoundingClientRect();
    if(item.left<area.left)bar.scrollLeft+=item.left-area.left;
    else if(item.right>area.right)bar.scrollLeft+=item.right-area.right;
  },[id]);
  useEffect(()=>client.onSocket(event=>setTabs(items=>items.map(item=>{
    if(item.id!==event.id)return item;
    if(event.kind==='opened')return {...item,socketPhase:'open',socketProtocol:event.protocol};
    if(event.kind==='closed')return {...item,socketPhase:'closed',socketError:item.socketPhase==='closing'?undefined:event.error};
    return {...item,socketLog:appendSocketMessage(item.socketLog,event.message)};
  }))),[]);
  function openSocket(ws:SocketDraft={url:'',format:'text',body:''},savedId?:string,auth?:HttpAuth){
    if(savedId && tabs.some(item=>item.id===savedId)){setActiveId(savedId);return;}
    const item={...createTab(nextNumber.current++,envId,undefined,savedId),ws,auth};
    setTabs(items=>[...items,item]);setActiveId(item.id);
  }
  async function runSocket(action:SocketAction){
    if(action.kind==='connect')update({socketPhase:'connecting',socketProtocol:undefined,socketTarget:handshake?.target,socketProxyUrl:action.proxyUrl,socketEnvironment:environment?.name,socketError:undefined,socketLog:undefined});
    if(action.kind==='disconnect')update({socketPhase:'closing'});
    try{await client.socket(action);}
    catch(e){update({socketError:errorText(e),...(action.kind==='connect'?{socketPhase:'closed' as const}:{})});}
  }
  function open(request?:HttpRequest,savedId?:string,savedPaused?:PausedRows,auth?:HttpAuth){
    if(savedId && tabs.some(item=>item.id===savedId)){setActiveId(savedId);return;}
    const reuse=request && !selected && isBlankRequest(active);
    const item={...createTab(reuse?active.number:nextNumber.current++,envId,request,savedId??(reuse?id:undefined),savedPaused),auth,baseRoute:savedId && request?requestRoute(request):undefined};
    setTabs(items=>reuse?items.map(old=>old.id===id?item:old):[...items,item]);
    setActiveId(item.id);
  }
  function duplicateDraft(){
    const number=nextNumber.current++;
    const sourceName=selected?.name??active.draftCopy?.name??tabTitle(active);
    const item:RequestTab={...createTab(number,envId,active.draft,undefined,active.paused),
      draftCopy:{name:sourceName,folderId:contextFolder},auth:active.auth,ws:active.ws,tab:active.tab};
    setTabs(items=>{
      const index=items.findIndex(source=>source.id===id)+1;
      return [...items.slice(0,index),item,...items.slice(index)];
    });
    setActiveId(item.id);
  }
  function pasteAddress(event:ClipboardEvent<HTMLInputElement>){
    const text=event.clipboardData.getData('text/plain');
    if(!isCurl(text))return;
    event.preventDefault();
    try{
      const request=importCurl(text);
      focusPastedAddress.current=true;
      open(request);
    }catch(error){toast('error',errorText(error));}
  }
  function openHistory(sent:SentRequest,needsCookie?:boolean){
    const item=createTab(nextNumber.current++,sent.environmentId??'',historyDraft(sent,needsCookie));
    // A history replay starts with the captured URL, even if project defaults have changed.
    const sentKeys=new Set(new URLSearchParams(queryParts(item.draft.url).query).keys());
    const offset=[...new URLSearchParams(queryParts(item.draft.url).query)].length;
    item.paused.query=projectQuery.filter(row=>!sentKeys.has(row.pair[0])).map(({pair},i)=>({index:offset+i,pair}));
    const sentHeaders=new Set(item.draft.headers.map(([name])=>name.toLowerCase()));
    item.paused.headers=(projectPolicy.headers??[]).filter(([name])=>!sentHeaders.has(name.toLowerCase())).map((pair,i)=>({index:item.draft.headers.length+i,pair}));
    item.auth=sent.edit?.auth??(projectPolicy.auth?{kind:'none'}:undefined);
    setTabs(items=>[...items,item]);setActiveId(item.id);setShowHistory(false);
  }
  const [closedTabs,setClosedTabs]=useState<{item:RequestTab;index:number;scroll?:RequestScroll}[]>([]);
  const replacementTab=useRef<RequestTab|null>(null);
  const tabMenu=useRef<HTMLDivElement>(null);
  const focusReopened=useRef(false);
  const latestClosed=closedTabs.find(snapshot=>!tabs.some(t=>t.id===snapshot.item.id));
  function reopenTab(){
    if(!latestClosed || saving)return;
    const {item,index,scroll}=latestClosed;
    tabMenu.current?.hidePopover();
    setClosedTabs(current=>current.filter(snapshot=>snapshot!==latestClosed));
    if(scroll)scrollByTab.current.set(item.id,scroll);
    const placeholder=replacementTab.current;
    setTabs(current=>{
      const next=current.length===1 && current[0]===placeholder?[]:[...current];
      next.splice(index,0,item);
      return next;
    });
    replacementTab.current=null;
    focusReopened.current=true;
    setActiveId(item.id);
  }
  useLayoutEffect(()=>{
    if(focusReopened.current){
      focusReopened.current=false;
      document.getElementById(tabPrefix+activeId)?.focus({preventScroll:true});
    }
  },[activeId,tabPrefix]);
  const reopenShortcut=useEffectEvent((event:globalThis.KeyboardEvent)=>{
    if(!event.metaKey || !event.shiftKey || event.ctrlKey || event.altKey || event.key.toLowerCase()!=='t')return;
    if(event.defaultPrevented || event.isComposing || document.querySelector('[aria-modal="true"]'))return;
    event.preventDefault();
    if(!event.repeat)reopenTab();
  });
  useEffect(()=>{
    if(!visible)return;
    const menu=tabMenu.current;
    const dismiss=(event:PointerEvent | FocusEvent)=>{
      if(menu?.matches(':popover-open') && !menu.contains(event.target as Node))menu.hidePopover();
    };
    const listener=(event:globalThis.KeyboardEvent)=>reopenShortcut(event);
    window.addEventListener('keydown',listener);
    document.addEventListener('pointerdown',dismiss,true);
    document.addEventListener('focusin',dismiss);
    return ()=>{
      window.removeEventListener('keydown',listener);
      document.removeEventListener('pointerdown',dismiss,true);
      document.removeEventListener('focusin',dismiss);
      if(menu?.matches(':popover-open'))menu.hidePopover();
    };
  },[visible]);
  function showTabMenu(x:number,y:number){
    const menu=tabMenu.current!;
    menu.showPopover();
    menu.style.left=Math.max(0,Math.min(x,window.innerWidth-menu.offsetWidth-4))+'px';
    menu.style.top=Math.max(0,Math.min(y,window.innerHeight-menu.offsetHeight-4))+'px';
    (menu.querySelector<HTMLButtonElement>('button:enabled')??menu).focus({preventScroll:true});
  }
  function requestClose(item:RequestTab,dirty:boolean){
    if(!dirty){closeTab(item);return;}
    setClosingId(item.id);setFeedback('');setValue(item.draftCopy?tabTitle(item).slice(0,120):'');setSaveFolder(item.draftCopy?.folderId??'');
  }
  function closeTab(item:RequestTab){
    if(item.transfer || (item.socketPhase && item.socketPhase!=='closed'))return;
    const snapshot={item,index:tabs.findIndex(t=>t.id===item.id),scroll:scrollByTab.current.get(item.id)};
    setClosedTabs(current=>[snapshot,...current.filter(s=>s.item.id!==item.id)].slice(0,10));
    scrollByTab.current.delete(item.id);
    if(tabs.length===1){
      const blank=createTab(nextNumber.current++,envId);
      replacementTab.current=blank;setTabs([blank]);setActiveId(blank.id);return;
    }
    if(item.id===activeId){
      const index=tabs.findIndex(tab=>tab.id===item.id);
      setActiveId((tabs[index+1]??tabs[index-1])!.id);
    }
    setTabs(current=>current.filter(t=>t.id!==item.id));
  }
  function copyName(entry:SavedRequest){
    return libraryCopyName(entry.name,entries.filter(row=>row.folderId===entry.folderId));
  }
  async function duplicate(entry:SavedRequest){
    const copy={...entry,openApi:undefined,id:crypto.randomUUID(),name:copyName(entry)};
    try{await client.save(copy);rememberEntry(copy);toast('success','已复制为「'+copy.name+'」');}
    catch(e){toast('error',errorText(e));}
  }
  function importedEntry(entry:SavedRequest){
    const prior=entries.find(row=>row.id===entry.id);
    if(prior && prior.kind!=='websocket' && entry.kind!=='websocket'){
      setTabs(items=>items.map(item=>{
        if(item.id!==entry.id || item.exampleId || item.transfer || item.draft.binary?.file || item.draft.multipart?.some(p=>p.file))return item;
        const validated=httpTemplate.safeParse(item.draft);
        if(!validated.success || JSON.stringify(validated.data)!==JSON.stringify(prior.request)
          || JSON.stringify(item.paused)!==JSON.stringify(prior.paused??{query:[],headers:[]})
          || JSON.stringify(item.auth)!==JSON.stringify(prior.auth))return item;
        return {...item,baseRoute:requestRoute(entry.request),draft:entry.request,blankQueryRows:undefined,paused:entry.paused??{query:[],headers:[]},auth:entry.auth};
      }));
    }
    rememberEntry(entry);
  }
  function forgetEntries(removed:string[],removedFolders:string[]){
    const ids=new Set(removed),dirs=new Set(removedFolders);
    setClosedTabs(current=>current.filter(s=>!ids.has(s.item.id)));
    const originals=new Map(entries.filter(e=>ids.has(e.id)).map(e=>[e.id,e]));
    const replacements=new Map(tabs.filter(t=>ids.has(t.id)).map(t=>[t.id,crypto.randomUUID()]));
    setEntries(rows=>rows.filter(row=>!ids.has(row.id)));
    if(dirs.size)setFolders(rows=>rows.filter(row=>!dirs.has(row.id)));
    setTabs(items=>items.map(t=>{
      const entry=originals.get(t.id),folderId=entry?entry.folderId:t.draftCopy?.folderId;
      if(!entry && !(folderId && dirs.has(folderId)))return t;
      const newId=replacements.get(t.id)??t.id;
      const draftCopy=!entry && t.draftCopy?{name:t.draftCopy.name}:undefined;
      const inherited=folderAuthChain(folderId,folderIndex.byId)[0]?.auth??projectPolicy.auth;
      const defaults=folderHeaders(folderId,folderIndex.byId,projectPolicy);
      if(t.ws){
        const rows=t.ws.headers??[];
        const names=new Set(rows.map(r=>r.pair[0].toLowerCase()));
        const inheritedRows=defaults.filter(r=>r.folderId && !names.has(r.pair[0].toLowerCase())).map(r=>({pair:r.pair,enabled:!r.disabled}));
        return {...t,id:newId,draftCopy,auth:t.auth??inherited,ws:inheritedRows.length?{...t.ws,headers:[...rows,...inheritedRows]}:t.ws};
      }
      const query=inheritedQuery(projectQuery,folderId,folderIndex.byId);
      const folderBase=inheritedBaseUrl(folderId,folderIndex.byId,projectPolicy.baseUrlVariable).folder?.baseUrlVariable;
      const detached=folderBase && !t.draft.baseUrlVariable?{...t.draft,baseUrlVariable:folderBase}:t.draft;
      const draft=withQueryDefaults(withFolderHeaders(detached,t.paused.headers,defaults),t.paused.query,query);
      const active=new URLSearchParams(queryParts(draft.url).query);
      const localKeys=new Set([...active.keys(),...t.paused.query.map(r=>r.pair[0])]);
      const suppressed=query.filter(r=>r.folderId && !r.enabled && !localKeys.has(r.pair[0]));
      const offset=active.size+t.paused.query.length;
      const headerKeys=new Set([...draft.headers,...t.paused.headers.map(row=>row.pair)].map(([key])=>key.toLowerCase()));
      const blockedHeaders=defaults.filter(row=>row.disabled && row.folderId && !headerKeys.has(row.pair[0].toLowerCase()));
      const headers=[...t.paused.headers,...blockedHeaders.map(({pair},i)=>({index:headerKeys.size+i,pair}))];
      return {...t,id:newId,draftCopy,exampleId:undefined,blankQueryRows:draft.url===t.draft.url && !suppressed.length?t.blankQueryRows:undefined,auth:t.auth??inherited,draft,paused:{headers,query:[...t.paused.query,...suppressed.map(({pair},i)=>({index:offset+i,pair}))]}};
    }));
    setActiveId(current=>replacements.get(current)??current);
  }
  function dialog(which:'import'|'save'|'saveAs'){
    setSaveFolder(contextFolder??'');
    setValue(which==='saveAs' && selected?copyName(selected):selected?.name??(active.draftCopy?tabTitle(active).slice(0,120):''));setFeedback('');setModal(which);
  }
  function checked(enabledOnly=false){
    return checkedDraft(draft,resolved.pathFields,enabledOnly);
  }
  const [pendingExample,setPendingExample]=useState<{entry:SavedRequest;example?:RequestExample}>();
  function selectLibraryEntry(entry:SavedRequest,example?:RequestExample){
    const target=tabs.find(item=>item.id===entry.id);
    if(target && !target.transfer && entry.kind!=='websocket' && target.exampleId!==example?.id && hasUnsavedChanges(target,entry)){
      setPendingExample({entry,example});return;
    }
    openLibraryEntry(entry,example);
  }
  function openLibraryEntry(entry:SavedRequest,example?:RequestExample,keepExample=false){
    if(entry.kind==='websocket'){openSocket(entry.request,entry.id,entry.auth);}
    else{
      open(entry.request,entry.id,entry.paused,entry.auth);
      if(!keepExample)setTabs(items=>items.map(item=>{
        if(item.id!==entry.id || item.transfer || item.exampleId===example?.id)return item;
        const draft=example?applyExample(entry.request,example):entry.request;
        return {...item,baseRoute:requestRoute(entry.request),draft,blankQueryRows:undefined,exampleId:example?.id,auth:example?.source?example.source.auth:entry.auth,
          paused:{headers:example?.source?[]:entry.paused?.headers??[],query:example?example.pausedQuery??[]:entry.paused?.query??[]},
          tab:draft.body || draft.pausedForm?.length || draft.multipart || draft.binary?'请求体':'查询参数'};
      }));
    }
    if(compact)setLibraryOverride(false);
  }
  async function createExample(name:string){
    if(!selectedHttp)return;
    const example:RequestExample={...exampleValues(checked(),selectedHttp.request.headers),id:crypto.randomUUID(),name,
      pausedQuery:paused.query.length?paused.query:undefined};
    const entry={...selectedHttp,examples:[...selectedHttp.examples??[],example]};
    await client.save(entry,requestRoute(selectedHttp.request));rememberEntry(entry);update({exampleId:example.id});toast('success','示例已保存');
  }
  async function persistExamples(examples:RequestExample[]){
    if(!dialogEntry || dialogEntry.kind==='websocket')return;
    const entry={...dialogEntry,examples};
    await client.save(entry,requestRoute(dialogEntry.request));
    rememberEntry(entry);
    setTabs(items=>items.map(item=>item.id===entry.id && item.exampleId && !examples.some(e=>e.id===item.exampleId)?{...item,exampleId:undefined}:item));
  }
  async function saveResponseExample(name:string,requestName?:string){
    const captured=active.exampleRequest;
    if(!captured || !result || !('exampleResponse' in result) || !result.exampleResponse)throw new Error('未找到这次响应。');
    const example:RequestExample={...captured,id:crypto.randomUUID(),name,response:result.exampleResponse};
    const entry=selectedHttp??{id,name:requestName || name,folderId:contextFolder,auth:captured.source.auth,
      request:applyExample(emptyRequest(),example)};
    const saved={...entry,examples:[...selectedHttp?.examples??[],example]};
    await client.save(saved,selectedHttp && requestRoute(selectedHttp.request));rememberEntry(saved);if(active.draftCopy)update({draftCopy:undefined});toast('success','已保存示例「'+name+'」');
  }
  async function save(){
    const target=closingTab??active;
    const saved=closingTab?closingEntry:selected;
    const http=saved?.kind==='websocket'?undefined:saved;
    const name=closingTab && saved?saved.name:value.trim();
    if(!name){setFeedback('请填写请求名称。');return;}
    setSaving(true);
    try{
      const metadata={id:modal==='saveAs'?crypto.randomUUID():target.id,folderId:closingTab && saved?saved.folderId:saveFolder||undefined,name};
      let entry:SavedRequest;
      if(target.ws){
        entry={...metadata,kind:'websocket',auth:target.auth,request:target.ws};
      }else{
        const {draft,paused}=target;
        const currentExample=http?.examples?.find(e=>e.id===target.exampleId);
        const headers=splitRows(pairRows(draft.headers,paused.headers).filter(row=>row.pair[0] || row.pair[1]));
        const savedPaused={query:paused.query,headers:headers.paused};
        let request=target===active?checked():checkedDraft(draft,resolveHttpDraft(draft).pathFields),examples=http?.examples;
        if(currentExample && http){
          const example={...currentExample,...exampleValues(request,http.request.headers),pausedQuery:paused.query.length?paused.query:undefined};
          if(currentExample.source){
            const targetPolicy=target.auth??folderAuthChain(http.folderId,folderIndex.byId)[0]?.auth??projectPolicy.auth;
            const env=environments.find(e=>e.id===target.envId);
            Object.assign(example,sentExampleRequest(request,targetPolicy,archiveValues(credentialVariables(env?[env]:[],[targetPolicy]))));
          }
          examples=examples?.map(item=>item.id===example.id?example:item);
          request=currentExample.source?http.request:applyExample(request,exampleValues(http.request),example,http.request.headers);
          savedPaused.query=http.paused?.query??[];
          if(currentExample.source)savedPaused.headers=http.paused?.headers??[];
        }
        entry={...metadata,knowledge:modal==='saveAs'?undefined:http?.knowledge,reference:http?.reference,bodyDefinition:http?.bodyDefinition,parameters:http?.parameters,openApi:modal==='saveAs'?undefined:http?.openApi,auth:currentExample?.source?http?.auth:target.auth,request,examples,paused:savedPaused.query.length || savedPaused.headers.length?savedPaused:undefined};
      }
      await client.save(entry,modal==='saveAs' || !http?undefined:target.baseRoute??requestRoute(http.request));
      rememberEntry(entry);
      if(closingTab){closeTab({...closingTab,draftCopy:undefined});setClosingId(undefined);}
      else if(modal==='saveAs'){
        if(entry.kind==='websocket')openSocket(entry.request,entry.id,entry.auth);
        else{
          const item={...createTab(nextNumber.current++,envId,draft,entry.id,paused),baseRoute:requestRoute(entry.request),auth:active.auth,tab,exampleId:active.exampleId};
          setTabs(items=>[...items,item]);setActiveId(item.id);
        }
      }else update({draftCopy:undefined,baseRoute:entry.kind==='websocket'?undefined:requestRoute(entry.request)});
      setModal(undefined);toast('success','请求已保存');
    }catch(e){setFeedback(errorText(e));}finally{setSaving(false);}
  }
  async function copyCurl(){
    try{
      const files=uploadFiles();
      const {variables,minimumVersion}=await client.copyCurl(applyAuth(inheritedDraft(checked(true)),policy,ancestorPolicies),environment,files);
      const details=['已复制 cURL'];
      if(minimumVersion)details.push('需要 cURL '+minimumVersion+' 或更高版本');
      if(variables.length)details.push('运行前请设置 '+variables.join('、'));
      toast('success',details.join('，'));
    }catch(e){toast('error',errorText(e));}
  }
  async function send(download=false){
    const sendId=crypto.randomUUID();
    update({transfer:{id:sendId,phase:'sending'},responseTab:'正文',events:undefined,error:undefined,result:undefined});
    let outgoing=resolved;
    try{
      outgoing=resolveHttpDraft(withAuth,environment,undefined,requestDynamicValues());
      if(outgoing.authError)throw new Error(outgoing.authError);
      if(outgoing.pathError)throw new Error(outgoing.pathError);
      if(outgoing.missing.length)throw new Error('缺少变量：'+outgoing.missing.join('、'));
      const files=uploadFiles();
      const credentials=credentialVariables(environment?[environment]:[],[policy]);
      const bindings: [string,number][]=credentials.flatMap(({key,value})=>{
        const index=outgoing.secrets.indexOf(value);return index<0?[]:[[key,index]];
      });
      const reply=await client.send(outgoing.request,{sendId,download,oauth:outgoing.oauth,browserGrant:outgoing.browserGrant,auth:policy,exampleBindings:bindings,headerBindings:historyHeaderBindings(withAuth.headers),requestId:id,name:selected?.name??(active.draftCopy?tabTitle(active).slice(0,120):''),
        environment:environment?{id:environment.id,name:environment.name,proxyUrl:environment.proxyUrl}:undefined,secrets:outgoing.secrets},files);
      if(reply===null){update({result,events:active.events,responseTab:active.responseTab,error:active.error});return;}
      if(reply.historyWarning)toast('error',reply.historyWarning);
      if('error' in reply){update({error:reply.error,result:reply,responseTab:'正文'});return;}
      if('canceled' in reply){update({result:reply,responseTab:'正文'});return;}
      const displayedSecrets=[...outgoing.secrets,...queryCredentialForms(outgoing.request.url,outgoing.request.credentialQuery)];
      if(policy?.kind==='basic'){
        const header=outgoing.request.headers.find(([key])=>key.toLowerCase()==='authorization');
        if(header)displayedSecrets.push(header[1].slice('Basic '.length));
      }
      // Pair the reply with the values this send closed over. Keep the portable endpoint
      // and auth policy, while freezing resolved business parameters and the request body.
      const {base,fragment}=queryParts(draft.url);
      const {query}=queryParts(policy?.kind==='queryApiKey'?withoutQueryParameters(outgoing.request.url,[policy.param]):outgoing.request.url);
      const headers=policy?applyAuth(outgoing.request,{kind:'none'},[...ancestorPolicies,policy]).headers:outgoing.request.headers;
      const exampleRequest=reply.exampleResponse?sentExampleRequest({...outgoing.request,headers,
        url:base+(query?'?'+query:'')+fragment,pathParams:[...outgoing.pathFields]},policy,archiveValues(credentials)):undefined;
      update({exampleRequest,responseTab:!reply.body && !reply.download && !reply.headers.some(([key,value])=>key.toLowerCase()==='content-type' && value.split(';',1)[0]?.trim().toLowerCase()==='text/event-stream')?'响应头':'正文',result:{...reply,body:maskHttpText(reply.body,displayedSecrets),statusText:maskHttpText(reply.statusText,displayedSecrets)}});
    }
    catch(e){update({error:maskHttpText(errorText(e),outgoing.secrets)});}finally{update({transfer:undefined});}
  }
  async function cancel(){
    if(!transfer || transfer.phase==='canceling')return;
    update({transfer:{...transfer,phase:'canceling'}});
    try{await client.cancel(transfer.id);}
    catch(e){
      setTabs(items=>items.map(item=>item.transfer?.id===transfer.id?{...item,transfer}:item));
      toast('error',errorText(e));
    }
  }

  const socketBusy=!!active.socketPhase && active.socketPhase!=='closed';
  const handshake=active.ws?resolveSocketHandshake(active.ws,defaults,policy,environment,ancestorPolicies):undefined;
  function environmentCredentialKeys(imported:Pick<HttpRequest,'url'|'headers'>[]=[]){
    return imported.length?projectCredentialKeys(projectPolicy,projectQuery,folders,entries,tabs,imported):credentialKeys;
  }
  function completionOptions(){
    const credentials=environment?environmentCredentialKeys():new Set<string>();
    const options=(environment?.variables??[]).filter(v=>v.enabled!==false).map(v=>({
      key:v.key,preview:v.secret || sensitiveKey(v.key) || credentials.has(v.key)?undefined:v.value.slice(0,160),
    }));
    if(!active.ws)options.push(...dynamicKeys.map(key=>({key,preview:key==='$guid'?'发送时生成 UUID':'发送时取 Unix 时间戳（秒）'})));
    return options;
  }
  async function exportEnvironment(env:HttpEnvironment){
    try{
      const keys=environmentCredentialKeys();
      if(await client.exportEnvironment(env,env.variables.filter(v=>keys.has(v.key)).map(v=>v.key)))toast('success','已导出环境「'+env.name+'」，凭据值已留空');
    }catch(e){toast('error',errorText(e));}
  }
  function tabTitle(item:RequestTab){
    return entries.find(e=>e.id===item.id)?.name??(item.draftCopy?item.draftCopy.name+' · 副本 '+item.number:(item.ws?'WebSocket ':'新请求 ')+item.number);
  }
  const environmentControls=<>
    <label><EnvironmentBadge name={environment?.name??''}/><select disabled={busy || socketBusy} aria-label="当前环境" className="input" value={envId} onChange={e=>selectEnvironment(e.target.value)}>
      <option value="">无环境</option>
      {envId && !environment && <option value={envId} disabled>{libraryReady?'请选择环境':'读取环境中…'}</option>}
      {environments.map(env=><option key={env.id} value={env.id}>{env.name}</option>)}
    </select></label>
    <button className="btn btn-ghost btn-icon btn-sm" disabled={!libraryReady} title="管理环境"
      aria-label="管理环境" onClick={()=>setManageEnvs(true)}><Icon name="menu" size={14}/></button>
  </>;
  const authFields=<AuthFields http={!active.ws} auth={active.auth} change={auth=>update({auth})} variables={variableNames}
    inherit="继承上级" source={folderAuthSource(chain[0],folderIndex.paths,projectPolicy.auth)}/>;
  const timeoutInvalid=draft.timeoutSeconds!==undefined && !httpTimeout.safeParse(draft.timeoutSeconds).success;
  const invalidBase=!!draft.baseUrlVariable && !variableKey.safeParse(draft.baseUrlVariable).success;
  const incompleteRequest=invalidBase || timeoutInvalid || refills.length>0 || !libraryReady || (!!envId && !environment) || !folderReady || !validAuth || !resolved.target || !!resolved.missing.length || !!resolved.pathError || !!resolved.authError || incompleteForm || (!!binary && !binary.file);
  const needsLogin=policy?.kind==='pkce' && !login.ready;
  const sendDisabled=saving || incompleteRequest || needsLogin;
  const jsonBody=contentType==='application/json' || contentType.endsWith('+json');
  const jsonDefinition=useMemo(()=>{
    if(!jsonBody || !selectedHttp)return undefined;
    const source=selectedHttp.reference?.document;
    if(!source || contentType===selectedHttp.request.headers.find(([key])=>key.toLowerCase()==='content-type')?.[1])return selectedHttp.bodyDefinition;
    try{
      const doc=JSON.parse(source),resolve=resolver(doc);
      const path=obj(Object.values(obj(doc.paths))[0]);
      const operation=obj(path[selectedHttp.request.method.toLowerCase()]);
      const media=obj(obj(resolve(operation.requestBody).content)[contentType]);
      return media.schema?readBodyDefinition(media.schema,resolve):undefined;
    }catch{return undefined;}
  },[jsonBody,selectedHttp,contentType]);
  const formParameters=selectedHttp?.parameters?.filter(p=>p.location==='form' && p.mime===contentType);
  const bodySelector=<label className="http-body-type">正文格式<select className="input" value={contentType} onChange={e=>changeType(e.target.value)}>
      {Object.entries(bodyTypes).map(([value,label])=><option key={value} value={value}>{label}</option>)}
      {!(contentType in bodyTypes) && <option value={contentType}>{contentType==='raw-multipart'?'原始 multipart 正文':contentType}</option>}
    </select></label>;
  // Keep request state and its IPC subscription live; suspend inactive UI shortcuts and dialogs.
  return <Activity mode={visible?'visible':'hidden'}><main className="page http-page" data-compact={compact} onKeyDown={keepDialogFocus} onInput={e=>rememberFocus(e.target)} onSelect={e=>rememberFocus(e.target)} onFocusCapture={e=>{lastFocus.current=e.target;rememberFocus(e.target);}}><div className="page-inner">
    <header className="page-head"><div className="http-page-heading"><h1 className="page-title">接口管理</h1>
      <button className="btn btn-ghost btn-sm http-library-switch" aria-expanded={libraryOpen} aria-controls={panelId+'-library'}
        onClick={()=>setLibraryOverride(!libraryOpen)}><Icon name="folder" size={14}/>请求库</button></div>
      <div className="http-page-tools"><button className="btn btn-secondary" onClick={()=>dialog('import')}><Icon name="download"/>导入</button>
        <div className="http-environment-picker">{environmentControls}</div></div></header>
    {draftError && <Notice tone="error">草稿未能保存到此设备，退出前请复制需要保留的内容。</Notice>}
    {showRecovery && initial && <Notice tone="warning" actions={<button className="btn btn-ghost btn-sm" onClick={()=>setShowRecovery(false)}>知道了</button>}>
      {initial.layoutDamaged && '未能读取原标签顺序。'}
      {!!initial.skipped.length && '未能恢复以下草稿：'+initial.skipped.map(({id,position})=>entries.find(entry=>entry.id===id)?.name??'第 '+position+' 个标签').join('、')+'。'}
    </Notice>}
    {loadError && <Notice tone="error">{loadError}</Notice>}
    <div ref={layoutRef} className="http-layout" data-library={libraryOpen}><HttpLibrary libraryId={panelId+'-library'} hidden={!libraryOpen} entries={entries} index={folderIndex} activeId={id} variables={variableNames} baseVariables={baseVariables} exampleId={active.exampleId}
      open={selectLibraryEntry} exampleAction={(entry,action,example)=>{
        if(action==='create')openLibraryEntry(entry,undefined,true);
        setExampleDialog({entryId:entry.id,action,example});
      }}
      libraryReady={libraryReady} projectPolicy={projectPolicy} projectQuery={projectQuery} foldersChanged={changed=>{
        const ids=new Set(changed.map(folder=>folder.id));
        setFolders(rows=>[...rows.filter(folder=>!ids.has(folder.id)),...changed]);
      }} entriesChanged={rememberEntries} copy={duplicate} deleted={forgetEntries} running={key=>tabs.some(t=>t.id===key && (!!t.transfer || (!!t.socketPhase && t.socketPhase!=='closed')))}/><div className="http-work">
      <div className="http-tabbar" onContextMenu={e=>{
        e.preventDefault();showTabMenu(e.clientX,e.clientY);
      }} onKeyDown={e=>{
        if(e.key==='ContextMenu' || (e.shiftKey && e.key==='F10')){
          e.preventDefault();const rect=(e.target as HTMLElement).getBoundingClientRect();showTabMenu(rect.left,rect.bottom);
        }
      }}><div role="tablist" ref={strip} aria-label="请求标签" className="http-request-tabs">
        {tabs.map((item,i)=>{
          const title=tabTitle(item);
          const dirty=libraryReady && hasUnsavedChanges(item,entries.find(e=>e.id===item.id));
          const socketBusy=!!item.socketPhase && item.socketPhase!=='closed';
          return <div key={item.id} className="http-request-tab" data-active={item.id===id} data-drop-target={dropTab===item.id || undefined}
            onDragOver={e=>{
              if(!draggedTab || draggedTab===item.id)return;
              e.preventDefault();e.dataTransfer.dropEffect='move';setDropTab(item.id);
            }}
            onDragLeave={e=>{
              if(dropTab===item.id && !(e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget)))setDropTab(undefined);
            }}
            onDrop={e=>{if(draggedTab){e.preventDefault();dropOnTab(item.id);}}}>
            <button role="tab" id={tabPrefix+item.id} aria-controls={panelId} aria-label={title} aria-selected={item.id===id} tabIndex={item.id===id?0:-1}
              draggable={tabs.length>1}
              onDragStart={e=>{
                e.dataTransfer.effectAllowed='move';e.dataTransfer.setData('application/x-reipanel-request-tab',item.id);
                setDraggedTab(item.id);
              }} onDragEnd={finishTabDrag}
              aria-description={dirty?'有未保存的修改':undefined} title={dirty?title+' · 未保存':title} onClick={()=>setActiveId(item.id)} onKeyDown={e=>{
                const next=e.key==='ArrowRight'?(i+1)%tabs.length:e.key==='ArrowLeft'?(i+tabs.length-1)%tabs.length:
                  e.key==='Home'?0:e.key==='End'?tabs.length-1:-1;
                if(next<0)return;
                e.preventDefault();const target=tabs[next]!.id;setActiveId(target);document.getElementById(tabPrefix+target)?.focus();
              }}>
              {item.transfer?<Icon name="loader" size={12} label="请求中"/>:!item.ws && <span className="http-method" data-method={item.draft.method}>{item.draft.method}</span>}
              <span className="http-tab-title">{title}</span>{dirty && <span className="http-tab-dirty" aria-hidden="true"/>}
            </button>
            <button className="http-close-tab" aria-label={'关闭 '+title} disabled={!libraryReady || saving || !!item.transfer || socketBusy}
              title={socketBusy?'请先断开连接':item.transfer?'请先取消请求':'关闭标签'} onClick={()=>requestClose(item,dirty)}><Icon name="x" size={12}/></button>
          </div>;
        })}
      </div><button className="btn btn-ghost btn-sm" aria-label="新建请求" title="新建 HTTP 请求" onClick={()=>open()}><Icon name="plus" size={14}/>HTTP</button>
        <button className="btn btn-ghost btn-sm" aria-label="新建 WebSocket" onClick={()=>openSocket()}><Icon name="plus" size={14}/>WebSocket</button>
        <button className="btn btn-ghost btn-sm" disabled={!libraryReady} title="复制当前草稿到新标签" onClick={duplicateDraft}><Icon name="copy" size={14}/>复制草稿</button></div>
      <div ref={tabMenu} popover="manual" role="menu" tabIndex={-1} aria-label="请求标签菜单" className="http-folder-menu http-tab-menu"
        onKeyDown={e=>{
          if(e.key!=='Escape')return;
          e.preventDefault();e.currentTarget.hidePopover();document.getElementById(tabPrefix+activeId)?.focus();
        }}>
        <button role="menuitem" disabled={!latestClosed || saving} aria-keyshortcuts="Meta+Shift+T" onClick={reopenTab}>
          重新打开刚关闭的标签<kbd>⌘⇧T</kbd></button>
      </div>
      <HttpSplitLayout panelId={panelId} tabId={id} labelledBy={tabPrefix+id} http={!active.ws} scroll={scrollByTab.current.get(id)!} editor={
      <VariableOptions.Provider value={completionOptions}>{active.ws && handshake?<WebSocketPanel key={id} id={id} environmentId={envId||null} environmentName={environment?.name} handshake={handshake} target={socketBusy?active.socketTarget:handshake.target} proxyUrl={socketBusy?active.socketProxyUrl:environment?.proxyUrl}
        previousSource={!socketBusy && (active.socketTarget!==handshake.target || active.socketEnvironment!==environment?.name)
          ?[active.socketEnvironment,active.socketTarget].filter(Boolean).join(' · '):undefined}
        headerFields={<InheritedHeaders label="握手头" defaults={defaults} paths={folderIndex.paths} rows={active.ws.headers??[]}
          update={rows=>update({ws:{...active.ws!,headers:rows.length?rows:undefined}})}/>} protocol={active.socketProtocol}
        authFields={authFields} validAuth={validAuth} environmentReady={(!envId || !!environment) && folderReady} draft={active.ws} name={selected?.name} libraryReady={libraryReady} save={dialog} change={ws=>update({ws})} phase={active.socketPhase}
        log={active.socketLog} error={active.socketError} run={runSocket}/>:
      <section key={id} id={panelId+'-request'} className="http-card http-request-pane" aria-label="请求编辑器"><header><h2 title={selected?.name}>{currentExample? <>{selected?.name}<span className="http-example-context"> / {currentExample.name}</span></>:selected?.name??(active.draftCopy?tabTitle(active):'新请求')}</h2>
        <div className="http-card-actions">{selectedHttp && <button className="btn btn-ghost btn-sm" onClick={()=>setModal('knowledge')}><Icon name="book" size={14}/>接口知识</button>}{selectedHttp?.reference && <button className="btn btn-ghost btn-sm" title="接口文档" onClick={()=>setModal('openapi')}><Icon name="book" size={14}/>接口文档</button>}<button className="btn btn-ghost btn-sm" title="历史" onClick={()=>setShowHistory(true)}><Icon name="clock" size={14}/>历史</button>
        <button className="btn btn-ghost btn-icon btn-sm" aria-label="复制为 cURL" title="复制为 cURL" disabled={incompleteRequest} onClick={()=>void copyCurl()}><Icon name="copy" size={14}/></button>
        {selected && <button className="btn btn-ghost btn-sm" disabled={busy || invalidBase || timeoutInvalid || !validAuth || !draft.url.trim()} aria-label="另存为" title="另存为" onClick={()=>dialog('saveAs')}><Icon name="file" size={14}/></button>}
        <button className="btn btn-secondary btn-sm" disabled={busy || invalidBase || timeoutInvalid || !validAuth || !draft.url.trim()} onClick={()=>dialog('save')}>保存请求</button></div></header>
        {routeConflict && <Notice tone="warning" actions={<>
          <button className="btn btn-secondary btn-sm" disabled={busy} onClick={()=>{
            const {prefix,suffix}=splitApiAddress(draft.url);
            update({baseRoute:savedRoute,draft:{...draft,method:savedRoute.method,url:prefix+savedRoute.path+suffix}});
          }}>采用最新路由</button>
          <button className="btn btn-ghost btn-sm" disabled={busy} onClick={()=>update({baseRoute:savedRoute})}>保留草稿路由</button>
        </>}>接口路由已更新为 <code>{savedRoute.method} {savedRoute.path}</code>。请确认当前草稿使用的路由。</Notice>}
        <div className="http-controls">
          <div className="http-address" data-method={draft.method}><select className="input" disabled={busy} aria-label="请求方法" value={draft.method} onChange={e=>{
            const method=e.target.value as HttpRequest['method'];update({draft:{...draft,method},tab:!allowsHttpBody(method) && tab==='请求体'?'查询参数':tab});
          }}>{httpMethods.map(method=><option key={method}>{method}</option>)}</select>
          <VariableField value={draft.url} change={url=>update({draft:{...draft,url},blankQueryRows:undefined})}>{props=><input {...props} ref={addressInput} onPaste={pasteAddress} disabled={busy} aria-label="请求 URL" inputMode="url" spellCheck={false} className="input" placeholder="输入 URL、/路径或粘贴 cURL" />}</VariableField>
          {transfer?<button className="btn btn-secondary" disabled={transfer.phase==='canceling'} onClick={()=>void cancel()}><Icon name="square" size={14}/>{transfer.phase==='canceling'?'正在取消…':active.events?'停止':'取消请求'}</button>:
          <div className="http-send-actions"><button className="btn btn-ghost btn-icon" disabled={incompleteRequest} aria-label="预览请求" title="预览请求" onClick={()=>setModal('preview')}><Icon name="eye" size={16}/></button>
            <button className="btn btn-primary" disabled={sendDisabled} onClick={()=>void send()}><Icon name="play" size={14}/>发送</button>
            <button className="btn btn-secondary" disabled={sendDisabled} aria-label="发送并下载" title="发送并下载" onClick={()=>void send(true)}><Icon name="download" size={16}/></button></div>}</div>
          {!resolved.pathFields.size && resolved.preview?<div className="http-address-preview">
            <span>实际地址</span><code aria-label="实际请求地址" title={resolved.preview}>{resolved.preview}</code></div>:resolved.target && !resolved.pathFields.size && <div className="http-address-preview"><span>目标</span><code aria-label="目标主机">{maskHttpText(resolved.target,resolved.secrets)}</code></div>}
          {resolved.pathFields.size>0 && <fieldset disabled={busy} className="http-path-fields"><legend>路径参数</legend>
            <div className="http-path-values">{[...resolved.pathFields].map(([key,value])=>{
              const change=(next:string)=>setDraft({...draft,pathParams:[...new Map(resolved.pathFields).set(key,next)]});
              return <div key={key} className="http-path-row">
                <ParameterName definition={selectedHttp?.parameters?.find(p=>p.location==='path' && p.name===key)} value={value} change={change}>
                  <code>{key}</code>
                </ParameterName>
                <input className="input" aria-label={'路径参数 '+key} type={sensitiveKey(key)?'password':'text'} spellCheck={false}
                  placeholder="输入参数值" value={value} onChange={e=>change(e.target.value)}/>
              </div>;
            })}</div>
            {resolved.preview && <div className="http-path-preview"><span>实际地址</span><code aria-label="实际请求地址">{resolved.preview}</code></div>}
          </fieldset>}
          {resolved.pathError && <p className="http-missing" role="status">{resolved.pathError}</p>}
          {refills.length>0 && <p role="status" className="http-missing">请补填历史中已遮罩的值（{refills.join('、')}）。</p>}
          {needsLogin && tab!=='鉴权' && !active.ws && <button className="btn btn-ghost btn-sm" onClick={()=>update({tab:'鉴权'})}>前往鉴权页登录</button>}
          {resolved.authError && <p role="status" className="http-missing">{resolved.authError}</p>}
          {resolved.missing.length>0 && <p role="status" className="http-missing">缺少变量：{resolved.missing.join('、')}</p>}
          {draft.url && !resolved.missing.length && !resolved.pathError && !resolved.target && <p role="status" className="http-missing">请填写有效的 HTTP 或 HTTPS 地址。</p>}
          <fieldset disabled={busy}><div className="http-tabs http-request-options">{(['查询参数','请求头','请求体','鉴权'] as const).map(name=><button key={name} aria-pressed={tab===name}
            disabled={name==='请求体' && !allowsHttpBody(draft.method)} onClick={()=>update({tab:name})}>{name}</button>)}
            <button type="button" className="http-config-trigger" aria-label="请求设置" title="请求设置" popoverTarget={panelId+'-settings'}><Icon name="settings" size={14}/>设置</button>
            <div id={panelId+'-settings'} popover="auto" className="http-transport-options http-config-panel" role="group" aria-label="请求设置">
              <button className="btn btn-ghost btn-sm" disabled={!!envId && !environment} onClick={e=>{e.currentTarget.closest<HTMLElement>('[popover]')?.hidePopover();setShowCookies(true);}}>管理 Cookie</button>
              {(isEnvironmentPath(draft.url) || !!draft.baseUrlVariable) && <BaseUrlField value={draft.baseUrlVariable} inherited={baseDefault.variable} variables={baseVariables}
                change={value=>setDraft({...draft,baseUrlVariable:value||undefined})}/>}
              <label className="http-timeout-option" title="留空使用默认值：普通请求 60 秒，下载不限时">超时
                <input className="input" aria-label="请求超时秒数" inputMode="numeric" placeholder="默认" maxLength={7}
                  aria-invalid={timeoutInvalid} value={draft.timeoutSeconds??''} onChange={e=>{
                    const value=e.target.value;
                    if(/^\d*$/.test(value))setDraft({...draft,timeoutSeconds:value?Number(value):undefined});
                  }}/>秒</label>
              <label className="http-redirect-option"><input type="checkbox" checked={!!draft.followRedirects}
              onChange={e=>setDraft({...draft,followRedirects:e.target.checked})}/>跟随重定向</label></div></div>
          {timeoutInvalid && <p className="http-missing" role="alert">超时需填写 1 至 {maxTimeoutSeconds} 之间的整数秒数。</p>}
          <div key={tab} className="http-option-content">{tab==='请求体' && (jsonBody?<JsonRequestBody key={JSON.stringify([id,active.exampleId])} definition={jsonDefinition} value={draft.body} change={body=>setDraft({...draft,body})}>{bodySelector}</JsonRequestBody>:<>{bodySelector}
          {binary?<div className="http-binary-editor">
            <div className="http-file-field"><label className="btn btn-secondary btn-sm">{binary.file?'更换文件':'选择文件'}
              <input type="file" aria-label="选择请求体文件" onChange={e=>{
                const file=e.target.files?.[0];if(file)setDraft({...draft,binary:{hint:file.name,file}});e.target.value='';
              }}/></label><span data-selected={!!binary.file} title={binary.hint}>{binary.file?binary.file.name:binary.hint?'待选择 · '+binary.hint:'尚未选择'}</span>
              {binary.file && <small>{binary.file.size.toLocaleString()} 字节</small>}</div>
            <label className="http-binary-type">Content-Type<input className="input" value={typeHeader} spellCheck={false}
              placeholder={binary.file?.type || 'application/octet-stream'} onChange={e=>setBinaryType(e.target.value)}/></label>
          </div>:draft.multipart?<MultipartEditor parts={draft.multipart} parameters={formParameters} update={multipart=>setDraft({...draft,multipart})}/>:contentType==='application/x-www-form-urlencoded'?pairsEditor(pairRows([...new URLSearchParams(draft.body)],draft.pausedForm),updateForm,'表单字段',true,{parameters:formParameters}):
            <VariableField value={draft.body} change={body=>setDraft({...draft,body})}>{props=><textarea {...props} className="input http-code" aria-label="请求体" placeholder="输入 JSON 或文本" spellCheck={false} />}</VariableField>}</>)}
          {tab==='鉴权' && <>{(selectedHttp?.reference?.security.length??0)>1 && <label className="http-label">文档鉴权方案
            <select className="input" value={selectedHttp!.reference!.security.find(o=>o.auth && JSON.stringify(o.auth)===JSON.stringify(active.auth))?.label??''}
              onChange={e=>update({auth:selectedHttp!.reference!.security.find(o=>o.label===e.target.value)?.auth})}>
              <option value="" disabled>自定义</option>{selectedHttp!.reference!.security.map(o=><option key={o.label} disabled={!o.auth}>{o.label}</option>)}
            </select></label>}{authFields}
            {policy?.kind==='pkce' && <div className="http-browser-session"><span role="status">{!environment?'请先选择环境':environment.name+' · '+(login.pending?'等待浏览器授权':login.ready?'已登录':'未登录')}</span>
              {login.pending?<button className="btn btn-secondary btn-sm" onClick={()=>void login.cancel()}>取消登录</button>:
                <button className="btn btn-secondary btn-sm" disabled={!login.valid} onClick={()=>void login.start()}>{login.ready?'重新登录':'浏览器登录'}</button>}
              {login.error && <span role="alert" className="http-missing">{login.error}</span>}</div>}
            {!validAuth && <p className="http-missing">请检查鉴权设置和环境变量名。</p>}</>}
          {tab==='请求头' && <InheritedHeaders parameters={selectedHttp?.parameters?.filter(p=>p.location==='header')} preview={headerPreview} defaults={defaults} paths={folderIndex.paths} rows={pairRows(draft.headers,paused.headers)} update={updateHeaders}/>}
          {tab==='查询参数' && (draft.url.trim()?<InheritedQueryEditor rows={queryRows(draft.url,paused.query,active.blankQueryRows)} update={updateQuery} paths={folderIndex.paths} defaults={queryDefaults} parameters={selectedHttp?.parameters?.filter(p=>p.location==='query')}/>:<p className="http-muted">填写 URL 后可编辑查询参数。</p>)}
          </div></fieldset>
        </div>
      </section>}</VariableOptions.Provider>} responses={tabs.filter(item=>!item.ws).map(item=><Activity key={item.id} mode={item.id===id?'visible':'hidden'}>
        <ResponseCard item={item} onSaveExample={()=>setModal('responseExample')} saveField={item.id===id && environment && item.result?.sentRequest?.environmentId===environment.id?setField:undefined} select={responseTab=>update({responseTab})}/>
      </Activity>)}/>
    </div></div>
    {field && environment && <ResponseVariableDialog credentialKeys={credentialKeys} field={field} environment={environment} close={()=>setField(undefined)} saved={env=>{
      rememberEnvironment(env);setField(undefined);toast('success','变量已保存到 '+env.name);
    }}/>}
    {showCookies && <HttpCookieDialog key={environment?.id} environment={environment} url={resolved.request.url} close={()=>setShowCookies(false)}/>}
    {showHistory && <HttpHistoryDialog edit={openHistory} requestId={selected?.id} name={selected?.name} close={()=>setShowHistory(false)}/>}
    {manageEnvs && <EnvironmentManager policy={projectPolicy} query={projectQuery} policyChanged={setProjectPolicy} queryChanged={setProjectQuery}
      variables={variableNames} baseVariables={baseVariables} currentId={envId} exportData={env=>void exportEnvironment(env)} environments={environments} credentialKeys={credentialKeys}
      tabNames={env=>tabs.filter(t=>t.envId===env).map(tabTitle)} saved={rememberEnvironment}
      deleted={removed=>{
        setEnvironments(rows=>rows.filter(env=>env.id!==removed));
        if(localStorage.getItem(environmentKey)===removed)localStorage.removeItem(environmentKey);
      }} close={()=>setManageEnvs(false)}/>}
    {modal==='preview' && resolved.target && <RequestPreview baseSource={isEnvironmentPath(draft.url)?(effectiveDraft.baseUrlVariable+' · '+baseSource):undefined} proxyUrl={environment?.proxyUrl} request={resolved.request} templateUrl={withAuth.url}
      envName={environment?.name??'无环境'} envId={environment?.id??null} auth={policy}
      authSource={active.auth?'接口':chain[0]?folderIndex.paths.get(chain[0].id)??chain[0].name:projectPolicy.auth?'项目':'—'}
      secrets={[...new Set([...resolved.secrets,...credentialVariables(environment?[environment]:[],[...ancestorPolicies,policy]).map(v=>v.value)])]}
      querySource={name=>{
        if(new URLSearchParams(queryParts(draft.url).query).has(name))return '接口';
        const row=queryDefaults.find(row=>row.pair[0]===name);
        return row?(row.folderId?folderIndex.paths.get(row.folderId)??'文件夹':'项目'):'接口';
      }} headerSource={name=>{
        const key=name.toLowerCase();
        if(draft.headers.some(([k])=>k.toLowerCase()===key))return '接口';
        const row=defaults.find(row=>row.pair[0].toLowerCase()===key);
        return row?(row.folderId?folderIndex.paths.get(row.folderId)??'文件夹':'项目'):'接口';
      }} binaryType={binary?.file?.type} close={()=>setModal(undefined)}/>}
    {modal==='knowledge' && selectedHttp && <ApiKnowledgeDialog projectId={projectId} definition={apiDefinition(selectedHttp,folderIndex.byId)} onClose={()=>setModal(undefined)}/>}
    {modal==='openapi' && selectedHttp?.reference && <OperationDocs entry={selectedHttp} busy={busy} close={()=>setModal(undefined)}
      server={(base,path)=>{const {query,fragment}=queryParts(draft.url);setDraft({...draft,url:base.replace(/\/$/,'')+path+(query?'?'+query:'')+fragment});setModal(undefined);}}/>}
    {pendingExample && <Dialog title="切换前放弃当前草稿？" closeLabel="关闭" onClose={()=>setPendingExample(undefined)}
      footer={<><button className="btn btn-secondary" autoFocus onClick={()=>setPendingExample(undefined)}>保留草稿</button>
        <button className="btn btn-primary" onClick={()=>{openLibraryEntry(pendingExample.entry,pendingExample.example);setPendingExample(undefined);}}>放弃并切换</button></>}>
      <p>「{pendingExample.entry.name}」有未保存的修改。</p></Dialog>}
    {exampleDialog?.action==='create' && selectedHttp?.id===exampleDialog.entryId && <ExampleNameDialog examples={dialogExamples}
      close={()=>setExampleDialog(undefined)} save={createExample}/>}
    {exampleDialog?.action==='response' && exampleDialog.example?.response && <ExampleResponseDialog example={exampleDialog.example} close={()=>setExampleDialog(undefined)}/>}
    {exampleDialog && ['manage','rename','delete'].includes(exampleDialog.action) && <ExampleManager examples={dialogExamples} persist={persistExamples}
      initial={(exampleDialog.action==='rename' || exampleDialog.action==='delete') && exampleDialog.example?{kind:exampleDialog.action,example:exampleDialog.example}:undefined}
      close={()=>setExampleDialog(undefined)}/>}
    {modal==='responseExample' && <ExampleNameDialog examples={selectedHttp?.examples??[]} requestName={selectedHttp?undefined:active.exampleRequest?.source.url.slice(0,120)}
      save={saveResponseExample} close={()=>setModal(undefined)}/>}
    {modal==='import' && <HttpImportDialog environments={environments} environmentSaved={rememberEnvironment} credentialKeys={environmentCredentialKeys} projectAuth={projectPolicy.auth} folders={folders} paths={folderIndex.paths} folderCreated={folder=>setFolders(rows=>[...rows,folder])}
      saved={importedEntry} open={open} close={()=>setModal(undefined)} done={(count,envCount)=>{setModal(undefined);toast('success','已导入 '+[(count || !envCount) && count+' 条请求',envCount && envCount+' 个环境'].filter(Boolean).join('、'));}}/>}
    {closingTab && <Dialog title={'关闭「'+tabTitle(closingTab)+'」？'} closeLabel="关闭" description={
      (closingEntry?(folderIndex.paths.get(closingEntry.folderId??'')??'根目录')+' / '+closingEntry.name+' · ':'')+'有未保存的修改。'}
      onClose={()=>{if(!saving)setClosingId(undefined);}} footer={<>
        <button className="btn btn-secondary" disabled={saving} onClick={()=>{setActiveId(closingTab.id);setClosingId(undefined);}}>继续编辑</button>
        <button className="btn btn-ghost" disabled={saving} onClick={()=>{closeTab(closingTab);setClosingId(undefined);}}>放弃修改</button>
        <button className="btn btn-primary" disabled={saving || (!closingEntry && !value.trim())} onClick={()=>void save()}>保存并关闭</button></>}>
      {!closingEntry && <div className="http-folder-fields"><label className="http-label">请求名称<input className="input" maxLength={120} value={value} onChange={e=>setValue(e.target.value)}/></label>
        <FolderSelect paths={folderIndex.paths} value={saveFolder} onChange={setSaveFolder} label="保存到文件夹"/></div>}
      {feedback && <Notice tone="error">{feedback}</Notice>}
    </Dialog>}
    {(modal==='save' || modal==='saveAs') && <Dialog title={modal==='saveAs'?'另存为新请求':'保存请求'} onClose={()=>{if(!saving)setModal(undefined);}} closeLabel="关闭" footer={<>
      <button className="btn btn-secondary" disabled={saving} onClick={()=>setModal(undefined)}>取消</button>
      <button className="btn btn-primary" disabled={saving || !value.trim()} onClick={()=>void save()}>保存</button></>}>
      <div className="http-folder-fields"><label className="http-label">请求名称<input className="input" maxLength={120} value={value} onChange={e=>setValue(e.target.value)}/></label>
        <FolderSelect paths={folderIndex.paths} value={saveFolder} onChange={setSaveFolder} label="保存到文件夹"/></div>
      {feedback && <Notice tone="error">{feedback}</Notice>}
    </Dialog>}
  </div></main></Activity>;
}
