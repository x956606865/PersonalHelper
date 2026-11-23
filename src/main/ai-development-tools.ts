import {execFile} from 'node:child_process';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {promisify} from 'node:util';
import {app} from 'electron';
import {observationSource} from './ai-host-observation';
import type {Tool,ToolCall,ToolResultMessage} from '@earendil-works/pi-ai';
import {z} from 'zod';
import {localToolEnvironment} from './terminal-agent-tools';
import type {RemoteShell} from './terminal-remote-shell';

const names=['node','pnpm','npm','tsc'] as const;
const params=z.strictObject({
  path:z.string().min(1).max(4096).refine(p=>!p.startsWith('/') && !p.includes('\0')).default('.'),
  tools:z.array(z.enum(names)).min(1).max(names.length).default([...names]),
});
export const developmentTool:Tool={
  name:'inspect_development_tools',
  description:'按需只读查询当前主机目标项目可用的开发工具。返回项目（含工作区提升安装）与系统 PATH 上各自的路径和版本，null 表示未找到。无需运行额外探测命令。',
  parameters:{type:'object',properties:{path:{type:'string',description:'目标包相对信任目录的路径，默认当前目录。'},tools:{type:'array',items:{type:'string',enum:[...names]},description:'只查需要的工具，默认查全部四种。'}},additionalProperties:false},
};

const run=promisify(execFile);
function packageVersion(manifest:string,tool:string) {
  try {
    const {name,version}=JSON.parse(manifest);
    if (name===(tool==='tsc'?'typescript':tool) && typeof version==='string' && version.length<=100) return version;
  } catch { /* The executable may be installed without readable package metadata. */ }
  return null;
}

export async function inspectDevelopmentTools(root:string,call:ToolCall,signal:AbortSignal,remote?:RemoteShell):Promise<ToolResultMessage> {
  const result={role:'toolResult' as const,toolName:call.name,toolCallId:call.id,timestamp:Date.now()};
  try {
    const {path,tools}=params.parse(call.arguments);
    const script=await readFile(join(app.isPackaged?process.resourcesPath:join(app.getAppPath(),'src/main'),'terminal-zsh','development-tools.zsh'),'utf8');
    const selected=[...new Set(tools)];
    const args=[root,path,...selected];
    const {stdout}=remote ? await remote.runUtility(root,script,args,signal,true) :
      await run('/bin/zsh',['-fc',script,'--',...args],{cwd:'/',env:await localToolEnvironment(),signal,timeout:15000,maxBuffer:256*1024});
    const fields=stdout.split('\0REI_DEV_TOOLS\0').at(-1)!.split('\0');
    const directory=fields.shift();
    if (!directory?.startsWith('/') || fields.length!==selected.length*5+1) throw new Error();
    const entries=selected.map(name=>{
      const [reported,bin,manifest,systemBin,version]=fields.splice(0,5);
      if (reported!==name) throw new Error();
      return {name,project:bin?{path:bin,version:packageVersion(manifest??'',name)}:null,
        system:systemBin?{path:systemBin,version:version?.trim().match(/^(?:Version\s+|v)?(\d+\.\d+\.\d+[\w.+-]*)$/)?.[1]??null}:null};
    });
    return {...result,isError:false,content:[{type:'text',text:JSON.stringify({...observationSource(remote?.label??'本机 Mac','project-and-host','已安装的项目包及系统 PATH'),directory,tools:entries})}]};
  } catch(error) {
    signal.throwIfAborted();
    const text=error instanceof z.ZodError?'需要项目相对路径，以及 node、pnpm、npm、tsc 中的工具名。':'未能查询当前主机的开发工具，请检查连接及目标是否在已信任目录内。';
    return {...result,isError:true,content:[{type:'text',text}]};
  }
}
