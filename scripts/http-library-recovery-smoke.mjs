import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {_electron} from 'playwright-core';

const profile=await mkdtemp(path.join(tmpdir(),'rei-http-library-recovery-'));
const shots=path.resolve('docs/plans/assets/http-library-recovery');
const makeId=()=>randomUUID();
const envId=makeId(),brokenEnv=makeId(),brokenRequest=makeId(),first=makeId(),second=makeId();
const session='sid-qa-4',opaque='auth-qa-7';
const hits=[];
const body={enabled:true,count:1,language:'en',version:'1',longPreference:'international-english',next:'/items?v=10'};
const server=createServer((req,res)=>{
  hits.push(req.headers.cookie);
  res.setHeader('Content-Type','application/json');
  if(req.url==='/explicit')res.setHeader('Set-Cookie',['debug=true; Path=/','lang=en; Path=/','custom='+opaque+'; HttpOnly; Path=/']);
  res.end(JSON.stringify({...body,echo:req.url==='/explicit'?session:opaque}));
});
let app;
try{
  await mkdir(shots,{recursive:true});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const base='http://127.0.0.1:'+server.address().port;
  app=await _electron.launch({executablePath:path.resolve('out/Rei 工作台-darwin-'+process.arch+'/Rei 工作台.app/Contents/MacOS/reiPanel'),
    args:['--core-user-data='+profile,'--use-mock-keychain']});
  const page=await app.firstWindow();
  page.setDefaultTimeout(10000);await page.emulateMedia({reducedMotion:'reduce'});
  const folder=await page.evaluate(async({base,envId,first,second,session})=>{
    const http=window.reiPanel.http;
    const folder=await http.createFolder(null,'联调');
    await http.saveEnvironment({id:envId,name:'QA',variables:[{key:'lang',value:'en',secret:false}]});
    await http.save({id:first,folderId:folder.id,name:'显式 Cookie',request:{url:base+'/explicit',method:'GET',
      headers:[['Cookie','v=1; lang={{lang}}; debug=true; locale=international-english; sid='+session]],body:''}});
    await http.save({id:second,name:'环境 Cookie',request:{url:base+'/jar',method:'GET',headers:[],body:''}});
    return folder.id;
  },{base,envId,first,second,session});
  const badRequestFile=path.join(profile,'http-requests',brokenRequest+'.json');
  const badEnvFile=path.join(profile,'http-environments',brokenEnv+'.json');
  await writeFile(badRequestFile,'{');await writeFile(badEnvFile,'{}');
  const button=name=>page.getByRole('button',{name,exact:true});
  await button('接口').click();
  await page.getByText('以下文件无法读取：',{exact:false}).waitFor();
  const warning=await page.getByText('以下文件无法读取：',{exact:false}).innerText();
  assert.ok(warning.includes('http-requests/'+brokenRequest+'.json') && warning.includes('http-environments/'+brokenEnv+'.json'));
  const history=async()=>page.evaluate(async()=>{
    const http=window.reiPanel.http;
    return Promise.all((await http.history({page:0})).items.map(i=>http.historyDetail(i.id)));
  });
  const response=page.getByRole('region',{name:'响应',exact:true});
  for(const [request,id] of [['显式 Cookie',first],['环境 Cookie',second]]){
    await button('GET '+request).click();await page.getByLabel('当前环境',{exact:true}).selectOption(envId);
    await button('发送').click();await response.getByText('200 OK',{exact:true}).waitFor();
    const detail=(await history()).find(row=>row.name===request);
    assert.equal(detail.host,new URL(base).host);
    assert.deepEqual(JSON.parse(detail.body),{...body,echo:'••••'});
    assert.ok(!JSON.stringify(detail).includes(session) && !JSON.stringify(detail).includes(opaque));
    assert.equal(detail.sentRequest.url,base+(id===first?'/explicit':'/jar'));
  }
  assert.equal(hits.length,2);
  assert.equal(hits[0],'v=1; lang=en; debug=true; locale=international-english; sid='+session);
  assert.ok(hits[1].includes('custom='+opaque));
  await page.mouse.move(5,12);
  await page.locator('main.http-page:visible').screenshot({path:path.join(shots,'partial-library.png')});
  await button('历史').click();
  const dialog=page.getByRole('dialog',{name:'请求历史'});
  await dialog.locator('.http-history-row').click();
  const archived=dialog.getByRole('region',{name:'历史响应正文'}).locator('pre');
  await archived.waitFor();
  assert.deepEqual(JSON.parse(await archived.innerText()),{...body,echo:'••••'});
  await dialog.screenshot({path:path.join(shots,'cookie-history.png')});
  await dialog.getByLabel('关闭').click();
  const errors=await page.evaluate(async({brokenRequest,folder,first})=>{
    const http=window.reiPanel.http;
    const errorOf=async function(action){try{await action();return '';}catch(e){return String(e);}};
    return [
      await errorOf(()=>http.save({id:brokenRequest,name:'覆盖草稿',request:{method:'GET',url:'http://localhost',headers:[],body:''}})),
      await errorOf(()=>http.deleteLibraryItems({requestIds:[first],tree:{root:folder,folderIds:[folder]}})),
    ];
  },{brokenRequest,folder,first});
  for(const err of errors)assert.ok(err.includes(brokenRequest+'.json'),err);
  assert.equal(await readFile(badRequestFile,'utf8'),'{');
  assert.equal(await readFile(badEnvFile,'utf8'),'{}');
  assert.equal(JSON.parse(await readFile(path.join(profile,'http-requests',first+'.json'),'utf8')).folderId,folder);
  console.log('PASS: two valid requests and QA settings remain usable with two corrupt files; original files and folder retained; history preserves ordinary values and masks explicit and HttpOnly credentials.');
}finally{
  try{await app?.close();}
  finally{server.closeAllConnections();server.close();await rm(profile,{recursive:true,force:true});}
}
