import assert from 'node:assert/strict';
import {writeFile,readFile} from 'node:fs/promises';
import {createServer} from 'node:net';
import {setTimeout as delay} from 'node:timers/promises';

const refs=[];
const imageIds={};
let port;
export async function fixture({docker,project,root,image}){
  for(const version of ['v1','v2']){
    const ref=project+'-api:'+version;
    const id=docker('create','nginx:latest');
    try{
      await writeFile(root+'/index.html',version);
      docker('cp',root+'/index.html',id+':/usr/share/nginx/html/index.html');
      docker('commit',id,ref);refs.push(ref);
      imageIds[version]=docker('image','inspect','--format','{{.Id}}',ref);
    }finally{docker('rm',id);}
  }
  assert.notEqual(imageIds.v1,imageIds.v2);
  const listener=createServer();
  await new Promise((resolve,reject)=>listener.once('error',reject).listen(0,'127.0.0.1',resolve));
  port=listener.address().port;
  await new Promise(resolve=>listener.close(resolve));
  return `name: ${project}
services:
  api:
    image: "${project}-api:v1" # release
    pull_policy: never
    ports: ["127.0.0.1:${port}:80"]
    depends_on: [db]
  web:
    image: ${image}
    pull_policy: never
    command: ["sleep", "600"]
    depends_on: [api]
  db:
    image: ${image}
    pull_policy: never
    command: ["sleep", "600"]
`;
}
export function cleanup(docker){
  if(refs.length)docker('image','rm',...refs);
}
async function response(expected){
  const end=Date.now()+10000;
  while(true){
    try{
      const res=await fetch('http://127.0.0.1:'+port+'/',{signal:AbortSignal.timeout(1500)});
      assert.equal(res.status,200);
      const body=await res.text();assert.equal(body,expected);return body;
    }catch(e){if(Date.now()>end)throw e;await delay(120);}
  }
}

export async function verify({panel,button,docker,inventory,before,project,file,shots}){
  const original=await readFile(file,'utf8');
  const repository=project+'-api';
  await button(panel,'查看 api 运行详情').click();
  const idField=panel.getByLabel('运行镜像 ID',{exact:true});
  const tag=panel.getByLabel('api 镜像标签',{exact:true});
  const steps=[];
  for(const [from,to] of [['v1','v2'],['v2','v1']]){
    const atStart=inventory();
    assert.equal(await tag.inputValue(),from);
    await idField.filter({hasText:imageIds[from]}).waitFor();
    assert.equal(await response(from),from);
    await tag.fill('bad tag');assert.ok(await button(panel,'保存').isDisabled());
    await tag.fill(to);assert.ok(await button(panel,'应用到 api').isDisabled());
    await button(panel,'保存').click();
    const diff=await panel.getByLabel('文件差异').innerText();
    assert.deepEqual(diff.split('\n').filter(line=>/^[-+]/.test(line)),[
      '-    image: "'+repository+':'+from+'" # release','+    image: "'+repository+':'+to+'" # release']);
    if(to==='v2'){
      await panel.screenshot({path:shots+'/diff.png'});
      await button(panel,'取消').click();
      assert.equal(await readFile(file,'utf8'),original);
      await button(panel,'保存').click();
    }
    await button(panel,'确认保存').click();await panel.getByText('配置已保存',{exact:true}).waitFor();
    assert.equal(await readFile(file,'utf8'),original.replace(repository+':v1',repository+':'+to));
    const savedResponse=await response(from);
    assert.deepEqual(inventory(),atStart);assert.equal(await idField.innerText(),imageIds[from]);assert.equal(await tag.inputValue(),to);
    if(to==='v2')await panel.screenshot({path:shots+'/saved.png'});
    await button(panel,'应用到 api').click();await button(panel,'确认应用').click();
    await panel.getByText('已应用到 api',{exact:true}).waitFor();
    await idField.filter({hasText:imageIds[to]}).waitFor();
    const after=inventory();
    const actual=docker('inspect','--format','{{.Image}}',after.api.id);
    assert.equal(actual,imageIds[to]);assert.equal(await idField.innerText(),actual);
    assert.notEqual(after.api.id,atStart.api.id);
    for(const name of ['web','db'])assert.deepEqual(after[name],before[name]);
    const appliedResponse=await response(to);
    await panel.screenshot({path:shots+'/'+(to==='v2'?'applied':'rollback')+'.png'});
    steps.push({from,to,diff,savedResponse,appliedResponse,runningImageId:actual,after});
  }
  await writeFile(shots+'/verification.json',JSON.stringify({project,port,imageIds,before,steps},null,2)+'\n');
  console.log('PASS: v1 → v2 → v1 HTTP responses and immutable image IDs; saving keeps existing container, only api recreated on each apply.');
}
