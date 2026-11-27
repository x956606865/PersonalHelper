import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {writeFile} from 'node:fs/promises';
import {promisify} from 'node:util';
import {installComposeCli,sshEngine} from './terminal-compose-ssh-engine.mjs';
import {installReadinessImages,verifyReadiness} from './terminal-compose-readiness-scenario.mjs';
import {openTerminalTool} from './terminal-tool-picker.mjs';

const exec=promisify(execFile);
export async function verify(ctx){
  const {page,cwd,container,docker,put,remoteExec,shots,tag}=ctx;
  const serviceNames=['api','db','web'],repo='rei-orders-'+tag,refs=['v1','v2'].map(v=>repo+':'+v);
  const label='rei.acceptance='+tag,ids=new Set(),writes=[];
  const list=()=>docker('ps','-aq','--no-trunc','--filter','label='+label).split('\n').filter(Boolean);
  function snapshot(){
    return Object.fromEntries(JSON.parse(docker('inspect',...list())).map(c=>[c.Config.Labels['com.docker.compose.service'],
      {id:c.Id,started:c.State.StartedAt,running:c.State.Running,image:c.Config.Image}]));
  }
  // Give the real SSH Compose CLI access to this three-container fixture only.
  // Reconstruct create requests with fixture images/command and no host mounts or privileges.
  async function fixtureAccess(req,url,route){
    const method=req.method,read=method==='GET' || method==='HEAD';
    if(read && (['/networks','/volumes'].includes(route) || [refs[0],refs[1],'debian:bookworm-slim'].some(ref=>decodeURIComponent(route)==='/images/'+ref+'/json')))return {};
    if(method==='POST' && route==='/containers/create'){
      let raw='';for await(const chunk of req)raw+=chunk;
      const data=JSON.parse(raw),labels=data.Labels,service=labels?.['com.docker.compose.service'];
      if(!serviceNames.includes(service) || labels['rei.acceptance']!==tag ||
        labels['com.docker.compose.project']!=='orders' || ![...refs,'debian:bookworm-slim'].includes(data.Image) ||
        !new RegExp('^(?:[a-f0-9]{12}_)?orders-'+service+'-1$').test(url.searchParams.get('name')))return;
      writes.push([method,route,service]);
      return {body:JSON.stringify({Labels:labels,Image:data.Image,Cmd:['sleep','600'],HostConfig:{NetworkMode:'none'}})};
    }
    const temporary=/^\/containers\/([a-f0-9]{12})_orders-api-1\/json$/.exec(route);
    if(read && temporary && [...ids].some(id=>id.startsWith(temporary[1])))return {};
    const match=/^\/containers\/([0-9a-f]+)(?:\/(json|start|stop|rename|wait))?$/.exec(route);
    if(match && list().includes(match[1])){
      ids.add(match[1]);
      if(read && match[2]==='json')return {};
      if((method==='DELETE' && !match[2]) || (method==='POST' && ['start','stop','wait','rename'].includes(match[2]))){
        if(match[2]==='rename' && !/^orders-(api|db|web)-1$/.test(url.searchParams.get('name')))return;
        writes.push([method,route]);return {};
      }
    }
  }
  const engine=sshEngine(ctx,ids,label,fixtureAccess);
  let connected=false;
  try{
    assert.equal(docker('ps','-aq','--filter','label=com.docker.compose.project=orders'),'','orders 项目名已被占用');
    installComposeCli(ctx);
    if(ctx.composeReadiness)installReadinessImages(docker,refs);
    else for(const ref of refs)docker('tag','debian:bookworm-slim',ref);
    const services=Object.fromEntries(serviceNames.map(s=>[s,{image:s==='api'?refs[0]:'debian:bookworm-slim',pull_policy:'never',
      command:['sleep','600'],network_mode:'none',labels:[label]}]));
    put(cwd+'/compose.yaml',JSON.stringify({version:'3.8',name:'orders',services},null,2));remoteExec('chown','-R','tester:tester',cwd);
    await engine.start();connected=true;
    const compose=(...args)=>exec('docker',['exec','-u','tester','-w',cwd,container,'docker','compose',...args]);
    await compose('up','-d');
    const initial=snapshot();assert.deepEqual(Object.keys(initial).sort(),serviceNames);
    assert.ok(Object.values(initial).every(c=>c.running));writes.length=0;
    await openTerminalTool(page,'容器工作区');
    const panel=page.getByRole('dialog',{name:'容器工作区'}),button=name=>panel.getByRole('button',{name,exact:true});
    await button('Compose').click();await button('打开项目 orders').click();await button('查看 api 运行详情').click();
    if(ctx.composeReadiness){
      await verifyReadiness({panel,button,docker,snapshot,initial,refs,shots,writes});
      assert.deepEqual(engine.denied,[]);return;
    }
    await panel.getByLabel('api 镜像标签').fill('v2');await button('保存').click();await button('确认保存').click();
    await panel.getByText('配置已保存',{exact:true}).waitFor();
    const saved=JSON.parse(remoteExec('cat',cwd+'/compose.yaml'));services.api.image=refs[1];
    assert.deepEqual(saved,{version:'3.8',name:'orders',services});
    const preview=panel.getByRole('region',{name:'应用预览'});
    async function inspectPlan(){
      await button('应用整个项目').click();await preview.waitFor();
      assert.match(await preview.locator('.compose-impact-warnings').textContent(),/version.*obsolete/);
      assert.deepEqual(await preview.getByRole('listitem').allTextContents(),['orders-api-1重建']);
    }
    await inspectPlan();const predicted=snapshot();assert.deepEqual(predicted,initial);
    await panel.screenshot({path:shots+'/preview.png'});await button('取消').click();await preview.waitFor({state:'hidden'});
    const cancelled=snapshot();assert.deepEqual(cancelled,initial);assert.deepEqual(writes,[]);
    await inspectPlan();assert.deepEqual(writes,[]);await button('确认应用').click();
    await panel.getByText('配置已应用',{exact:true}).waitFor();
    const applied=snapshot();assert.deepEqual(applied.web,initial.web);assert.deepEqual(applied.db,initial.db);
    assert.notEqual(applied.api.id,initial.api.id);assert.notEqual(applied.api.started,initial.api.started);
    assert.ok(applied.api.running);assert.equal(applied.api.image,refs[1]);
    await button('应用整个项目').click();await preview.getByText('没有容器需要变更').waitFor();
    await panel.screenshot({path:shots+'/applied.png'});assert.deepEqual(engine.denied,[]);
    await writeFile(shots+'/verification.json',JSON.stringify({host:await panel.locator('.docker-environment strong').innerText(),initial,predicted,cancelled,applied,writes},null,2)+'\n');
    console.log('PASS: SSH project dry run identified only orders-api-1; cancel caused zero writes, applying replaced only api; next preview empty.');
  }finally{
    if(engine.denied.length)console.error('Denied fixture API',engine.denied);
    if(connected)engine.close();
    const remaining=list();if(remaining.length)docker('rm','-f',...remaining);
    for(const ref of refs){if(docker('images','-q',ref))docker('image','rm',ref);}
  }
}
