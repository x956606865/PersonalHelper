// Both ReiPanel MCP endpoints use stateless HTTP POST requests with JSON responses.
const {readFile, realpath, readdir, stat} = require('node:fs/promises');
const path = require('node:path');
const {watch} = require('node:fs');
const {createInterface} = require('node:readline');

function contains(root, cwd) {
  const rel=path.relative(root,cwd);
  return rel!=='..' && !rel.startsWith('..'+path.sep) && !path.isAbsolute(rel);
}
let routeCache;
async function nearestProject(routes,cwd){
  let revision;
  try {revision=(await stat(routes,{bigint:true})).mtimeNs;}catch(error){if(error.code==='ENOENT')return;throw error;}
  if(routeCache?.revision===revision)return routeCache.route;
  const names=await readdir(routes);
  const candidates=[];
  for(const name of names.filter(n=>n.endsWith('.json'))){
    let text;
    try{text=await readFile(path.join(routes,name),'utf8');}catch(error){if(error.code==='ENOENT')continue;throw error;}
    const route=JSON.parse(text);
    if(contains(route.repository,cwd))candidates.push(route);
  }
  candidates.sort((a,b)=>b.repository.length-a.repository.length);
  if(candidates[1]?.repository===candidates[0]?.repository && candidates.length>1)
    throw new Error('此目录有多个已启用的项目，请在工作台归档或停用重复项目。');
  routeCache={revision,route:candidates[0]};
  return routeCache.route;
}
async function start() {
  const shared=process.argv[3]==='--projects';
  const routes=shared?process.argv[2]:path.join(path.dirname(process.argv[2]),'projects');
  const workspace=process.env.REI_MCP_WORKSPACE;
  const cwd=await realpath(workspace && path.isAbsolute(workspace)?workspace:process.cwd());
  const initial=shared?await nearestProject(routes,cwd):JSON.parse(await readFile(process.argv[2],'utf8'));
  if(initial && !contains(initial.repository,cwd))throw new Error('请从绑定的项目仓库启动该连接。');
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
  let projectId=initial?.id;
  async function currentBinding(){
    if(!shared)return initial;
    const route=await nearestProject(routes,cwd);
    if(!projectId)projectId=route?.id;
    return route?.id===projectId?route:undefined;
  }
  let version;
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
          const next=JSON.stringify(await currentBinding());
          if(previous!==next && version)process.stdout.write(JSON.stringify({jsonrpc:'2.0',method:'notifications/tools/list_changed'})+'\n');
          previous=next;
        }catch(error){console.error(error.message);}
      },35);
    });
    lines.once('close',()=>{clearTimeout(timer);watcher.close();});
  }
  async function relay(line) {
    let message;
    try {
      message = JSON.parse(line);
      const binding=await currentBinding();
      if(shared && !binding){
        if(!('id' in message))return;
        if(message.method==='initialize')version=message.params.protocolVersion;
        const result=message.method==='initialize'?{protocolVersion:message.params.protocolVersion,capabilities:{tools:{listChanged:true}},serverInfo:{name:'rei-project',version:'1.0.0'}}:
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
      const url = new URL(binding.url);
      if(url.protocol!=='http:' || url.hostname!=='127.0.0.1' || url.pathname!=='/mcp')throw new Error('工作台服务地址无效。');
      const response = await fetch(url, {method:'POST', redirect:'error', headers:{
        Authorization: binding.headers.Authorization,
        'Content-Type':'application/json', Accept:'application/json, text/event-stream',
        ...(version && {'Mcp-Protocol-Version':version}),
      }, body:shared?JSON.stringify(message):line});
      if (!response.ok) throw new Error('工作台拒绝访问或服务已停用 (' + response.status + ')。');
      if (response.status === 202 || response.status === 204) return;
      const reply = await response.json();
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
