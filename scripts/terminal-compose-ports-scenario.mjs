import assert from 'node:assert/strict';
import {readFile,writeFile} from 'node:fs/promises';
import {connect} from 'node:net';
import {setTimeout as sleep} from 'node:timers/promises';

export const fixture=(project,image)=>`name: ${project}
services:
  web:
    image: ${image}
    pull_policy: never
    command: ["sleep", "600"]
    depends_on: [api]
  api:
    image: nginx:latest
    pull_policy: never
    depends_on: [db]
    command: ["sh", "-ec", "echo 'server { listen 3000; location / { return 200 ${project}; } }' > /etc/nginx/conf.d/default.conf; exec nginx -g 'daemon off;'"]
    ports:
      - "127.0.0.1:3000:3000/tcp" # API loopback only
  db:
    image: ${image}
    pull_policy: never
    command: ["sleep", "600"]
`;

function refused(port){
  return new Promise((resolve,reject)=>{
    const socket=connect(port,'127.0.0.1');
    socket.once('connect',()=>{socket.destroy();resolve(false);});
    socket.once('error',err=>err.code==='ECONNREFUSED'?resolve(true):reject(err));
  });
}
async function endpoint(port,body){
  const end=Date.now()+10000;
  while(true){
    try{
      const res=await fetch('http://127.0.0.1:'+port,{signal:AbortSignal.timeout(2000)});
      assert.equal(res.status,200);assert.equal(await res.text(),body);return;
    }catch(e){if(Date.now()>end)throw e;await sleep(150);}
  }
}

export async function verify({panel,button,inventory,before,project,file,shots}){
  const original=await readFile(file,'utf8'),expected=original.replace('"127.0.0.1:3000:3000/tcp"','"127.0.0.1:5173:3000/tcp"');
  assert.notEqual(expected,original);
  await endpoint(3000,project);assert.ok(await refused(5173),'test needs unused loopback port 5173');
  await button(panel,'查看 api 运行详情').click();
  const port=panel.getByLabel('api 宿主机端口 1',{exact:true});
  assert.equal(await port.inputValue(),'3000');await port.fill('5173');
  assert.ok(await button(panel,'应用到 api').isDisabled());
  await button(panel,'保存').click();const diff=await panel.getByLabel('文件差异').innerText();
  assert.deepEqual(diff.split('\n').filter(l=>/^[-+]/.test(l)),['-      - "127.0.0.1:3000:3000/tcp" # API loopback only','+      - "127.0.0.1:5173:3000/tcp" # API loopback only']);
  await panel.screenshot({path:shots+'/diff.png'});
  await button(panel,'取消').click();assert.equal(await readFile(file,'utf8'),original);
  await button(panel,'保存').click();await button(panel,'确认保存').click();
  await panel.getByText('配置已保存',{exact:true}).waitFor();
  assert.equal(await readFile(file,'utf8'),expected);assert.equal(await port.inputValue(),'5173');
  await panel.getByText('127.0.0.1:3000 → 3000/tcp',{exact:true}).waitFor();
  await endpoint(3000,project);assert.ok(await refused(5173));assert.deepEqual(inventory(),before);
  await panel.screenshot({path:shots+'/saved.png'});
  await button(panel,'应用到 api').click();await button(panel,'取消').click();
  assert.deepEqual(inventory(),before);await endpoint(3000,project);assert.ok(await refused(5173));
  await button(panel,'应用到 api').click();await button(panel,'确认应用').click();
  await panel.getByText('已应用到 api',{exact:true}).waitFor();
  await endpoint(5173,project);assert.ok(await refused(3000));
  await panel.getByText('127.0.0.1:5173 → 3000/tcp',{exact:true}).waitFor();
  const after=inventory();
  for(const name of ['web','db'])assert.deepEqual(after[name],before[name]);
  assert.notEqual(after.api.id,before.api.id);
  await panel.screenshot({path:shots+'/applied.png'});
  await writeFile(shots+'/verification.json',JSON.stringify({project,diff,before,after,
    afterSave:{http3000:project,tcp5173:'ECONNREFUSED'},afterApply:{tcp3000:'ECONNREFUSED',http5173:project}},null,2)+'\n');
  console.log('PASS: port-only diff and save, original listener until scoped apply, HTTP moves to 5173; only api recreated.');
}
