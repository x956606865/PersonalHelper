import {randomUUID} from 'node:crypto';
import type {ComposeLogLine,DockerView} from '../contracts/terminal-docker';

type Read=(args:string[],merge?:boolean)=>Promise<string>;

export async function readProjectLogs(project:string,services:string[],run:Read):Promise<Extract<DockerView,{kind:'composeLogs'}>> {
  const format=['{{json .ID}}','{{json .Names}}',...['project','service','container-number','oneoff'].map(label=>
    '{{json (.Label "com.docker.compose.'+label+'")}}')].join('\t');
  const listing=await run(['ps','--all','--no-trunc','--filter','label=com.docker.compose.project='+project,'--format',format]);
  const containers=listing.trim().split('\n').filter(Boolean).map(row=>{
    const [id,name,owner,service,number,oneoff]=row.split('\t').map(field=>JSON.parse(field) as string);
    return {id:id!,owner,service:service!,replica:number?'#'+number:name!,oneoff};
  }).filter(c=>c.owner===project && c.service && c.oneoff?.toLowerCase()!=='true' && (!services.length || services.includes(c.service)));
  const lines:ComposeLogLine[]=[],errors:string[]=[];
  for(let i=0;i<containers.length;i+=4){
    await Promise.all(containers.slice(i,i+4).map(async({id,service,replica})=>{
      try{
        const output=await run(['logs','--timestamps','--tail','300',id],true);
        for(const line of output.split('\n')){
          const space=line.indexOf(' ');
          if(space<0)continue;
          const at=line.slice(0,space);
          if(!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{9}Z$/.test(at))continue;
          lines.push({at,service,replica,text:line.slice(space+1)});
        }
      }catch(e){errors.push(service+' '+replica+' · '+(e instanceof Error?e.message:String(e)));}
    }));
  }
  lines.sort((a,b)=>a.at.localeCompare(b.at) || a.service.localeCompare(b.service) || a.replica.localeCompare(b.replica));
  return {kind:'composeLogs',revision:randomUUID(),lines,errors};
}
