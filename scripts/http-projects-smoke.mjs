import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {mkdir,mkdtemp,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {_electron} from 'playwright-core';

const root=await mkdtemp(path.join(tmpdir(),'rei-http-projects-'));
const profile=path.join(root,'profile');
const shots=path.resolve('docs/plans/assets/http-projects');
const projects=['商城','仓储'];
const hits=[[],[]],servers=[];
let app,page,finishFirst;
const button=name=>page.getByRole('button',{name,exact:true});
const scope=()=>page.locator('main.http-page:visible');
const picker=()=>scope().getByRole('combobox',{name:'接口所属项目'});
const url=()=>scope().getByLabel('请求 URL');
const search=()=>scope().getByRole('searchbox');
async function launch(){
  app=await _electron.launch({executablePath:path.resolve('out/Rei 工作台-darwin-'+process.arch+'/Rei 工作台.app/Contents/MacOS/reiPanel'),
    args:['--core-user-data='+profile,'--use-mock-keychain']});
  page=await app.firstWindow();page.on('pageerror',e=>console.error(e.message));page.setDefaultTimeout(10000);
  await page.emulateMedia({reducedMotion:'reduce'});
}
async function quit(){
  const closed=app.waitForEvent('close');
  await app.evaluate(({app})=>app.quit()).catch(()=>{});
  await closed;app=undefined;
}
async function shot(file){
  await page.mouse.move(10,20);
  await page.screenshot({path:path.join(shots,file+'.png'),animations:'disabled'});
}
async function select(id){
  await picker().selectOption(id);
  await scope().locator('select[aria-label="接口所属项目"] option:checked[value="'+id+'"]').waitFor({state:'attached'});
  await search().waitFor();
}
async function nameProject(name){
  const dialog=page.getByRole('dialog',{name:'新建项目'});
  await dialog.getByLabel('名称',{exact:true}).fill(name);
  await dialog.getByRole('button',{name:'创建项目'}).click();
  await dialog.waitFor({state:'hidden'});
}
async function history(name,host){
  await button('历史').click();
  const dialog=page.getByRole('dialog',{name:'请求历史'});
  const rows=dialog.locator('.http-history-row');
  await rows.first().waitFor();assert.equal(await rows.count(),1);
  assert.ok((await rows.innerText()).includes(host));
  await rows.click();await dialog.getByText('来自'+name,{exact:true}).waitFor();
  await dialog.getByRole('button',{name:'关闭',exact:true}).first().click();
}
try{
  await mkdir(shots,{recursive:true});
  const oldDir=path.join(profile,'http-requests');
  await mkdir(oldDir,{recursive:true});
  const oldId=randomUUID();
  await writeFile(path.join(oldDir,oldId+'.json'),JSON.stringify({id:oldId,name:'原有接口',request:{method:'GET',url:'http://localhost/legacy',headers:[],body:''}}));
  const bases=[];
  for(const [index,name] of projects.entries()){
    const server=createServer((req,res)=>{
      hits[index].push({url:req.url,auth:req.headers.authorization,cookie:req.headers.cookie});
      const finish=()=>{res.setHeader('Content-Type','text/plain;charset=utf-8');res.setHeader('Set-Cookie','project='+index+'; Path=/');res.end('来自'+name);};
      if(index===0)finishFirst=finish;else finish();
    });
    servers.push(server);server.listen(0,'127.0.0.1');await once(server,'listening');
    bases.push('http://127.0.0.1:'+server.address().port);
  }
  await launch();
  await page.evaluate(()=>window.reiPanel.navigation.set('projects',true));
  await button('项目').click();await button('新建项目').click();await nameProject(projects[0]);
  await button('项目接口').click();await picker().waitFor();
  assert.equal(await picker().locator('option:checked').innerText(),projects[0]);
  const first=await picker().inputValue();
  await picker().selectOption('new');await nameProject(projects[1]);
  await scope().locator('option:checked').filter({hasText:projects[1]}).first().waitFor({state:'attached'});
  const second=await picker().inputValue();assert.notEqual(first,second);
  const ids=[first,second],envId=randomUUID(),requestId=randomUUID();
  const legacy=await picker().locator('option',{hasText:'默认项目'}).getAttribute('value');
  await select(legacy);await button('GET 原有接口').waitFor();
  await page.evaluate(async ({ids,envId,requestId,bases,names})=>{
    for(const [i,id] of ids.entries()){
      const project=await window.reiPanel.projects.get({id});
      if(!project.ok || project.value.name!==names[i])throw new Error('项目归属错误');
      const http=window.reiPanel.httpForProject(id);
      await http.saveEnvironment({id:envId,name:'QA',variables:[{key:'baseUrl',value:bases[i],secret:false},{key:'token',value:'qa-test-'+i,secret:true}]});
      const folder=await http.createFolder(null,'订单');
      const request={method:'GET',url:'{{baseUrl}}/detail',headers:[],body:''};
      await http.save({id:requestId,name:'查详情',folderId:folder.id,auth:{kind:'bearer',variable:'token'},request});
      await http.save({id:crypto.randomUUID(),name:names[i]+'专用',request});
    }
  },{ids,envId,requestId,bases,names:projects});
  await quit();await launch();await button('接口').click();await button('GET 原有接口').waitFor();
  for(const [i,id] of ids.entries()){
    await select(id);
    await search().fill('专用');
    await scope().locator('.http-item').filter({hasText:projects[i]+'专用'}).waitFor();
    assert.equal(await scope().locator('.http-item').count(),1);
    await search().fill('');await button('GET 查详情').click();
    await scope().getByLabel('当前环境').selectOption(envId);
    assert.deepEqual(hits.map(rows=>rows.length),[i,0]);
    const received=once(servers[i],'request');
    await button('发送').click();await received;
  }
  finishFirst();
  await history(projects[1],new URL(bases[1]).host);
  await url().fill('{{baseUrl}}/仓储草稿');
  await select(first);await history(projects[0],new URL(bases[0]).host);
  await url().fill('{{baseUrl}}/商城草稿');await shot('commerce');
  await select(second);assert.equal(await url().inputValue(),'{{baseUrl}}/仓储草稿');
  const saved=await page.evaluate(async ({ids,envId})=>{
    const result=[];
    for(const id of ids){
      const http=window.reiPanel.httpForProject(id);
      result.push({cookies:await http.listCookies(envId),history:(await http.history({page:0})).items.length});
    }
    const project=await window.reiPanel.projects.get({id:ids[1]});
    if(!project.ok)throw new Error('项目不存在');
    const renamed=await window.reiPanel.projects.update({id:ids[1],expectedRevision:project.value.revision,changes:{name:'仓储平台'}});
    if(!renamed.ok)throw new Error(renamed.error.message);
    return result;
  },{ids,envId});
  for(const [i,item] of saved.entries()){assert.equal(item.history,1);assert.deepEqual(item.cookies.map(c=>[c.name,c.value]),[['project',String(i)]]);}
  for(const [i,rows] of hits.entries())assert.deepEqual(rows,[{url:'/detail',auth:'Bearer qa-test-'+i,cookie:undefined}]);
  await picker().locator('option:checked').filter({hasText:'仓储平台'}).waitFor({state:'attached'});
  await shot('warehouse');
  await quit();await launch();await button('接口').click();await picker().waitFor();
  assert.equal(await picker().inputValue(),second);assert.equal(await url().inputValue(),'{{baseUrl}}/仓储草稿');
  await select(first);assert.equal(await url().inputValue(),'{{baseUrl}}/商城草稿');
  await select(legacy);await button('GET 原有接口').waitFor();
  assert.deepEqual(hits.map(rows=>rows.length),[1,1]);
  console.log('PASS: shared Projects creation, rename and entry; legacy library; isolated search, QA auth, active sends, history, cookies, restored drafts; one request per project.');
}catch(error){
  console.error(await page?.locator('body').innerText({timeout:1500}).catch(()=>'no page'));
  throw error;
}finally{
  finishFirst=undefined;
  if(app)await app.close().catch(()=>{});
  for(const server of servers){server.closeAllConnections();server.close();}
  await rm(root,{recursive:true,force:true});
}
