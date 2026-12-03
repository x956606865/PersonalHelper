import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile, realpath, rename, unlink, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { applyEdits, modify, parse, type ParseError } from 'jsonc-parser/lib/esm/main';
import { parse as parseToml } from 'smol-toml';
import { mcpClientSetupInput, type McpClientName, type McpClientSetupPreview } from '../contracts/mcp-client-setup';

type Settings = Record<string,unknown>;
const object = (v:unknown):v is Settings => v !== null && typeof v === 'object' && !Array.isArray(v);
const hash = (v:string) => createHash('sha256').update(v).digest('hex');
const sharedName = 'rei-project';
const ownedName = (n:string) => n === 'rei-database' || /^rei-project-[0-9a-f]{12}$/.test(n);
const same = (a:unknown,b:unknown) => isDeepStrictEqual(a,b,{skipPrototype:true});

function settings(client:McpClientName, text:string, file:string) {
  let config:unknown;
  if (client==='codex') {
    try { config=parseToml(text); }
    catch { throw new Error(file+' 的 TOML 格式有误，请修正后重试。'); }
  } else {
    const errors:ParseError[]=[];
    config=parse(text.trim()?text:'{}',errors,{allowTrailingComma:true});
    if(errors.length)throw new Error(file+' 的 JSON 格式有误，请修正后重试。');
  }
  const key=client==='codex'?'mcp_servers':'mcpServers';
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
      const legacy=object(old) && typeof old.url==='string' && /^http:\/\/127\.0\.0\.1:\d+\/mcp$/.test(old.url) &&
        object(old.headers) && Object.keys(old.headers).length===1 && typeof old.headers.Authorization==='string' &&
        Object.keys(old).every(k=>['url','headers','type'].includes(k));
      const bridge=object(old) && Array.isArray(old.args) && typeof old.args[0]==='string' && path.basename(old.args[0])==='mcp-repository-bridge.cjs';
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
export async function setupMcpClient(config:string, raw:unknown, scope:{directory:string;userData:string;sharedProject?:boolean;prepareShared?:()=>Promise<void>}):Promise<McpClientSetupPreview> {
  const input=mcpClientSetupInput.parse(raw);
  const [name,server]=Object.entries(JSON.parse(config).mcpServers)[0] as [string,{url:string;headers:{Authorization:string}}];
  const repository=await realpath(scope.directory);
  const privateDir=path.resolve(scope.userData,'mcp-client-bindings');
  const relativePrivate=path.relative(repository,privateDir);
  if(!relativePrivate.startsWith('..'+path.sep) && relativePrivate!=='..' && !path.isAbsolute(relativePrivate))
    throw new Error('工作台凭据目录位于项目内，请绑定独立的仓库目录。');
  const folder=input.client==='codex'?'.codex':'.cursor';
  const filename=input.client==='codex'?'config.toml':'mcp.json';
  const local=path.join(repository,folder);
  try { if(!(await lstat(local)).isDirectory())throw new Error(local+' 必须是仓库中的普通目录。'); }
  catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}
  const file=path.join(local,filename);
  const globalFile=path.join(input.client==='codex' && process.env.CODEX_HOME || path.join(homedir(),folder),filename);
  if(path.resolve(globalFile)===file)throw new Error('仓库配置与用户配置指向相同文件，请绑定独立的项目目录。');
  if (input.client === 'codex') await checkAncestorServers(repository,globalFile);
  const binding=path.join(privateDir,hash(JSON.stringify([repository,name,input.client]))+'.json');
  const bridge=path.join(privateDir,'mcp-repository-bridge.cjs');
  const descriptor=JSON.stringify({repository,client:input.client,url:server.url,headers:server.headers});
  const desired={command:process.execPath,args:[bridge,binding],env:{ELECTRON_RUN_AS_NODE:'1',...(input.client==='cursor'&&{REI_MCP_WORKSPACE:'${workspaceFolder}'})}};
  const [before,globalBefore,oldBinding,oldBridge,binary]=await Promise.all([
    readConfig(file),readConfig(globalFile),readConfig(binding),readConfig(bridge),readFile(path.join(__dirname,'mcp-repository-bridge.cjs'),'utf8'),
  ]);
  const shared=scope.sharedProject===true;
  const installedName=shared?sharedName:name;
  const globalServers=Object.keys(settings(input.client,globalBefore,globalFile).servers)
    .filter(n=>ownedName(n) && (!shared || n!=='rei-database'));
  let globalAfter=globalBefore;
  for(const legacy of globalServers)globalAfter=changeServer(input.client,globalAfter,globalFile,legacy);
  const existing=settings(input.client,before,file).servers;
  let after=before;
  let destination=desired;
  if(shared){
    for(const legacy of Object.keys(existing).filter(n=>ownedName(n) && n!=='rei-database'))
      after=changeServer(input.client,after,file,legacy);
    destination={...desired,args:[bridge,path.join(privateDir,'projects'),'--projects']};
    globalAfter=changeServer(input.client,globalAfter,globalFile,installedName,destination);
  }else after=changeServer(input.client,before,file,name,desired);
  const revisionOf=(contents:string,global:string,secret:string,runner:string)=>hash(JSON.stringify([file,globalFile,contents,global,secret,runner,shared?installedName:descriptor,destination]));
  const revision=revisionOf(before,globalBefore,oldBinding,oldBridge);
  const configured=after===before && (shared || oldBinding===descriptor) && oldBridge===binary && globalBefore===globalAfter;
  const preview:McpClientSetupPreview={file:shared?globalFile:file,globalFile,globalServers,server:installedName,shared,revision,status:configured?'configured':(shared?before!==after:existing[name])?'update':'add'};
  if(input.action==='inspect')return preview;
  if(input.revision!==revision || writing.has(globalFile))throw new Error('客户端配置已变化，请重新读取。');
  if(configured){if(shared)await scope.prepareShared?.();return preview;}
  writing.add(globalFile);
  try {
    await replace(bridge,oldBridge,binary);
    if(shared)await scope.prepareShared?.();
    else await replace(binding,oldBinding,descriptor);
    await replace(file,before,after);
    await replace(globalFile,globalBefore,globalAfter);
    return {...preview,status:'configured',globalServers:[],revision:revisionOf(after,globalAfter,shared?oldBinding:descriptor,binary)};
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
export async function saveProjectRoute(userData:string,id:string,directory:string,config:string,services:string[]){
  const file=path.join(projectRoutes(userData),id+'.json');
  const repository=await realpath(directory);
  const server=Object.values(JSON.parse(config).mcpServers)[0] as {url:string;headers:{Authorization:string}};
  await replace(file,await readConfig(file),JSON.stringify({id,repository,url:server.url,headers:server.headers,services}));
}
export async function removeProjectRoute(userData:string,id:string){
  await unlink(path.join(projectRoutes(userData),id+'.json')).catch(error=>{if(error.code!=='ENOENT')throw error;});
}
export async function removeProjectClientBindings(userData:string,directory:string,name:string,clients:readonly McpClientName[]=['codex','cursor']){
  const repository=await realpath(directory),privateDir=path.join(userData,'mcp-client-bindings');
  for(const client of clients){
    const folder=path.join(repository,client==='codex'?'.codex':'.cursor');
    const file=path.join(folder,client==='codex'?'config.toml':'mcp.json');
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
