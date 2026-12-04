// Both ReiPanel MCP endpoints use stateless HTTP POST requests with JSON responses.
const {readFile, realpath, readdir, stat} = require('node:fs/promises');
const path = require('node:path');
const {watch} = require('node:fs');
const {fileURLToPath} = require('node:url');
const {createInterface} = require('node:readline');

function contains(root, cwd) {
  const rel=path.relative(root,cwd);
  return rel!=='..' && !rel.startsWith('..'+path.sep) && !path.isAbsolute(rel);
}
async function readRoute(file){
  try {return JSON.parse(await readFile(file,'utf8'));}
  catch(error){if(error.code!=='ENOENT')throw error;}
}
async function readRoutes(routes){
  const names=(await readdir(routes)).filter(name=>name.endsWith('.json')).sort();
  const entries=await Promise.all(names.map(name=>readRoute(path.join(routes,name))));
  return entries.filter(Boolean);
}
async function forward(binding,message,version){
  const url=new URL(binding.url);
  if(url.protocol!=='http:' || url.hostname!=='127.0.0.1' || url.pathname!=='/mcp')throw new Error('工作台服务地址无效。');
  const response=await fetch(url,{method:'POST',redirect:'error',headers:{
    Authorization:binding.headers.Authorization,'Content-Type':'application/json',Accept:'application/json, text/event-stream',
    ...(version && {'Mcp-Protocol-Version':version}),
  },body:JSON.stringify(message)});
  if(!response.ok)throw new Error('工作台拒绝访问或服务已停用 ('+response.status+')。');
  if(response.status!==202 && response.status!==204)return response.json();
}

// Each project endpoint builds its own catalog, including shared API and database permissions.
async function globalTools(routes,message,version){
  const grants=(await readRoutes(routes)).filter(route=>route.antigravityGlobal===true);
  const catalogs=await Promise.all(grants.map(async route=>{
    const reply=await forward(route,message,version);
    if(!Array.isArray(reply?.result?.tools))throw new Error(reply?.error?.message || '无法读取项目工具列表。');
    return {route,tools:reply.result.tools};
  }));
  const merged=new Map();
  for(const {route,tools} of catalogs){
    for(const tool of tools){
      let item=merged.get(tool.name);
      if(!item){item={tool,ids:[]};merged.set(tool.name,item);}
      item.ids.push(route.id);
    }
  }
  return Array.from(merged.values(),({tool,ids})=>({...tool,inputSchema:{...tool.inputSchema,
    properties:{...tool.inputSchema.properties,projectId:{type:'string',enum:ids,description:'使用目标项目 AGENTS.md 中的项目 ID。'}},
    required:[...new Set([...(tool.inputSchema.required??[]),'projectId'])],
  }}));
}
let routeCache;
async function nearestProject(routes,cwd){
  let revision;
  try {revision=(await stat(routes,{bigint:true})).mtimeNs;}catch(error){if(error.code==='ENOENT')return;throw error;}
  if(routeCache?.revision===revision && routeCache.cwd===cwd)return routeCache.route;
  const candidates=(await readRoutes(routes)).filter(route=>contains(route.repository,cwd));
  candidates.sort((a,b)=>b.repository.length-a.repository.length);
  if(candidates[1]?.repository===candidates[0]?.repository && candidates.length>1)
    throw new Error('此目录有多个已启用的项目，请在工作台归档或停用重复项目。');
  routeCache={revision,cwd,route:candidates[0]};
  return routeCache.route;
}
async function start() {
  const shared=process.argv[3]==='--projects';
  const routes=shared?process.argv[2]:path.join(path.dirname(process.argv[2]),'projects');
  const workspace=process.env.REI_MCP_WORKSPACE;
  const cwd=await realpath(workspace && path.isAbsolute(workspace)?workspace:process.cwd());
  const clientRoots=process.argv.includes('--client-roots');
  const globalProjects=shared && process.argv.includes('--global-projects');
  const initial=shared?(globalProjects?undefined:await nearestProject(routes,cwd)):JSON.parse(await readFile(process.argv[2],'utf8'));
  if(!clientRoots && initial && !contains(initial.repository,cwd))throw new Error('请从绑定的项目仓库启动该连接。');
  // Codex merges trusted ancestor configs. A nested ReiPanel project owns its own MCP scope.
  if (!shared && initial.client === 'codex') {
    const project=await nearestProject(routes,cwd);
    if(project && project.repository!==initial.repository && contains(initial.repository,project.repository))throw new Error('当前子目录属于独立项目。');
    for (let directory = cwd; directory !== initial.repository; directory = path.dirname(directory)) {
      let config;
      try { config = await readFile(path.join(directory,'.codex','config.toml'),'utf8'); }
      catch (error) { if (error.code === 'ENOENT') continue; throw error; }
      if (/^# ReiPanel MCP (?:rei-project-[0-9a-f]{12}|rei-database) begin\r?$/m.test(config)) {
        throw new Error('当前子目录已接入自己的项目 MCP。');
      }
    }
  }
  let projectId=clientRoots ? undefined : initial?.id;
  let lastWorkspace=cwd;
  let version, supportsRoots=false, cachedRoot, rootRequest, rootSeq=0;
  const send=message=>process.stdout.write(JSON.stringify({jsonrpc:'2.0',...message})+'\n');
  // Antigravity can launch the bridge before the IDE supplies its workspace.
  // Only an empty roots list uses the launch directory (the CLI case).
  function workspaceRoot() {
    if(!supportsRoots)return cwd;
    if(!cachedRoot)cachedRoot=new Promise(resolve=>{
      const id='rei-roots-'+(++rootSeq);
      const timeout=setTimeout(()=>{rootRequest=undefined;resolve(undefined);},5000);
      rootRequest={id,finish:roots=>{
        clearTimeout(timeout);
        rootRequest=undefined;
        if(!Array.isArray(roots))return resolve(undefined);
        if(!roots.length)return resolve(cwd);
        try {resolve(roots.length===1?realpath(fileURLToPath(roots[0].uri)).catch(()=>undefined):undefined);}
        catch {resolve(undefined);}
      }};
      send({id,method:'roots/list'});
    });
    return cachedRoot;
  }
  async function currentBinding(){
    const workspace=await workspaceRoot();
    if(!workspace)return;
    if(workspace!==lastWorkspace){lastWorkspace=workspace;projectId=undefined;}
    if(!shared && !contains(initial.repository,workspace))return;
    if(!shared && !clientRoots && !['claude','vscode'].includes(initial.client))return initial;
    const route=await nearestProject(routes,workspace);
    if(!shared)return route && route.repository!==initial.repository && contains(initial.repository,route.repository)?undefined:initial;
    if(!projectId)projectId=route?.id;
    return route?.id===projectId?route:undefined;
  }
  const lines = createInterface({input:process.stdin, crlfDelay:Infinity});
  if(shared){
    // Routes are replaced atomically. Watch the directory so the subscription survives a rename.
    let previous=JSON.stringify(initial);
    let timer;
    const watcher=watch(routes,{persistent:false},(_event,name)=>{
      if(name && !String(name).endsWith('.json'))return;
      clearTimeout(timer);
      timer=setTimeout(async()=>{
        try{
          if(globalProjects){if(version)send({method:'notifications/tools/list_changed'});return;}
          const next=JSON.stringify(await currentBinding());
          if(previous!==next && version)process.stdout.write(JSON.stringify({jsonrpc:'2.0',method:'notifications/tools/list_changed'})+'\n');
          previous=next;
        }catch(error){console.error(error.message);}
      },35);
    });
    // Even when the OS cannot watch the directory, each request rechecks its revision.
    watcher.on('error',()=>watcher.close());
    lines.once('close',()=>{clearTimeout(timer);watcher.close();});
  }
  async function relay(line) {
    let message;
    try {
      message = JSON.parse(line);
      if((clientRoots || globalProjects) && message.method==='server/discover'){
        // Negotiate the initialize-based MCP protocol implemented by the workbench.
        send({id:message.id,error:{code:-32601,message:'Method not found'}});return;
      }
      if(!message.method){
        if(rootRequest && message.id===rootRequest.id)rootRequest.finish(message.result?.roots);
        return;
      }
      if(globalProjects){
        if(!('id' in message))return;
        if(message.method==='initialize'){
          const supported=['2025-11-25','2025-06-18','2025-03-26','2024-11-05','2024-10-07'];
          version=supported.includes(message.params?.protocolVersion)?message.params.protocolVersion:supported[0];
          send({id:message.id,result:{protocolVersion:version,capabilities:{tools:{listChanged:true}},serverInfo:{name:'rei-project',version:'1.0.0'}}});
        }else if(message.method==='ping')send({id:message.id,result:{}});
        else if(message.method==='tools/list')send({id:message.id,result:{tools:await globalTools(routes,message,version)}});
        else if(message.method==='tools/call'){
          const {projectId,...args}=message.params?.arguments??{};
          if(typeof projectId!=='string' || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(projectId))
            throw new Error('请传入已授权的 projectId。');
          const route=await readRoute(path.join(routes,projectId+'.json'));
          if(!route?.antigravityGlobal || route.id!==projectId)throw new Error('此 projectId 未授权给 Antigravity。');
          message.params.arguments=args;
          send(await forward(route,message,version));
        }else send({id:message.id,error:{code:-32601,message:'Method not found'}});
        return;
      }
      if(clientRoots && message.method==='initialize')supportsRoots=Boolean(message.params?.capabilities?.roots);
      if(supportsRoots && message.method==='notifications/roots/list_changed'){
        rootRequest?.finish(undefined);
        cachedRoot=undefined;
        send({method:'notifications/tools/list_changed'});return;
      }
      if(supportsRoots && message.method==='notifications/initialized')return;
      const binding=supportsRoots && message.method==='initialize'?undefined:await currentBinding();
      if(!binding){
        if(!('id' in message))return;
        if(message.method==='initialize')version=message.params.protocolVersion;
        const result=message.method==='initialize'?{protocolVersion:message.params.protocolVersion,capabilities:{tools:{listChanged:true}},serverInfo:{name:shared?'rei-project':'rei-database',version:'1.0.0'}}:
          message.method==='tools/list'?{tools:[]}:message.method==='ping'?{}:undefined;
        if(!result)throw new Error('当前目录没有启用项目访问。');
        process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:message.id,result})+'\n');return;
      }
      if(shared && message.method==='tools/call'){
        const args=message.params.arguments;
        if(args && Object.hasOwn(args,'projectId')){
          if(args.projectId!==binding.id)throw new Error('projectId 与当前仓库的授权项目不符。');
          delete args.projectId;
        }
      }
      const reply=await forward(binding,message,version);
      if(!reply)return;
      if (message.method === 'initialize') version = reply.result?.protocolVersion;
      if(shared && message.method==='tools/list'){
        for(const tool of reply.result?.tools??[])tool.inputSchema.properties={...tool.inputSchema.properties,projectId:{type:'string',enum:[binding.id],description:'当前仓库的项目 ID'}};
      }
      if(shared && message.method==='initialize' && reply.result)reply.result.serverInfo.name='rei-project';
      process.stdout.write(JSON.stringify(reply)+'\n');
    } catch (error) {
      if (message && 'id' in message) process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:message.id,
        error:{code:-32000,message:error.message}})+'\n');
    }
  }
  lines.on('line', line => { if (line.trim()) void relay(line); });
}
start().catch(error=>{console.error(error.message);process.exitCode=1;});
