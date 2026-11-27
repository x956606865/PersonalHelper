import {folderHeaderList,type ProjectPolicy} from '../../contracts/http-client';
import {httpAuth,type HttpAuth} from '../../contracts/http-auth';
import {variableKey} from '../../contracts/http-environment';
import type {FolderHeader} from '../../contracts/http-folder-headers';
import {queryDefaults,type QueryDefault,type InheritedQuery} from '../../contracts/http-query-defaults';
import {AuthFields} from './http-auth';
import {BaseUrlField} from './http-base-url-field';
import {InheritedHeaders} from './http-inherited-headers';
import {InheritedQueryEditor} from './http-inherited-query';
import type {PairRow} from './http-pair-rows';

export type PolicyDraft=
  | {kind:'query';rows:PairRow[]}
  | {kind:'headers';rows:PairRow[]}
  | {kind:'baseUrl';variable:string}
  | {kind:'auth';auth?:HttpAuth};
export type PolicyKind=PolicyDraft['kind'];
export const policyNames={query:'公共查询参数',headers:'公共请求头',baseUrl:'服务基址',auth:'设置鉴权'} as const;

export function policyDraft(kind:PolicyKind,policy:ProjectPolicy,query:QueryDefault[],inheritedHeaders=false):PolicyDraft{
  if(kind==='query')return {kind,rows:query};
  if(kind==='baseUrl')return {kind,variable:policy.baseUrlVariable??''};
  if(kind==='auth')return {kind,auth:policy.auth};
  const disabled=new Set(policy.disabledHeaders?.map(key=>key.toLowerCase()));
  const rows=(policy.headers??[]).map(pair=>({pair,enabled:!disabled.has(pair[0].toLowerCase())}));
  return {kind,rows:rows.length || inheritedHeaders?rows:[{pair:['',''],enabled:true}]};
}

export function filledRows(rows:PairRow[]){
  return rows.filter(({pair})=>pair[0] || pair[1]).map(({pair,enabled})=>({pair,enabled}));
}
export function policyPatch(draft:Exclude<PolicyDraft,{kind:'query'}>){
  if(draft.kind==='baseUrl')return {baseUrlVariable:draft.variable || null};
  if(draft.kind==='auth')return {auth:draft.auth??null};
  const rows=filledRows(draft.rows);
  return {headers:rows.map(row=>row.pair),disabledHeaders:rows.filter(row=>!row.enabled).map(row=>row.pair[0])};
}
export function validPolicy(draft:PolicyDraft){
  switch(draft.kind){
    case 'baseUrl':return !draft.variable || variableKey.safeParse(draft.variable).success;
    case 'auth':return !draft.auth || httpAuth.safeParse(draft.auth).success;
    case 'query':return queryDefaults.safeParse(filledRows(draft.rows)).success;
    case 'headers':return folderHeaderList.safeParse(policyPatch(draft).headers).success;
  }
}
const emptyPaths=new Map<string,string>();
export function PolicyFields({draft,change,variables,baseVariables,paths=emptyPaths,query=[],headers=[],authSource,baseUrl='baseUrl'}:{
  draft:PolicyDraft;change:(value:PolicyDraft)=>void;variables:string[];baseVariables:string[];paths?:Map<string,string>;
  query?:InheritedQuery[];headers?:FolderHeader[];authSource?:string;baseUrl?:string;
}){
  switch(draft.kind){
    case 'baseUrl':return <BaseUrlField value={draft.variable} variables={baseVariables} inherited={baseUrl} change={variable=>change({...draft,variable})}/>;
    case 'auth':return <AuthFields auth={draft.auth} variables={variables} inherit={authSource?'继承上级':'未设置'} source={authSource} change={auth=>change({...draft,auth})}/>;
    case 'query':return <InheritedQueryEditor defaults={query} paths={paths} rows={draft.rows} update={rows=>change({...draft,rows})}/>;
    case 'headers':return <>
      <InheritedHeaders defaults={headers} paths={paths} rows={draft.rows} update={rows=>change({...draft,rows})} label="公共请求头"/>
      {!validPolicy(draft) && <p className="http-missing">请检查请求头名称、值及重复项。</p>}
    </>;
  }
}
