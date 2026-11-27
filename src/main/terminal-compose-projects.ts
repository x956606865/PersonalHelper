import path from 'node:path';
import type {ComposeProject} from '../contracts/terminal-docker';

export interface Deployment extends ComposeProject {files:string[]}

const states:Record<string,string>={running:'运行中',exited:'已退出',created:'已创建',paused:'已暂停',restarting:'重启中',dead:'已终止',removing:'移除中'};

export async function discoverProjects(run:(args:string[])=>Promise<string>):Promise<Deployment[]> {
  const labels=['project','project.working_dir','project.config_files','oneoff'];
  const format=[...labels.map(key=>'{{json (.Label "com.docker.compose.'+key+'")}}'),'{{json .State}}'].join('\t');
  const output=await run(['ps','--all','--filter','label=com.docker.compose.project','--format',format]);
  const groups=new Map<string,{deployment:Deployment;counts:Map<string,number>}>();
  for(const line of output.trim().split('\n').filter(Boolean)){
    const [name,directory,config,oneoff,state]=line.split('\t').map(field=>JSON.parse(field) as string);
    if(!name || !state || oneoff?.toLowerCase()==='true')continue;
    let group=groups.get(name);
    if(!group){
      const files=config?.split(',').filter(Boolean) ?? [];
      group={deployment:{name,directory:directory ?? '',files,canOpen:!!directory && path.isAbsolute(directory) && files.length>0,status:''},counts:new Map()};
      groups.set(name,group);
    }
    group.counts.set(state,(group.counts.get(state) ?? 0)+1);
  }
  return [...groups.values()].map(({deployment,counts})=>({
    ...deployment,status:[...counts].map(([state,count])=>(states[state] ?? state)+' '+count).join(' · ')
  })).sort((a,b)=>a.name.localeCompare(b.name));
}
