import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import http from 'node:http';
import {mkdir,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {openTerminalTool} from './terminal-tool-picker.mjs';

export async function verify({page,cwd,root,port,config,tag,container,docker,put,remoteExec,shots}){
  const project='rei-multifile-'+tag;
  const names=['compose.yaml','compose.override.yaml'];
  const sources=[`name: ${project}
services:
  api:
    image: debian:bookworm-slim
    command: ["sleep", "600"]
    environment:
      LOG_LEVEL: info
`,`services:
  api:
    environment:
      LOG_LEVEL: debug
  worker:
    image: debian:bookworm-slim
    command: ["sleep", "600"]
    depends_on: [api]
`];
  const setup=path.join(root,'engine-setup');
  await mkdir(setup);
  for(const [i,name] of names.entries()){
    put(path.join(cwd,name),sources[i]);
    await writeFile(path.join(setup,name),sources[i]);
  }
  const cliImage=docker('create','docker:29-cli');
  try {
    remoteExec('mkdir','-p','/usr/local/libexec/docker/cli-plugins');
    for(const binary of ['/usr/local/bin/docker','/usr/local/libexec/docker/cli-plugins/docker-compose']){
      const copy=path.join(root,path.basename(binary));
      docker('cp',cliImage+':'+binary,copy);
      docker('cp',copy,container+':'+binary);
    }
  }finally{docker('rm',cliImage);}
  const compose=(...args)=>docker('compose','--project-directory',setup,...args);
  const socketPath=docker('context','inspect','--format','{{.Endpoints.docker.Host}}').replace(/^unix:\/\//,'');
  const ids=new Set();
  // Expose only reads of the test project over a temporary SSH loopback forward.
  const denied=[];
  const relay=http.createServer((req,res)=>{
    const url=new URL(req.url,'http://docker');
    const route=url.pathname.replace(/^\/v[\d.]+/,'');
    if(route==='/containers/json'){
      const filters=JSON.parse(url.searchParams.get('filters') ?? '{}');
      const labels=Array.isArray(filters.label)?filters.label:Object.keys(filters.label ?? {});
      filters.label=[...new Set([...labels,'com.docker.compose.project='+project])];
      url.searchParams.set('filters',JSON.stringify(filters));
    }
    const containerId=/^\/containers\/([0-9a-f]+)\/json$/.exec(route)?.[1];
    if(!['GET','HEAD'].includes(req.method) || !(['/_ping','/version','/info','/containers/json'].includes(route) || ids.has(containerId))){
      denied.push([req.method,route]);res.writeHead(403);res.end();return;
    }
    const upstream=http.request({socketPath,path:url.pathname+url.search,method:req.method,headers:req.headers},reply=>{
      res.writeHead(reply.statusCode,reply.headers);reply.pipe(res);
    });
    upstream.on('error',()=>{res.writeHead(502);res.end();});upstream.end();
  });
  const socket=path.join(root,'docker.sock'),control=path.join(root,'ssh-control');
  const ssh=(...args)=>execFileSync('ssh',['-F',config,'-p',String(port),'-S',control,...args],{stdio:['ignore','ignore','inherit']});
  let forwarded=false;
  try {
    compose('up','-d','--pull','never');
    for(const id of compose('ps','-q','--no-trunc').split('\n'))ids.add(id);
    assert.equal(ids.size,2);
    await new Promise((resolve,reject)=>relay.once('error',reject).listen(socket,resolve));
    ssh('-fNT','-M','-o','ExitOnForwardFailure=yes','-R','127.0.0.1:23750:'+socket,'fixture');
    forwarded=true;
    remoteExec('su','tester','-c','docker context create ssh-qa --docker host=tcp://127.0.0.1:23750 && docker context use ssh-qa');
    function snapshot(){
      const files=Object.fromEntries(names.map(n=>[n,remoteExec('sha256sum',path.join(cwd,n)).split(' ')[0]]));
      const containers=compose('ps','-q','--no-trunc').split('\n').map(id=>{
        const [name,started]=docker('inspect','--format','{{.Name}} {{.State.StartedAt}}',id).split(' ');
        return {name,id,started};
      }).sort((a,b)=>a.name.localeCompare(b.name));
      return {files,containers};
    }
    const before=snapshot();
    await openTerminalTool(page,'容器工作区');
    const panel=page.getByRole('dialog',{name:'容器工作区'});
    const button=name=>panel.getByRole('button',{name,exact:true});
    await button('Compose').click();await button('可视化编排').click();
    const order=panel.getByRole('list',{name:'配置文件生效顺序'});
    await order.waitFor();
    assert.deepEqual(await order.getByRole('listitem').allTextContents(),names);
    assert.match(await panel.locator('.docker-environment').innerText(),/tester@fixture/);
    await button('查看 worker 运行详情').waitFor();
    await panel.locator('[data-service-node="worker"]').getByText('运行中',{exact:true}).waitFor();
    await panel.getByLabel('worker 依赖 api',{exact:true}).waitFor({state:'attached'});
    await panel.getByText('只读',{exact:true}).waitFor();
    await panel.screenshot({path:path.join(shots,'canvas.png')});
    await button('查看 api 运行详情').click();
    const row=panel.getByRole('row').filter({has:page.getByRole('rowheader',{name:'LOG_LEVEL',exact:true})});
    await row.getByText('一致',{exact:true}).waitFor();
    assert.deepEqual(await row.getByRole('cell').allTextContents(),['debug','debug','一致']);
    assert.equal(await panel.getByRole('button',{name:/保存|应用|添加依赖/}).count(),0);
    await row.evaluate(el=>el.scrollIntoView({block:'center'}));
    await panel.screenshot({path:path.join(shots,'environment.png')});
    await button('刷新运行状态').click();await row.getByText('一致',{exact:true}).waitFor();
    await button('返回服务列表').click();
    const explicit=[names[0],'z-stage.yaml','a-region.yaml'];
    put(path.join(cwd,explicit[1]),sources[1]);
    put(path.join(cwd,explicit[2]),'services:\n  api:\n    environment:\n      LOG_LEVEL: trace\n');
    put(path.join(cwd,'.env'),'COMPOSE_PATH_SEPARATOR=|\nCOMPOSE_FILE='+explicit.join('|')+'\n');
    await button('可视化编排').click();await order.waitFor();
    assert.deepEqual(await order.getByRole('listitem').allTextContents(),explicit);
    await button('查看 api 运行详情').click();await row.getByText('有差异',{exact:true}).waitFor();
    assert.deepEqual(await row.getByRole('cell').allTextContents(),['trace','debug','有差异']);
    const after=snapshot();assert.deepEqual(after,before);assert.deepEqual(denied,[]);
    await writeFile(path.join(shots,'verification.json'),JSON.stringify({project,sshPort:port,names,before,after,logLevel:{configured:'debug',container:'debug'},explicit:{order:explicit,configured:'trace',container:'debug'}},null,2)+'\n');
    console.log('PASS: packaged SSH canvas lists ordered sources, merged worker and debug/debug. Both remote file hashes, container IDs and start times match.');
  }finally{
    if(forwarded)ssh('-O','exit','fixture');
    relay.close();
    compose('down','-t','0');
  }
}
