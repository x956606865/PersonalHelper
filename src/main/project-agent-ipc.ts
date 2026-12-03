import path from 'node:path';
import { clipboard, ipcMain, type BrowserWindow, type IpcMainInvokeEvent } from 'electron';
import { z } from 'zod';
import { taskIdSchema, resultSchema } from '../contracts/result';
import { projectSchema } from '../contracts/organization';
import { projectDocumentSchema } from '../contracts/project-content';
import type { CoreOperation, CoreReply } from '../contracts/task-wire';
import type { ProjectAgentConnection, ProjectAgentDirectory } from '../contracts/project-agent';
import type { ProjectApiShare } from '../contracts/project-groups';
import { apiFolderPath } from '../contracts/project-knowledge-apis';
import { registerSharedKnowledge } from './project-shared-knowledge';
import { ProjectAgentMcp } from './project-agent-mcp';
import { registerKnowledgeDocs } from './project-knowledge-docs';
import { registerKnowledgeApis, type KnowledgeHttpAccess } from './project-knowledge-apis';
import { previewProjectAgentFile, applyProjectAgentFile } from './project-agent-file';

import { ProjectKnowledgeImporter } from './project-knowledge-import';
import { setupMcpClient } from './mcp-client-setup';
import type { classifyImport } from './project-knowledge-classification';

interface AgentPorts {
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
    registerKnowledgeDocs(server,id,(op,input)=>ports.request(op,input),async (sourcePath,markdown)=>{
      const directory = await ports.directory(id);
      if (directory) await importer.recordMirror(id,directory,sourcePath,markdown);
    });
    if (manageApis) registerKnowledgeApis(server,id,{http:ports.http,getDocument:async input=>
      resultSchema(projectDocumentSchema).parse(await ports.request('projectContent.getDocument',input))});
    const shares = () => ports.inboundShares(id);
    if ((await shares()).length) registerSharedKnowledge(server,id,{shares,http:ports.http,invoke:ports.request,projectName:async projectId=>(await project(projectId)).name});
  });
  const optionsSchema = z.strictObject({includeDatabase:z.boolean(),manageApis:z.boolean().optional(),connectionIds:z.array(taskIdSchema).min(1).optional()});
  const project = async (id: string) => {
    const result = await ports.request('projects.get',{id});
    if (!result.ok) throw new Error(result.error.message);
    return projectSchema.parse(result.value);
  };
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
  const status = async (id:string) => ({enabled:mcp.enabled(id), manageApis:mcp.managesApis(id),
    sharedSources:await sharedSources(id), ...await ports.databaseDirectory(id)});
  const context = async (id: string, input: unknown) => {
    const options = optionsSchema.parse(input);
    if (options.manageApis === false && options.includeDatabase) throw new Error('仅文档模式不包含数据库规则。');
    const info = await project(id);
    const directory = await ports.directory(id);
    if (!directory) throw new Error('请先绑定一个可用的项目目录。');
    let connections: ProjectAgentConnection[] = [];
    if (options.connectionIds) {
      const selected = new Set(options.connectionIds);
      const {connections:available} = await ports.databaseDirectory(id);
      connections = available.filter(connection => selected.has(connection.id)).sort((a,b) => a.id.localeCompare(b.id));
      if (!options.includeDatabase || connections.length !== selected.size) {
        throw new Error('数据库连接已更改，请重新选择该项目的连接。');
      }
    }
    return {directory,projectId:id,projectName:info.name,includeDatabase:options.includeDatabase,manageApis:options.manageApis ?? true,sharedSources:await sharedSources(id),connections};
  };
  function handle(name:string, count:number, action:(id:string,...args:unknown[])=>Promise<unknown>) {
    ipcMain.handle('project-agent:'+name,(event,...args:unknown[])=>{
      ports.verify(event,args,count);
      return action(taskIdSchema.parse(args[0]),...args.slice(1));
    });
  }
  handle('status',1,async id=>{ await project(id); return status(id); });
  handle('enable',1,async id=>{ await project(id); await mcp.enable(id); return status(id); });
  handle('disable',1,async id=>{ await mcp.disable(id); return status(id); });
  handle('preview-import',1,async id=>importer.preview(id,await projectDirectory(id)));
  handle('apply-import',2,async (id,entries)=>importer.apply(id,await projectDirectory(id),entries));
  handle('suggest-import',2,async (id,rows)=>{ await projectDirectory(id); return ports.suggestImport(rows); });
  handle('setup-client',2,async (id,input)=>{ await project(id); return setupMcpClient(await mcp.clientConfig(id),input,{directory:await projectDirectory(id),userData}); });
  handle('copy-config',1,async id=>{ await project(id); clipboard.writeText(await mcp.clientConfig(id)); });
  handle('preview',2,async (id,options)=>{
    const preview = await previewProjectAgentFile(await context(id,options));
    if (!mcp.managesApis(id)) preview.savedDatabaseOptions = {includeDatabase:false, manageApis:false};
    return preview;
  });
  handle('apply',3,async (id,options,hash)=>{
    const target = await context(id,options);
    await applyProjectAgentFile(target,z.string().regex(/^[a-f0-9]{64}$/).parse(hash));
    mcp.setApiManagement(id,target.manageApis);
  });
  return {
    restore: () => mcp.restore(),
    shutdown: async () => { importer.close(); await mcp.shutdown(); },
  };
}
