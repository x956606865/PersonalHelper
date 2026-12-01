import {useEffect,useMemo,useState,type ReactNode} from 'react';
import {listAllProjects} from '../lib/projects';
import {defaultHttpProjectId} from '../../contracts/http-project';
import type {Project} from '../../contracts/organization';
import type {Navigate} from '../app';
import {LoadError,Skeleton} from '../components/ui';
import {api,errorText} from '../lib/bridge';
import {useLive} from '../lib/live';
import {CreateProjectDialog} from './projects';
import {HttpProjectWorkspace} from './http';
import {HttpProjectContext} from './http-project-context';

const preference='reipanel.http.project';

export interface HttpWorkspaceScope {
  key: string;
  projects: readonly Project[];
  primaryProjectId: string;
}

async function listProjects(){
  // Opening the original library registers its owner with the Projects module.
  await api.http!.listFolders();
  return listAllProjects();
}

function ProjectWorkspace({id,visible,picker}:{id:string;visible:boolean;picker:ReactNode}){
  const client=useMemo(()=>api.httpForProject!(id),[id]);
  return <HttpProjectContext.Provider value={{id,client,picker}}>
    <HttpProjectWorkspace visible={visible}/>
  </HttpProjectContext.Provider>;
}

export function HttpPage({visible,requestedId,navigate,workspaceScope}:{visible:boolean;requestedId?:string;navigate:Navigate;workspaceScope?:HttpWorkspaceScope}){
  const projects=useLive(listProjects,[listener=>api.projects.subscribe(listener)],[]);
  const [remembered,setRemembered]=useState(()=>localStorage.getItem(preference)??defaultHttpProjectId);
  const [scopedSelected,setScopedSelected]=useState<Record<string,string>>({});
  const [opened,setOpened]=useState<string[]>([]);
  const [creating,setCreating]=useState(false);

  const scopedDesired = workspaceScope
    ? (scopedSelected[workspaceScope.key] && workspaceScope.projects.some(p => p.id === scopedSelected[workspaceScope.key])
        ? scopedSelected[workspaceScope.key]!
        : workspaceScope.primaryProjectId)
    : undefined;

  const desired=workspaceScope ? scopedDesired : (requestedId??remembered);
  const current=workspaceScope
    ? desired
    : (projects.data?.some(project=>project.id===desired)?desired:requestedId?undefined:projects.data?defaultHttpProjectId:undefined);

  useEffect(()=>{
    if(!current)return;
    if(!workspaceScope){
      setRemembered(current);
      localStorage.setItem(preference,current);
    }
    setOpened(ids=>ids.includes(current)?ids:[...ids,current]);
  },[current,workspaceScope]);

  function select(id:string){
    if(workspaceScope){
      setScopedSelected(prev=>({...prev,[workspaceScope.key]:id}));
      return;
    }
    navigate({page:'http',projectId:id});
  }

  const pickerProjects = workspaceScope ? workspaceScope.projects : projects.data;
  const picker=<label className="http-project-picker">{workspaceScope && workspaceScope.projects.length > 1 ? '组内项目' : '项目'}
    <select className="select" aria-label="接口所属项目" value={current??''} onChange={e=>e.target.value==='new'?setCreating(true):select(e.target.value)}>
      {pickerProjects?.map(p=><option key={p.id} value={p.id}>{p.name}{workspaceScope && workspaceScope.projects.length > 1 && p.id === workspaceScope.primaryProjectId ? '（主项目）' : ''}{p.status==='archived'?'（已归档）':''}</option>)}
      {!workspaceScope && <option value="new">＋ 新建项目…</option>}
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
