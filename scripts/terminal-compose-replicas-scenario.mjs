import assert from 'node:assert/strict';
import {readFile,writeFile} from 'node:fs/promises';
import {setTimeout as delay} from 'node:timers/promises';

export const fixture=(project,image)=>`name: ${project}
services:
  api:
    image: nginx:latest # keep release settings
    ports: ["127.0.0.1::80"]
    depends_on: [db]
  db:
    image: ${image}
    command: ["sleep", "600"]
`;

export async function verify({panel,button,docker,compose,file,shots}){
  const original=await readFile(file,'utf8');
  function snapshot(){
    const ids=compose('ps','--all','-q').split('\n');
    return JSON.parse(docker('inspect',...ids)).map(c=>({id:c.Id,name:c.Name.slice(1),
      service:c.Config.Labels['com.docker.compose.service'],started:c.State.StartedAt,restarts:c.RestartCount,state:c.State.Status}))
      .sort((a,b)=>a.name.localeCompare(b.name));
  }
  async function http(container){
    const port=docker('port',container.id,'80/tcp').split(':').at(-1);
    const end=Date.now()+8000;
    for(;;){
      try {
        const response=await fetch('http://127.0.0.1:'+port+'/',{signal:AbortSignal.timeout(1500)});
        assert.equal(response.status,200);assert.match(await response.text(),/Welcome to nginx!/);
        return {id:container.id,port,status:response.status};
      }catch(e){if(Date.now()>=end)throw e;await delay(150);}
    }
  }
  await button(panel,'查看 api 运行详情').click();
  const field=panel.getByLabel('api 配置副本数',{exact:true});
  const running=panel.getByLabel('api 实际运行数',{exact:true});
  const initial=snapshot(),originalApi=initial.find(c=>c.service==='api'),db=initial.find(c=>c.service==='db');
  assert.equal(initial.length,2);assert.equal(await field.inputValue(),'1');
  await running.getByText('1',{exact:true}).waitFor();
  const initialHttp=await http(originalApi);
  const steps=[];
  for(const [from,to] of [[1,3],[3,1]]){
    const before=snapshot(),beforeText=await readFile(file,'utf8');
    await field.fill('-1');assert.ok(await button(panel,'保存').isDisabled());
    await field.fill(String(to));assert.ok(await button(panel,'应用到 api').isDisabled());
    await button(panel,'保存').click();
    const diff=await panel.getByLabel('文件差异').innerText();
    const expectedLines=from===1?['+    scale: 3']:['-    scale: 3','+    scale: 1'];
    assert.deepEqual(diff.split('\n').filter(line=>/^[-+]/.test(line)),expectedLines);
    if(to===3){
      await panel.screenshot({path:shots+'/diff.png'});
      await button(panel,'取消').click();assert.equal(await readFile(file,'utf8'),beforeText);
      await button(panel,'保存').click();
    }
    await button(panel,'确认保存').click();
    await panel.getByText('配置已保存',{exact:true}).waitFor();
    assert.equal(await readFile(file,'utf8'),original.replace('  api:\n','  api:\n    scale: '+to+'\n'));
    assert.equal(await field.inputValue(),String(to));assert.equal(await running.innerText(),String(from));
    assert.deepEqual(snapshot(),before);
    if(to===3)await panel.screenshot({path:shots+'/saved.png'});
    await button(panel,'应用到 api').click();
    await panel.getByText('api 副本数：'+from+' → '+to,{exact:true}).waitFor();
    if(to===1)await panel.screenshot({path:shots+'/confirm-reduction.png'});
    await button(panel,'取消').click();assert.deepEqual(snapshot(),before);
    await button(panel,'应用到 api').click();await button(panel,'确认应用').click();
    await panel.getByText('已应用到 api',{exact:true}).waitFor();
    await running.getByText(String(to),{exact:true}).waitFor();
    const after=snapshot(),apis=after.filter(c=>c.service==='api');
    assert.equal(apis.length,to);assert.ok(apis.every(c=>c.state==='running'));
    assert.deepEqual(after.filter(c=>c.service==='db'),[db]);
    if(to===3)assert.deepEqual(apis.find(c=>c.id===originalApi.id),originalApi);
    else assert.deepEqual(apis[0],before.find(c=>c.id===apis[0].id));
    const responses=await Promise.all(apis.map(http));
    await field.scrollIntoViewIfNeeded();
    await panel.screenshot({path:shots+'/'+(to===3?'expanded':'reduced')+'.png'});
    steps.push({from,to,diff,before,after,responses});
  }
  await writeFile(shots+'/verification.json',JSON.stringify({initial,initialHttp,steps},null,2)+'\n');
  console.log('PASS: saved replica count differs from running count until scoped apply; expanded 1→3 and reduced 3→1; HTTP OK, original api preserved on expansion, db unchanged.');
}
