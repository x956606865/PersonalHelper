import path from 'node:path';
import { clipboard, ipcMain, type BrowserWindow, type IpcMainInvokeEvent } from 'electron';
import { z } from 'zod';
import { taskIdSchema, resultSchema } from '../contracts/result';
import { projectSchema } from '../contracts/organization';
import { projectDocumentSchema } from '../contracts/project-content';
import type { CoreOperation, CoreReply } from '../contracts/task-wire';
import type { ProjectAgentConnection, ProjectAgentDirectory } from '../contracts/project-agent';
import { ProjectAgentMcp } from './project-agent-mcp';
import { registerKnowledgeDocs } from './project-knowledge-docs';
import { registerKnowledgeApis, type KnowledgeHttpAccess } from './project-knowledge-apis';
import { previewProjectAgentFile, applyProjectAgentFile } from './project-agent-file';

interface AgentPorts {
  request(operation: CoreOperation, input: unknown): Promise<CoreReply>;
  directory(id: string): Promise<string | undefined>;
  databaseDirectory(id: string): Promise<ProjectAgentDirectory>;
  http: KnowledgeHttpAccess;
  verify(event: IpcMainInvokeEvent, args: unknown[], count: number): BrowserWindow;
}

export function registerProjectAgent(userData: string, ports: AgentPorts) {
  const mcp = new ProjectAgentMcp(path.join(userData,'project-agent.sqlite'), (server, id) => {
    registerKnowledgeDocs(server,id,(op,input)=>ports.request(op,input));
    registerKnowledgeApis(server,id,{http:ports.http,getDocument:async input=>
      resultSchema(projectDocumentSchema).parse(await ports.request('projectContent.getDocument',input))});
  });
  const optionsSchema = z.strictObject({includeDatabase:z.boolean(),connectionIds:z.array(taskIdSchema).min(1).optional()});
  const project = async (id: string) => {
    const result = await ports.request('projects.get',{id});
    if (!result.ok) throw new Error(result.error.message);
    return projectSchema.parse(result.value);
  };
  const status = async (id:string) => ({enabled:mcp.enabled(id), ...await ports.databaseDirectory(id)});
  const context = async (id: string, input: unknown) => {
    const options = optionsSchema.parse(input);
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
    return {directory,projectId:id,projectName:info.name,includeDatabase:options.includeDatabase,connections};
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
  handle('copy-config',1,async id=>{ await project(id); clipboard.writeText(await mcp.clientConfig(id)); });
  handle('preview',2,async (id,options)=>previewProjectAgentFile(await context(id,options)));
  handle('apply',3,async (id,options,hash)=>applyProjectAgentFile(await context(id,options),z.string().regex(/^[a-f0-9]{64}$/).parse(hash)));
  return mcp;
}
