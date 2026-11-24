import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {once} from 'node:events';
import {mkdir,mkdtemp,readFile,readdir,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {_electron} from 'playwright-core';

const temp=await mkdtemp(path.join(tmpdir(),'rei-http-upload-'));
const profile=path.join(temp,'profile');
const shots=path.resolve('docs/plans/assets/http-multipart');
const note='部署验收，保留文件顺序。';
const fixtures=[
  {name:'部署 清单.txt',bytes:Buffer.from('库存服务\n版本 42\n')},
  {name:'payload.bin',bytes:Buffer.from([0,255,128,13,10,34,0,42])},
];
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
const expected=[{field:'note',value:note},...fixtures.map(file=>({field:'files',name:file.name,sha256:digest(file.bytes)}))];
const received=[];
let count=0,app,page;
const server=createServer(async(req,res)=>{
  count++;
  try{
    assert.equal(req.url,'/upload');assert.equal(req.method,'POST');
    assert.match(req.headers['content-type'],/^multipart\/form-data;\s*boundary=/);
    assert.ok(!req.headers['content-type'].includes('old-boundary'));
    const chunks=[];for await(const chunk of req)chunks.push(chunk);
    const form=await new Response(Buffer.concat(chunks),{headers:{'Content-Type':req.headers['content-type']}}).formData();
    for(const [field,value] of form){
      received.push(typeof value==='string'?{field,value}:{field,name:value.name,sha256:digest(Buffer.from(await value.arrayBuffer()))});
    }
    res.writeHead(200,{'Content-Type':'text/plain; charset=utf-8'});
    res.end(received.map(row=>row.value??(row.name+'\n'+row.sha256)).join('\n'));
  }catch(error){res.writeHead(400);res.end(String(error));}
});
const button=name=>page.getByRole('button',{name,exact:true});
async function launch(){
  app=await _electron.launch({executablePath:path.resolve('out/Rei 工作台-darwin-'+process.arch+'/Rei 工作台.app/Contents/MacOS/reiPanel'),
    args:['--core-user-data='+profile,'--use-mock-keychain']});
  page=await app.firstWindow();page.setDefaultTimeout(10000);
  await page.emulateMedia({reducedMotion:'reduce'});await button('接口').click();
}
async function chooseFile(row,name){
  // Use a disk-backed native File, as Electron's system picker does.
  const session=await page.context().newCDPSession(page);
  try{
    const {root}=await session.send('DOM.getDocument');
    const {nodeId}=await session.send('DOM.querySelector',{nodeId:root.nodeId,selector:'input[aria-label="选择文件 '+row+'"]'});
    await session.send('DOM.setFileInputFiles',{nodeId,files:[path.join(temp,name)]});
    await page.getByText(name,{exact:true}).waitFor();
  }finally{await session.detach();}
}
try{
  await mkdir(shots,{recursive:true});
  for(const file of fixtures)await writeFile(path.join(temp,file.name),file.bytes);
  server.listen(0,'127.0.0.1');await once(server,'listening');
  await launch();
  await button('导入 cURL').click();
  await page.getByLabel('cURL 命令').fill("curl 'http://127.0.0.1:"+server.address().port+"/upload' -H 'Content-Type: multipart/form-data; boundary=old-boundary' -F 'note="+note+"' -F 'files=@/not-selected/old-one.txt' -F 'files=@/not-selected/old-two.bin'");
  await button('填入请求').click();await page.getByRole('dialog').waitFor({state:'hidden'});
  assert.equal(await page.getByLabel('请求方法').inputValue(),'POST');
  assert.equal(await page.getByLabel('文本值 1').inputValue(),note);
  assert.equal(await page.getByLabel('字段名称 2').inputValue(),'files');
  assert.equal(await page.getByLabel('字段名称 3').inputValue(),'files');
  assert.equal(await button('发送').isDisabled(),true);assert.equal(count,0);
  await chooseFile(2,fixtures[0].name);
  assert.equal(await button('发送').isDisabled(),true);
  await chooseFile(3,fixtures[1].name);
  await button('保存请求').click();await page.getByLabel('请求名称').fill('上传部署清单');await button('保存').click();
  await page.getByRole('heading',{name:'上传部署清单'}).waitFor();
  const dir=path.join(profile,'http-requests');
  const saved=JSON.parse(await readFile(path.join(dir,(await readdir(dir))[0]),'utf8'));
  assert.deepEqual(saved.request.multipart,[{kind:'text',name:'note',value:note},...fixtures.map(file=>({kind:'file',name:'files',hint:file.name}))]);
  await app.close();app=undefined;await launch();await button('POST 上传部署清单').click();
  assert.equal(await button('发送').isDisabled(),true);
  await chooseFile(2,fixtures[0].name);await chooseFile(3,fixtures[1].name);
  assert.equal(count,0);
  await page.locator('main.http-page').screenshot({path:path.join(shots,'ready.png')});
  await button('发送').click();
  const response=page.getByRole('region',{name:'响应'});
  await response.locator('pre').waitFor();
  assert.equal(await response.locator('strong').innerText(),'200 OK',await response.innerText());
  assert.deepEqual(received,expected);assert.equal(count,1);
  await page.locator('main.http-page').screenshot({path:path.join(shots,'received.png')});
  assert.equal(count,1);console.log(JSON.stringify({beforeSend:0,afterSend:count,received},null,2));
}finally{
  try{await app?.close();}finally{server.closeAllConnections();server.close();await rm(temp,{recursive:true,force:true});}
}
