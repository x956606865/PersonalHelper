import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import {setTimeout as delay} from 'node:timers/promises';

export function installReadinessImages(docker,refs){
  const base=docker('create','debian:bookworm-slim');
  try{
    for(const [i,command] of ['echo upstream ready','echo upstream unavailable; exit 7'].entries()){
      docker('commit','--change','HEALTHCHECK --interval=8s --timeout=2s --retries=1 CMD '+command,base,refs[i]);
    }
  }finally{docker('rm',base);}
}

export async function verifyReadiness({panel,button,docker,snapshot,initial,refs,shots,writes}){
  const node=button('查看 api 运行详情');
  const detail=panel.getByRole('region',{name:'api 运行详情',exact:true});
  const host=await panel.locator('.docker-environment strong').innerText();
  const inspectHealth=id=>JSON.parse(docker('inspect','--format','{{json .State.Health}}',id));
  // The baseline deployment was created outside the canvas. Wait for v1's first probe.
  const deadline=Date.now()+30000;
  while(inspectHealth(initial.api.id).Status!=='healthy'){
    if(Date.now()>deadline)throw Error('初始 api:v1 健康检查未通过');
    await delay(250);
  }
  const rounds=[];
  for(const [tag,final,code,output,ref] of [
    ['v2','不健康',7,'upstream unavailable\n',refs[1]],
    ['v1','健康',0,'upstream ready\n',refs[0]],
  ]){
    const before=snapshot();
    await panel.getByLabel('api 镜像标签').fill(tag);
    await button('保存').click();await button('确认保存').click();
    await panel.getByText('配置已保存',{exact:true}).waitFor();
    // Leave another service selected. Readiness must update the api node independently.
    await button('查看 web 运行详情').click();await button('应用整个项目').click();
    const preview=panel.getByRole('region',{name:'应用预览'});
    await preview.waitFor();
    assert.deepEqual(await preview.getByRole('listitem').allTextContents(),['orders-api-1重建']);
    await button('确认应用').click();
    await node.getByText('健康检查中',{exact:true}).waitFor();
    const checking=snapshot(),startHealth=inspectHealth(checking.api.id);
    assert.equal(startHealth.Status,'starting');assert.notEqual(checking.api.id,before.api.id);assert.equal(checking.api.image,ref);
    if(tag==='v2'){
      await node.scrollIntoViewIfNeeded();await panel.screenshot({path:shots+'/checking.png'});
    }
    await node.getByText('运行中 · '+final,{exact:true}).waitFor({timeout:30000});
    await node.click();await detail.getByText('退出码 '+code,{exact:true}).waitFor();
    const after=snapshot(),health=inspectHealth(after.api.id),probe=health.Log.at(-1);
    assert.equal(health.Status,code?'unhealthy':'healthy');assert.equal(probe.ExitCode,code);assert.equal(probe.Output,output);
    assert.equal(await detail.getByLabel('健康检查输出').textContent(),probe.Output);
    const checkAt=await detail.locator('.compose-check-meta time').getAttribute('datetime');
    assert.ok(health.Log.some(log=>log.End===checkAt && log.ExitCode===code && log.Output===output));
    for(const step of [before,checking,after]){
      assert.deepEqual(step.web,initial.web);assert.deepEqual(step.db,initial.db);
    }
    assert.deepEqual(after.api,checking.api);
    await detail.scrollIntoViewIfNeeded();await panel.screenshot({path:shots+'/'+(code?'unhealthy':'healthy')+'.png'});
    rounds.push({tag,before,checking,startStatus:startHealth.Status,after,status:health.Status,checkAt,probe});
  }
  assert.equal(writes.filter(([method,route])=>method==='POST' && route==='/containers/create').length,2);
  await writeFile(shots+'/verification.json',JSON.stringify({host,initial,rounds,writes},null,2)+'\n');
  console.log('PASS: packaged SSH canvas followed api:v2 starting → unhealthy (7), then api:v1 starting → healthy (0), without refresh; both probes matched Docker and web/db stayed running.');
}
