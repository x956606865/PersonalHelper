import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {mkdir,mkdtemp,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {_electron} from 'playwright-core';

const temp=await mkdtemp(path.join(tmpdir(),'rei-http-form-rows-'));
const shots=path.resolve('docs/plans/assets/http-form-row-toggles');
const files=[{name:'部署 清单.txt',bytes:Buffer.from('服务：库存\n版本：42\n')},{name:'payload.bin',bytes:Buffer.from([0,255,9,10,13,1,128])}];
const sha256=buf=>createHash('sha256').update(buf).digest('hex');
const fileRows=files.map(f=>({field:'files',file:f.name,sha256:sha256(f.bytes)}));
const note='本次发布';
const tags=[['tag','青 瓷'],['tag','R&D + QA'],['page','1']];
const hits=[];
const server=createServer(async(req,res)=>{
  const entry={url:req.url,rows:[]};hits.push(entry);
  try{
    const chunks=[];for await(const chunk of req)chunks.push(chunk);
    const form=await new Response(Buffer.concat(chunks),{headers:{'Content-Type':req.headers['content-type']}}).formData();
    for(const [field,value] of form){
      entry.rows.push(typeof value==='string'?[field,value]:{field,file:value.name,sha256:sha256(Buffer.from(await value.arrayBuffer()))});
    }
    res.writeHead(200,{'Content-Type':'text/plain; charset=utf-8'}).end('已收到 '+entry.rows.length+' 个字段');
  }catch(e){res.writeHead(400).end(String(e));}
});
let app,page;
const button=name=>page.getByRole('button',{name,exact:true});
const toggle=i=>page.getByRole('checkbox',{name:'启用表单字段 '+i,exact:true});
const response=()=>page.getByRole('region',{name:'响应',exact:true});
async function launch(){
  app=await _electron.launch({executablePath:path.resolve('out/Rei 工作台-darwin-'+process.arch+'/Rei 工作台.app/Contents/MacOS/reiPanel'),
    args:['--core-user-data='+path.join(temp,'profile'),'--use-mock-keychain']});
  page=await app.firstWindow();page.setDefaultTimeout(10000);await page.emulateMedia({reducedMotion:'reduce'});
}
async function choose(row,file){
  const cdp=await page.context().newCDPSession(page);
  try{
    const {root}=await cdp.send('DOM.getDocument');
    const {nodeId}=await cdp.send('DOM.querySelector',{nodeId:root.nodeId,selector:'input[aria-label="选择文件 '+row+'"]'});
    await cdp.send('DOM.setFileInputFiles',{nodeId,files:[path.join(temp,file.name)]});
    await page.getByText(file.name,{exact:true}).waitFor();
  }finally{await cdp.detach();}
}
async function send(url,rows){
  const count=hits.length;
  await button('发送').click();await response().getByText('已收到 '+rows.length+' 个字段',{exact:true}).waitFor();
  assert.deepEqual(hits.slice(count),[{url,rows}]);
}
async function shot(name){
  await page.mouse.move(5,12);
  await page.locator('section.http-card').filter({has:button('保存请求')}).screenshot({path:path.join(shots,name+'.png')});
}
async function save(){
  await button('保存请求').click();await page.getByRole('dialog').getByRole('button',{name:'保存',exact:true}).click();
  await page.getByRole('dialog').waitFor({state:'hidden'});
}
try{
  await mkdir(shots,{recursive:true});
  for(const f of files)await writeFile(path.join(temp,f.name),f.bytes);
  server.listen(0,'127.0.0.1');await once(server,'listening');
  await launch();const ids=[randomUUID(),randomUUID()];
  await page.evaluate(async({origin,note,tags,ids})=>{
    const http=window.reiPanel.http;
    await http.save({id:ids[0],name:'上传部署附件',request:{method:'POST',url:origin+'/files',headers:[],body:'',
      multipart:[{kind:'text',name:'note',value:note},{kind:'file',name:'files'},{kind:'file',name:'files'}]}});
    await http.save({id:ids[1],name:'提交标签',request:{method:'POST',url:origin+'/tags',headers:[['Content-Type','application/x-www-form-urlencoded']],body:new URLSearchParams(tags).toString()}});
  },{origin:'http://127.0.0.1:'+server.address().port,note,tags,ids});
  await button('接口').click();await button('POST 上传部署附件').click();
  await choose(2,files[0]);assert.equal(await button('发送').isDisabled(),true);
  await toggle(3).uncheck();assert.equal(await button('发送').isEnabled(),true);
  await toggle(3).check();await choose(3,files[1]);await toggle(3).uncheck();
  await save();await shot('file-paused');assert.equal(hits.length,0);
  await send('/files',[['note',note],fileRows[0]]);
  await button('POST 提交标签').click();await toggle(2).focus();await page.keyboard.press('Space');await save();
  assert.equal(await page.getByLabel('表单字段值 2',{exact:true}).inputValue(),tags[1][1]);await shot('urlencoded-paused');assert.equal(hits.length,1);
  await send('/tags',[tags[0],tags[2]]);
  await button('POST 上传部署附件').click();await toggle(3).check();await page.getByText(files[1].name,{exact:true}).waitFor();
  assert.equal(hits.length,2);await shot('files-enabled');await send('/files',[['note',note],...fileRows]);
  await toggle(1).uncheck();await page.getByLabel('文本值 1').fill('{{missing}}');assert.equal(await button('发送').isEnabled(),true);
  await button('POST 提交标签').click();await toggle(2).check();assert.equal(hits.length,3);await send('/tags',tags);
  await app.close();app=undefined;await launch();await button('接口').click();
  // Reopen the saved versions, distinct from the newer unsaved edits in restored tabs.
  await button('关闭 上传部署附件').click();await button('关闭 提交标签').click();
  await button('POST 上传部署附件').click();assert.equal(await toggle(3).isChecked(),false);
  await page.getByText('待选择 · '+files[1].name,{exact:true}).waitFor();
  await button('POST 提交标签').click();assert.equal(await toggle(2).isChecked(),false);
  assert.equal(await page.getByLabel('表单字段值 2',{exact:true}).inputValue(),tags[1][1]);
  const saved=await page.evaluate(()=>window.reiPanel.http.list());
  assert.deepEqual(saved.find(r=>r.id===ids[1]).request.pausedForm.map(r=>[r.index,r.pair]),[[1,tags[1]]]);
  const parts=saved.find(r=>r.id===ids[0]).request.multipart;
  assert.deepEqual(parts.map(p=>[p.name,!!p.disabled]),[['note',false],['files',false],['files',true]]);
  assert.equal(parts[2].hint,files[1].name);assert.ok(!JSON.stringify(parts).includes(temp));
  assert.equal(hits.length,4);console.log(JSON.stringify({hits,savedStates:true}));
}finally{
  try{await app?.close();}finally{server.closeAllConnections();server.close();await rm(temp,{recursive:true,force:true});}
}
