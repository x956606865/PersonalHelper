import path from 'node:path';
import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { projectAgentServerName } from '../contracts/project-agent';
import { clipboard, ipcMain, type BrowserWindow, type IpcMainInvokeEvent } from 'electron';
import { z } from 'zod';
import { taskIdSchema, resultSchema } from '../contracts/result';
import { projectSchema } from '../contracts/organization';
import { projectDocumentSchema } from '../contracts/project-content';
import type { CoreOperation, CoreReply } from '../contracts/task-wire';
import type { ProjectAgentConnection, ProjectAgentDirectory } from '../contracts/project-agent';
import { mcpClientSetupInput } from '../contracts/mcp-client-setup';
import type { ProjectApiShare } from '../contracts/project-groups';
import { apiFolderPath } from '../contracts/project-knowledge-apis';
import { registerSharedKnowledge } from './project-shared-knowledge';
import { ProjectAgentMcp } from './project-agent-mcp';
import { registerKnowledgeDocs } from './project-knowledge-docs';
import { registerKnowledgeApis, type KnowledgeHttpAccess } from './project-knowledge-apis';
import { previewProjectAgentFile, applyProjectAgentFile } from './project-agent-file';

import { ProjectKnowledgeImporter } from './project-knowledge-import';
import { setupMcpClient, refreshProjectBridge, projectRoutes, saveProjectRoute, removeProjectRoute, removeProjectClientBindings } from './mcp-client-setup';
import type { classifyImport } from './project-knowledge-classification';

interface AgentPorts {
  databaseTools(server:import('@modelcontextprotocol/sdk/server/mcp.js').McpServer,id:string,name:string,ids:string[]|undefined,check:()=>void):void;
  restrictDatabase(id:string,keep?:string[]):Promise<void>;
  inboundShares(id:string): Promise<ProjectApiShare[]>;
  suggestImport(input:unknown): ReturnType<typeof classifyImport>;
  request(operation: CoreOperation, input: unknown): Promise<CoreReply>;
  directory(id: string): Promise<string | undefined>;
  databaseDirectory(id: string): Promise<ProjectAgentDirectory>;
  http: KnowledgeHttpAccess;
  verify(event: IpcMainInvokeEvent, args: unknown[], count: number): BrowserWindow;
}

export function registerProjectAgent(userData: string, ports: AgentPorts) {
  const importer = new ProjectKnowledgeImporter(path.join(userData,'project-knowledge-import.sqlite'), ports.request);
  const mcp = new ProjectAgentMcp(path.join(userData,'project-agent.sqlite'), async (server, id, manageApis) => {
    const info=await activeProject(id);
    const services=mcp.savedServices(id);
    if(services?.includeDatabase){
      const version=JSON.stringify(services);
      ports.databaseTools(server,id,info.name,services.connectionIds,()=>{
        if(!mcp.enabled(id) || JSON.stringify(mcp.savedServices(id))!==version)throw new Error('项目服务配置已更改，请重新调用。');
      });
    }
    if(services?.documents!==false)registerKnowledgeDocs(server,id,(op,input)=>ports.request(op,input),async (sourcePath,markdown)=>{
      const directory = await ports.directory(id);
      if (directory) await importer.recordMirror(id,directory,sourcePath,markdown);
    });
    if (manageApis) registerKnowledgeApis(server,id,{http:ports.http,getDocument:async input=>
      resultSchema(projectDocumentSchema).parse(await ports.request('projectContent.getDocument',input))});
    const shares = () => ports.inboundShares(id);
    if ((manageApis || services?.documents!==false) && (await shares()).length) registerSharedKnowledge(server,id,{shares,http:ports.http,invoke:ports.request,projectName:async projectId=>(await project(projectId)).name});
  });
  const optionsSchema = z.strictObject({documents:z.boolean().optional(),includeDatabase:z.boolean(),manageApis:z.boolean().optional(),connectionIds:z.array(taskIdSchema).min(1).optional()});
  const project = async (id: string) => {
    const result = await ports.request('projects.get',{id});
    if (!result.ok) throw new Error(result.error.message);
    return projectSchema.parse(result.value);
  };
  const activeProject=async(id:string)=>{
    const info=await project(id);
    if(info.status!=='active')throw new Error('项目已归档，无法使用项目 MCP。');
    return info;
  };
  // Keep the installed router in step with directory moves, enablement and retirement.
  let pending=Promise.resolve();
  function sequence<T>(action:()=>Promise<T>){
    const next=pending.then(action);
    pending=next.then(()=>{},()=>{});
    return next;
  }
  async function syncRoute(id:string, authorizeAntigravity=false){
    if(!existsSync(projectRoutes(userData)))return;
    const directory=mcp.enabled(id)?await ports.directory(id):undefined;
    if(!directory)return removeProjectRoute(userData,id);
    const saved=mcp.savedServices(id);
    const services:string[]=[];
    if(saved?.documents!==false)services.push('documents');
    if(mcp.managesApis(id))services.push('apis');
    if(saved?.includeDatabase)services.push('database');
    await saveProjectRoute(userData,id,directory,await mcp.clientConfig(id),services,authorizeAntigravity);
  }
  async function retire(id:string){
    await mcp.disable(id);
    await ports.restrictDatabase(id);
    await removeProjectRoute(userData,id);
    const directory=await ports.directory(id);
    if(directory)await removeProjectClientBindings(userData,directory,projectAgentServerName(id));
  }
  async function prepareShared(antigravityProjectId?:string){
    await mkdir(projectRoutes(userData),{recursive:true,mode:0o700});
    for(const id of mcp.projects())await syncRoute(id,id===antigravityProjectId);
  }
  const projectDirectory = async (id: string) => {
    await project(id);
    const directory = await ports.directory(id);
    if (!directory) throw new Error('请先绑定一个可用的项目目录。');
    return directory;
  };
  const sharedSources = async (id: string) => {
    const incoming = await ports.inboundShares(id);
    const ids = [...new Set(incoming.map(rule => rule.sourceProjectId))].sort();
    return Promise.all(ids.map(async projectId => {
      const rules = incoming.filter(rule => rule.sourceProjectId === projectId);
      const {name} = await project(projectId);
      if (rules.some(rule => rule.folderIds === null)) return {projectId, name, folders:null};
      const {folders} = await ports.http.read(projectId);
      const directory = new Map(folders.list().map(folder => [folder.id, folder]));
      const allowed = new Set(rules.flatMap(rule => rule.folderIds ?? []));
      const paths = [...allowed].filter(id => directory.has(id)).map(id => apiFolderPath(id,directory).join('/')).sort();
      return {projectId, name, folders:paths};
    }));
  };
  const status = async (id:string) => ({enabled:mcp.enabled(id),savedServices:mcp.savedServices(id), manageApis:mcp.managesApis(id),
    sharedSources:await sharedSources(id), ...await ports.databaseDirectory(id)});
  const context = async (id: string, input: unknown) => {
    const options = optionsSchema.parse(input);

    const info = await activeProject(id);
    const directory = await ports.directory(id);
    let connections: ProjectAgentConnection[] = [];
    if (options.connectionIds) {
      const selected = new Set(options.connectionIds);
      const {connections:available} = await ports.databaseDirectory(id);
      connections = available.filter(connection => selected.has(connection.id)).sort((a,b) => a.id.localeCompare(b.id));
      if (!options.includeDatabase || connections.length !== selected.size) {
        throw new Error('数据库连接已更改，请重新选择该项目的连接。');
      }
    }
    return {directory,projectId:id,projectName:info.name,documents:options.documents??true,includeDatabase:options.includeDatabase,manageApis:options.manageApis ?? true,sharedSources:await sharedSources(id),connections};
  };
  function handle(name:string, count:number, action:(id:string,...args:unknown[])=>Promise<unknown>) {
    ipcMain.handle('project-agent:'+name,(event,...args:unknown[])=>{
      ports.verify(event,args,count);
      return action(taskIdSchema.parse(args[0]),...args.slice(1));
    });
  }
  handle('status',1,async id=>{ await project(id); return status(id); });
  handle('enable',1,id=>sequence(async()=>{ await activeProject(id);
    const saved=mcp.savedServices(id);
    if(saved?.documents===false && saved.manageApis===false && !saved.includeDatabase)throw new Error('请先选择并保存项目 MCP 服务。');
    await mcp.enable(id); await syncRoute(id); return status(id); }));
  handle('disable',1,id=>sequence(async()=>{ await mcp.disable(id); await ports.restrictDatabase(id); await removeProjectRoute(userData,id); return status(id); }));
  handle('preview-import',1,async id=>importer.preview(id,await projectDirectory(id)));
  handle('apply-import',2,async (id,entries)=>importer.apply(id,await projectDirectory(id),entries));
  handle('suggest-import',2,async (id,rows)=>{ await projectDirectory(id); return ports.suggestImport(rows); });
  handle('setup-client',2,(id,raw)=>sequence(async()=>{
    await activeProject(id);
    const input=mcpClientSetupInput.parse(raw);
    const preview=await setupMcpClient(await mcp.clientConfig(id),input,{
      directory:await projectDirectory(id),userData,sharedProject:true,projectId:id,prepareShared:grant=>prepareShared(grant?id:undefined),
    });
    if(input.action==='install'){
      for(const other of mcp.projects()){
        const directory=await ports.directory(other);
        if(directory)await removeProjectClientBindings(userData,directory,projectAgentServerName(other),[input.client]);
      }
    }
    return preview;
  }));
  handle('copy-config',1,async id=>{ await project(id); clipboard.writeText(await mcp.clientConfig(id)); });
  handle('preview',2,async (id,options)=>{
    const target=await context(id,options);
    if(!target.directory)throw new Error('请先绑定一个可用的项目目录。');
    const preview = await previewProjectAgentFile({...target,directory:target.directory});
    const saved=mcp.savedServices(id);
    if(saved)preview.savedOptions=saved;
    else if (!mcp.managesApis(id)) preview.savedOptions = {includeDatabase:false, manageApis:false};
    return preview;
  });
  handle('apply',3,(id,options,hash)=>sequence(async()=>{
    const target = await context(id,options);
    if(target.directory){
      if(hash===null)throw new Error('项目已绑定目录，请重新打开设置并核对 AGENTS.md 差异。');
      await applyProjectAgentFile({...target,directory:target.directory},z.string().regex(/^[a-f0-9]{64}$/).parse(hash));
    }else if(hash!==null)throw new Error('项目目录已变更，请重新打开设置。');
    const services={documents:target.documents,manageApis:target.manageApis,includeDatabase:target.includeDatabase,
      ...(target.connections.length && {connectionIds:target.connections.map(c=>c.id)})};
    mcp.setServices(id,services);
    if(!target.includeDatabase || services.connectionIds)await ports.restrictDatabase(id,services.connectionIds);
    if(target.documents || target.manageApis || target.includeDatabase)await mcp.enable(id);
    else await mcp.disable(id);
    await syncRoute(id);
  }));
  return {
    restore: ()=>sequence(async()=>{
      await mcp.restore();
      if(existsSync(projectRoutes(userData)))await refreshProjectBridge(userData);
      for(const id of mcp.projects()){
        if((await project(id)).status==='archived')await retire(id);
        else await syncRoute(id);
      }
    }),
    changed:(id:string,reason:string)=>sequence(async()=>{
      if(reason==='archived')await retire(id);
      else if(reason==='updated' && mcp.enabled(id))await syncRoute(id);
    }),
    shutdown: async () => { await pending; importer.close(); await mcp.shutdown(); },
  };
}
