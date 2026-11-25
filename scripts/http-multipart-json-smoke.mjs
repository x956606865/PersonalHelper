import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createHash} from 'node:crypto';
import {once} from 'node:events';
import {mkdir,mkdtemp,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {_electron} from 'playwright-core';

const temp=await mkdtemp(path.join(tmpdir(),'rei-upload-json-'));
const shots=path.resolve('docs/plans/assets/http-multipart-json');
const filename='库存 清单.bin';
const bytes=Buffer.from([0,128,255,10,13,34]);
const digest=value=>createHash('sha256').update(value).digest('hex');
const metadata={title:'库存更新',notes:'保留 "引号"; 路径 A\\B',ids:[3,7]};
const useCurl=process.argv.includes('--curl');
let count=0,received,app,copied;
const server=createServer(async(req,res)=>{
  count++;
  try{
    assert.equal(req.method,'POST');assert.equal(req.url,'/upload');
    const chunks=[];for await(const chunk of req)chunks.push(chunk);
    const raw=Buffer.concat(chunks),type=req.headers['content-type'];
    const headers=raw.toString('utf8').split('--'+type.split('boundary=')[1])
      .slice(1,-1).map(part=>part.trimStart().split('\r\n\r\n')[0]);
    assert.equal(headers.length,2);
    assert.match(headers[0],/name="metadata"\r\nContent-Type: application\/json/i);
    assert.doesNotMatch(headers[0],/filename=/i);
    const parts=await new Response(raw,{headers:{'Content-Type':type}}).formData();
    const file=parts.get('file');
    assert.deepEqual([...parts.keys()],['metadata','file']);
    received={metadata:JSON.parse(parts.get('metadata')),filename:file.name,sha256:digest(Buffer.from(await file.arrayBuffer()))};
    res.end('已接收 JSON 和附件');
  }catch(error){res.statusCode=400;res.end(String(error));}
});
try{
  await mkdir(shots,{recursive:true});await writeFile(path.join(temp,filename),bytes);
  server.listen(0,'127.0.0.1');await once(server,'listening');
  app=await _electron.launch({executablePath:path.resolve('out/Rei 工作台-darwin-'+process.arch+'/Rei 工作台.app/Contents/MacOS/reiPanel'),
    args:['--core-user-data='+path.join(temp,'profile'),'--use-mock-keychain']});
  const page=await app.firstWindow();page.setDefaultTimeout(10000);await page.emulateMedia({reducedMotion:'reduce'});
  const button=name=>page.getByRole('button',{name,exact:true});
  async function importCurl(curl){
    await button('导入请求').click();await page.getByLabel('导入内容').fill(curl);
    await button('填入请求').click();await page.getByRole('dialog').waitFor({state:'hidden'});
  }
  async function chooseFile(){
    const session=await page.context().newCDPSession(page);
    try{
      const {root}=await session.send('DOM.getDocument');
      const {nodeId}=await session.send('DOM.querySelector',{nodeId:root.nodeId,selector:'input[aria-label="选择文件 2"]'});
      await session.send('DOM.setFileInputFiles',{nodeId,files:[path.join(temp,filename)]});
      await page.getByText(filename,{exact:true}).waitFor();
    }finally{await session.detach();}
  }
  await button('接口').click();
  const url='http://127.0.0.1:'+server.address().port+'/upload';
  await importCurl("curl '"+url+"' -F 'metadata={\"title\":\"待修改\"};type=application/json' -F 'file=@upload.bin'");
  const editor=page.getByLabel('JSON 值 1',{exact:true});
  assert.deepEqual(JSON.parse(await editor.inputValue()),{title:'待修改'});
  await button('JSON 字段').click();await page.getByLabel('JSON 值 3').fill('{"new":true}');
  await button('移除字段 3').click();
  await editor.fill('{"title":}');await button('格式化').click();assert.equal(await editor.getAttribute('aria-invalid'),'true');
  await editor.fill(JSON.stringify(metadata));await button('格式化').click();
  const formatted=await editor.inputValue();assert.ok(formatted.includes('\n'));assert.deepEqual(JSON.parse(formatted),metadata);
  await chooseFile();await page.mouse.move(10,20);
  if(!useCurl)await page.locator('main.http-page').screenshot({path:path.join(shots,'editor.png')});
  await button('预览请求').click();await page.getByRole('dialog').getByText(/JSON ·/).waitFor();
  await button('返回编辑').click();
  await app.evaluate(async({clipboard,ClipboardItem})=>{
    globalThis.uploadClipboard=await Promise.all((await clipboard.read()).map(async item=>new ClipboardItem(
      Object.fromEntries(await Promise.all(item.types.map(async type=>[type,await item.getType(type)]))))));
  });
  await button('复制为 cURL').click();await page.getByText('已复制 cURL',{exact:true}).waitFor();
  copied=await app.evaluate(({clipboard})=>clipboard.readText());
  assert.match(copied,/;type=application\/json/);
  await importCurl(copied);
  assert.equal(await editor.inputValue(),formatted);
  assert.equal(await button('发送').isDisabled(),true);
  await chooseFile();assert.equal(count,0);
  if(useCurl){
    // Include a quoted credential to exercise both JSON and curl form-value escaping.
    metadata.api_key='test-only-"key"\\value';
    await editor.fill(JSON.stringify(metadata));
    await button('复制为 cURL').click();
    for(let i=0;i<50;i++){
      const latest=await app.evaluate(({clipboard})=>clipboard.readText());
      if(latest!==copied){copied=latest;break;}
      await new Promise(resolve=>setTimeout(resolve,30));
    }
    assert.ok(copied.includes(url));assert.match(copied,/API_KEY:json:json/);
    assert.ok(!copied.includes('test-only'));
    await promisify(execFile)('/bin/zsh',['-fc',copied],{env:{...process.env,API_KEY:metadata.api_key}});
  }else{
    await button('发送').click();const response=page.getByRole('region',{name:'响应'});
    await response.getByText('已接收 JSON 和附件',{exact:true}).waitFor();
    await button('实际请求').click();
    const fields=page.getByRole('table',{name:'已发送表单'});
    assert.match(await fields.innerText(),/JSON ·[\s\S]*库存更新/);
    await page.getByText('已复制 cURL',{exact:true}).waitFor({state:'hidden'});
    await page.locator('main.http-page').screenshot({path:path.join(shots,'sent.png')});
  }
  assert.deepEqual(received,{metadata,filename,sha256:digest(bytes)});
  assert.equal(count,1);console.log(JSON.stringify({beforeSend:0,afterSend:count,filename:received.filename,sha256:received.sha256},null,2));
}finally{
  try{
    if(app && copied)await app.evaluate(async({clipboard},expected)=>{
      if(await clipboard.readText()===expected){
        if(globalThis.uploadClipboard.length)await clipboard.write(globalThis.uploadClipboard);else await clipboard.clear();
      }
    },copied);
  }finally{
    try{await app?.close();}finally{server.closeAllConnections();server.close();await rm(temp,{recursive:true,force:true});}
  }
}
