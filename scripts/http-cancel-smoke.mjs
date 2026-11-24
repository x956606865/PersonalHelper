import assert from 'node:assert/strict';
import {EventEmitter,once} from 'node:events';
import {mkdir,mkdtemp,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {_electron} from 'playwright-core';

const temp=await mkdtemp(path.join(tmpdir(),'rei-http-cancel-'));
const shots=path.resolve('docs/plans/assets/http-cancel');
const name='部署 清单.txt',note='保留这次上传的备注',bytes=Buffer.from('库存服务\n版本 73\n');
const events=new EventEmitter(),uploads=[];
let count=0,disconnected=false,app;
const server=createServer(async(req,res)=>{
  const index=++count;
  if(index===1)res.once('close',()=>{
    disconnected=!res.writableEnded && res.destroyed;
    events.emit('closed');
  });
  try{
    const chunks=[];for await(const chunk of req)chunks.push(chunk);
    const form=await new Response(Buffer.concat(chunks),{headers:{'content-type':req.headers['content-type']}}).formData();
    const file=form.get('files');
    uploads.push({url:req.url,note:form.get('note'),file:file.name,bytes:Buffer.from(await file.arrayBuffer())});
    res.writeHead(200,{'Content-Type':'text/plain; charset=utf-8'});
    res.write('第一段：已收到上传\n');
    if(index===2)setImmediate(()=>res.end('第二段：校验通过\n'));
  }catch(error){res.destroy(error);}
});
try{
  await mkdir(shots,{recursive:true});await writeFile(path.join(temp,name),bytes);
  server.listen(0,'127.0.0.1');await once(server,'listening');
  app=await _electron.launch({executablePath:path.resolve('out/Rei 工作台-darwin-'+process.arch+'/Rei 工作台.app/Contents/MacOS/reiPanel'),
    args:['--core-user-data='+path.join(temp,'profile'),'--use-mock-keychain']});
  const page=await app.firstWindow();page.setDefaultTimeout(10000);await page.emulateMedia({reducedMotion:'reduce'});
  const button=name=>page.getByRole('button',{name,exact:true});
  const response=page.getByRole('region',{name:'响应',exact:true});
  const dialog=page.getByRole('dialog');
  const url='http://127.0.0.1:'+server.address().port+'/verify?batch=first';
  await button('接口').click();await button('导入 cURL').click();
  await page.getByLabel('cURL 命令').fill("curl '"+url+"' -F 'note="+note+"' -F 'files=@manifest.txt'");
  await button('填入请求').click();await dialog.waitFor({state:'hidden'});
  const session=await page.context().newCDPSession(page);
  try{
    const {root}=await session.send('DOM.getDocument');
    const {nodeId}=await session.send('DOM.querySelector',{nodeId:root.nodeId,selector:'input[type=file]'});
    await session.send('DOM.setFileInputFiles',{nodeId,files:[path.join(temp,name)]});
  }finally{await session.detach();}
  assert.equal(count,0);await button('发送').click();
  await response.getByText('正在接收响应…',{exact:true}).waitFor();
  assert.equal(count,1);assert.equal(disconnected,false);
  await page.locator('main.http-page').screenshot({path:path.join(shots,'receiving.png')});
  await button('取消请求').click();await response.getByText('已取消',{exact:true}).waitFor();
  if(!disconnected)await once(events,'closed',{signal:AbortSignal.timeout(5000)});
  assert.equal(disconnected,true);
  await button('历史').click();
  const statuses=dialog.locator('.http-history-result b');
  await statuses.first().waitFor();assert.deepEqual(await statuses.allTextContents(),['已取消']);
  await dialog.locator('.http-history-row').click();
  await dialog.getByText('请求已取消，未保存响应正文。').waitFor();
  await dialog.screenshot({path:path.join(shots,'history.png')});
  await dialog.getByLabel('关闭').click();
  assert.equal(await page.getByLabel('请求 URL').inputValue(),url);
  assert.equal(await page.getByLabel('文本值 1').inputValue(),note);
  assert.equal(await page.locator('.http-file-field span[data-selected=true]').innerText(),name);
  assert.ok(await button('发送').isEnabled());await button('查询参数').click();
  assert.equal(await page.getByLabel('参数值 1').inputValue(),'first');await page.getByLabel('参数值 1').fill('second');
  await button('请求体').click();assert.equal(count,1);await button('发送').click();
  await response.getByText('200 OK',{exact:true}).waitFor();
  assert.equal(await response.locator('pre').textContent(),'第一段：已收到上传\n第二段：校验通过\n');
  assert.equal(count,2);assert.deepEqual(uploads,['first','second'].map(batch=>({url:'/verify?batch='+batch,note,file:name,bytes})));
  await page.locator('main.http-page').screenshot({path:path.join(shots,'complete.png')});
  await button('历史').click();await statuses.first().waitFor();assert.deepEqual(await statuses.allTextContents(),['200','已取消']);
  assert.equal(count,2);
  console.log(JSON.stringify({disconnected,afterCancel:1,beforeResend:1,total:count,history:['200','已取消'],file:name,identicalBytes:bytes.length}));
}finally{
  try{await app?.close();}finally{server.closeAllConnections();server.close();await rm(temp,{recursive:true,force:true});}
}
