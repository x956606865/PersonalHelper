import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {once} from 'node:events';
import {mkdtemp,mkdir,readFile,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {_electron} from 'playwright-core';

const temp=await mkdtemp(path.join(tmpdir(),'rei-http-binary-'));
const profile=path.join(temp,'profile'),shots=path.resolve('docs/plans/assets/http-binary');
const name='工作台 图标.png',file=path.join(temp,name);
const bytes=await readFile('build/icon.png');
const sha256=buffer=>createHash('sha256').update(buffer).digest('hex');
const mediaType='application/octet-stream';
const hits=[];
let app,page;
const server=createServer(async(req,res)=>{
  const hit={method:req.method,path:req.url,type:req.headers['content-type']};hits.push(hit);
  const chunks=[];for await(const chunk of req)chunks.push(chunk);
  const data=Buffer.concat(chunks);
  Object.assign(hit,{bytes:data.length,sha256:sha256(data)});
  res.setHeader('Content-Type','application/json');res.end(JSON.stringify(hit));
});
const button=name=>page.getByRole('button',{name,exact:true});
async function launch(){
  app=await _electron.launch({executablePath:path.resolve('out/Rei 工作台-darwin-'+process.arch+'/Rei 工作台.app/Contents/MacOS/reiPanel'),
    args:['--core-user-data='+profile,'--use-mock-keychain']});
  page=await app.firstWindow();page.setDefaultTimeout(12000);await page.emulateMedia({reducedMotion:'reduce'});
  await button('接口').click();
}
async function choose(){
  const session=await page.context().newCDPSession(page);
  try{
    const {root}=await session.send('DOM.getDocument');
    const {nodeId}=await session.send('DOM.querySelector',{nodeId:root.nodeId,selector:'input[aria-label="选择请求体文件"]'});
    await session.send('DOM.setFileInputFiles',{nodeId,files:[file]});
    await page.getByText(name,{exact:true}).waitFor();
  }finally{await session.detach();}
}
try{
  await mkdir(shots,{recursive:true});await writeFile(file,bytes);
  server.listen(0,'127.0.0.1');await once(server,'listening');await launch();
  await page.getByLabel('请求 URL').fill('http://127.0.0.1:'+server.address().port+'/objects/icon');
  await page.getByLabel('请求方法').selectOption('PUT');await button('请求体').click();
  await page.getByLabel('正文格式').selectOption({label:'二进制文件'});
  assert.equal(await button('发送').isDisabled(),true);
  await choose();const contentType=page.getByLabel('Content-Type',{exact:true});
  assert.equal(await contentType.getAttribute('placeholder'),'image/png');
  await contentType.fill(mediaType);
  await button('保存请求').click();await page.getByLabel('请求名称').fill('上传图标');await button('保存').click();
  await page.getByRole('heading',{name:'上传图标'}).waitFor();
  await button('新建请求').click();
  await page.getByRole('tab',{name:'上传图标',exact:true}).click();
  assert.equal(await contentType.inputValue(),mediaType);
  await page.getByText(bytes.length.toLocaleString()+' 字节',{exact:true}).waitFor();
  assert.equal(await button('发送').isEnabled(),true);
  // Inspect generated cURL without changing the user's clipboard.
  await app.evaluate(({clipboard})=>{clipboard.writeText=value=>{globalThis.testCurl=value;};});
  await button('复制为 cURL').click();await page.getByText('已复制 cURL',{exact:true}).waitFor();
  const curl=await app.evaluate(()=>globalThis.testCurl);
  assert.ok(curl.includes('--data-binary') && curl.includes('@'+file) && curl.includes(mediaType));
  assert.equal(hits.length,0);await page.locator('.http-work').screenshot({path:path.join(shots,'ready.png')});
  await button('发送').click();const response=page.getByRole('region',{name:'响应'});
  await response.getByText('200 OK',{exact:true}).waitFor();
  assert.deepEqual(hits,[{method:'PUT',path:'/objects/icon',type:mediaType,bytes:bytes.length,sha256:sha256(bytes)}]);
  await response.getByRole('button',{name:'实际请求'}).click();
  const snapshot=response.getByRole('region',{name:'实际请求快照'});await snapshot.getByText(name,{exact:true}).waitFor();
  await snapshot.getByText(bytes.length.toLocaleString()+' 字节',{exact:true}).waitFor();
  await page.getByText('已复制 cURL',{exact:true}).waitFor({state:'hidden'});
  await response.screenshot({path:path.join(shots,'sent.png')});
  await app.close();app=undefined;await launch();
  await page.getByText('待选择 · '+name,{exact:true}).waitFor();assert.equal(await button('发送').isDisabled(),true);
  await button('历史').click();const dialog=page.getByRole('dialog');
  await dialog.locator('.http-history-row').click();await dialog.getByRole('button',{name:'在新标签编辑'}).click();
  await dialog.waitFor({state:'hidden'});
  await page.getByText('待选择 · '+name,{exact:true}).waitFor();
  assert.equal(await page.getByLabel('请求方法').inputValue(),'PUT');
  assert.equal(await page.getByLabel('Content-Type',{exact:true}).inputValue(),mediaType);
  assert.equal(await button('发送').isDisabled(),true);
  await page.locator('.http-work').screenshot({path:path.join(shots,'history-draft.png')});
  await choose();assert.equal(await button('发送').isEnabled(),true);assert.equal(hits.length,1);
  console.log(JSON.stringify({beforeSend:0,afterHistory:1,...hits[0]}));
}finally{
  try{await app?.close();}finally{server.closeAllConnections();server.close();await rm(temp,{recursive:true,force:true});}
}
