import {useEffect,useMemo,useState,type ReactNode} from 'react';
import type {Project,ProjectPage} from '../../contracts/organization';
import type {Result} from '../../contracts/result';
import {defaultHttpProjectId} from '../../contracts/http-project';
import type {Navigate} from '../app';
import {LoadError,Skeleton} from '../components/ui';
import {api,errorText} from '../lib/bridge';
import {useLive} from '../lib/live';
import {CreateProjectDialog} from './projects';
import {HttpProjectWorkspace} from './http';
import {HttpProjectContext} from './http-project-context';

const preference='reipanel.http.project';

async function listProjects():Promise<Result<Project[]>>{
  // Opening the original library registers its owner with the Projects module.
  await api.http!.listFolders();
  let cursor:ProjectPage['nextCursor']=null;
  const projects:Project[]=[];
  do{
    const result=await api.projects.list({status:'all',limit:200,cursor});
    if(!result.ok)return result;
    projects.push(...result.value.items);
    cursor=result.value.nextCursor;
  }while(cursor);
  return {ok:true,value:projects};
}

function ProjectWorkspace({id,visible,picker}:{id:string;visible:boolean;picker:ReactNode}){
  const client=useMemo(()=>api.httpForProject!(id),[id]);
  return <HttpProjectContext.Provider value={{id,client,picker}}>
    <HttpProjectWorkspace visible={visible}/>
  </HttpProjectContext.Provider>;
}

export function HttpPage({visible,requestedId,navigate}:{visible:boolean;requestedId?:string;navigate:Navigate}){
  const projects=useLive(listProjects,[listener=>api.projects.subscribe(listener)],[]);
  const [remembered,setRemembered]=useState(()=>localStorage.getItem(preference)??defaultHttpProjectId);
  const [opened,setOpened]=useState<string[]>([]);
  const [creating,setCreating]=useState(false);
  const desired=requestedId??remembered;
  const current=projects.data?.some(project=>project.id===desired)?desired:requestedId?undefined:projects.data?defaultHttpProjectId:undefined;
  useEffect(()=>{
    if(!current)return;
    setRemembered(current);
    localStorage.setItem(preference,current);
    setOpened(ids=>ids.includes(current)?ids:[...ids,current]);
  },[current]);
  function select(id:string){
    navigate({page:'http',projectId:id});
  }
  const picker=<label className="http-project-picker">项目
    <select className="select" aria-label="接口所属项目" value={current??''} onChange={e=>e.target.value==='new'?setCreating(true):select(e.target.value)}>
      {projects.data?.map(p=><option key={p.id} value={p.id}>{p.name}{p.status==='archived'?'（已归档）':''}</option>)}
      <option value="new">＋ 新建项目…</option>
    </select>
  </label>;
  return <>
    {visible && (!current || projects.error) && <main className="page"><div className="page-inner">
      {projects.error?<LoadError message={errorText(projects.error)} onRetry={projects.reload}/>:<Skeleton rows={3}/>}
    </div></main>}
    {Array.from(new Set(current?[...opened,current]:opened)).map(id=>
      <ProjectWorkspace key={id} id={id} visible={visible && current===id && !projects.error} picker={picker}/>)}
    {visible && creating && <CreateProjectDialog onClose={()=>setCreating(false)} onCreated={id=>{projects.reload();select(id);}}/>}
  </>;
}
