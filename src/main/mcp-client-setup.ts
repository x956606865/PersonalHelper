import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile, realpath, rename, unlink, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { applyEdits, modify, parse, type ParseError } from 'jsonc-parser/lib/esm/main';
import { parse as parseToml } from 'smol-toml';
import { mcpClients, mcpClientSetupInput, type McpClientName, type McpClientSetupPreview } from '../contracts/mcp-client-setup';

type Settings = Record<string,unknown>;
const object = (v:unknown):v is Settings => v !== null && typeof v === 'object' && !Array.isArray(v);
const hash = (v:string) => createHash('sha256').update(v).digest('hex');
const sharedName = 'rei-project';
const ownedName = (n:string) => n === 'rei-database' || /^rei-project-[0-9a-f]{12}$/.test(n);
const same = (a:unknown,b:unknown) => isDeepStrictEqual(a,b,{skipPrototype:true});

// Stable/default local profiles; project bindings always use the repository root.
function clientFiles(client: McpClientName, repository: string) {
  const home = homedir();
  switch (client) {
    case 'codex': return {file:path.join(repository,'.codex','config.toml'), globalFile:path.join(process.env.CODEX_HOME || path.join(home,'.codex'),'config.toml')};
    case 'cursor': return {file:path.join(repository,'.cursor','mcp.json'), globalFile:path.join(home,'.cursor','mcp.json')};
    case 'antigravity': return {file:path.join(repository,'.agents','mcp_config.json'), globalFile:path.join(home,'.gemini','config','mcp_config.json')};
    case 'claude': return {file:path.join(repository,'.mcp.json'), globalFile:path.join(process.env.CLAUDE_CONFIG_DIR || home,'.claude.json')};
    case 'vscode': {
      const appData = process.platform === 'darwin' ? path.join(home,'Library','Application Support')
        : process.platform === 'win32' ? process.env.APPDATA || path.join(home,'AppData','Roaming')
        : process.env.XDG_CONFIG_HOME || path.join(home,'.config');
      return {file:path.join(repository,'.vscode','mcp.json'), globalFile:path.join(appData,'Code','User','mcp.json')};
    }
  }
}

function settings(client:McpClientName, text:string, file:string) {
  let config:unknown;
  if (client==='codex') {
    try { config=parseToml(text); }
    catch { throw new Error(file+' 的 TOML 格式有误，请修正后重试。'); }
  } else {
    const errors:ParseError[]=[];
    const jsonc=client==='cursor' || client==='vscode';
    config=parse(text.trim()?text:'{}',errors,{allowTrailingComma:jsonc,disallowComments:!jsonc});
    if(errors.length)throw new Error(file+' 的 JSON 格式有误，请修正后重试。');
  }
  const key=client==='codex'?'mcp_servers':client==='vscode'?'servers':'mcpServers';
  if(!object(config) || (config[key] !== undefined && !object(config[key])))throw new Error(file+' 的 '+key+' 格式有误。');
  return {config, key, servers:(config[key] ?? {}) as Settings};
}

function changeServer(client:McpClientName, text:string, file:string, name:string, replacement?:Settings):string {
  const {config,key,servers} = settings(client,text,file);
  const old=servers[name];
  if(same(old,replacement))return text;
  const manual=()=>new Error('请在 '+file+' 中核对并移除同名配置 '+name+'，然后重新读取。');
  const eol=text.includes('\r\n')?'\r\n':'\n';
  let after:string;
  if(client==='codex') {
    const lines=text.split(eol);
    const begin='# ReiPanel MCP '+name+' begin',end='# ReiPanel MCP '+name+' end';
    const start=lines.indexOf(begin),stop=lines.indexOf(end);
    const block=replacement?[begin,'[mcp_servers.'+name+']','command = '+JSON.stringify(replacement.command),
      'args = '+JSON.stringify(replacement.args),'env = { ELECTRON_RUN_AS_NODE = "1" }',end]:[];
    if(start>=0 && stop>start) {
      lines.splice(start,stop-start+1,...block);
      after=lines.join(eol);
    } else if(old===undefined && start<0 && stop<0 && replacement) {
      after=text+(text && !text.endsWith('\n')?eol:'')+(text?eol:'')+block.join(eol)+eol;
    } else throw manual();
  } else {
    if(old!==undefined) {
      const legacy=client==='cursor' && object(old) && typeof old.url==='string' && /^http:\/\/127\.0\.0\.1:\d+\/mcp$/.test(old.url) &&
        object(old.headers) && Object.keys(old.headers).length===1 && typeof old.headers.Authorization==='string' &&
        Object.keys(old).every(k=>['url','headers','type'].includes(k));
      const script=object(old) && Array.isArray(old.args) ? old.args[0] : undefined;
      const expectedScript=Array.isArray(replacement?.args) ? replacement.args[0] : undefined;
      const bridge=typeof script==='string' && path.basename(script)==='mcp-repository-bridge.cjs' &&
        (client==='cursor' || !replacement || script===expectedScript);
      if(!legacy && !bridge)throw manual();
    }
    const source=text.trim()?text:'{}';
    after=applyEdits(source,modify(source,[key,name],replacement,{formattingOptions:{insertSpaces:true,tabSize:2,eol}}));
  }
  const expected={...servers};
  if(replacement)expected[name]=replacement;else delete expected[name];
  const parsed=settings(client,after,file);
  if(!same(parsed.servers,expected) || !same({...config,[key]:expected},{...parsed.config,[key]:parsed.servers}))throw manual();
  return after;
}

async function readConfig(file:string) {
  try {
    if(!(await lstat(file)).isFile())throw new Error(file+' 必须是普通文件。');
    return await readFile(file,'utf8');
  } catch(error) {
    if((error as NodeJS.ErrnoException).code==='ENOENT')return '';
    throw error;
  }
}

async function replace(file:string,before:string,after:string) {
  if(before===after)return;
  await mkdir(path.dirname(file),{recursive:true,mode:0o700});
  const temporary=path.join(path.dirname(file),'.reipanel-mcp-'+randomUUID());
  try {
    await writeFile(temporary,after,{flag:'wx',mode:0o600});
    if(await readConfig(file)!==before)throw new Error('客户端配置已变化，请重新读取。');
    await rename(temporary,file);
  } finally { await unlink(temporary).catch(error=>{if(error.code!=='ENOENT')throw error;}); }
}

async function checkAncestorServers(repository:string, globalFile:string) {
  for (let directory=repository; path.dirname(directory)!==directory; directory=path.dirname(directory)) {
    if (directory!==repository) {
      const file=path.join(directory,'.codex','config.toml');
      if (file!==globalFile) {
        const text=await readConfig(file);
        const {servers}=settings('codex',text,file);
        for (const [name,entry] of Object.entries(servers)) {
          if (!ownedName(name) || !object(entry) || entry.enabled===false) continue;
          const args=entry.args;
          if (!Array.isArray(args) || typeof args[0]!=='string' || path.basename(args[0])!=='mcp-repository-bridge.cjs') {
            throw new Error('上级目录会提供 '+name+'。请先在 '+file+' 迁移该连接，再接入此仓库。');
          }
        }
      }
    }
    try { await lstat(path.join(directory,'.git')); return; }
    catch(error) { if ((error as NodeJS.ErrnoException).code!=='ENOENT') throw error; }
  }
}

const writing = new Set<string>();
export async function setupMcpClient(config:string, raw:unknown, scope:{directory:string;userData:string;sharedProject?:boolean;projectId?:string;prepareShared?:(authorizeAntigravity:boolean)=>Promise<void>}):Promise<McpClientSetupPreview> {
  const input=mcpClientSetupInput.parse(raw);
  const [name,server]=Object.entries(JSON.parse(config).mcpServers)[0] as [string,{url:string;headers:{Authorization:string}}];
  const repository=await realpath(scope.directory);
  const privateDir=path.resolve(scope.userData,'mcp-client-bindings');
  const relativePrivate=path.relative(repository,privateDir);
  if(!relativePrivate.startsWith('..'+path.sep) && relativePrivate!=='..' && !path.isAbsolute(relativePrivate))
    throw new Error('工作台凭据目录位于项目内，请绑定独立的仓库目录。');
  const {file,globalFile}=clientFiles(input.client,repository);
  const local=path.dirname(file);
  try { if(!(await lstat(local)).isDirectory())throw new Error(local+' 必须是仓库中的普通目录。'); }
  catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}
  if(path.resolve(globalFile)===file)throw new Error('仓库配置与用户配置指向相同文件，请绑定独立的项目目录。');
  if (input.client === 'codex') await checkAncestorServers(repository,globalFile);
  const binding=path.join(privateDir,hash(JSON.stringify([repository,name,input.client]))+'.json');
  const bridge=path.join(privateDir,'mcp-repository-bridge.cjs');
  const descriptor=JSON.stringify({repository,client:input.client,url:server.url,headers:server.headers});
  const workspaceVariable=input.client==='cursor' || input.client==='vscode';
  const globalAntigravity=input.client==='antigravity' && scope.sharedProject===true;
  const rootArgs=input.client==='antigravity'?[globalAntigravity?'--global-projects':'--client-roots']:[];
  const routeText=globalAntigravity && scope.projectId ? await readConfig(path.join(projectRoutes(scope.userData),scope.projectId+'.json')) : '';
  const granted=globalAntigravity && Boolean(routeText && JSON.parse(routeText).antigravityGlobal===true);
  const desired={...(input.client==='vscode' && {type:'stdio'}),command:process.execPath,args:[bridge,binding,...rootArgs],
    env:{ELECTRON_RUN_AS_NODE:'1',...(workspaceVariable && {REI_MCP_WORKSPACE:'${workspaceFolder}'})}};
  const [before,globalBefore,oldBinding,oldBridge,binary]=await Promise.all([
    readConfig(file),readConfig(globalFile),readConfig(binding),readConfig(bridge),readFile(path.join(__dirname,'mcp-repository-bridge.cjs'),'utf8'),
  ]);
  const shared=scope.sharedProject===true;
  const installedName=shared?sharedName:name;
  const migrate=input.client==='codex' || input.client==='cursor';
  const userEntries=settings(input.client,globalBefore,globalFile).servers;
  const globalServers=Object.keys(userEntries)
    .filter(n=>migrate && ownedName(n) && (!shared || n!=='rei-database'));
  let globalAfter=globalBefore;
  for(const legacy of globalServers)globalAfter=changeServer(input.client,globalAfter,globalFile,legacy);
  const existing=settings(input.client,before,file).servers;
  let after=before;
  let destination=desired;
  if(shared){
    for(const legacy of Object.keys(existing).filter(n=>migrate && ownedName(n) && n!=='rei-database'))
      after=changeServer(input.client,after,file,legacy);
    destination={...desired,args:[bridge,path.join(privateDir,'projects'),'--projects',...rootArgs]};
    if(!migrate && Object.hasOwn(existing,installedName) && !same(existing[installedName],destination))
      throw new Error('仓库文件 '+file+' 已定义同名服务 '+installedName+'，请先核对该配置。');
    globalAfter=changeServer(input.client,globalAfter,globalFile,installedName,destination);
  }else {
    if(!migrate && Object.hasOwn(userEntries,name))
      throw new Error('客户端文件 '+globalFile+' 已定义同名服务 '+name+'，请先核对该配置。');
    after=changeServer(input.client,before,file,name,desired);
  }
  const revisionOf=(contents:string,global:string,secret:string,runner:string,authorized=granted)=>hash(JSON.stringify([file,globalFile,contents,global,secret,runner,shared?installedName:descriptor,destination,globalAntigravity?[scope.projectId,authorized]:null]));
  const revision=revisionOf(before,globalBefore,oldBinding,oldBridge);
  const configured=(!globalAntigravity || granted) && after===before && (shared || oldBinding===descriptor) && oldBridge===binary && globalBefore===globalAfter;
  const preview:McpClientSetupPreview={file:shared?globalFile:file,globalFile,globalServers,server:installedName,shared,revision,status:configured?'configured':(shared?before!==after || Object.hasOwn(userEntries,installedName):Object.hasOwn(existing,name))?'update':'add'};
  if(input.action==='inspect')return preview;
  if(input.revision!==revision || writing.has(globalFile))throw new Error('客户端配置已变化，请重新读取。');
  if(configured){if(shared)await scope.prepareShared?.(false);return preview;}
  writing.add(globalFile);
  try {
    await replace(bridge,oldBridge,binary);
    if(shared)await mkdir(projectRoutes(scope.userData),{recursive:true,mode:0o700});
    else await replace(binding,oldBinding,descriptor);
    await replace(file,before,after);
    await replace(globalFile,globalBefore,globalAfter);
    if(shared)await scope.prepareShared?.(globalAntigravity);
    return {...preview,status:'configured',globalServers:[],revision:revisionOf(after,globalAfter,shared?oldBinding:descriptor,binary,globalAntigravity)};
  } finally {writing.delete(globalFile);}
}

// The shared bridge reads private routes from the workbench, never from the repository.
export const projectRoutes=(userData:string)=>path.join(userData,'mcp-client-bindings','projects');
// Already-installed clients execute the private copy on their next connection.
export async function refreshProjectBridge(userData:string){
  const file=path.join(userData,'mcp-client-bindings','mcp-repository-bridge.cjs');
  const previous=await readConfig(file);
  if(previous)await replace(file,previous,await readFile(path.join(__dirname,'mcp-repository-bridge.cjs'),'utf8'));
}
export async function saveProjectRoute(userData:string,id:string,directory:string,config:string,services:string[],authorizeAntigravity=false){
  const file=path.join(projectRoutes(userData),id+'.json');
  const repository=await realpath(directory);
  const server=Object.values(JSON.parse(config).mcpServers)[0] as {url:string;headers:{Authorization:string}};
  const before=await readConfig(file);
  const old=before ? JSON.parse(before) : undefined;
  const antigravityGlobal=authorizeAntigravity || (old?.antigravityGlobal===true && old.headers?.Authorization===server.headers.Authorization);
  await replace(file,before,JSON.stringify({id,repository,url:server.url,headers:server.headers,services,...(antigravityGlobal && {antigravityGlobal})}));
}
export async function removeProjectRoute(userData:string,id:string){
  await unlink(path.join(projectRoutes(userData),id+'.json')).catch(error=>{if(error.code!=='ENOENT')throw error;});
}
export async function removeProjectClientBindings(userData:string,directory:string,name:string,clients:readonly McpClientName[]=mcpClients){
  const repository=await realpath(directory),privateDir=path.join(userData,'mcp-client-bindings');
  for(const client of clients){
    const {file}=clientFiles(client,repository);
    const folder=path.dirname(file);
    const binding=path.join(privateDir,hash(JSON.stringify([repository,name,client]))+'.json');
    await unlink(binding).catch(error=>{if(error.code!=='ENOENT')throw error;});
    const info=await lstat(folder).catch(error=>{if(error.code!=='ENOENT')throw error;return undefined;});
    if(!info?.isDirectory())continue;
    const before=await readConfig(file);
    if(!before.includes(name))continue;
    const entry=settings(client,before,file).servers[name];
    if(object(entry) && Array.isArray(entry.args) && entry.args[1]===binding)
      await replace(file,before,changeServer(client,before,file,name));
  }
}
